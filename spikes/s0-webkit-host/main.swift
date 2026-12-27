// S0 spike: can a WKWebView host a threaded, runtime-compiling wasm workload?
// Loads the same probe page twice: from a custom URL scheme and from a loopback HTTP server,
// both sending COOP/COEP. Shared with the M0 iOS target.
//
//   ./run.sh
#if os(iOS)
import SwiftUI
#else
import AppKit
#endif
import Network
import WebKit

let isolationHeaders = [
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "no-store",
]

func log(_ s: String) {
    print(s)
    fflush(stdout)
}

/// Only these files are ever served, so there is no path handling to get wrong.
func asset(_ path: String) -> (Data, String)? {
    let known = ["/probe.html": "text/html", "/bench-worker.js": "text/javascript",
                 "/gc-worker.js": "text/javascript", "/share-worker.js": "text/javascript"]
    guard let mime = known[path] else { return nil }
    #if os(iOS)
    let root = Bundle.main.resourceURL!.appendingPathComponent("web")
    #else
    let root = URL(fileURLWithPath: CommandLine.arguments[1])
    #endif
    guard let data = try? Data(contentsOf: root.appendingPathComponent(String(path.dropFirst()))) else { return nil }
    return (data, mime)
}

final class SchemeHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        guard let (data, mime) = asset(url.path) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        var headers = isolationHeaders
        headers["Content-Type"] = mime
        headers["Content-Length"] = String(data.count)
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class LoopbackServer {
    private let listener: NWListener

    init(onReady: @escaping (UInt16) -> Void) throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: params)
        listener.newConnectionHandler = { conn in
            conn.start(queue: .main)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
                let line = data.flatMap { String(data: $0, encoding: .utf8) }?.components(separatedBy: "\r\n").first ?? ""
                let parts = line.split(separator: " ")
                let found = parts.count >= 2 && parts[0] == "GET" ? asset(String(parts[1])) : nil
                var head = "HTTP/1.1 \(found == nil ? "404 Not Found" : "200 OK")\r\nConnection: close\r\n"
                head += "Content-Length: \(found?.0.count ?? 0)\r\n"
                if let mime = found?.1 { head += "Content-Type: \(mime)\r\n" }
                for (k, v) in isolationHeaders { head += "\(k): \(v)\r\n" }
                conn.send(content: Data((head + "\r\n").utf8) + (found?.0 ?? Data()),
                          completion: .contentProcessed { _ in conn.cancel() })
            }
        }
        listener.stateUpdateHandler = { [listener] state in
            switch state {
            case .ready: onReady(listener.port!.rawValue)
            case .failed(let error): log("listener failed: \(error)"); exit(1)
            default: break
            }
        }
        listener.start(queue: .main)
    }
}

final class Probe: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private(set) var webView: WKWebView!
    private var server: LoopbackServer?
    private var pending: [URL] = []

    override init() {
        super.init()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(SchemeHandler(), forURLScheme: "bigos")
        config.userContentController.add(self, name: "probe")
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 480), configuration: config)
        webView.navigationDelegate = self
    }

    func start() throws {
        server = try LoopbackServer { [unowned self] port in
            pending = [URL(string: "bigos://app/probe.html")!, URL(string: "http://127.0.0.1:\(port)/probe.html")!]
            #if os(iOS)
            for mode in ["resume", "write"] where CommandLine.arguments.contains("--\(mode)") {
                pending = [URL(string: pending[1].absoluteString + "#" + mode)!]
                break
            }
            #endif
            next()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 240) { log("TIMEOUT"); exit(2) }
    }

    private func next() {
        guard !pending.isEmpty else { log("COMPLETE"); exit(0) }
        let url = pending.removeFirst()
        log("--- \(url.scheme!)")
        webView.load(URLRequest(url: url))
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        let body = message.body as? String ?? ""
        log(body)
        if body.contains("\"kind\":\"done\"") { next() }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { log("WEBCONTENT TERMINATED"); next() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError error: Error) {
        log("navigation failed: \(error.localizedDescription)")
        next()
    }
}

#if os(iOS)
struct ProbeView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView {
        let probe = Probe()
        do { try probe.start() }
        catch { log("Probe startup failed: \(error)"); exit(1) }
        return probe.webView
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}

struct ProbeApp: App {
    var body: some Scene {
        WindowGroup {
            ZStack {
                ProbeView()
                Color(uiColor: .systemBackground)
                VStack(spacing: 16) {
                    Image("BigosLogo")
                        .resizable()
                        .frame(width: 108, height: 108)
                        .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                        .accessibilityHidden(true)
                    Text("Bigos Shell").font(.largeTitle.bold())
                    ProgressView("Running WebKit probe…")
                    Text("See console for results.").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}
ProbeApp.main()
#else
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let probe = Probe()
let window = NSWindow(contentRect: probe.webView.frame, styleMask: [.titled], backing: .buffered, defer: false)
window.contentView = probe.webView
window.orderFrontRegardless()
try probe.start()
app.run()
#endif
