import SwiftUI

extension NetworkSettings {
    var summary: String {
        switch mode {
        case .nat where forwards.isEmpty: "Internet"
        case .nat: "Internet · \(forwards.count) forwarded"
        case .isolated: "Isolated"
        case .none: "Off"
        }
    }
}

/// The network part of the VM editor.
struct NetworkSection: View {
    @Binding var settings: NetworkSettings

    var body: some View {
        Section {
            Picker("Network", selection: $settings.mode) {
                Text("Internet").tag(NetworkSettings.Mode.nat)
                Text("Isolated").tag(NetworkSettings.Mode.isolated)
                Text("Off").tag(NetworkSettings.Mode.none)
            }
            if settings.mode == .nat {
                // By position: a row must keep its identity, and the keyboard, while its values change.
                ForEach(settings.forwards.indices, id: \.self) { ForwardRow(forward: row($0)) }
                    .onDelete { settings.forwards.remove(atOffsets: $0) }
                if settings.forwards.count < NetworkSettings.maxForwards {
                    Button("Forward a Port", systemImage: "plus") { settings.forwards.append(next) }
                }
            }
        } header: { Text("Network") } footer: { Text(footer) }
    }

    private func row(_ index: Int) -> Binding<NetworkSettings.Forward> {
        Binding(get: { settings.forwards.indices.contains(index) ? settings.forwards[index] : .init() },
                set: { if settings.forwards.indices.contains(index) { settings.forwards[index] = $0 } })
    }

    private var next: NetworkSettings.Forward {
        let used = Set(settings.forwards.map(\.hostPort))
        return .init(hostPort: (8080...65535).first { !used.contains($0) } ?? 8080)
    }

    private var footer: String {
        switch settings.mode {
        case .nat where settings.forwards.contains(where: \.lan):
            "Any device on your local network can connect to ports marked Local Network."
        case .nat: "The VM uses this iPad’s internet connection. Forwarded ports open services in the VM to apps on this iPad."
        case .isolated: "The VM has a network card, but no internet access."
        case .none: "The VM has no network card."
        }
    }
}

private struct ForwardRow: View {
    @Binding var forward: NetworkSettings.Forward

    var body: some View {
        VStack(alignment: .leading) {
            HStack {
                Picker("Protocol", selection: $forward.transport) {
                    Text("TCP").tag(NetworkSettings.Forward.Transport.tcp)
                    Text("UDP").tag(NetworkSettings.Forward.Transport.udp)
                }
                .labelsHidden().fixedSize()
                port("iPad port", $forward.hostPort)
                Image(systemName: "arrow.right").accessibilityLabel("to")
                port("VM port", $forward.guestPort)
            }
            Toggle("Local Network", isOn: $forward.lan)
        }
    }

    /// Text, not a number format: that would pass the value on only when editing ends, which Save does not wait for.
    private func port(_ name: String, _ value: Binding<Int>) -> some View {
        LabeledContent(name) {
            TextField(name, text: Binding(get: { value.wrappedValue == 0 ? "" : String(value.wrappedValue) },
                                          set: { value.wrappedValue = Int($0.filter(\.isASCII).filter(\.isNumber).prefix(5)) ?? 0 }))
                .keyboardType(.numberPad)
        }
    }
}
