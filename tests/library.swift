// swiftc app/Bigos/VMLibrary.swift tests/library.swift -o <temporary executable>
import Foundation

@main
struct LibraryTests {
    @MainActor static func main() throws {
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
        for invalid in [Machine(name: "  "), Machine(name: "work"), Machine(memoryMiB: 193), Machine(memoryMiB: 63)] {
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
        print("VM library tests passed")
    }
}
