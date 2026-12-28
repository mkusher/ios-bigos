import Foundation
import Network
import os
import Security

/// One device protocol, such as NBD or QMP. The bytes arrive as a stream: message boundaries mean nothing.
/// All calls come on the queue of the service's own port. There is at most one connection at a time, and
/// `disconnected` always comes before the next `connected`.
protocol DeviceService: AnyObject {
    /// Unique within a server. Also used in logs.
    var name: String { get }
    /// Larger messages close the connection.
    var maxMessageBytes: Int { get }
    func connected(_ link: DeviceLink)
    /// Call `next` on the same queue when more data may arrive. Throw to close the connection.
    func receive(_ data: Data, next: @escaping () -> Void) throws
    func disconnected()
    /// The app is back in the foreground. Sockets of the service's own may be gone.
    func resumed()
    /// The VM is gone. Finish running work, close files, then call `done`.
    func stop(done: @escaping () -> Void)
}

extension DeviceService {
    func resumed() {}
    func stop(done: @escaping () -> Void) { done() }
}

/// The page's end of one connection. Use it on the service's queue only.
final class DeviceLink {
    fileprivate let connection: NWConnection
    let queue: DispatchQueue
    /// Bytes handed to `send` that the socket has not taken yet.
    private(set) var pendingBytes = 0

    fileprivate init(_ connection: NWConnection, _ queue: DispatchQueue) {
        self.connection = connection
        self.queue = queue
    }

    /// Calls `sent` when the socket has taken the data or failed.
    func send(_ data: Data, sent: (() -> Void)? = nil) {
        pendingBytes += data.count
        let message = NWConnection.ContentContext(identifier: "data", metadata: [NWProtocolWebSocket.Metadata(opcode: .binary)])
        connection.send(content: data, contentContext: message, completion: .contentProcessed { [weak self] _ in
            self?.pendingBytes -= data.count
            sent?()
        })
    }

    func close() { connection.cancel() }
}

/// Serves the devices of one VM start to QEMU in the web process. See docs/spec/05-device-transport.md.
final class DeviceServer: Sendable {
    /// Goes to the page in its start configuration. Never log it (D-T4).
    let token: String
    private let ports: [DevicePort]

    /// `origin` is the page's exact origin, e.g. "http://127.0.0.1:50000".
    init(origin: String, services: [DeviceService]) {
        var bytes = [UInt8](repeating: 0, count: 32)
        precondition(SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess)
        let token = bytes.map { String(format: "%02x", $0) }.joined()
        self.token = token
        ports = services.map { DevicePort($0, origin: origin, token: token) }
    }

    /// Returns the port of each service, by name.
    func start() async throws -> [String: Int] {
        var result: [String: Int] = [:]
        for port in ports { result[port.name] = Int(try await port.start()) }
        return result
    }

    /// Call when the app returns to the foreground: listens again on the same ports where needed (D-T7).
    func recover() async throws {
        for port in ports { try await port.recover() }
    }

    /// Closes every connection and waits until the services have finished their work (D-T8).
    func stop() async {
        await withTaskGroup(of: Void.self) { group in
            for port in ports { group.addTask { await port.stop() } }
        }
    }

    #if TESTING
    /// Closes listeners and connections as suspension can, without telling the services that the VM ended.
    func dropForTesting() async {
        for port in ports { await port.dropForTesting() }
    }
    #endif
}

/// The listener and connection of one service. All state is confined to `queue`.
private final class DevicePort: @unchecked Sendable {
    private static let log = Logger(subsystem: "bigos", category: "devices")
    private static let handshakeTimeout: TimeInterval = 10
    private static let maxHandshakes = 8

    let name: String
    private let queue: DispatchQueue
    private let service: DeviceService
    private let origin: String
    private let secret: [UInt8]
    private var listener: NWListener?
    private var port: NWEndpoint.Port = .any
    private var handshakes: [ObjectIdentifier: NWConnection] = [:]
    private var link: DeviceLink?
    private var stopped = false

    init(_ service: DeviceService, origin: String, token: String) {
        self.service = service
        self.origin = origin
        name = service.name
        secret = Array("bigos.\(token)".utf8)
        queue = DispatchQueue(label: "bigos.device.\(service.name)")
    }

    // MARK: Listener

    func start() async throws -> UInt16 {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { self.bind(continuation) }
        }
    }

    func recover() async throws {
        queue.async { if !self.stopped { self.service.resumed() } }
        if await isReachable() { return }
        _ = try await start()
    }

    func stop() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            queue.async {
                self.stopped = true
                self.listener?.cancel()
                self.listener = nil
                self.handshakes.values.forEach { $0.cancel() }
                self.handshakes = [:]
                self.disconnect()
                self.service.stop { continuation.resume() }
            }
        }
    }

    #if TESTING
    func dropForTesting() async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            queue.async {
                self.listener?.cancel()
                self.link?.close() // `ended` follows from the connection's own state.
                self.queue.asyncAfter(deadline: .now() + 0.2) { continuation.resume() }
            }
        }
    }
    #endif

    private func bind(_ continuation: CheckedContinuation<UInt16, Error>) {
        guard !stopped else { return continuation.resume(throwing: LoopbackListener.NotReady()) }
        listener?.stateUpdateHandler = nil
        listener?.cancel()
        listener = nil

        let options = NWProtocolWebSocket.Options()
        options.autoReplyPing = true
        options.maximumMessageSize = service.maxMessageBytes
        options.setClientRequestHandler(queue) { [origin, secret] protocols, headers in
            Self.isAllowed(protocols, headers, origin: origin, secret: secret)
                ? .init(status: .accept, subprotocol: "binary") : .init(status: .reject, subprotocol: nil)
        }
        let parameters = NWParameters.tcp
        (parameters.defaultProtocolStack.transportProtocol as? NWProtocolTCP.Options)?.noDelay = true
        parameters.defaultProtocolStack.applicationProtocols.insert(options, at: 0)
        LoopbackListener.start(parameters, port: port, queue: queue, accept: { [weak self] in
            guard let self else { return $0.cancel() }
            self.accept($0)
        }) { result in
            switch result {
            case .success(let (listener, port)):
                guard !self.stopped else {
                    listener.cancel()
                    return continuation.resume(throwing: LoopbackListener.NotReady())
                }
                self.listener = listener
                self.port = port
                continuation.resume(returning: port.rawValue)
            case .failure(let error):
                continuation.resume(throwing: error)
            }
        }
    }

    /// iOS can take the listener away during suspension without saying so. Only a connection attempt tells.
    private func isReachable() async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async {
                let probe = NWConnection(host: "127.0.0.1", port: self.port, using: .tcp)
                var pending: CheckedContinuation<Bool, Never>? = continuation
                func finish(_ reachable: Bool) {
                    pending?.resume(returning: reachable)
                    pending = nil
                    probe.stateUpdateHandler = nil
                    probe.cancel()
                }
                probe.stateUpdateHandler = { state in
                    switch state {
                    case .ready: finish(true)
                    case .failed, .waiting, .cancelled: finish(false)
                    default: break
                    }
                }
                probe.start(queue: self.queue)
                self.queue.asyncAfter(deadline: .now() + 2) { finish(false) }
            }
        }
    }

    // MARK: Handshake

    /// Other apps can reach the port, and a WebSocket does not follow the same-origin rule (D-T3).
    private static func isAllowed(_ protocols: [String], _ headers: [(name: String, value: String)],
                                  origin: String, secret: [UInt8]) -> Bool {
        let origins = headers.filter { $0.name.lowercased() == "origin" }
        guard origins.count == 1, origins[0].value == origin else { return false }
        // The framework leaves the space after each comma in place.
        let offered = protocols.map { $0.trimmingCharacters(in: .whitespaces) }
        guard offered.count == 2, offered[0] == "binary" else { return false }
        let given = Array(offered[1].utf8)
        guard given.count == secret.count else { return false }
        return zip(given, secret).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }

    private func accept(_ connection: NWConnection) {
        guard !stopped, handshakes.count < Self.maxHandshakes else { return connection.cancel() }
        let id = ObjectIdentifier(connection)
        handshakes[id] = connection
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection else { return }
            switch state {
            case .ready:
                guard self.handshakes.removeValue(forKey: id) != nil else { return }
                // A connection becomes ready, and delivers data, even when the request handler rejected it.
                // Only accepted ones have a subprotocol.
                let metadata = connection.metadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
                guard metadata?.selectedSubprotocol == "binary" else {
                    Self.log.error("\(self.name, privacy: .public): rejected a client")
                    return connection.cancel()
                }
                self.connect(connection)
            case .failed, .cancelled:
                self.handshakes[id] = nil
                self.ended(connection)
                connection.stateUpdateHandler = nil
                connection.cancel()
            default:
                break
            }
        }
        connection.start(queue: queue)
        queue.asyncAfter(deadline: .now() + Self.handshakeTimeout) { [weak self, weak connection] in
            guard let connection, self?.handshakes[id] === connection else { return }
            connection.cancel()
        }
    }

    // MARK: Connection

    /// Only our page has the token, so a second connection means that QEMU gave up on the first one (D-T2).
    private func connect(_ connection: NWConnection) {
        disconnect()
        let link = DeviceLink(connection, queue)
        self.link = link
        Self.log.info("\(self.name, privacy: .public): connected")
        service.connected(link)
        receive(link)
    }

    private func disconnect() {
        guard let link else { return }
        self.link = nil
        link.close()
        Self.log.info("\(self.name, privacy: .public): disconnected")
        service.disconnected()
    }

    private func ended(_ connection: NWConnection) {
        if link?.connection === connection { disconnect() }
    }

    private func receive(_ link: DeviceLink) {
        link.connection.receiveMessage { [weak self, weak link] data, context, _, error in
            guard let self, let link, self.link === link else { return }
            let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
            guard error == nil, let metadata else { return self.disconnect() }
            switch metadata.opcode {
            case .binary:
                do {
                    try self.service.receive(data ?? Data()) { [weak self, weak link] in
                        guard let self, let link, self.link === link else { return }
                        self.receive(link)
                    }
                } catch {
                    Self.log.error("\(self.name, privacy: .public): \(error.localizedDescription, privacy: .public)")
                    self.disconnect()
                }
            case .ping, .pong:
                self.receive(link)
            default:
                self.disconnect()
            }
        }
    }
}
