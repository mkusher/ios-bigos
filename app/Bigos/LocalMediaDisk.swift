import Foundation

private extension Data {
    mutating func put<T: FixedWidthInteger>(_ n: T) {
        var value = n.bigEndian
        Swift.withUnsafeBytes(of: &value) { append(contentsOf: $0) }
    }
}

/// One fixed-size export per device port. File I/O is serialized on that port's queue.
final class LocalMediaDisk: DeviceService {
    private enum Phase { case flags, options, requests }
    private var phase = Phase.flags
    private var input = Data()
    private var link: DeviceLink?
    private let file: FileHandle
    private let size: UInt64
    let readOnly: Bool
    let name: String
    let maxMessageBytes = (32 << 20) + 28
    private let invalid = LibraryError("Invalid NBD request.")

    init(folder: URL, iso: Bool) throws {
        name = iso ? "cdrom" : "disk0"
        readOnly = iso
        let url = folder.appending(path: iso ? LocalMedia.installer : LocalMedia.disk)
        let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard info.isRegularFile == true, info.isSymbolicLink != true else {
            throw LibraryError("Missing or invalid VM disk.")
        }
        file = try iso ? FileHandle(forReadingFrom: url) : FileHandle(forUpdating: url)
        size = try file.seekToEnd()
        guard size > 0, size <= LocalMedia.limit, size % 512 == 0 else {
            throw LibraryError("Invalid disk size.")
        }
    }

    func connected(_ link: DeviceLink) {
        self.link = link
        phase = .flags
        var hello = Data("NBDMAGICIHAVEOPT".utf8)
        hello.put(UInt16(3))
        link.send(hello)
    }

    func disconnected() { input = Data(); link = nil }
    func stop(done: @escaping () -> Void) {
        if !readOnly { try? file.synchronize() }
        try? file.close()
        done()
    }

    func receive(_ data: Data, next: @escaping () -> Void) throws {
        input.append(data)
        guard let link else { throw invalid }
        while true {
            guard link.pendingBytes <= 64 << 20 else { throw invalid }
            switch phase {
            case .flags:
                guard input.count >= 4 else { return next() }
                guard input.uint(0, 4) & 1 == 1 else { throw invalid }
                input.removeFirst(4)
                phase = .options
            case .options:
                guard input.count >= 16 else { return next() }
                let length = Int(input.uint(12, 4))
                guard input.uint(0, 8) == 0x49484156454f5054, length <= 65536 else { throw invalid }
                guard input.count >= 16 + length else { return next() }
                let option = UInt32(input.uint(8, 4))
                func reply(_ code: UInt32, _ payload: Data = Data()) {
                    var message = Data()
                    message.put(UInt64(0x3e889045565a9))
                    message.put(option); message.put(code); message.put(UInt32(payload.count))
                    message.append(payload)
                    link.send(message)
                }
                if option == 6 || option == 7 {
                    let id = Data(name.utf8)
                    guard length >= id.count + 6, input.uint(16, 4) == UInt64(id.count),
                          input.dropFirst(20).prefix(id.count) == id else { throw invalid }
                    var info = Data()
                    info.put(UInt16(0)); info.put(size)
                    info.put(UInt16(readOnly ? 3 : 13)) // HAS_FLAGS, READ_ONLY or FLUSH + FUA
                    reply(3, info)
                    reply(1)
                    if option == 7 { phase = .requests }
                } else if option == 2 {
                    reply(1)
                    return link.close()
                } else { reply(0x80000001) }
                input.removeFirst(16 + length)
            case .requests:
                guard input.count >= 28 else { return next() }
                let flags = input.uint(4, 2), command = input.uint(6, 2)
                let offset = input.uint(16, 8), length = input.uint(24, 4)
                guard input.uint(0, 4) == 0x25609513, length <= 32 << 20 else { throw invalid }
                if command == 2 { return link.close() }
                let count = 28 + (command == 1 ? Int(length) : 0)
                guard input.count >= count else { return next() }
                var status: UInt32 = 0
                var body = Data()
                do {
                    if offset > size || length > size - offset { status = 22 }
                    else if command == 0 {
                        try file.seek(toOffset: offset)
                        let bytes = try file.read(upToCount: Int(length)) ?? Data()
                        if bytes.count == Int(length) { body = bytes } else { status = 5 }
                    } else if readOnly { status = 1 }
                    else if command == 1 {
                        try file.seek(toOffset: offset)
                        try file.write(contentsOf: input.dropFirst(28).prefix(Int(length)))
                        if flags & 1 != 0 { try file.synchronize() }
                    } else if command == 3 { try file.synchronize() }
                    else { status = 22 }
                } catch { status = 5 }
                var response = Data()
                response.put(UInt32(0x67446698)); response.put(status)
                response.append(input.dropFirst(8).prefix(8))
                response.append(body)
                input.removeFirst(count)
                link.send(response)
            }
        }
    }
}
