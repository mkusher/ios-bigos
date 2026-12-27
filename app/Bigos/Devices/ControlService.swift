import Foundation

/// QEMU's control connection (QMP): one JSON object per line. See "Services" in docs/spec/05-device-transport.md.
/// It only sends commands from `Command`, never text from elsewhere.
final class ControlService: DeviceService {
    enum Command: String {
        case capabilities = "qmp_capabilities"
        case status = "query-status"
    }

    struct Malformed: LocalizedError {
        var errorDescription: String? { "malformed QMP message" }
    }

    private static let maxLineBytes = 1 << 20

    let name = "control"
    let maxMessageBytes = 1 << 20
    /// Called on the service's queue with QEMU's run state, such as "running", after each connection.
    private let onStatus: (String) -> Void
    private var link: DeviceLink?
    private var line = Data()

    init(onStatus: @escaping (String) -> Void) {
        self.onStatus = onStatus
    }

    func connected(_ link: DeviceLink) {
        self.link = link
        line = Data()
    }

    func disconnected() {
        link = nil
    }

    func receive(_ data: Data, next: @escaping () -> Void) throws {
        var rest = data[...]
        while let end = rest.firstIndex(of: UInt8(ascii: "\n")) {
            line.append(rest[..<end])
            rest = rest[rest.index(after: end)...]
            guard line.count <= Self.maxLineBytes else { throw Malformed() }
            try handle(line)
            line = Data()
        }
        line.append(rest)
        guard line.count <= Self.maxLineBytes else { throw Malformed() }
        next()
    }

    private func handle(_ line: Data) throws {
        guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { throw Malformed() }
        if message["QMP"] != nil { return send(.capabilities) }
        guard let id = message["id"] as? String, let command = Command(rawValue: id) else { return } // Events: T11.
        guard message["error"] == nil else { return }
        switch command {
        case .capabilities: send(.status)
        case .status:
            if let status = (message["return"] as? [String: Any])?["status"] as? String { onStatus(status) }
        }
    }

    private func send(_ command: Command) {
        link?.send(Data("{\"execute\":\"\(command.rawValue)\",\"id\":\"\(command.rawValue)\"}\n".utf8))
    }
}
