import Foundation

/// A VM's network, stored in its configuration. See docs/spec/07-network.md.
struct NetworkSettings: Codable, Equatable {
    enum Mode: String, Codable, CaseIterable {
        case nat, isolated, none
    }

    /// Passes connections to a port on the iPad on to the guest.
    struct Forward: Codable, Hashable {
        enum Transport: String, Codable, CaseIterable { case tcp, udp }
        var transport = Transport.tcp
        var hostPort = 8080
        var guestPort = 80
        /// Reachable from other devices on the local network, not only from this one.
        var lan = false
    }

    static let maxForwards = 16

    var mode = Mode.nat
    var forwards: [Forward] = []

    /// What is wrong with the settings, for the user.
    var problem: String? {
        guard forwards.count <= Self.maxForwards else { return "Use at most \(Self.maxForwards) forwarded ports." }
        guard forwards.allSatisfy({ (1024...65535).contains($0.hostPort) }) else { return "Choose iPad ports from 1024 to 65535." }
        guard forwards.allSatisfy({ (1...65535).contains($0.guestPort) }) else { return "Choose VM ports from 1 to 65535." }
        guard Set(forwards.map { "\($0.transport) \($0.hostPort)" }).count == forwards.count else {
            return "Each iPad port can be forwarded only once."
        }
        return nil
    }

    /// Fixed for each VM, so that guests recognise their card. Copies have another ID and so another address.
    static func mac(for id: UUID) -> String {
        let b = id.uuid
        return String(format: "52:54:00:%02x:%02x:%02x", b.0, b.1, b.2)
    }
}
