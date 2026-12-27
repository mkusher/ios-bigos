# File sharing

Status: **designed.** Guest support is confirmed: the bundled kernel has 9P over TCP built in, and the stock Alpine 3.25
ISO ships `9p.ko` and `9pnet_fd.ko`. The server is not built yet.

## Goal

The user picks a folder in the Files dialog and the guest mounts it, read-only or read-write. Files created in the guest
appear in the Files app straight away, and the other way round.

Out of scope: guests without 9P, such as Windows; change notifications; sharing the guest's disk with the host.

## Design

```
guest: mount -t 9p ─ TCP to 10.0.2.100:564 ─ virtio-net ─ libslirp guestfwd ─ FileShareServer ─ picked folder
```

| # | Decision | Why | Rejected |
|---|---|---|---|
| FD1 | 9P2000.L server in Swift | The folder permission belongs to the app process. The web process cannot open the files | QEMU's virtfs: its build refuses Emscripten, and it would need the files in the web process |
| FD2 | Carry it over the virtual network | No QEMU patch and no extra connection. `slirp_add_guestfwd` hands the bytes to the app in-process, so nothing listens on the iPad | WebDAV as in UTM: needs software in the guest. SMB: a far larger server |
| FD3 | Use existing 9P client drivers | Linux has had them for years | Our own guest agent |

The cost of FD2 is that sharing needs a network card. Users who want no internet access choose `isolated`, not `none`.

## Requirements

**Choosing folders**

- **F1** Folders come only from the system folder picker. Keep a security-scoped bookmark per share, and hold
  `startAccessingSecurityScopedResource` only while the VM runs.
- **F2** A stale bookmark or missing folder does not stop the VM. Leave that share out and offer to pick it again.
- **F3** Each share has a name (`a-z`, `0-9`, `-`, at most 31 characters, unique in the VM), a folder and a read-only flag,
  **on** by default. Up to 8 shares per VM.
- **F4** Always offer the app's own `Shared` folder, visible in the Files app, so sharing works without a picker.

**Mounting**

- **F5** The attach name selects the share:
  ```sh
  mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=65536,aname=NAME 10.0.2.100 /mnt/NAME
  ```
- **F6** The bundled guest mounts all shares at boot, from a `bigos.shares=` kernel argument. For other images, the VM
  screen shows the command, with buttons to copy it and to type it into the terminal.

**Server**

- **F7** Implement: `version`, `attach`, `walk`, `lopen`, `lcreate`, `read`, `write`, `readdir`, `getattr`, `setattr`
  (size, times, permission bits), `mkdir`, `unlinkat`, `renameat`, `rename`, `remove`, `symlink`, `readlink`, `fsync`,
  `statfs`, `lock`, `getlock`, `flush`, `clunk`. Answer everything else with `EOPNOTSUPP`. Extended attributes return
  `EOPNOTSUPP`; devices, sockets and hard links return `EPERM`.
- **F8 Confinement.** No request may reach outside the share's folder. Walk one component at a time with `openat` and
  `O_NOFOLLOW` from the folder's descriptor. Reject names that are empty, `.`, contain `/` or NUL, or are longer than 255
  bytes. `..` stops at the root. Return symbolic links to the guest as text and never follow them in the server.
- **F9 Read-only** is enforced by the server for every changing request, whatever the mount options say.
- **F10 Ownership.** Files belong to the user that mounted them. `chown` succeeds without effect. Permission bits are kept
  where the file system keeps them.
- **F11 Limits.** `msize` at most 64 KiB, 1,024 open fids, 64 requests in progress. A message that is too large or malformed
  closes the connection.
- **F12 File providers.** Files in iCloud Drive and similar may need downloading first. Do that off the server's queue,
  through `NSFileCoordinator`, and return `EIO` after 30 s. One slow file must not block others.
- **F13 Durability.** `fsync` calls `fsync`. Stopping the VM closes all files; anything the guest did not write back is
  lost, as after a power cut.
- **F14 Names.** Pass names through unchanged. Unicode normalisation may make a name look different from what the guest
  created; document it.

## Security

A guest with a writable share can delete everything in it. This is why shares start read-only, and why the UI names
the folder and mode wherever a share is listed. F8 is the critical rule, tested with hostile requests and not only with
a Linux client.

## Open questions

- Speed for many small files, e.g. `git status`. Client caching (`cache=loose`) is faster but may show stale files when
  the host changes them, so the default is no cache.
- Whether some apps need `NSFileCoordinator` for ordinary writes as well.
