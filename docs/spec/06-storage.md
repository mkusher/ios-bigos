# Storage

Status: **designed; reading is proven on macOS.** In [spike S2](../../spikes/s2-socket-devices/README.md), a stock Alpine ISO
booted to a login prompt from a read-only NBD disk and read 32 MB at 18 MB/s. Writing is not tested.

## Goal

Disks of several GB that keep their contents, survive the web process being killed, and never have to fit in memory.
Today the whole root file system is loaded into the wasm page and lost on Stop.

## Design

```
guest virtio-blk ─ QEMU raw format ─ QEMU NBD client ─ WebSocket ─ DiskServer (NBD) ─ sparse file on APFS
```

| # | Decision | Why | Rejected |
|---|---|---|---|
| SD1 | NBD | In the engine already, has flush, trim and reconnect, and tools exist to test the server | Own block driver; loading images into memory |
| SD2 | Raw sparse files | Simple to serve, and APFS stores only written parts. A plain NBD export has a fixed size, which qcow2 files outgrow | qcow2 as the live format |
| SD3 | APFS clones for snapshots, duplicates and new VMs from images | Instant, and shares unchanged blocks | qcow2 snapshots and backing files |
| SD4 | The bundled guest stays in the page, with a temporary disk | Works without this spec, and keeps the engine tests independent | — |

QEMU arguments, one pair per disk, built by the page:

```
-blockdev driver=nbd,node-name=NODE,server.type=inet,server.host=127.0.0.1,server.port=PORT,export=ID,reconnect-delay=30
-device virtio-blk-pci,drive=NODE
```

ISO images use `read-only=on` and `-device ide-cd,drive=NODE`.

## Requirements

**Server**

- **S1** Fixed newstyle handshake with `NBD_OPT_GO`, `INFO`, `LIST` (answers with an error, to reveal nothing) and `ABORT`. Unknown options get
  `NBD_REP_ERR_UNSUP`. No old-style negotiation, no TLS: the [token](05-device-transport.md#requirements) protects the connection.
- **S2** Commands: `READ`, `WRITE` (with FUA), `FLUSH`, `TRIM`, `WRITE_ZEROES`, `DISC`. Advertise minimum block size 1,
  preferred 4,096, maximum 32 MiB.
- **S3** Check every offset and length against the disk size, without overflow, before allocating or touching the file.
- **S4 Read-only** exports refuse every changing command in the server.
- **S5** Allow 16 requests at a time per disk; stop reading from the socket above that.
- **S6** `TRIM` and zeroing free space with `F_PUNCHHOLE` on whole 4 KiB blocks, and write zeroes at the edges.

**Safety of data**

- **S7** Answer `FLUSH` and FUA only after `fcntl(F_FULLFSYNC)` succeeds. Report its failure to the guest.
- **S8** When the web process is killed, writes that the server has answered are kept. Data still in the guest's cache is
  lost, as after a power cut, so guests need a journaling file system.
- **S9** Lock each writable disk with `flock` for the whole session. A second writer gets an error.
- **S10 Full device.** Return `ENOSPC`. QEMU pauses the VM; the app shows why and offers to continue after space is freed.
  This needs the `control` service. Until then, show the error and leave the guest to handle it.
- **S11** Set file protection to "complete until first user authentication", so a locked iPad does not break a running VM.

**Disk operations**, only while the VM is stopped

- **S12** Create an empty disk (1 GiB up to a chosen limit), enlarge, duplicate, snapshot, restore, delete. No shrinking.
- **S13** Snapshot and restore clone to a new file, then rename. A crash leaves either the old or the new state.
- **S14** Show real use and maximum size. After cloning, two files share blocks, so the sum shown can exceed what
  deleting frees; say "up to".

## Importing qcow2

Many images are published only as qcow2. The app converts them once to raw.

- **S15** Support versions 2 and 3, with uncompressed, deflate and zstd clusters. Refuse backing files, external data files,
  encryption and unknown incompatible features, each with its own message. A backing file name could otherwise make the
  app read any file it has access to.
- **S16** Check every table offset and size against the file. Cap the virtual size at 256 GiB and the tables in
  memory at 64 MiB. Test with damaged and hostile files.
- **S17** Write only clusters that contain data, so the result stays sparse. Show progress, allow cancel.

## Open questions

- Write speed with `F_FULLFSYNC` on an iPad. If installs are too slow, consider merging flushes that arrive together.
- Whether QEMU's reconnect works with Emscripten's sockets. Data safety after suspension depends on it, so test it first.
