# Verification

What must be true before a phase counts as done. Results of the proof of concept, including the timings used as a baseline
here, are in [poc-results.md](../poc-results.md).

- Performance and memory count only from a **physical iPad**. The Simulator uses the Mac's CPU and does not enforce memory limits.
- Record for every device result: iPad model, iPadOS version, build type, and the engine manifest's SHA-256.
- Numbers marked † are proposals, to be confirmed after the first measurement.

## Test layers

| Command | Checks | State |
|---|---|---|
| `npm run test:bootstrap` | Page, bridge and errors, with a fake engine | Exists |
| `npm run test:qemu` | Real engine in WebKit: boot, self-check in both modes, eviction, licenses | Exists |
| `npm run test:library` | VM settings and damaged configurations | Being added with the library |
| `npm run test:native` | Device servers against hostile clients on the Mac: token, origin, limits, suspension, with the thread sanitizer. Later NBD, 9P, qcow2 and frames, with address and undefined-behaviour sanitizers | Exists; extend per service |
| `npm run test:devices` | Real engine against the real Swift servers on the Mac | Exists for `control`; extend per service |
| `npm run test:images` | Each catalogue image boots to a login prompt | Planned |
| `npm run test:app` | Everything together on an iPad | Exists; extend per phase |

## Phase A: foundation

- [x] The engine opens an NBD disk and a network connection **without** the spike's changes to its JavaScript (macOS, 2026-12-27)
- [ ] 1,000 disk reads do not raise the engine's memory use by more than 32 MiB†
- [ ] Stock Alpine boots to a login prompt on the iPad. Record time and peak memory
- [ ] The web process stays under the [budget](01-engine.md#memory-budget) for the bundled guest and for Alpine
- [ ] Bundled guest: 10 minutes of alternating `sha256`, `gzip` and `fork` load on the iPad, without a restart. Record memory
  every second and the slowdown from heat
- [ ] 20 starts and stops: no leftover web process, no growth in the app's memory
- [ ] The early exit from the first iPad run is explained, or has not returned in 30 launches
- [ ] Every row of [Known gaps](02-host-app.md#known-gaps) is closed
- [ ] The boot and self-check timings are no more than 10% slower than the proof of concept

**If Alpine does not fit:** ship images built for low memory instead of stock distributions, and reconsider phase C's scope.

## Phase B: network

- [x] **NV1** DHCP, `ping` to an internet address, DNS, and `wget` over HTTPS in the bundled guest and in Alpine. 2026-12-28; the bundled guest also on the iPad
- [x] **NV2** `apk update && apk add` succeeds in Alpine. 2026-12-28, on the Mac
- [ ] **NV3** From the guest, every port on the iPad's `127.0.0.1` is unreachable, through `10.0.2.2` as well. Passes on the Mac
- [ ] **NV4** `isolated` reaches nothing outside; `none` has no card. `isolated` passes on the Mac
- [x] **NV5** Downloading 100 MB: at least 2 MB/s†, web process memory stable, terminal still usable. 2026-12-28, on the Mac: 11 MB/s, no frame dropped, 50 MB more memory. iPad: 10 MB in 8.5 s
- [ ] **NV6** Port forwarding from Safari on the iPad to a web server in the guest; `lan` from another device. From the app itself to the guest: passes on the iPad
- [ ] **NV7** Local network permission refused: internet still works
- [ ] **NV8** 60 s in the background, then a new connection works. A simulated suspension passes on the Mac
- [x] **NV9** Malformed and oversized frames under the sanitizers, 10 minutes of fuzzing without a finding. 2026-12-28: 7.6 million frames

## Phase C: disks and images

- [ ] **SV1** Download Alpine from the catalogue, install to disk, restart the app, boot from disk
- [ ] **SV2** Kill the web process during writes, 20 times. `fsck` reports nothing worse than after a power cut, and every file the guest
  had synced is intact
- [ ] **SV3** 60 s in the background during heavy disk use, 10 times: no I/O error in the guest
- [ ] **SV11** 100 boots of Alpine on the iPad without a disk error. Any stall over 1 s is explained
- [ ] **SV4** Server checks: out-of-range, overflowing and oversized requests, write to a read-only disk, second writer, wrong or
  missing token, wrong `Origin`
- [ ] **SV5** Full device: clear message, nothing damaged
- [ ] **SV6** qcow2: results identical to `qemu-img convert` for a set of samples; damaged and hostile samples are refused
- [ ] **SV7** Download interrupted by losing the network, suspending and force-quitting: resumes or restarts, never a half image
- [ ] **SV8** Wrong checksum: image refused and deleted
- [ ] **SV9** Snapshot, change, restore: the disk's checksum matches the one from before
- [ ] **SV10** Disk speed on the iPad, read and write with sync. Record it

## Phase D: file sharing

- [ ] **FV1** Create, edit, rename and delete in both directions, seen by the other side
- [ ] **FV2** Hostile 9P client: `..`, absolute names, names with `/` and NUL, links pointing outside, and swapping a folder for a
  link during a walk. Nothing outside the share is read or changed
- [ ] **FV3** Read-only share: every changing request fails
- [ ] **FV4** `git clone` of a small repository and `git status` in a share. Record times
- [ ] **FV5** Folder deleted or permission revoked while mounted: errors in the guest, no crash
- [ ] **FV6** A file in iCloud Drive that is not on the device yet
- [ ] **FV7** Files with emoji, accents and 255-byte names
- [ ] **FV8** Shares still work after restarting the app

## Phase E: finish

- [ ] Clean shutdown of every catalogue image; Force Stop after 20 s
- [ ] Every catalogue entry passes `test:images` on the Mac and once on the iPad
- [ ] VoiceOver and hardware keyboard can create, start and stop a VM

## Always

Run after every change to the engine:

- **Self-check.** A script in the guest prints one checksum per step: `sha256sum`, `sha512sum` and `md5sum` of generated data, a compress and
  decompress round trip, floating point in `awk`, 64-bit arithmetic in the shell, and a `sort` of 20,000 lines. The tests compare the
  hashes and the integer result with independent references, and both modes with each other. Any difference is a translation bug.
- **Eviction.** With a cap of 4,000 instances, five process-start runs evict at least 10,000 modules without getting slower than
  twice the first run.

Still missing, wanted in phase A: a compiled guest test for shifts, sign extension, unaligned access, indirect jumps and faults, and
a forced compile failure to exercise [P3](01-engine.md#our-patches).
