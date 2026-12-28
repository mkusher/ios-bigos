# Network

Status: **built, tested on macOS** (`npm run test:native`, `npm run test:devices`) **and on an iPad** (`npm run test:app`). Open checks: [NV3, NV4, NV6-NV8](04-verification.md#phase-b-network). The service is in
`app/Bigos/Network/`, libslirp and the GLib stand-in in `native/slirp/`. File sharing on `10.0.2.100` belongs to T9.

## Goal

The guest gets an ordinary Ethernet card and reaches the internet over IPv4, without a VPN entitlement and without
guest setup beyond DHCP. The user can forward ports to the guest.

Out of scope: bridging the guest onto the Wi-Fi network (iPadOS gives apps no way to do that), VPN integration, IPv6 in
the first version, networks between VMs (only one runs at a time).

## Design

```
guest virtio-net ─ QEMU `stream` backend ─ WebSocket ─ NetworkService ─ libslirp ─ ordinary sockets ─ internet
                                                              │
                                                              └─ virtual services on 10.0.2.0/24, e.g. file sharing
```

QEMU sends each Ethernet frame with a 32-bit big-endian length in front. `NetworkService` in the app takes the frames
apart and passes them to [libslirp](https://gitlab.com/qemu-project/libslirp), which answers DHCP and DNS and turns guest
connections into ordinary `connect` and `sendto` calls. This is the library behind QEMU's own user networking.

| # | Decision | Why | Rejected |
|---|---|---|---|
| ND1 | NAT in the native app | Web content cannot open TCP or UDP sockets | `fetch` proxy in the page: HTTP only |
| ND2 | libslirp 4.9.9, pinned by commit, with one patch: data received before a reset still reaches the guest | Mature, C, BSD-3-Clause and MIT, has in-process services (`guestfwd`) | gVisor netstack: a Go runtime in the app. lwIP: we would write the NAT |
| ND3 | Small GLib stand-in for iPadOS | libslirp uses about 40 GLib functions, mostly allocation, strings and logging. Avoids building GLib and its LGPL terms in the native app | Full GLib build |
| ND4 | `virtio-net-pci` | Alpine and the bundled guest both have the driver | `e1000`: only if an image needs it |

QEMU arguments, built by the page from the bridge configuration:

```
-netdev stream,id=net0,server=off,addr.type=inet,addr.host=127.0.0.1,addr.port=PORT,reconnect-ms=1000
-device virtio-net-pci,netdev=net0,mac=MAC,romfile=
```

## Requirements

- **N1 Addresses.** Network `10.0.2.0/24`, gateway `10.0.2.2`, DNS `10.0.2.3`, first DHCP lease `10.0.2.15`, file
  server `10.0.2.100`. The MAC comes from the VM's ID, so it stays the same and copies get another one.
- **N2 Modes.** Per VM:

  | Mode | Behaviour |
  |---|---|
  | `nat` (default) | Outgoing TCP, UDP and ping |
  | `isolated` | libslirp's `restricted`: only the virtual services on `10.0.2.0/24`. File sharing still works |
  | `none` | No network card, so no file sharing |

- **N3 No way into the device.** Set `disable_host_loopback`. The guest must not reach `127.0.0.1` on the iPad, where our
  page server, device servers and other apps listen. libslirp refuses `127.0.0.0/8` and `0.0.0.0`, which
  a guest can put into its own packets; `NetworkService.filter` repeats that check. Leave `enable_emu` off. The GLib stand-in's process
  functions always fail, so no guest can start a program.
- **N4 Port forwarding.** A list of `{ protocol, hostPort, guestPort, lan }`. Listen on `127.0.0.1` by default. With
  `lan: true`, listen on all interfaces and show that in the UI. Refuse host ports below 1024 and duplicates. A port that
  is already taken fails that rule with a message, not the VM.
- **N5 Local network permission.** iPadOS asks the user the first time the guest contacts a local address or a forward
  uses `lan`. Add `NSLocalNetworkUsageDescription`. If refused, internet access must still work.
- **N6 DNS.** Forward `10.0.2.3` to the system's current resolver. libslirp looks it up again every second, so network changes need no code.
  It knows only IPv4 resolvers, so DNS fails on a network that offers IPv6 ones only. Confirm on the iPad that libslirp's `libresolv` lookup works in the app sandbox. If not, answer through
  the system resolver and set `disable_dns`.
- **N7 Flow control.** Keep at most 1 MiB of frames waiting to be sent to the page; drop frames above that, as a real
  network would. SOCKFS has no limit of its own, so the page drops whole messages
  above another 1 MiB (`boundNetwork` in `web/controller.js`). For that, each message must hold only whole frames.
- **N8 Hostile input.** Frames come from guest code. Reject lengths under 14 or over 65,550 bytes by closing the connection.
  Limit the guest to 512 open connections: above that, drop new TCP connections, and UDP and ping to the outside. Build libslirp and the GLib stand-in with sanitizers in the macOS tests.
- **N9 Threads.** All libslirp calls run on one thread, which polls its sockets. The app's main thread never waits on it.
- **N10 Suspension.** After the app returns to the foreground, new guest connections must work without restarting the
  VM. Existing outside connections may be lost.
- **N11 Counters.** Bytes and frames in each direction, dropped frames and open connections, for the stats panel.

## Security

The guest runs software the user downloaded, behind the user's own IP address. N3 is the important boundary: a breach
would expose the block device and file servers. The per-start token in [D-T3](05-device-transport.md#requirements) is
a second barrier.

Update libslirp for security releases; it parses untrusted packets inside the app process, outside the web sandbox.

## Open questions

- Throughput. Every frame crosses the page's main thread twice. NV5 in [verification](04-verification.md#phase-b-network)
  measures it.
- Services on this iPad that listen on all interfaces, not only on `127.0.0.1`, are reachable through its Wi-Fi address, as from any other
  device on that network. None of ours do, except forwards with `lan`.
