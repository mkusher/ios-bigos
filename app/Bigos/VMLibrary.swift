import Foundation
import Observation

struct Machine: Codable, Identifiable, Equatable {
    static let memoryPresets = Array(stride(from: 64, through: 192, by: 16)) + [256, 512, 1024]
    var schema = 1
    var id = UUID()
    var name = "Bigos Linux"
    var created = Date()
    var memoryMiB = 128
    var jit = true
    var backup = false
    var boot = ["kernel": "bundled"]
    var media: LocalMedia?
    /// Missing in VMs saved before networking existed, which get the default.
    var network: NetworkSettings?

    func copy() -> Machine {
        Machine(name: name.trimmingCharacters(in: .whitespacesAndNewlines) + " Copy",
                memoryMiB: memoryMiB, jit: jit, backup: backup, boot: boot, media: media, network: network)
    }

    func validate() throws {
        guard schema == 1, boot == (media == nil ? ["kernel": "bundled"] : ["disk": LocalMedia.disk]),
              (1...256).contains(media?.diskGiB ?? 1), media?.bootISO != true || media?.kind == .iso else {
            throw LibraryError("This VM requires a different version of Bigos Shell.")
        }
        if let problem = network?.problem { throw LibraryError(problem) }
        guard !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              (64...192).contains(memoryMiB) || Self.memoryPresets.contains(memoryMiB) else {
            throw LibraryError("Enter a name and choose 64–192, 256, 512 or 1024 MiB of memory.")
        }
    }
}

struct LibraryError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

/// Folder identity stays stable even when config.json cannot be decoded.
struct LibraryItem: Identifiable {
    let folder: URL
    let machine: Machine?
    let problem: String?
    var id: String { folder.lastPathComponent }
    var name: String { machine?.name ?? folder.deletingPathExtension().lastPathComponent }
}

@MainActor @Observable
final class VMLibrary {
    private let root: URL
    private let files = FileManager.default
    private(set) var items: [LibraryItem] = []

    func newMachine(copying source: Machine? = nil) -> Machine {
        var draft = source?.copy() ?? Machine()
        let base = draft.name
        var number = 2
        while items.contains(where: { $0.name.localizedCaseInsensitiveCompare(draft.name) == .orderedSame }) {
            draft.name = "\(base) \(number)"
            number += 1
        }
        return draft
    }

    init(root: URL = URL.applicationSupportDirectory.appending(path: "VMs")) {
        self.root = root
    }

    func load() throws {
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        let folders = try files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "bigosvm" }
        items = folders.map { folder in
            do {
                let machine = try read(folder)
                return LibraryItem(folder: folder, machine: machine, problem: nil)
            } catch {
                return LibraryItem(folder: folder, machine: nil, problem: error.localizedDescription)
            }
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        // An intentionally emptied library should stay empty.
        let marker = root.appending(path: ".initialized")
        if !files.fileExists(atPath: marker.path) {
            if items.isEmpty {
                let jit = UserDefaults.standard.object(forKey: "jit") as? Bool ?? true
                _ = try save(Machine(jit: jit))
            }
            try Data().write(to: marker, options: .atomic)
        }
    }

    private func read(_ folder: URL) throws -> Machine {
        let url = folder.appending(path: "config.json")
        guard try folder.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true,
              try url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true else {
            throw LibraryError("The VM folder or configuration is a symbolic link.")
        }
        let data = try Data(contentsOf: url)
        let json = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let json, let schema = json["schema"] as? Int else { throw LibraryError("Missing VM schema.") }
        guard schema == 1 else { throw LibraryError("Unsupported VM schema \(schema). Update Bigos Shell.") }
        // Refuse to silently erase device settings introduced by a different build.
        let keys = ["schema", "id", "name", "created", "memoryMiB", "jit", "backup", "boot", "media", "network"]
        guard Set(json.keys).isSubset(of: keys) else { throw LibraryError("Unsupported VM settings.") }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let machine = try decoder.decode(Machine.self, from: data)
        try machine.validate()
        guard machine.id.uuidString + ".bigosvm" == folder.lastPathComponent else {
            throw LibraryError("The VM identifier does not match its folder.")
        }
        return machine
    }

    func create(_ draft: Machine, from url: URL?, copying source: URL?) async throws -> String {
        guard let media = draft.media else { return try save(draft) }
        try validateForSave(draft)
        let stage = root.appending(path: ".import-\(UUID())")
        try files.createDirectory(at: stage, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: stage) }
        let worker = Task.detached(priority: .userInitiated) {
            if let source {
                for name in [LocalMedia.disk] + (media.kind == .iso ? [LocalMedia.installer] : []) {
                    try FileManager.default.copyItem(at: source.appending(path: name), to: stage.appending(path: name))
                }
            } else if let url {
                try media.prepare(url, in: stage)
            } else { throw LibraryError("Choose an image in Files.") }
        }
        try await withTaskCancellationHandler { try await worker.value } onCancel: { worker.cancel() }
        try Task.checkCancellation()
        return try save(draft, stage: stage)
    }

    private func validateForSave(_ machine: Machine) throws {
        try machine.validate()
        let name = machine.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if items.contains(where: { $0.machine?.id != machine.id &&
            $0.name.localizedCaseInsensitiveCompare(name) == .orderedSame }) {
            throw LibraryError("A VM already has that name. Choose another name.")
        }
    }

    @discardableResult
    func save(_ draft: Machine, stage: URL? = nil) throws -> String {
        var machine = draft
        machine.name = machine.name.trimmingCharacters(in: .whitespacesAndNewlines)
        try validateForSave(machine)
        let folder = root.appending(path: machine.id.uuidString + ".bigosvm", directoryHint: .isDirectory)
        let existing = items.first { $0.id == folder.lastPathComponent }
        if let existing {
            guard stage == nil, existing.machine?.media?.kind == machine.media?.kind else {
                throw LibraryError("Cannot replace an existing disk.")
            }
            guard try read(folder) == existing.machine else { throw LibraryError("The VM changed. Reload the library.") }
        } else if stage == nil {
            guard machine.media == nil else { throw LibraryError("Missing VM disk.") }
            try files.createDirectory(at: folder, withIntermediateDirectories: false)
        }
        do {
            var destination = stage ?? folder
            var attributes = URLResourceValues()
            attributes.isExcludedFromBackup = !machine.backup
            try destination.setResourceValues(attributes)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(machine).write(to: destination.appending(path: "config.json"), options: .atomic)
            if let stage { try files.moveItem(at: stage, to: folder) }
        } catch {
            if existing == nil && stage == nil { try? files.removeItem(at: folder) }
            throw error
        }
        // Read back the canonical timestamp (ISO 8601 has second precision).
        let item = LibraryItem(folder: folder, machine: try read(folder), problem: nil)
        items.removeAll { $0.id == item.id }
        items.append(item)
        items.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        return item.id
    }

    func delete(_ item: LibraryItem) throws {
        guard let stored = items.first(where: { $0.id == item.id }) else { return }
        try files.removeItem(at: stored.folder)
        items.removeAll { $0.id == stored.id }
    }
}
