import Foundation
import Network

/// Serves the bundled web directory on 127.0.0.1 with the headers that make the page cross-origin isolated.
/// See "LoopbackServer" in docs/spec/02-host-app.md (H1-H6). All state is confined to `queue`.
final class LoopbackServer: @unchecked Sendable {
    enum ServerError: LocalizedError {
        case notReady
        var errorDescription: String? { "The local web server did not start." }
    }

    private struct Asset { let url: URL; let mime: String }

    private static let maxRequestBytes = 16 * 1024
    private static let requestTimeout: TimeInterval = 10
    private static let chunkBytes = 256 * 1024

    private let queue = DispatchQueue(label: "bigos.loopback")
    private let assets: [String: Asset]
    private var listener: NWListener?
    private var port: NWEndpoint.Port = .any

    init(root: URL) {
        assets = Self.index(root)
    }

    /// Binds and returns the port. Later calls bind the same port, because it is part of the page's origin.
    func start() async throws -> UInt16 {
        try await withCheckedThrowingContinuation { continuation in
            queue.async { self.bind(continuation) }
        }
    }

    /// iOS can invalidate the listener while the app is suspended. Checks it with a real request, and rebinds if needed.
    func recover() async throws {
        let port = queue.sync { self.port.rawValue }
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/index.html")!)
        request.httpMethod = "HEAD"
        request.timeoutInterval = 2
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let (_, response) = try? await URLSession.shared.data(for: request),
           (response as? HTTPURLResponse)?.statusCode == 200 { return }
        _ = try await start()
    }

    // MARK: Listener

    private func bind(_ continuation: CheckedContinuation<UInt16, Error>) {
        listener?.stateUpdateHandler = nil
        listener?.cancel()
        listener = nil

        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
        parameters.allowLocalEndpointReuse = true
        let new: NWListener
        do { new = try NWListener(using: parameters) } catch { return continuation.resume(throwing: error) }

        var pending: CheckedContinuation<UInt16, Error>? = continuation
        func finish(_ result: Result<UInt16, Error>) {
            pending?.resume(with: result)
            pending = nil
        }
        new.newConnectionHandler = { [weak self] in self?.accept($0) }
        new.stateUpdateHandler = { [weak self, weak new] state in
            switch state {
            case .ready:
                guard let self, let port = new?.port else { return finish(.failure(ServerError.notReady)) }
                self.port = port
                finish(.success(port.rawValue))
            case .failed(let error), .waiting(let error):
                new?.cancel()
                finish(.failure(error))
            case .cancelled:
                finish(.failure(ServerError.notReady))
            default:
                break
            }
        }
        listener = new
        new.start(queue: queue)
    }

    // MARK: Requests

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        let timeout = DispatchWorkItem { connection.cancel() }
        queue.asyncAfter(deadline: .now() + Self.requestTimeout, execute: timeout)
        readHead(connection, Data(), timeout)
    }

    private func readHead(_ connection: NWConnection, _ received: Data, _ timeout: DispatchWorkItem) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.maxRequestBytes) { [weak self] data, _, done, error in
            guard let self, let data, error == nil else { return connection.cancel() }
            let head = received + data
            if let end = head.range(of: Data("\r\n\r\n".utf8)) {
                timeout.cancel()
                self.respond(connection, String(decoding: head[..<end.lowerBound], as: UTF8.self))
            } else if done || head.count >= Self.maxRequestBytes {
                timeout.cancel()
                self.send(connection, status: "400 Bad Request")
            } else {
                self.readHead(connection, head, timeout)
            }
        }
    }

    private func respond(_ connection: NWConnection, _ head: String) {
        let lines = head.components(separatedBy: "\r\n")
        let request = lines[0].split(separator: " ")
        let host = lines.dropFirst().first { $0.lowercased().hasPrefix("host:") }?
            .dropFirst(5).trimmingCharacters(in: .whitespaces)
        guard request.count == 3, host == "127.0.0.1:\(port.rawValue)" else {
            return send(connection, status: "400 Bad Request")
        }
        guard request[0] == "GET" || request[0] == "HEAD" else {
            return send(connection, status: "405 Method Not Allowed")
        }
        // The path is only ever a dictionary key, never part of a file path.
        let path = request[1].split(separator: "?", maxSplits: 1)[0]
        guard let asset = assets[path == "/" ? "/index.html" : String(path)],
              let body = try? Data(contentsOf: asset.url, options: .mappedIfSafe) else {
            return send(connection, status: "404 Not Found")
        }
        send(connection, status: "200 OK", mime: asset.mime, body: body, bodyIncluded: request[0] == "GET")
    }

    private func send(_ connection: NWConnection, status: String, mime: String = "text/plain",
                      body: Data = Data(), bodyIncluded: Bool = true) {
        let head = """
        HTTP/1.1 \(status)\r
        Content-Type: \(mime)\r
        Content-Length: \(body.count)\r
        Cross-Origin-Opener-Policy: same-origin\r
        Cross-Origin-Embedder-Policy: require-corp\r
        Cross-Origin-Resource-Policy: same-origin\r
        X-Content-Type-Options: nosniff\r
        Cache-Control: no-store\r
        Connection: close\r
        \r

        """
        connection.send(content: Data(head.utf8), completion: .contentProcessed { [weak self] error in
            guard error == nil else { return connection.cancel() }
            self?.sendBody(connection, bodyIncluded ? body : Data(), from: 0)
        })
    }

    /// Sends one chunk at a time, so a 16 MiB file does not sit in the socket buffers.
    private func sendBody(_ connection: NWConnection, _ body: Data, from offset: Int) {
        guard offset < body.count else {
            return connection.send(content: nil, contentContext: .finalMessage, isComplete: true,
                                   completion: .contentProcessed { _ in connection.cancel() })
        }
        let end = min(offset + Self.chunkBytes, body.count)
        connection.send(content: body[offset..<end], completion: .contentProcessed { [weak self] error in
            guard error == nil else { return connection.cancel() }
            self?.sendBody(connection, body, from: end)
        })
    }

    // MARK: Files

    private static func index(_ root: URL) -> [String: Asset] {
        let mimes = ["html": "text/html", "js": "text/javascript", "css": "text/css", "json": "application/json",
                     "wasm": "application/wasm", "png": "image/png"]
        let base = root.resolvingSymlinksInPath().path
        var assets: [String: Asset] = [:]
        let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey])
        while let file = files?.nextObject() as? URL {
            guard (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else { continue }
            let path = file.resolvingSymlinksInPath().path
            guard path.hasPrefix(base + "/") else { continue }
            assets[String(path.dropFirst(base.count))] = Asset(
                url: file, mime: mimes[file.pathExtension] ?? "application/octet-stream")
        }
        return assets
    }
}
