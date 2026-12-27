# S3: ready-to-boot images for Bigos

**Recommendation:** give New VM a gallery of reviewed publisher downloads. Start with
Alpine virt as an **installer**. For **ready-to-boot**, test Alpine Tiny with an
offline first-boot disk. Keep CirrOS as a small test fixture. No entry here is
approved for the app catalogue yet.

## What UTM offers (2026-12-27)

UTM [retired its gallery](https://mac.getutm.app/gallery/). The
[GitHub archive](https://github.com/utmapp/vm-downloads/releases) includes
Ubuntu 14.04/18.04, Debian 10/11 and Arch ARM, Android x86, ReactOS, Solaris 9,
Mac OS 9 and Windows templates. These releases are unmaintained; a template
doesn't necessarily contain an installed OS.

The [community gallery](https://naveenrajm7.github.io/utm-gallery/) is independent.
Counting detail pages, including version aliases, by their advertised architecture:

| Listings | amd64 (x86_64) | arm64 only |
|---|---|---|
| UTM cloud | Debian 12 (`bookworm`) | Alpine CE, Fedora 41 CE, Ubuntu Noble |
| UTM ISO-built or existing VM | — | Debian 11/12, Fedora 41, OpenBSD 7.6, Ubuntu 24.04, Windows 11 |
| Bento | 36 listings across AlmaLinux, CentOS Stream, Fedora, FreeBSD, openSUSE Leap, Oracle Linux, Rocky Linux and Ubuntu | — |

37 of 46 list amd64. Architecture alone says little about usability:
[Bookworm](https://naveenrajm7.github.io/utm-gallery/vms/bookworm.html) has serial
but specifies 4096 MiB RAM and a 40 GiB disk. Its RAM setting is not a measured minimum.
[Alpine CE](https://naveenrajm7.github.io/utm-gallery/vms/alpine-ce.html) is arm64.
The [build labels](https://naveenrajm7.github.io/utm-gallery/how_it_works) describe
the source used to make each VM. Even “ISO” downloads are boxes. The gallery's
[helper](https://naveenrajm7.github.io/utm-gallery/getbox.sh) selects a Vagrant
provider/architecture, downloads a `.box`, extracts it and looks for `.utm`.
Neither its shell command nor the bundled VM settings belong in the iPad app.

## Reproduce from the repository root

With the project's WebKit, npm dependencies and `web/engine` built:

```sh
node spikes/s3-gallery/boot.mjs "$(bash spikes/s3-gallery/fetch.sh cirros)"
node spikes/s2-socket-devices/run.mjs disk "$(bash spikes/s3-gallery/fetch.sh alpine-virt)"
bash spikes/s3-gallery/fetch.sh alpine-tiny
```

`fetch.sh` downloads to a fresh temporary directory, restricts redirects to HTTPS,
checks length and the pinned publisher digest, and prints the path. All three downloads
passed. The last command checks the artifact only.

| x86_64 candidate | Download | Findings |
|---|---:|---|
| [CirrOS 0.6.3](https://download.cirros-cloud.net/0.6.3/SHA256SUMS) | 21,692,416 bytes | `.img` is QCOW2 v3, 112 MiB virtual. [Test only, public password](https://github.com/cirros-dev/cirros); keep networking disabled. |
| [Alpine virt 3.25.1](https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-virt-3.25.1-x86_64.iso.sha256) | 71,303,168 bytes | [S2](../s2-socket-devices/) reached serial login with 192 MiB via NBD. Requires installation for persistence. |
| [Alpine Tiny 3.25.1 r0](https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/cloud/alpine-3.25.1-x86_64-tiny-r0.yaml) | 105,971,712 bytes | QCOW2 v3, 384 MiB virtual. Publisher lists NoCloud. Disk contains `console=ttyS0,115200n8` and code looking for `cidata` on ISO9660 or VFAT. Login untested. |

The CirrOS probe uses the existing Bigos controller in Playwright WebKit with
BIOS disk boot, virtio, 192 MiB guest RAM and a disposable in-memory QCOW2 copy.
It reached `cirros login:` in **352 seconds** in one Mac run. With networking
disabled, `dhcpcd` reported no interfaces and timed out 180 guest seconds later.
The test stops at the prompt; it does not authenticate. Guest timestamps alone
cannot establish how much wall time a configured network would save.
The probe only accepts the pinned fixture. This isolates boot compatibility; it cannot
measure the production disk path, saved changes or iPad memory use.

## App integration

1. Follow [spec 09](../../docs/spec/09-vm-library.md#catalogue): bundle reviewed
   metadata. Distinguish installer vs installed disk, display transfer size and
   virtual size separately, and show first-login instructions. Keep the bundled
   guest available offline. Never execute commands supplied by a gallery.
2. After device transport and storage (T6/T7), implement T10's verified background
   download, content detection, [bounded conversion](../../docs/spec/06-storage.md#importing-qcow2)
   and atomic publication. Clone the sparse raw disk per VM and serve it over NBD.
   Attach installers read-only alongside a blank writable disk.
3. For Tiny, try a read-only ISO labelled `cidata` with per-VM `meta-data` and
   `user-data` on first boot. Verify Tiny Cloud's supported user-data syntax and
   provision a unique console login offline. Detach after setup. Never put shared
   passwords or per-VM secrets in the catalogue or cached image.
4. Require serial login, an actual shell command, a write surviving restart and
   clean shutdown on Mac and iPad before promoting a ready disk. Check peak memory
   and repeat with the seed removed. Consider publisher Debian genericcloud amd64
   after this works within budget.
