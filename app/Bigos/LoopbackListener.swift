import Foundation
import Network

enum LoopbackListener {
    struct NotReady: LocalizedError {
        var errorDescription: String? { "The local server did not start." }
    }

    /// Binds to 127.0.0.1 and calls `completion` once on `queue`, with the listener ready or with the reason it is not.
    /// Pass a port to bind that one again, or `.any` to let the system choose.
    static func start(_ parameters: NWParameters, port: NWEndpoint.Port, queue: DispatchQueue,
                      accept: @escaping (NWConnection) -> Void,
                      completion: @escaping (Result<(NWListener, NWEndpoint.Port), Error>) -> Void) {
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
        parameters.allowLocalEndpointReuse = true
        let listener: NWListener
        do { listener = try NWListener(using: parameters) } catch { return completion(.failure(error)) }

        var pending: ((Result<(NWListener, NWEndpoint.Port), Error>) -> Void)? = completion
        func finish(_ result: Result<(NWListener, NWEndpoint.Port), Error>) {
            let completion = pending
            pending = nil
            completion?(result)
        }
        listener.newConnectionHandler = accept
        listener.stateUpdateHandler = { [weak listener] state in
            switch state {
            case .ready:
                guard let listener, let port = listener.port else { return finish(.failure(NotReady())) }
                finish(.success((listener, port)))
            case .failed(let error), .waiting(let error):
                listener?.cancel()
                finish(.failure(error))
            case .cancelled:
                finish(.failure(NotReady()))
            default:
                break
            }
        }
        listener.start(queue: queue)
    }
}
