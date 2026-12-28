import Observation
import UIKit
import WebKit
import os

/// Owns the VM's web view and lifecycle. See "VMController" in docs/spec/02-host-app.md (H7-H13).
@MainActor @Observable
final class VMController: NSObject {
    enum State: Equatable {
        case idle
        case loading(progress: Double)
        case booting
        case running
        case stopped(code: Int)
        case failed(String)

        var isActive: Bool {
            switch self {
            case .loading, .booting, .running: true
            case .idle, .stopped, .failed: false
            }
        }
    }

    private(set) var state: State = .idle {
        didSet { UIApplication.shared.isIdleTimerDisabled = state.isActive }
    }
    private(set) var stats: Stats?
    private(set) var network: NetworkService.Counters?
    /// Things that do not work but did not stop the VM.
    private(set) var problems: [String] = []
    private(set) var webView: WKWebView?

    @ObservationIgnored private let server = LoopbackServer(root: Bundle.main.resourceURL!.appendingPathComponent("web"))
    @ObservationIgnored private var config = VMConfig()
    @ObservationIgnored private var origin: (host: String, port: Int)?
    @ObservationIgnored private var requestedStart = false
    @ObservationIgnored private var deadline: Task<Void, Never>?
    @ObservationIgnored private var launch: Task<Void, Never>?
    @ObservationIgnored private var devices: DeviceServer?
    @ObservationIgnored private var networkSettings: NetworkSettings?
    @ObservationIgnored private var networkService: NetworkService?
    /// The last session's devices finishing their work. The next session waits for it, as it may open the same files.
    @ObservationIgnored private var closing: Task<Void, Never>?

    private static let log = Logger(subsystem: "bigos", category: "vm")

    private(set) var sessionID: String?

    func start(_ config: VMConfig, network: NetworkSettings? = nil, mac: String = NetworkSettings.mac(for: UUID()),
               sessionID: String? = nil, mediaFolder: URL? = nil) {
        guard !state.isActive else { return }
        discardWebView()
        self.sessionID = sessionID
        self.config = config
        networkSettings = network
        stats = nil
        self.network = nil
        problems = []
        requestedStart = false
        state = .loading(progress: 0)
        failUnlessAdvanced(after: 60, "The VM files did not load in time.")
        launch = Task { [closing] in
            await closing?.value
            guard !Task.isCancelled else { return }
            do {
                let port = try await server.start()
                guard !Task.isCancelled else { return }
                try await startDevices(origin: "http://127.0.0.1:\(port)", folder: mediaFolder, mac: mac)
                guard !Task.isCancelled else { return }
                openPage(port: port)
            } catch {
                guard !Task.isCancelled else { return }
                fail("Could not start the VM: \(error.localizedDescription)")
            }
        }
    }

    /// QEMU cannot quit cleanly under Emscripten yet, so stopping means dropping its web content process (H12).
    func stop() {
        discardWebView()
        sessionID = nil
        stats = nil
        network = nil
        problems = []
        state = .idle
    }

    func send(_ text: String) {
        webView?.callAsyncJavaScript("window.bigos.sendText(text)", arguments: ["text": text], in: nil, in: .page)
    }

    func didBecomeActive() {
        guard let current = webView, state.isActive else { return }
        Task {
            do {
                try await server.recover()
                try await devices?.recover()
            } catch {
                guard webView === current else { return }
                fail("The connection to the VM was lost while the app was in the background.")
            }
        }
    }

    // MARK: Devices

    private func startDevices(origin: String, folder: URL?, mac: String) async throws {
        let control = ControlService { status in Self.log.info("QEMU is \(status, privacy: .public)") }
        var disks: [LocalMediaDisk] = []
        if let folder, case .order(let order, _) = config.boot {
            disks.append(try LocalMediaDisk(folder: folder, iso: false))
            if order.contains(.cdrom) { disks.append(try LocalMediaDisk(folder: folder, iso: true)) }
        }
        var services: [DeviceService] = [control] + disks
        if let networkSettings, networkSettings.mode != .none {
            let service = try NetworkService(networkSettings)
            services.append(service)
            networkService = service
            problems = service.problems
        }
        let devices = DeviceServer(origin: origin, services: services)
        self.devices = devices // Before waiting, so that a Stop in the meantime closes it.
        let ports = try await devices.start()
        guard self.devices === devices else { return }
        config.token = devices.token
        config.controlPort = ports[control.name]
        config.network = networkService.map { (ports[$0.name]!, mac) }
        config.disks = disks.map {
            VMConfig.Disk(id: $0.name, port: ports[$0.name]!, readOnly: $0.readOnly, kind: $0.readOnly ? .cdrom : .disk)
        }
    }

    private func closeDevices() {
        guard let devices else { return }
        self.devices = nil
        networkService = nil
        closing = Task { [closing] in
            await closing?.value
            await devices.stop()
        }
    }

    // MARK: Web view

    private func openPage(port: UInt16) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(self, name: "vm")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        #if DEBUG
        view.isInspectable = true
        #endif
        origin = ("127.0.0.1", Int(port))
        webView = view
        view.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/index.html")!))
    }

    private func discardWebView() {
        launch?.cancel()
        deadline?.cancel()
        if let webView {
            webView.navigationDelegate = nil
            webView.configuration.userContentController.removeAllScriptMessageHandlers()
            webView.stopLoading()
        }
        webView = nil
        origin = nil
        closeDevices() // After the web view, so that nothing new arrives (D-T8).
    }

    private func fail(_ reason: String) {
        discardWebView()
        state = .failed(reason)
    }

    /// Fails the VM if it is still in the current phase after `seconds`.
    private func failUnlessAdvanced(after seconds: Double, _ reason: String) {
        deadline?.cancel()
        deadline = Task {
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { fail(reason) }
        }
    }

    // MARK: Page messages

    private func handle(_ message: PageMessage) {
        guard state.isActive else { return }
        switch message {
        case .hello(let version, let caps):
            guard !requestedStart else { return }
            guard version == PageMessage.protocolVersion else { return fail("The app and its VM page do not match.") }
            guard caps.webAssembly else { return fail("WebAssembly is unavailable. Lockdown Mode turns it off.") }
            guard caps.crossOriginIsolated, caps.sharedArrayBuffer else { return fail("Shared memory is unavailable.") }
            requestStart()
        case .progress(let loaded, let total):
            if case .loading = state, total > 0 { state = .loading(progress: Double(loaded) / Double(total)) }
        case .booting:
            state = .booting
            failUnlessAdvanced(after: 120, "The VM did not produce any output.")
        case .running:
            deadline?.cancel()
            state = .running
        case .stopped(let code):
            deadline?.cancel()
            closeDevices()
            state = .stopped(code: code)
        case .stats(let new):
            stats = new
            network = networkService?.counters
        case .slowDisk(let id, let ms, let answered):
            Self.log.error("Disk \(id, privacy: .public): \(answered ? "answered after" : "no answer for", privacy: .public) \(ms) ms")
        case .error(let code, let detail):
            fail(code == "out_of_memory" ? "Not enough memory for this VM." : "\(detail) (\(code))")
        }
    }

    private func requestStart() {
        guard let webView else { return }
        requestedStart = true
        Task {
            do {
                _ = try await webView.callAsyncJavaScript(
                    "await window.bigos.start(config)", arguments: ["config": config.javaScriptValue], contentWorld: .page)
            } catch {
                // The page normally reports the cause itself, which has already ended this session.
                guard self.webView === webView, state.isActive else { return }
                fail("The VM could not start: \(error.localizedDescription)")
            }
        }
    }
}

extension VMController: WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let source = message.frameInfo.securityOrigin
        guard message.webView === webView, message.frameInfo.isMainFrame, let origin,
              source.host == origin.host, source.port == origin.port,
              let parsed = PageMessage(message.body) else { return }
        handle(parsed)
    }
}

extension VMController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let origin, let url = action.request.url else { return .cancel }
        return url.scheme == "http" && url.host() == origin.host && url.port == origin.port ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === self.webView { fail("The VM page did not load: \(error.localizedDescription)") }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView else { return }
        // Handling this also stops WebKit from reloading the page by itself, which could loop.
        fail("The VM process stopped unexpectedly. This may be caused by memory pressure.")
    }
}
