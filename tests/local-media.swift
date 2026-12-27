import Foundation

@main struct MediaHost {
    static func main() async throws {
        let args = CommandLine.arguments
        let folder = URL(filePath: args[1])
        let url = URL(filePath: args[2])
        let media = try LocalMedia.inspect(url)
        try media.prepare(url, in: folder)
        var disks = [try LocalMediaDisk(folder: folder, iso: false)]
        if media.bootISO { disks.append(try LocalMediaDisk(folder: folder, iso: true)) }
        let server = DeviceServer(origin: args[3], services: disks)
        let ports = try await server.start()
        let config: [String: Any] = ["token": server.token, "disks": disks.map { disk -> [String: Any] in
            ["port": ports[disk.name]!, "id": disk.name, "kind": disk.readOnly ? "cdrom" : "disk", "readOnly": disk.readOnly]
        }]
        print(String(decoding: try JSONSerialization.data(withJSONObject: config), as: UTF8.self))
        fflush(stdout)
        _ = readLine()
        await server.stop()
    }
}
