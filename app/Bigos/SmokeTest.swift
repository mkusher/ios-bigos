#if DEBUG
import UIKit
import WebKit

/// Drives a VM without anyone touching the device, and prints one JSON object per line. Used by tests/app.mjs:
///   --smoke [--jit-off] [--quick] [--memory=512]
@MainActor
enum SmokeTest {
    private static let prompt = "bigos# "
    private struct Failure: LocalizedError { let errorDescription: String? }

    static func runIfRequested(_ vm: VMController) async {
        let arguments = CommandLine.arguments
        guard arguments.contains("--smoke") else { return }
        let jit = !arguments.contains("--jit-off")
        do {
            if let id = option("iso") {
                try await installer(vm, id: id)
                vm.stop()
                report("done", [:])
                exit(0)
            }
            let clock = ContinuousClock()
            let began = clock.now
            let memory = arguments.first { $0.hasPrefix("--memory=") }.flatMap { Int($0.dropFirst(9)) } ?? 128
            let forward = NetworkSettings.Forward(hostPort: 18480, guestPort: 80)
            vm.start(VMConfig(memoryMiB: memory, jit: jit), network: NetworkSettings(forwards: [forward]))
            _ = try await wait(vm, for: prompt, from: 0, seconds: 180)
            report("boot", ["jit": jit, "memoryMiB": memory, "seconds": seconds(clock.now - began), "system": UIDevice.current.systemVersion])
            report("memory", ["output": try await run(vm, "grep MemTotal /proc/meminfo")])

            report("uname", ["output": try await run(vm, "uname -srm")])
            try await network(vm, port: forward.hostPort)
            report("selfcheck", ["output": try await run(vm, "selfcheck", seconds: 900)])
            if !arguments.contains("--quick") {
                for (name, mib) in [("sha256", 16), ("gzip", 2), ("fork", 1)] {
                    var times: [Double] = []
                    for _ in 0..<(jit ? 4 : 1) { times.append(try await bench(vm, name, mib)) }
                    report("bench", ["name": name, "seconds": times])
                }
            }
            if let stats = vm.stats, let data = try? JSONEncoder().encode(stats),
               let object = try? JSONSerialization.jsonObject(with: data) {
                report("stats", ["stats": object])
            }
            vm.stop()
            report("done", [:])
            exit(0)
        } catch {
            report("failed", ["reason": error.localizedDescription, "state": "\(vm.state)"])
            exit(1)
        }
    }

    /// Needs the internet.
    private static func network(_ vm: VMController, port: Int) async throws {
        var results: [String: Any] = ["problems": vm.problems]
        for (name, command) in [
            ("address", "for i in $(seq 100); do grep -q nameserver /etc/resolv.conf 2>/dev/null && break; sleep 0.2; done; ifconfig eth0 | grep 'inet addr'"),
            ("ping", "ping -c 3 10.0.2.2 | grep loss"),
            ("dns", "nslookup example.com | grep Name"),
            ("http", "wget -q -O - http://example.com 2>/dev/null | grep -c 'Example Domain'"),
            ("https", "wget -q -O - https://example.com 2>/dev/null | grep -c 'Example Domain'"),
            // 10 MB, the size a stack overflow in QEMU once stopped at (engine/patches/0005).
            ("download", "wget -q -O - http://speed.cloudflare.com/__down?bytes=10000000 2>/dev/null | wc -c"),
            ("serve", "mkdir -p /tmp/www; echo hello > /tmp/www/index.html; httpd -h /tmp/www; echo ok"),
        ] {
            let start = ContinuousClock.now
            results[name] = try await run(vm, command, seconds: 300)
            results[name + "Seconds"] = seconds(.now - start)
        }
        let (data, _) = try await URLSession.shared.data(from: URL(string: "http://127.0.0.1:\(port)/")!)
        results["forward"] = String(decoding: data, as: UTF8.self)
        report("network", results)
    }

    private static func option(_ name: String) -> String? {
        let prefix = "--\(name)="
        return CommandLine.arguments.first { $0.hasPrefix(prefix) }.map { String($0.dropFirst(prefix.count)) }
    }

    /// --smoke --iso=<VM UUID> [--expect=boot: --send=...] [--seconds=120]
    /// Never expose the user's writable disk to diagnostic boots.
    private static func installer(_ vm: VMController, id: String) async throws {
        let library = VMLibrary()
        try library.load()
        guard let item = library.items.first(where: { $0.machine?.id.uuidString == id }),
              let machine = item.machine, let media = machine.media, media.kind == .iso else {
            throw Failure(errorDescription: "Installer VM not found")
        }
        let files = FileManager.default
        let folder = files.temporaryDirectory.appending(path: UUID().uuidString)
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? files.removeItem(at: folder) }
        try files.linkItem(at: item.folder.appending(path: LocalMedia.installer),
                           to: folder.appending(path: LocalMedia.installer))
        let disk = folder.appending(path: LocalMedia.disk)
        try Data().write(to: disk)
        let file = try FileHandle(forWritingTo: disk)
        try file.truncate(atOffset: UInt64(media.diskGiB) << 30)
        try file.close()
        var script: [VMConfig.BootStep] = []
        if let expect = option("expect"), let send = option("send") {
            script = [.init(expect: expect, send: send.replacingOccurrences(of: "\\t", with: "\t")
                .replacingOccurrences(of: "\\r", with: "\r"))]
        }
        let memory = option("memory").flatMap(Int.init) ?? machine.memoryMiB
        let config = VMConfig(memoryMiB: memory, jit: machine.jit && !CommandLine.arguments.contains("--jit-off"),
                              boot: .order([.cdrom, .disk], script: script))
        report("installer", ["name": media.name, "memory": memory, "jit": config.jit, "script": script.first?.send ?? ""])
        vm.start(config, mediaFolder: folder)
        let start = ContinuousClock.now
        let limit = option("seconds").flatMap(Double.init) ?? 420
        var from = 0, last = -10
        while vm.state.isActive, seconds(.now - start) < limit {
            try await Task.sleep(for: .milliseconds(500))
            guard vm.state == .running else { continue }
            let elapsed = Int(seconds(.now - start))
            let output = try await evaluate(vm, "return window.bigos.readOutput(from)", ["from": from]) as? String ?? ""
            if !output.isEmpty || elapsed - last >= 10 {
                report("serial", ["seconds": elapsed, "text": output, "stats": String(describing: vm.stats)])
                from += output.utf16.count
                last = elapsed
            }
            if output.contains("Kernel panic") || output.contains("BUG: unable") {
                throw Failure(errorDescription: "Guest kernel failure")
            }
            if output.contains("login: ") || output.contains("root@archiso") { return }
        }
        throw Failure(errorDescription: "No serial login after \(Int(seconds(.now - start))) s")
    }

    private static func bench(_ vm: VMController, _ name: String, _ mib: Int) async throws -> Double {
        let from = try await length(vm)
        vm.send("bench \(name) \(mib)\r")
        let start = try await wait(vm, for: "BENCH-START \(name)", from: from, seconds: 900)
        let end = try await wait(vm, for: "BENCH-END \(name)", from: start.end, seconds: 900)
        _ = try await wait(vm, for: prompt, from: end.end, seconds: 60)
        return (end.time - start.time) / 1000
    }

    private static func run(_ vm: VMController, _ command: String, seconds: Double = 60) async throws -> String {
        let from = try await length(vm)
        vm.send(command + "\r")
        let end = try await wait(vm, for: "\n" + prompt, from: from, seconds: seconds).end
        let text = try await evaluate(vm, "return window.bigos.readOutput(a, b)", ["a": from, "b": end]) as? String ?? ""
        return text.replacingOccurrences(of: "\r", with: "").components(separatedBy: "\n")
            .dropFirst().dropLast().joined(separator: "\n")
    }

    private static func length(_ vm: VMController) async throws -> Int {
        try await evaluate(vm, "return window.bigos.outputEnd", [:]) as? Int ?? 0
    }

    /// Waits for text in the serial output. `time` is the page's clock in ms, polled every 20 ms.
    private static func wait(_ vm: VMController, for text: String, from: Int, seconds: Double) async throws -> (end: Int, time: Double) {
        let deadline = ContinuousClock.now + .seconds(seconds)
        while ContinuousClock.now < deadline {
            guard vm.state.isActive else { throw Failure(errorDescription: "VM ended while waiting for \(text)") }
            if vm.state == .running, let found = try await evaluate(vm, """
                const stop = performance.now() + 1000;
                for (;;) {
                  const end = window.bigos.findOutput(text, from);
                  if (end >= 0) return [end, performance.now()];
                  if (performance.now() > stop) return null;
                  await new Promise((r) => setTimeout(r, 20));
                }
                """, ["text": text, "from": from]) as? [Double] {
                return (Int(found[0]), found[1])
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        let tail = try? await evaluate(vm, "return window.bigos.output.slice(-600)", [:]) as? String
        throw Failure(errorDescription: "Timed out waiting for \(text). Serial output ends with: \(tail ?? "")")
    }

    private static func evaluate(_ vm: VMController, _ body: String, _ arguments: [String: Any]) async throws -> Any? {
        guard let webView = vm.webView else { throw Failure(errorDescription: "The VM is gone") }
        return try await webView.callAsyncJavaScript(body, arguments: arguments, contentWorld: .page)
    }

    private static func seconds(_ duration: Duration) -> Double {
        Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
    }

    private static func report(_ kind: String, _ values: [String: Any]) {
        let object = values.merging(["kind": kind]) { $1 }
        if let data = try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys) {
            print("SMOKE " + String(decoding: data, as: UTF8.self))
            fflush(stdout)
        }
    }
}
#endif
