# S1: shared wasm memory delays garbage collection in WebKit

**Finding:** a busy worker that holds a large shared `WebAssembly.Memory` can pile up gigabytes of JS garbage. This took
QEMU's content process past 8 GB, after which it was killed. The engine works around it in
`engine/patches/0002-wasm-keep-js-heaps-small.patch`.

## Measurements: Playwright WebKit, Mac with 16 GB, 2026-12-27

One worker creating small, immediately dropped objects. No QEMU.

| Shared memory | Content process |
|---|---|
| none | 0.05 GB |
| 256 MiB | 1.5 GB |
| 512 MiB | 2.8 GB |
| 1 GiB | 4.9 GB |
| 2 GiB | 7.7 GB |
| 2 GiB, 1 GiB `ArrayBuffer` dropped every 20 ms | 1.8 GB |

Throwing exceptions from a tight loop with 2 GiB shared was worse: over 15 GB after 6 s and still growing.

## Cause

From JavaScriptCore source, `main` on 2026-12-27:

- `JSWebAssemblyMemory` reports the memory's full size as extra heap memory, and so does its `ArrayBuffer`
  (`gcSizeEstimateInBytes`, which has a `FIXME` about scaling by the share count).
- The next collection is due at a multiple of that inflated heap size (`Heap.cpp`, `proportionalHeapSize`).
- Every worker has its own heap, so every worker gets this allowance.

QEMU creates plenty of garbage: Emscripten turns `longjmp` into JS exceptions, and calls between JS and wasm create
`BigInt`s and argument arrays.

## Workaround

An `ArrayBuffer` that is allocated and never touched uses address space but no real memory. It still counts towards the
threshold, so dropping one regularly makes a collection due. In the test above, each allocation took under 1 ms.

## Effect on QEMU

Physical footprint of the content process while booting Linux:

| | Upstream settings | With the patch |
|---|---|---|
| JIT on | 6.7 GB, 8.5 GB in the self-check | 0.9 GB |
| Interpreter only | 8.2 GB, then killed | 1.3 GB |

## Open questions

- The threshold also depends on the device's RAM, so iPhones and iPads need their own measurement.
- Worth reporting to WebKit. No existing report has been searched for yet.
