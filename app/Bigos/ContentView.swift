import SwiftUI
import WebKit
import UniformTypeIdentifiers

struct ContentView: View {
    let vm: VMController
    let library: VMLibrary
    @State private var selection: String?
    @State private var editor: Machine?
    @State private var duplicateSource: URL?
    @State private var pending: Action?
    @State private var error: String?
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var showStats = false
    @Environment(\.horizontalSizeClass) private var sizeClass

    private enum Action: Identifiable {
        case delete(LibraryItem), stop, replace(LibraryItem)
        var id: String { title }
        var title: String {
            switch self {
            case .delete(let item): "Delete “\(item.name)”?"
            case .stop: "Force stop this VM?"
            case .replace(let item): "Stop the current VM and start “\(item.name)”?"
            }
        }
    }

    private var selected: LibraryItem? { library.items.first { $0.id == selection } }
    private var session: LibraryItem? { library.items.first { $0.id == vm.sessionID } }

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            List(selection: $selection) {
                Section("Virtual Machines") {
                    ForEach(library.items) { item in
                        NavigationLink(value: item.id) {
                            Label {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(item.name).lineLimit(1)
                                    Text(statusText(item)).font(.caption).foregroundStyle(.secondary)
                                }
                            } icon: {
                                Image(systemName: item.problem == nil ? "terminal" : "exclamationmark.triangle")
                                    .foregroundStyle(item.problem != nil ? .orange : active(item) ? .green : .secondary)
                            }
                        }
                        .contextMenu { actions(item) }
                    }
                }
            }
            .navigationTitle("Bigos Shell")
            .toolbar {
                Button("New VM", systemImage: "plus") { editor = library.newMachine() }
                    .keyboardShortcut("n")
            }
        } detail: {
            Group {
                if let item = selected {
                    if active(item) {
                        terminal
                    } else if let machine = item.machine {
                        overview(item, machine)
                    } else {
                        ContentUnavailableView("Cannot open VM", systemImage: "exclamationmark.triangle",
                                               description: Text(item.problem ?? "Unreadable configuration"))
                    }
                } else {
                    ContentUnavailableView {
                        Label("Virtual Machines", systemImage: "terminal")
                    } description: {
                        Text("Create a VM with bundled Linux, an installer ISO or a disk image from Files.")
                    } actions: {
                        Button("New VM") { editor = library.newMachine() }.buttonStyle(.borderedProminent)
                    }
                }
            }
            .navigationTitle(selected?.name ?? "Library")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let item = selected {
                    if active(item) {
                        Button("Statistics", systemImage: "chart.bar") { showStats.toggle() }
                        Button("Stop", systemImage: "stop.fill", role: .destructive) { pending = .stop }
                    }
                    Menu("VM Actions", systemImage: "ellipsis.circle") { actions(item) }
                }
            }
        }
        .task {
            do {
                try library.load()
                if sizeClass == .regular { selection = vm.sessionID ?? library.items.first?.id }
            } catch { self.error = error.localizedDescription }
        }
        .sheet(item: $editor, onDismiss: { duplicateSource = nil }) { draft in
            MachineEditor(draft: draft, existing: library.items.contains { $0.machine?.id == draft.id },
                          running: vm.state.isActive && session?.machine?.id == draft.id,
                          copying: duplicateSource != nil) { machine, url in
                if library.items.contains(where: { $0.machine?.id == machine.id }) {
                    selection = try library.save(machine)
                } else {
                    selection = try await library.create(machine, from: url, copying: duplicateSource)
                }
            }
        }
        .alert(item: $pending) { action in
            let message: String
            let button: String
            switch action {
            case .delete:
                message = "This permanently deletes the configuration and all disks stored in this VM."
                button = "Delete"
            case .stop, .replace:
                message = session?.machine?.media == nil
                    ? "All changes inside \(session?.name ?? "the guest") will be lost. VM settings are saved."
                    : "Force stopping can corrupt the virtual disk. Shut down inside the guest first."
                if case .stop = action { button = "Force Stop" } else { button = "Stop & Start" }
            }
            return Alert(title: Text(action.title), message: Text(message),
                         primaryButton: .destructive(Text(button)) { perform(action) }, secondaryButton: .cancel())
        }
        .alert("Library Error", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("OK") { error = nil }
        } message: { Text(error ?? "") }
    }

    private func active(_ item: LibraryItem) -> Bool { item.id == vm.sessionID && vm.state.isActive }

    private func statusText(_ item: LibraryItem) -> String {
        guard let machine = item.machine else { return "Damaged" }
        if item.id == vm.sessionID {
            switch vm.state {
            case .loading: return "Loading…"
            case .booting: return "Booting…"
            case .running: return "Running"
            case .failed: return "Failed"
            default: break
            }
        }
        return "Stopped · \(machine.memoryMiB) MiB"
    }

    @ViewBuilder private func actions(_ item: LibraryItem) -> some View {
        if let machine = item.machine {
            Button(active(item) ? "Rename" : "Edit", systemImage: "pencil") { editor = machine }
            if !active(item) {
                Button("Duplicate", systemImage: "plus.square.on.square") {
                    duplicateSource = item.folder
                    editor = library.newMachine(copying: machine)
                }
            }
        } else {
            ShareLink(item: item.folder)
        }
        if !active(item) {
            Button("Delete", systemImage: "trash", role: .destructive) { pending = .delete(item) }
        }
    }

    private func perform(_ action: Action) {
        switch action {
        case .stop: vm.stop()
        case .replace(let item): start(item)
        case .delete(let item):
            guard !active(item) else { return }
            do {
                try library.delete(item)
                if item.id == vm.sessionID { vm.stop() }
                if selection == item.id { selection = library.items.first?.id }
            } catch { self.error = error.localizedDescription }
        }
    }

    private func start(_ item: LibraryItem) {
        guard let machine = item.machine else { return }
        do {
            let available = try item.folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            if let bytes = available.volumeAvailableCapacityForImportantUsage, bytes < 500_000_000 {
                throw LibraryError("Free at least 500 MB before starting a VM.")
            }
            if vm.state.isActive { vm.stop() }
            showStats = false
            selection = item.id
            columns = .detailOnly
            var config = VMConfig(memoryMiB: machine.memoryMiB, jit: machine.jit)
            if let media = machine.media {
                let alpine = VMConfig.BootStep(expect: "boot:", send: "\(media.alpineKernel ?? "virt") console=ttyS0,115200\r")
                config.boot = .order(media.bootISO ? [.cdrom, .disk] : [.disk],
                                     script: media.bootISO && media.alpineConsole ? [alpine] : [])
            }
            vm.start(config, network: machine.network ?? NetworkSettings(), mac: NetworkSettings.mac(for: machine.id), sessionID: item.id, mediaFolder: machine.media == nil ? nil : item.folder)
        } catch { self.error = error.localizedDescription }
    }

    private func overview(_ item: LibraryItem, _ machine: Machine) -> some View {
        ScrollView {
            VStack(spacing: 22) {
                Image("BigosLogo").resizable().frame(width: 84, height: 84)
                    .clipShape(RoundedRectangle(cornerRadius: 20)).accessibilityHidden(true)
                Text(machine.name).font(.largeTitle.bold()).multilineTextAlignment(.center)
                if item.id == vm.sessionID, case .failed(let reason) = vm.state {
                    Text(reason).foregroundStyle(.red)
                    if let stats = vm.stats { StatsPanel(stats: stats) }
                }
                Button {
                    if vm.state.isActive { pending = .replace(item) } else { start(item) }
                } label: {
                    Label("Start", systemImage: "play.fill").frame(minWidth: 140)
                }
                .buttonStyle(.borderedProminent).controlSize(.large)
                GroupBox {
                    VStack(spacing: 14) {
                        LabeledContent("Boot", value: machine.media.map { $0.bootISO ? "Installer ISO" : "Virtual disk" } ?? "Bundled Linux")
                        if let media = machine.media { LabeledContent("Source", value: media.name) }
                        LabeledContent("Memory", value: "\(machine.memoryMiB) MiB")
                        LabeledContent("JIT compiler", value: machine.jit ? "On" : "Off")
                        LabeledContent("Network", value: (machine.network ?? NetworkSettings()).summary)
                    }.padding(.top, 8)
                } label: {
                    HStack {
                        Text("Configuration")
                        Spacer()
                        Button("Edit") { editor = machine }
                    }
                }
                Text(machine.media.map { $0.bootISO
                    ? "Install to /dev/vda, then shut down and turn off Boot from ISO in Edit."
                    : "Changes are saved to this VM’s private disk. Shut down inside the guest before stopping." }
                    ?? "Settings are saved. Files inside Linux are discarded when the VM stops.")
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            .frame(maxWidth: 420).padding(28).frame(maxWidth: .infinity)
        }
    }

    private var terminal: some View {
        VStack(spacing: 0) {
            ZStack {
                if let webView = vm.webView {
                    VMWebView(webView: webView).id(ObjectIdentifier(webView))
                }
                if vm.state != .running { status }
            }
            ForEach(vm.problems, id: \.self) { problem in
                Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.yellow).padding(8)
            }
            if showStats, let stats = vm.stats { StatsPanel(stats: stats, network: vm.network) }
            if vm.state == .running { KeyRow(send: vm.send) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.black)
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

}

private struct MachineEditor: View {
    @State var draft: Machine
    let existing: Bool
    let running: Bool
    let copying: Bool
    let save: (Machine, URL?) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?
    @State private var choosing = false
    @State private var source: URL?
    @State private var busy = false
    @State private var importing: Task<Void, Never>?

    private func choose(_ url: URL) {
        busy = true
        failure = nil
        Task {
            defer { busy = false }
            do {
                let media = try await Task.detached { try LocalMedia.inspect(url) }.value
                if draft.name.hasPrefix("Bigos Linux") || draft.name == source?.deletingPathExtension().lastPathComponent {
                    draft.name = url.deletingPathExtension().lastPathComponent
                }
                draft.media = media
                draft.boot = ["disk": LocalMedia.disk]
                draft.memoryMiB = 192
                source = url
            } catch { failure = error.localizedDescription }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                TextField("VM name", text: $draft.name)
                if !running {
                    Section {
                        if let media = draft.media {
                            LabeledContent(media.kind.rawValue, value: media.name)
                            if media.kind == .iso {
                                if !existing && !copying {
                                    Stepper("Install disk: \(media.diskGiB) GiB", value: Binding(
                                        get: { draft.media?.diskGiB ?? 4 }, set: { draft.media?.diskGiB = $0 }), in: 1...256)
                                } else {
                                    Toggle("Boot from ISO", isOn: Binding(get: { draft.media?.bootISO == true },
                                                                         set: { draft.media?.bootISO = $0 }))
                                }
                                if media.bootISO {
                                    Toggle("Alpine serial console", isOn: Binding(get: { draft.media?.alpineConsole == true },
                                                                                      set: { draft.media?.alpineConsole = $0 }))
                                }
                            }
                        } else { Label("Bundled Linux", systemImage: "terminal") }
                        if !existing && !copying {
                            Button(draft.media == nil ? "Choose ISO or Disk Image…" : "Change Image…") { choosing = true }
                            if draft.media != nil {
                                Button("Use Bundled Linux") {
                                    source = nil; draft.media = nil; draft.boot = ["kernel": "bundled"]
                                }
                            }
                        }
                    } header: { Text("Boot source") } footer: {
                        Text("Use an x86_64 BIOS image with a serial console (ttyS0). ISO installers get a blank disk. QCOW2 and raw disks boot directly.")
                    }
                    Section("Hardware") {
                        Picker("Memory", selection: $draft.memoryMiB) {
                            ForEach(Set(Machine.memoryPresets + [draft.memoryMiB]).sorted(), id: \.self) { size in
                                Text("\(String(size)) MiB").tag(size)
                            }
                        }
                        if draft.memoryMiB >= 512 {
                            Text("Experimental. iPadOS may stop the VM under memory pressure. Save your work often.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        Toggle("Compile guest code (JIT)", isOn: $draft.jit)
                    }
                    NetworkSection(settings: Binding(get: { draft.network ?? NetworkSettings() }, set: { draft.network = $0 }))
                    Section {
                        Toggle("Include in device backups", isOn: $draft.backup)
                    } footer: {
                        Text(draft.media == nil ? "Linux starts with a fresh filesystem each time."
                             : "This VM keeps its own disk. The original file stays unchanged.")
                    }
                }
                if let failure { Text(failure).foregroundStyle(.red) }
            }
            .navigationTitle(running ? "Rename VM" : existing ? "Edit VM" : "New VM")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing ? "Save" : "Create") {
                        busy = true
                        importing = Task {
                            defer { busy = false; importing = nil }
                            do { try await save(draft, source); dismiss() }
                            catch is CancellationError { failure = nil }
                            catch { failure = error.localizedDescription }
                        }
                    }.disabled(draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .disabled(busy)
        .interactiveDismissDisabled(busy)
        .overlay {
            if busy {
                VStack {
                    ProgressView("Preparing VM…")
                    if let importing { Button("Cancel Import") { importing.cancel() } }
                }.padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
            }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.data]) { result in
            do { choose(try result.get()) } catch { failure = error.localizedDescription }
        }
    }
}

/// Shows the controller's web view. The controller owns it, so SwiftUI updates never restart the VM.
struct VMWebView: UIViewRepresentable {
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
    var network: NetworkService.Counters?

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), alignment: .leading)], alignment: .leading, spacing: 4) {
            item("Uptime", "\(Int(stats.uptimeMs / 1000)) s")
            item("Modules compiled", stats.modulesCompiled.formatted())
            item("Live", stats.liveInstances.formatted())
            item("Evicted", stats.instancesEvicted.formatted())
            item("Compile time", "\(Int(stats.compileMs)) ms")
            item("Failures", stats.compileFailures.formatted())
            if let network {
                item("Received", network.bytesOut.formatted(.byteCount(style: .memory)))
                item("Sent", network.bytesIn.formatted(.byteCount(style: .memory)))
                item("Connections", network.connections.formatted())
                item("Dropped frames", network.dropped.formatted())
            }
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
