import Foundation
import Compression

struct LocalMedia: Codable, Equatable, Sendable {
    enum Kind: String, Codable { case iso = "ISO", raw = "Raw", qcow = "QCOW2" }
    let name: String
    let kind: Kind
    var bootISO: Bool
    var diskGiB = 4
    var alpineConsole = false
    /// Alpine's boot menu wants the kernel's name, which differs between editions. By default its kernel does not use our
    /// serial console, and the screen stays empty.
    var alpineKernel: String? {
        let name = name.lowercased()
        if name.hasPrefix("alpine-virt-") { return "virt" }
        return name.hasPrefix("alpine-standard-") || name.hasPrefix("alpine-extended-") ? "lts" : nil
    }
    static let disk = "disk.raw", installer = "installer.iso"
    static let limit: UInt64 = 256 << 30

    static func access<T>(_ url: URL, _ body: (FileHandle, UInt64) throws -> T) throws -> T {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
            throw LibraryError("Choose a regular image file.")
        }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        return try body(file, file.seekToEnd())
    }

    static func inspect(_ url: URL) throws -> LocalMedia {
        try access(url) { file, size in
            let kind = try detect(file, size, url.pathExtension.lowercased())
            var media = LocalMedia(name: url.lastPathComponent, kind: kind, bootISO: kind == .iso)
            media.alpineConsole = kind == .iso && media.alpineKernel != nil
            return media
        }
    }

    private static func detect(_ file: FileHandle, _ size: UInt64, _ ext: String) throws -> Kind {
        guard (512...limit).contains(size) else { throw LibraryError("Image must be 512 bytes to 256 GiB.") }
        let header = try file.block(0, 512)
        if header.uint(0, 4) == 0x514649fb {
            _ = try QCow(header)
            return .qcow
        }
        if size >= 32774, try file.block(32769, 5) == Data("CD001".utf8) {
            guard size % 512 == 0 else { throw LibraryError("The ISO is incomplete.") }
            return .iso
        }
        guard ["raw", "img", "bin"].contains(ext), size % 512 == 0 else {
            throw LibraryError("Choose an ISO 9660 installer, QCOW2 disk or sector-aligned .raw, .img or .bin disk.")
        }
        return .raw
    }

    func prepare(_ url: URL, in folder: URL) throws {
        try Self.access(url) { file, size in
            guard try Self.detect(file, size, url.pathExtension.lowercased()) == kind else {
                throw LibraryError("The selected file changed. Choose it again.")
            }
            let diskURL = folder.appending(path: Self.disk)
            let available = try folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
            if let bytes = available.volumeAvailableCapacityForImportantUsage, bytes < 500_000_000 {
                throw LibraryError("Free at least 500 MB before importing a disk.")
            }
            guard FileManager.default.createFile(atPath: diskURL.path, contents: nil) else {
                throw LibraryError("Could not create the virtual disk.")
            }
            let out = try FileHandle(forWritingTo: diskURL)
            defer { try? out.close() }
            if kind == .iso {
                try out.truncate(atOffset: UInt64(diskGiB) << 30)
                let installer = folder.appending(path: Self.installer)
                guard FileManager.default.createFile(atPath: installer.path, contents: nil) else {
                    throw LibraryError("Could not save the ISO.")
                }
                let copy = try FileHandle(forWritingTo: installer)
                defer { try? copy.close() }
                try file.copyBlocks(size, to: copy, sparse: false)
                try copy.synchronize()
            } else if kind == .qcow {
                try QCow(file.block(0, 512)).convert(file, size, out)
            } else {
                try file.copyBlocks(size, to: out, sparse: true)
            }
            try out.synchronize()
        }
    }
}

extension Data {
    func uint(_ offset: Int, _ count: Int) -> UInt64 {
        self[(startIndex + offset)..<(startIndex + offset + count)].reduce(0) { ($0 << 8) | UInt64($1) }
    }
}

private extension FileHandle {
    func copyBlocks(_ size: UInt64, to out: FileHandle, sparse: Bool) throws {
        try out.truncate(atOffset: size)
        var offset: UInt64 = 0
        while offset < size {
            try Task.checkCancellation()
            let chunk = try block(offset, Int(min(size - offset, 1 << 20)))
            if !sparse || chunk.contains(where: { $0 != 0 }) {
                try out.seek(toOffset: offset)
                try out.write(contentsOf: chunk)
            }
            offset += UInt64(chunk.count)
        }
    }

    func block(_ offset: UInt64, _ count: Int) throws -> Data {
        try seek(toOffset: offset)
        guard let data = try read(upToCount: count), data.count == count else {
            throw LibraryError("Incomplete image data.")
        }
        return data
    }
}

// Read the active L1/L2 mapping only. Never follow backing paths or external data.
private struct QCow {
    let bits: Int, size: UInt64, table: UInt64
    static let invalid = LibraryError("Damaged or unsupported QCOW2 image.")
    init(_ h: Data) throws {
        let version = h.uint(4, 4)
        bits = Int(h.uint(20, 4))
        size = h.uint(24, 8)
        table = h.uint(40, 8)
        guard [2, 3].contains(version), (9...21).contains(bits),
              (512...LocalMedia.limit).contains(size), size % 512 == 0,
              h.uint(8, 8) == 0, h.uint(16, 4) == 0, h.uint(32, 4) == 0,
              version == 2 || h.uint(72, 8) == 0 else {
            throw LibraryError("Use a standalone QCOW2 v2/v3 disk without encryption, backing files or extended features.")
        }
        let coverage: UInt64 = 1 << (2 * bits - 3)
        guard h.uint(36, 4) >= (size + coverage - 1) / coverage,
              h.uint(36, 4) <= 8 << 20 else { throw Self.invalid }
    }

    func convert(_ file: FileHandle, _ length: UInt64, _ out: FileHandle) throws {
        let cluster: UInt64 = 1 << bits
        let mask: UInt64 = 0x00ff_ffff_ffff_fe00
        func read(_ pos: UInt64, _ count: UInt64, aligned: Bool = true) throws -> Data {
            guard pos >= cluster, pos <= length, count <= length - pos,
                  !aligned || pos % cluster == 0 else { throw Self.invalid }
            return try file.block(pos, Int(count))
        }
        let coverage = cluster * cluster / 8
        let l1 = try read(table, ((size + coverage - 1) / coverage) * 8)
        try out.truncate(atOffset: size)
        for i in stride(from: 0, to: l1.count, by: 8) {
            try Task.checkCancellation()
            let entry = l1.uint(i, 8)
            if entry == 0 { continue }
            guard entry & ~(mask | (1 << 63)) == 0 else { throw Self.invalid }
            let l2 = try read(entry & mask, cluster)
            for j in stride(from: 0, to: l2.count, by: 8) {
                let offset = UInt64(i / 8) * coverage + UInt64(j / 8) * cluster
                if offset >= size { break }
                let value = l2.uint(j, 8)
                if value == 0 { continue }
                try Task.checkCancellation()
                let data: Data
                if value & (1 << 62) != 0 {
                    let shift = 70 - bits
                    let pos = value & ((1 << shift) - 1)
                    let sectors = ((value & ((1 << 62) - 1)) >> shift) + 1
                    let input = try read(pos, sectors * 512 - pos % 512, aligned: false)
                    var result = Data(count: Int(cluster) + 1)
                    let decoded = result.withUnsafeMutableBytes { target in
                        input.withUnsafeBytes { source in
                            compression_decode_buffer(target.bindMemory(to: UInt8.self).baseAddress!, target.count,
                                source.bindMemory(to: UInt8.self).baseAddress!, source.count, nil, COMPRESSION_ZLIB)
                        }
                    }
                    guard decoded == Int(cluster) else { throw Self.invalid }
                    data = result
                } else {
                    guard value & ~(mask | (1 << 63) | 1) == 0 else { throw Self.invalid }
                    if value & 1 != 0 { continue }
                    data = try read(value & mask, cluster)
                }
                try out.seek(toOffset: offset)
                try out.write(contentsOf: data.prefix(Int(min(cluster, size - offset))))
            }
        }
    }
}
