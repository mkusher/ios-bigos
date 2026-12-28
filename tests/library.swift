// npm run test:library
import Foundation

@main
struct LibraryTests {
    @MainActor static func main() async throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? files.removeItem(at: root) }
        let library = VMLibrary(root: root)
        try library.load()
        precondition(library.items.count == 1)
        let original = library.items[0]
        precondition(library.newMachine().name == "Bigos Linux 2")
        var machine = original.machine!
        machine.name = "  Work  "
        machine.jit = false
        machine.memoryMiB = 160
        machine.backup = true
        try library.save(machine)
        let copyID = try library.save(machine.copy())
        precondition(copyID != original.id)
        let reopened = VMLibrary(root: root)
        try reopened.load()
        precondition(reopened.items.count == 2)
        let saved = reopened.items.first { $0.id == original.id }!.machine!
        precondition(saved.name == "Work" && !saved.jit && saved.memoryMiB == 160 && saved.backup)
        let copy = reopened.items.first { $0.id == copyID }!
        precondition(copy.machine?.name == "Work Copy")
        precondition(reopened.newMachine(copying: saved).name == "Work Copy 2")
        // Networking: off the disk and back, the default for older files, and one address per VM.
        precondition(saved.network == nil && NetworkSettings().mode == .nat)
        var online = saved
        let forward = NetworkSettings.Forward(transport: .udp, hostPort: 5353, guestPort: 53, lan: true)
        online.network = NetworkSettings(mode: .nat, forwards: [forward])
        try reopened.save(online)
        try reopened.load()
        precondition(reopened.items.first { $0.id == original.id }!.machine!.network == online.network)
        for bad in [[forward, forward], [.init(hostPort: 80)], [.init(hostPort: 65536)], [.init(guestPort: 0)],
                    (0..<17).map { .init(hostPort: 2000 + $0) }] as [[NetworkSettings.Forward]] {
            online.network = NetworkSettings(forwards: bad)
            do { try reopened.save(online); fatalError("accepted invalid network") } catch is LibraryError {}
        }
        try reopened.save(saved)
        precondition(NetworkSettings.mac(for: saved.id) == NetworkSettings.mac(for: saved.id))
        precondition(NetworkSettings.mac(for: saved.id) != NetworkSettings.mac(for: copy.machine!.id))
        precondition(NetworkSettings.mac(for: saved.id).wholeMatch(of: #/52:54:00(:[0-9a-f]{2}){3}/#) != nil)
        for size in [64, 129, 192, 256, 512, 1024] {
            let id = try reopened.save(Machine(name: "Memory \(size)", memoryMiB: size))
            try reopened.load()
            let item = reopened.items.first { $0.id == id }!
            precondition(item.machine?.memoryMiB == size)
            try reopened.delete(item)
        }
        for invalid in [Machine(name: "  "), Machine(name: "work"), Machine(memoryMiB: 193), Machine(memoryMiB: 63),
                        Machine(memoryMiB: 768), Machine(memoryMiB: 1025)] {
            do { try reopened.save(invalid); fatalError("accepted invalid VM") } catch is LibraryError {}
        }
        let config = original.folder.appending(path: "config.json")
        let future = Data(#"{"schema":999}"#.utf8)
        try future.write(to: config)
        do { try reopened.save(saved); fatalError("overwrote a newer schema") } catch is LibraryError {}
        let contents = try Data(contentsOf: config)
        precondition(contents == future)
        try reopened.load()
        precondition(reopened.items.first { $0.id == original.id }?.problem?.contains("999") == true)
        try Data("broken".utf8).write(to: config)
        try reopened.load()
        precondition(reopened.items.filter { $0.machine != nil }.count == 1)
        for item in reopened.items { try reopened.delete(item) }
        try reopened.load()
        precondition(reopened.items.isEmpty)
        let url = root.appending(path: "source.img")
        let raw = Data(repeating: 42, count: 1024)
        try raw.write(to: url)
        var local = Machine(name: "Local", boot: ["disk": LocalMedia.disk], media: try LocalMedia.inspect(url))
        let id = try await reopened.create(local, from: url, copying: nil)
        let folder = root.appending(path: id)
        let disk = folder.appending(path: LocalMedia.disk)
        try Data(repeating: 7, count: 1024).write(to: disk)
        let clone = try await reopened.create(local.copy(), from: nil, copying: folder)
        let cloneDisk = root.appending(path: clone).appending(path: LocalMedia.disk)
        try reopened.load()
        let input = try Data(contentsOf: url), copied = try Data(contentsOf: cloneDisk)
        precondition(input == raw && copied.first == 7 && reopened.items.count == 2)
        try raw.write(to: cloneDisk)
        let unchanged = try Data(contentsOf: disk)
        precondition(unchanged == copied)

        var iso = Data(count: 40960)
        iso.replaceSubrange(32769..<32774, with: "CD001".utf8)
        try iso.write(to: url)
        local.name = "Installer"
        local.id = UUID()
        local.media = try LocalMedia.inspect(url)
        precondition(local.media?.bootISO == true)
        let installer = try await reopened.create(local, from: url, copying: nil)
        let blank = root.appending(path: installer).appending(path: LocalMedia.disk)
        let size = try blank.resourceValues(forKeys: [.fileSizeKey]).fileSize
        precondition(size == 4 << 30)
        local.media?.bootISO = false
        try reopened.save(local)
        try reopened.load()
        precondition(reopened.items.first { $0.id == installer }?.machine?.media?.bootISO == false)

        var qcow = Data(count: 2048)
        func put(_ at: Int, _ value: UInt32) {
            var n = value.bigEndian
            withUnsafeBytes(of: &n) { qcow.replaceSubrange(at..<at+4, with: $0) }
        }
        put(0, 0x514649fb); put(4, 3); put(20, 9); put(28, 1024)
        put(36, 1); put(44, 512); put(516, 1024); put(1028, 1536)
        qcow[1536] = 123
        try qcow.write(to: url)
        local.id = UUID()
        local.name = "Converted"
        local.media = try LocalMedia.inspect(url)
        let converted = try await reopened.create(local, from: url, copying: nil)
        let bytes = try Data(contentsOf: root.appending(path: converted).appending(path: LocalMedia.disk))
        precondition(bytes.count == 1024 && bytes[0] == 123 && bytes[512] == 0)
        put(1028, 4096)
        try qcow.write(to: url)
        do {
            _ = try await reopened.create(local.copy(), from: url, copying: nil)
            fatalError("Read outside QCOW2")
        } catch is LibraryError {}
        put(12, 1)
        try qcow.write(to: url)
        do { _ = try LocalMedia.inspect(url); fatalError("Accepted backing file") } catch is LibraryError {}
        // Alpine's editions boot kernels of different names.
        for (name, kernel) in [("alpine-virt-3.25.1-x86_64.iso", "virt"), ("alpine-standard-3.25.1-x86_64.iso", "lts"),
                               ("archlinux-x86_64.iso", nil)] as [(String, String?)] {
            let iso = root.appending(path: name)
            var image = Data(count: 34816)
            image.replaceSubrange(32769..<32774, with: Data("CD001".utf8))
            try image.write(to: iso)
            let media = try LocalMedia.inspect(iso)
            precondition(media.alpineKernel == kernel && media.alpineConsole == (kernel != nil))
            try FileManager.default.removeItem(at: iso)
        }
        try reopened.load()
        precondition(reopened.items.count == 4)
        print("VM library tests passed")
    }
}
