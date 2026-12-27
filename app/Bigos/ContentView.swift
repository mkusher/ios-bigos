import SwiftUI
import WebKit

struct ContentView: View {
    let vm: VMController
    @AppStorage("jit") private var jit = true
    @State private var showStats = false

    var body: some View {
        VStack(spacing: 0) {
            if let webView = vm.webView {
                toolbar
                ZStack {
                    VMWebView(webView: webView).id(ObjectIdentifier(webView))
                    if vm.state != .running { status }
                }
                if showStats, let stats = vm.stats { StatsPanel(stats: stats) }
                if vm.state == .running { KeyRow(send: vm.send) }
            } else {
                launcher
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.black)
    }

    private var toolbar: some View {
        HStack {
            Button("Stop", systemImage: "stop.fill") { vm.stop() }
            Spacer()
            Toggle("Stats", systemImage: "chart.bar", isOn: $showStats).toggleStyle(.button)
        }
        .padding(.horizontal)
        .padding(.vertical, 6)
    }

    @ViewBuilder private var status: some View {
        VStack {
            Spacer()
            switch vm.state {
            case .loading(let progress): ProgressView("Loading…", value: progress).frame(maxWidth: 240)
            case .booting: ProgressView("Starting Linux…")
            case .stopped: Text("The VM has shut down.")
            default: EmptyView()
            }
        }
        .padding(.bottom, 48)
        .allowsHitTesting(false)
    }

    private var launcher: some View {
        VStack(spacing: 20) {
            Image("BigosLogo")
                .resizable()
                .frame(width: 108, height: 108)
                .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                .accessibilityHidden(true)
            Text("Bigos Shell").font(.largeTitle.bold())
            if case .failed(let reason) = vm.state {
                Text(reason).foregroundStyle(.red).multilineTextAlignment(.center)
            }
            if case .loading = vm.state {
                ProgressView()
            } else {
                Button { vm.start(VMConfig(jit: jit)) } label: {
                    Label("Start", systemImage: "power").frame(minWidth: 140)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                Toggle("Compile guest code (JIT)", isOn: $jit).fixedSize()
            }
        }
        .padding()
    }
}

/// Shows the controller's web view. The controller owns it, so SwiftUI updates never restart the VM.
private struct VMWebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

/// Keys that the on-screen keyboard lacks.
private struct KeyRow: View {
    let send: (String) -> Void

    var body: some View {
        HStack {
            key("esc", "\u{1b}")
            key("tab", "\t")
            Menu("ctrl") {
                ForEach(["C", "D", "L", "Z"], id: \.self) { letter in
                    Button("Ctrl-\(letter)") { send(String(UnicodeScalar(letter.unicodeScalars.first!.value & 0x1f)!)) }
                }
            }
            Spacer()
            key("←", "\u{1b}[D", "Left")
            key("↓", "\u{1b}[B", "Down")
            key("↑", "\u{1b}[A", "Up")
            key("→", "\u{1b}[C", "Right")
        }
        .buttonStyle(.bordered)
        .menuStyle(.button)
        .controlSize(.small)
        .padding(.horizontal)
        .padding(.vertical, 6)
    }

    private func key(_ title: String, _ text: String, _ label: String? = nil) -> some View {
        Button(title) { send(text) }.accessibilityLabel(label ?? title)
    }
}

private struct StatsPanel: View {
    let stats: Stats

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), alignment: .leading)], alignment: .leading, spacing: 4) {
            item("Uptime", "\(Int(stats.uptimeMs / 1000)) s")
            item("Modules compiled", stats.modulesCompiled.formatted())
            item("Live", stats.liveInstances.formatted())
            item("Evicted", stats.instancesEvicted.formatted())
            item("Compile time", "\(Int(stats.compileMs)) ms")
            item("Failures", stats.compileFailures.formatted())
        }
        .font(.caption.monospacedDigit())
        .padding(.horizontal)
        .padding(.vertical, 6)
    }

    private func item(_ name: String, _ value: String) -> some View {
        HStack(spacing: 4) {
            Text(name).foregroundStyle(.secondary)
            Text(value)
        }
        .accessibilityElement(children: .combine)
    }
}
