// Runs the app's device servers on the Mac for tests/native.mjs and tests/devices.spec.mjs.
//   devices ORIGIN [NETWORK_SETTINGS_JSON]    prints one JSON object per line; reads commands from standard input
import Foundation

func report(_ values: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: values, options: .sortedKeys)
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

/// Sends everything back. "hold" delays the next message by a second, "block" blocks its queue, "violate" breaks the protocol.
final class Echo: DeviceService {
    struct Violation: Error {}
    let name: String
    let maxMessageBytes = 64 * 1024
    private var link: DeviceLink?
    init(_ name: String) { self.name = name }

    func connected(_ link: DeviceLink) {
        precondition(self.link == nil, "two connections at once")
        self.link = link
        report(["event": "connected", "service": name])
    }
    func disconnected() {
        precondition(link != nil)
        link = nil
        report(["event": "disconnected", "service": name])
    }
    func receive(_ data: Data, next: @escaping () -> Void) throws {
        let link = link!
        link.send(data)
        switch String(decoding: data, as: UTF8.self) {
        case "hold": link.queue.asyncAfter(deadline: .now() + 1, execute: next)
        case "block": Thread.sleep(forTimeInterval: 1); next()
        case "violate": throw Violation()
        default: next()
        }
    }
    func stop(done: @escaping () -> Void) {
        precondition(link == nil, "stopped while connected")
        report(["event": "stopped", "service": name])
        done()
    }
}

let origin = CommandLine.arguments[1]
let control = ControlService { report(["event": "status", "status": $0]) }
var services: [DeviceService] = [Echo("one"), Echo("two"), control]
var net: NetworkService?
if CommandLine.arguments.count > 2 {
    net = try NetworkService(JSONDecoder().decode(NetworkSettings.self, from: Data(CommandLine.arguments[2].utf8)))
    services.append(net!)
}
let server = DeviceServer(origin: origin, services: services)
let ports = try await server.start()
report(["event": "ready", "token": server.token, "ports": ports, "problems": net?.problems ?? []])

while let command = readLine() {
    switch command {
    case "recover":
        do { try await server.recover(); report(["event": "recovered"]) } catch { report(["event": "lost"]) }
    case "counters":
        let c = net!.counters
        report(["event": "counters", "framesIn": c.framesIn, "bytesIn": c.bytesIn, "framesOut": c.framesOut, "bytesOut": c.bytesOut,
                "dropped": c.dropped, "connections": c.connections])
    case "suspend": // What iPadOS may do to a suspended app: listeners and connections disappear.
        await server.dropForTesting()
        report(["event": "suspended"])
    default:
        report(["event": "unknown command"])
    }
}
await server.stop()
report(["event": "done"])
