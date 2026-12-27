import Foundation

/// Messages from the page. Mirrors docs/spec/03-bridge.md.
enum PageMessage {
    static let protocolVersion = 2

    case hello(version: Int, caps: Caps)
    case progress(loaded: Int, total: Int)
    case booting
    case running
    case stopped(code: Int)
    case stats(Stats)
    case slowDisk(id: String, ms: Int, answered: Bool)
    case error(code: String, detail: String)

    /// Returns nil for malformed or unknown messages, which are ignored (B1).
    init?(_ body: Any) {
        guard let message = body as? [String: Any], let type = message["type"] as? String else { return nil }
        func decode<T: Decodable>(_ key: String) -> T? {
            guard let value = message[key] as? [String: Any],
                  let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
            return try? JSONDecoder().decode(T.self, from: data)
        }
        switch type {
        case "hello":
            guard let version = message["protocol"] as? Int, let caps: Caps = decode("caps") else { return nil }
            self = .hello(version: version, caps: caps)
        case "progress":
            guard let loaded = message["loadedBytes"] as? Int, let total = message["totalBytes"] as? Int else { return nil }
            self = .progress(loaded: loaded, total: total)
        case "state":
            switch message["state"] as? String {
            case "booting": self = .booting
            case "running": self = .running
            case "stopped": self = .stopped(code: message["code"] as? Int ?? 0)
            default: return nil
            }
        case "stats":
            guard let stats: Stats = decode("stats") else { return nil }
            self = .stats(stats)
        case "slowDisk":
            guard let id = message["id"] as? String, let ms = message["ms"] as? Int,
                  let answered = message["answered"] as? Bool else { return nil }
            self = .slowDisk(id: id, ms: ms, answered: answered)
        case "error":
            guard let code = message["code"] as? String, let detail = message["detail"] as? String else { return nil }
            self = .error(code: code, detail: detail)
        default:
            return nil
        }
    }
}

struct Caps: Decodable {
    var webAssembly: Bool
    var crossOriginIsolated: Bool
    var sharedArrayBuffer: Bool
}

struct Stats: Codable {
    var uptimeMs: Double
    var tbExecTci: Double
    var tbExecWasm: Double
    var modulesCompiled: Double
    var moduleBytes: Double
    var compileMs: Double
    var compileFailures: Double
    var instancesEvicted: Double
    var instancesCollected: Double
    var liveInstances: Double
}

struct VMConfig {
    struct Disk {
        enum Kind: String { case disk, cdrom }
        var id: String
        var port: Int
        var readOnly: Bool
        var kind: Kind
    }

    struct BootStep: Equatable {
        var expect: String
        var send: String
    }

    enum Boot {
        case bundled(shares: [String])
        case order([Disk.Kind], script: [BootStep])
    }

    var memoryMiB = 128
    var tbCacheMiB = 64
    var jit = true
    var boot = Boot.bundled(shares: [])
    /// The devices' ports exist only once their servers run, so VMController fills these in.
    var token: String?
    var disks: [Disk] = []
    var network: (port: Int, mac: String)?
    var controlPort: Int?

    /// Argument for `window.bigos.start`. The page validates it and builds the QEMU command line (B2).
    var javaScriptValue: [String: Any] {
        var value: [String: Any] = ["memoryMiB": memoryMiB, "tbCacheMiB": tbCacheMiB, "jit": ["enabled": jit]]
        switch boot {
        case .bundled(let shares):
            value["boot"] = ["kernel": "bundled", "shares": shares]
        case .order(let kinds, let script):
            value["boot"] = ["order": kinds.map(\.rawValue), "script": script.map { ["expect": $0.expect, "send": $0.send] }]
        }
        if let token { value["token"] = token }
        if !disks.isEmpty {
            value["disks"] = disks.map { ["id": $0.id, "port": $0.port, "readOnly": $0.readOnly, "kind": $0.kind.rawValue] }
        }
        if let network { value["network"] = ["port": network.port, "mac": network.mac] }
        if let controlPort { value["control"] = ["port": controlPort] }
        return value
    }
}
