# VM library and images

Status: **VM library and runner UI for bundled Linux — implemented and tested in iPad Simulator.**
Each VM saves its settings; guest filesystem changes last only for the current session. Image management,
persistent disks, snapshots, QMP shutdown, networking and shared folders are separate integration work.

## Goal

As in UTM: a list of VMs that can be created, configured, started, stopped, duplicated and deleted, and images that can be
downloaded from a catalogue or a URL, or imported from Files.

What differs from UTM: x86_64 guests only, a text terminal instead of a display, one running VM at a time, and at most as
much guest RAM as the [engine](01-engine.md#memory-budget) allows.

Out of scope: UTM `.utm` import, saved running state, container images (OCI), syncing VMs between devices.

## On disk

```
Library/Application Support/
  VMs/<uuid>.bigosvm/
    config.json
    disks/<disk-id>.raw          sparse; see 06-storage.md
    snapshots/<uuid>/            config.json and disk clones
    last-run.json                end reason, last counters, serial tail
  Images/<sha256>/               image.raw or image.iso, and image.json
Library/Caches/Downloads/        unfinished downloads
Documents/Shared/                the default share, visible in Files
```

```jsonc
{
  "schema": 1,
  "id": "6C0E…", "name": "Alpine", "created": "2026-12-27T15:00:00Z",
  "memoryMiB": 192,
  "jit": true,
  "boot": { "order": ["disk", "cdrom"], "script": [] },   // or "kernel": "bundled"
  "disks": [{ "id": "disk0", "sizeBytes": 4294967296, "image": "898a1dbc…" }],
  "cdrom": { "image": "898a1dbc…" },
  "network": { "mode": "nat", "mac": "02:…", "forwards": [] },
  "shares": [{ "name": "shared", "bookmark": null, "readOnly": false }],
  "backup": false
}
```

- **L1** Write `config.json` atomically. Refuse a newer `schema` with a message and never rewrite it. Upgrade older ones on load.
- **L2** A folder that cannot be read appears in the list as damaged, with its reason, and can be deleted or shared.
  It never hides the other VMs.
- **L3** VM folders and images are excluded from device backups by default, because of their size. A per-VM switch
  includes the VM. Creating a VM says so.

## Managing VMs

- **L4** The first launch creates the bundled Linux VM, so the app works offline.
- **L5** Actions: create, rename, edit, start, stop, duplicate, snapshot, restore a snapshot, delete. Everything except
  start, stop and rename requires the VM to be stopped. Delete asks first and says how much space it frees.
- **L6** One VM runs at a time. Starting another offers to stop the first.
- **L7** Stopping first asks the guest to shut down (ACPI power button, over [QMP](05-device-transport.md#services)), then
  offers Force Stop after 20 s. The bundled kernel has no ACPI, so it needs Force Stop until that is enabled.
- **L8** Refuse to start with a readable reason when an image is missing, the disk lock is held, or less than 500 MB is free.
- **L9** Leaving the VM's screen does not stop it. The list shows which VM is running.
- **L10** After an unexpected end, the VM screen shows the reason, the last counters and the end of the serial output from
  `last-run.json`.

## Images

An **image** is an unmodified download, stored once and never written to. Creating a VM clones it, which on APFS takes no
extra space until the guest writes.

| Source | Formats |
|---|---|
| Catalogue | What the entry names |
| `https` URL | `.iso`, `.img`, `.raw`, `.qcow2`, also with `.gz` |
| Files import | Same |

- **I1 Download** with a background `URLSession`, so it continues while the app is suspended. Show progress, and allow
  cancel, retry and resume. HTTPS only, including redirects.
- **I2 Verify.** Compute SHA-256 while storing. Catalogue entries carry a SHA-256 or SHA-512 from the publisher, and a mismatch
  deletes the file. For a custom URL the checksum is optional; without one, show the computed SHA-256 and mark the
  image "not verified".
- **I3 Detect the format from the contents**, not from the name. Convert qcow2 as described in [storage](06-storage.md#importing-qcow2).
- **I4 Check space** before downloading and again before converting, using the image's virtual size only as the sparse limit.
- **I5 Atomic.** Work in `Downloads/`, then move the finished folder into `Images/`. A crash leaves no half image in the list.
- **I6 Architecture.** Until [ARM64 guests](10-arm64-guests.md) are built, refuse catalogue entries that are not x86_64. Warn if an imported boot disk is clearly for ARM.
- **I7 Delete** is always possible: VMs have their own clone. An ISO attached to a VM asks first.

### Catalogue

`catalog/images.json`, reviewed in this repository and bundled with the app. The app downloads from the publisher, never
from us, and no update service is needed at first.

```jsonc
{
  "schema": 1,
  "images": [{
    "id": "alpine-virt-3.25.1",
    "name": "Alpine Linux 3.25.1", "summary": "Small distribution, installs to disk",
    "homepage": "https://alpinelinux.org",
    "arch": "x86_64", "kind": "iso",
    "url": "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-virt-3.25.1-x86_64.iso",
    "bytes": 71303168,
    "sha256": "898a1dbca84095f8d154feb34c190d2e7d0c158057bf4013b41b666212d57352",
    "defaults": { "memoryMiB": 192, "diskGiB": 4 },
    "bootScript": [{ "expect": "boot:", "send": "virt console=ttyS0,115200\r" }],
    "notes": "Log in as root without a password, then run setup-alpine."
  }]
}
```

- **I8 Boot scripts.** Many images do not use the serial port by default. Alpine's boot menu does, but its kernel does not,
  so without help the terminal goes silent. A script is a list of texts to wait for and to send. Send one
  character every 50 ms: spike S2 showed that a burst longer than the UART's 16-byte buffer is lost in the boot loader.
  Stop the script as soon as the user types.
- **I9 Inclusion rule.** An entry ships only after `npm run test:images` has booted it to a login prompt with its default
  settings. CI checks the schema, and that URLs and sizes still match.
- **I10** Prefer long-lived URLs. When a publisher removes a version, the app says the download is gone and suggests an app update.

First entries: the bundled Linux and Alpine virt. Add Debian and others when they pass I9 within the available RAM.

## Screens

| Screen | Contents |
|---|---|
| Library | Sidebar with VMs and their state, "New VM", link to Images |
| New VM | Pick an image (catalogue, downloaded, import, URL) → name, RAM, disk size, network → create |
| VM | Terminal, Start/Stop, stats, key row; settings, shares and snapshots in an inspector |
| Images | Downloads in progress, stored images with size and which VMs came from them, delete |

Use `NavigationSplitView`. The terminal keeps its web view when the user moves between screens (L9).

## Open questions

- Cloud images (e.g. Alpine's, Debian's) expect setup data on first boot. They could get it from a small virtual web
  server on `10.0.2.0/24`. Until then the catalogue holds only images with a usable console login or installer.
- Whether installing Alpine to disk is quick enough under emulation. If not, offer a ready-made disk image.
- App Review: downloading operating systems is the most exposed feature. See
  [distribution](00-overview.md#before-any-distribution).
