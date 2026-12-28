import CSlirp
import Foundation
import os

/// The guest's network: takes Ethernet frames from QEMU, each after a 32-bit length, and turns them into ordinary
/// connections with libslirp. See docs/spec/07-network.md.
///
/// libslirp runs on a thread of its own, which waits for its sockets (N9). `shared` is all that it has in common with
/// the service's queue. Members marked "thread" are used only by that thread once it has started.
final class NetworkService: DeviceService, @unchecked Sendable {
    struct Counters: Equatable {
        var framesIn = 0, bytesIn = 0      // From the guest
        var framesOut = 0, bytesOut = 0    // To the guest
        var dropped = 0
        var connections = 0
    }

    struct BadFrame: LocalizedError {
        let length: Int
        var errorDescription: String? { "invalid frame length \(length)" }
    }

    private struct Shared {
        var frames: [Data] = []
        /// Asks QEMU's connection for more, once `frames` have been taken.
        var next: (() -> Void)?
        var renewForwards = false
        var stopped: (() -> Void)?
        var connected = false
        /// The queue to send on, and a number for each connection. Late reports from an earlier one do not count.
        var queue: DispatchQueue?
        var session = 0
        /// Bytes on their way to the page.
        var unsent = 0
        var counters = Counters()
    }

    private static let frameLengths = 14...65_550
    private static let maxUnsent = 1 << 20
    private static let maxBatch = 64 * 1024
    private static let maxConnections = 512
    private static let network = Data([10, 0, 2])

    let name = "net"
    let maxMessageBytes = 128 * 1024
    /// Forwards that do not work, for the user. They do not stop the VM (N4).
    private(set) var problems: [String] = []

    private let shared = OSAllocatedUnfairLock(uncheckedState: Shared())
    private let forwards: [NetworkSettings.Forward]
    private let wakeReader: Int32
    private let wakeWriter: Int32

    // Queue
    private var link: DeviceLink?
    private var input = Data()

    // Thread
    private let slirp: OpaquePointer
    private let context: Context
    private var descriptors: [pollfd] = []

    var counters: Counters { shared.withLockUnchecked { $0.counters } }

    init(_ settings: NetworkSettings) throws {
        precondition(settings.mode != .none)
        signal(SIGPIPE, SIG_IGN) // libslirp writes to sockets that may have been closed.
        Self.raiseDescriptorLimit()

        var pipe: [Int32] = [-1, -1]
        guard Darwin.pipe(&pipe) == 0 else { throw POSIXError(.init(rawValue: errno) ?? .EMFILE) }
        for end in pipe { _ = fcntl(end, F_SETFL, O_NONBLOCK) }
        (wakeReader, wakeWriter) = (pipe[0], pipe[1])

        context = Context()
        var config = SlirpConfig()
        config.version = 6
        config.restricted = settings.mode == .isolated ? 1 : 0
        config.in_enabled = true
        config.vnetwork = Self.address(0)
        config.vnetmask = in_addr(s_addr: UInt32(0xffff_ff00).bigEndian)
        config.vhost = Self.address(2)
        config.vnameserver = Self.address(3)
        config.vdhcp_start = Self.address(15)
        config.disable_host_loopback = true // N3. `filter` has a second check.
        slirp = slirp_new(&config, context.callbacks, Unmanaged.passUnretained(context).toOpaque())

        forwards = settings.mode == .nat ? settings.forwards : []
        context.service = self
        for forward in forwards where !Self.add(forward, to: slirp) {
            problems.append("Port \(forward.hostPort) could not be forwarded: \(String(cString: strerror(errno))).")
        }

        let thread = Thread { self.run() } // Keeps the service alive until `stop`.
        thread.name = "bigos.net"
        thread.stackSize = 1 << 20
        thread.start()
    }

    // MARK: DeviceService, on the queue

    func connected(_ link: DeviceLink) {
        self.link = link
        input = Data()
        shared.withLockUnchecked {
            $0.connected = true
            $0.queue = link.queue
            $0.session += 1
            $0.unsent = 0
        }
    }

    func disconnected() {
        link = nil
        shared.withLockUnchecked {
            $0.connected = false
            $0.frames = []
            $0.next = nil
        }
    }

    func receive(_ data: Data, next: @escaping () -> Void) throws {
        input.append(data)
        var frames: [Data] = []
        var rest = input[...]
        while rest.count >= 4 {
            let length = rest.prefix(4).reduce(0) { $0 << 8 | Int($1) }
            guard Self.frameLengths.contains(length) else { throw BadFrame(length: length) }
            guard rest.count >= 4 + length else { break }
            frames.append(Data(rest.dropFirst(4).prefix(length)))
            rest = rest.dropFirst(4 + length)
        }
        input = Data(rest)
        guard !frames.isEmpty else { return next() }
        let queue = link!.queue
        shared.withLockUnchecked {
            $0.frames = frames
            $0.next = { queue.async(execute: next) }
        }
        wake()
    }

    /// iPadOS may have closed the listening sockets during suspension (N10).
    func resumed() {
        shared.withLockUnchecked { $0.renewForwards = true }
        wake()
    }

    func stop(done: @escaping () -> Void) {
        shared.withLockUnchecked { $0.stopped = done }
        wake()
    }

    private func wake() {
        var byte: UInt8 = 0
        _ = write(wakeWriter, &byte, 1) // A full pipe wakes the thread just as well.
    }

    // MARK: Thread

    private func run() {
        while true {
            let (frames, next, renew, stopped) = shared.withLockUnchecked { s in
                defer { s.frames = []; s.next = nil; s.renewForwards = false }
                return (s.frames, s.next, s.renewForwards, s.stopped)
            }
            if let stopped {
                slirp_cleanup(slirp)
                close(wakeReader)
                close(wakeWriter)
                return stopped()
            }
            if renew {
                for forward in forwards {
                    slirp_remove_hostfwd(slirp, forward.transport == .udp ? 1 : 0, Self.bindAddress(forward), Int32(forward.hostPort))
                    _ = Self.add(forward, to: slirp)
                }
            }
            for frame in frames { handle(frame) }
            next?()
            flush()
            waitForSockets()
            flush()
        }
    }

    private func handle(_ frame: Data) {
        let allowed = filter(frame)
        shared.withLockUnchecked {
            $0.counters.framesIn += 1
            $0.counters.bytesIn += frame.count
            if !allowed { $0.counters.dropped += 1 }
        }
        if allowed {
            frame.withUnsafeBytes { slirp_input(slirp, $0.bindMemory(to: UInt8.self).baseAddress, Int32($0.count)) }
        }
        if context.output.count >= Self.maxBatch { flush() }
    }

    private func waitForSockets() {
        descriptors = [pollfd(fd: wakeReader, events: Int16(POLLIN), revents: 0)]
        var timeout = UInt32.max
        let opaque = Unmanaged.passUnretained(self).toOpaque()
        slirp_pollfds_fill_socket(slirp, &timeout, { fd, events, opaque in
            let me = Unmanaged<NetworkService>.fromOpaque(opaque!).takeUnretainedValue()
            me.descriptors.append(pollfd(fd: fd, events: NetworkService.translate(events, NetworkService.toSystem), revents: 0))
            return Int32(me.descriptors.count - 1)
        }, opaque)
        let result = poll(&descriptors, nfds_t(descriptors.count), timeout > UInt32(Int32.max) ? -1 : Int32(timeout))
        if descriptors[0].revents != 0 {
            var bytes = [UInt8](repeating: 0, count: 64)
            while read(wakeReader, &bytes, bytes.count) == bytes.count {}
        }
        slirp_pollfds_poll(slirp, result < 0 ? 1 : 0, { index, opaque in
            let me = Unmanaged<NetworkService>.fromOpaque(opaque!).takeUnretainedValue()
            return Int32(NetworkService.translate(Int32(me.descriptors[Int(index)].revents), NetworkService.fromSystem))
        }, opaque)
    }

    private static let toSystem = [(SLIRP_POLL_IN, POLLIN), (SLIRP_POLL_OUT, POLLOUT), (SLIRP_POLL_PRI, POLLPRI),
                                   (SLIRP_POLL_ERR, POLLERR), (SLIRP_POLL_HUP, POLLHUP)].map { (Int32($0.0), Int32($0.1)) }
    private static let fromSystem = toSystem.map { ($0.1, $0.0) }

    private static func translate(_ flags: Int32, _ table: [(Int32, Int32)]) -> Int16 {
        Int16(table.reduce(Int32(0)) { flags & $1.0 != 0 ? $0 | $1.1 : $0 })
    }

    /// Sends what libslirp has produced. Each message holds only whole frames, so that the page can drop messages (N7).
    private func flush() {
        guard !context.output.isEmpty else { return }
        let data = context.output
        context.output = Data()
        let (queue, session) = shared.withLockUnchecked { s in
            s.unsent += data.count
            return (s.queue, s.session)
        }
        let current = { self.shared.withLockUnchecked { $0.connected && $0.session == session } }
        queue?.async {
            guard current() else { return }
            self.link?.send(data) {
                self.shared.withLockUnchecked { if $0.session == session { $0.unsent -= data.count } }
            }
        }
    }

    fileprivate func send(_ frame: UnsafeRawBufferPointer) {
        let room = shared.withLockUnchecked { s in
            guard s.connected, s.unsent + context.output.count + frame.count + 4 <= Self.maxUnsent else {
                s.counters.dropped += 1
                return false
            }
            s.counters.framesOut += 1
            s.counters.bytesOut += frame.count
            return true
        }
        guard room else { return } // As on a real network; TCP sends it again.
        withUnsafeBytes(of: UInt32(frame.count).bigEndian) { context.output.append(contentsOf: $0) }
        context.output.append(contentsOf: frame)
    }

    fileprivate func count(connections change: Int) {
        shared.withLockUnchecked { $0.counters.connections += change }
    }

    // MARK: Filter

    /// Refuses IPv4 packets that could reach this device's own services (N3), and new connections above the limit (N8).
    /// libslirp has the first check, too. It is repeated because everything the app serves locally depends on it.
    private func filter(_ frame: Data) -> Bool {
        let f = [UInt8](frame.prefix(14 + 60 + 14))
        guard f[12] == 8, f[13] == 0 else { return f[12] == 8 && f[13] == 6 } // Only IPv4 and ARP.
        guard f.count >= 34 else { return false }
        if f[30] == 0 || f[30] == 127 { return false }

        guard counters.connections >= Self.maxConnections else { return true }
        let header = Int(f[14] & 15) * 4, destination = f[30..<33]
        switch f[23] {
        case 6: // TCP: refuse SYN without ACK, unless this is a later fragment.
            guard f.count > 14 + header + 13 else { return false }
            return f[14 + header + 13] & 0x12 != 0x02
        case 17: // UDP: keep DNS and DHCP working a little longer.
            return Data(destination) == Self.network && counters.connections < Self.maxConnections + 64
        default:
            return Data(destination) == Self.network
        }
    }

    // MARK: Helpers

    private static func address(_ last: UInt32) -> in_addr {
        in_addr(s_addr: (UInt32(0x0a00_0200) + last).bigEndian) // 10.0.2.x
    }

    private static func bindAddress(_ forward: NetworkSettings.Forward) -> in_addr {
        in_addr(s_addr: forward.lan ? INADDR_ANY : UInt32(0x7f00_0001).bigEndian)
    }

    private static func add(_ forward: NetworkSettings.Forward, to slirp: OpaquePointer) -> Bool {
        slirp_add_hostfwd(slirp, forward.transport == .udp ? 1 : 0, bindAddress(forward), Int32(forward.hostPort),
                          address(15), Int32(forward.guestPort)) == 0
    }

    /// The usual 256 open files would not cover the connections allowed above.
    private static func raiseDescriptorLimit() {
        var limit = rlimit()
        guard getrlimit(RLIMIT_NOFILE, &limit) == 0, limit.rlim_cur < 2048 else { return }
        limit.rlim_cur = min(limit.rlim_max, 2048)
        setrlimit(RLIMIT_NOFILE, &limit)
    }

    /// What libslirp's callbacks get to see.
    private final class Context {
        weak var service: NetworkService?
        var output = Data()
        let callbacks: UnsafeMutablePointer<SlirpCb>

        init() {
            callbacks = .allocate(capacity: 1)
            var cb = SlirpCb()
            cb.send_packet = { bytes, length, opaque in
                Context.of(opaque).service?.send(UnsafeRawBufferPointer(start: bytes, count: length))
                return length
            }
            cb.guest_error = { _, _ in }
            cb.clock_get_ns = { _ in Int64(clock_gettime_nsec_np(CLOCK_MONOTONIC)) }
            // Only IPv6 uses timers, and it is off.
            cb.timer_new_opaque = { _, _, _ in nil }
            cb.timer_free = { _, _ in }
            cb.timer_mod = { _, _, _ in }
            cb.register_poll_socket = { _, opaque in Context.of(opaque).service?.count(connections: 1) }
            cb.unregister_poll_socket = { _, opaque in Context.of(opaque).service?.count(connections: -1) }
            cb.notify = { _ in }
            callbacks.initialize(to: cb)
        }

        deinit { callbacks.deallocate() }

        static func of(_ opaque: UnsafeMutableRawPointer?) -> Context {
            Unmanaged<Context>.fromOpaque(opaque!).takeUnretainedValue()
        }
    }
}
