# Native ↔ page bridge

Control messages only. Terminal data stays in the page, and disk and network data use the
[device transport](05-device-transport.md).

**Version 2** is built. It added devices to version 1. Change both ends and the version together.

- **Page to native:** `webkit.messageHandlers.vm.postMessage(message)`
- **Native to page:** `callAsyncJavaScript` with its `arguments` parameter. Never build JavaScript from strings.

## Page to native

```ts
type FromPage =
  | { type: 'hello'; protocol: 2; caps: Caps }
  | { type: 'progress'; loadedBytes: number; totalBytes: number }
  | { type: 'state'; state: 'booting' | 'running' }
  | { type: 'state'; state: 'stopped'; code: number }
  | { type: 'stats'; stats: Stats }                       // once a second after engine initialization
  | { type: 'slowDisk'; id: string; ms: number; answered: boolean }  // see D-T9 in 05-device-transport.md
  | { type: 'error'; code: ErrorCode; detail: string };

interface Caps {
  webAssembly: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  memory64: boolean;                                      // information only
  jspi: boolean;                                          // information only
  hardwareConcurrency: number;
}

interface Stats {              // mirrors the counters in 01-engine.md
  uptimeMs: number;            // since start() was called
  tbExecTci: number;
  tbExecWasm: number;
  modulesCompiled: number;
  moduleBytes: number;
  compileMs: number;
  compileFailures: number;
  instancesEvicted: number;
  instancesCollected: number;
  liveInstances: number;
}

type ErrorCode = 'unsupported' | 'bad_config' | 'load_failed' | 'out_of_memory' | 'engine_abort';
```

## Native to page

```ts
window.bigos = {
  start(config: VMConfig): Promise<void>,   // rejects if already started
  sendText(text: string): void,             // key row and paste
  typeText(text: string): Promise<void>,    // one character every 50 ms, for boot loaders
  output: string,                           // the text kept by B7
  outputEnd: number,                        // position after the last character
  findOutput(text: string, from?: number): number,   // position after the match, or -1
  readOutput(from: number, to?: number): string,
};

interface VMConfig {
  memoryMiB: number;        // see the memory budget in 01-engine.md
  tbCacheMiB: number;       // 16..64, default 64
  jit: {
    enabled: boolean;       // default true
    threshold: number;      // 1..1,000,000,000, default 1500
    maxInstances: number;   // 2..12,000, default 12000
  };

  // Without these, the page starts the bundled guest with no devices.
  token?: string;                                         // 64 hex digits
  boot?: { kernel: 'bundled'; shares: string[] } | { order: ('disk' | 'cdrom')[]; script: BootStep[] };
  disks?: { id: string; port: number; readOnly: boolean; kind: 'disk' | 'cdrom' }[];
  network?: { port: number; mac: string };
  control?: { port: number };
}

interface BootStep { expect: string; send: string }
```

## Rules

- **B1** Native accepts messages only from the main frame of our own origin in the current web view, and ignores malformed or
  unknown ones.
- **B2** The page checks every field and builds the QEMU arguments. Native never sends raw arguments. Values that end up in an
  argument must match a strict pattern: `id` and share names `[a-z0-9-]{1,31}`, `mac` six hex pairs, ports 1,024 to 65,535. QEMU
  separates options with commas, so one unchecked string could add devices.
- **B3** Raise `protocol` on any incompatible change. Native refuses a page with another version. Both ship in one bundle.
- **B4** `running` means the first serial byte has arrived, not that Linux has finished booting.
- **B5** Install `window.bigos` before sending `hello`. The promise from `start` resolves when engine creation has begun;
  after that, only `state` and `error` messages count. `booting` may arrive before it resolves.
- **B6** A failure is reported once, by an `error` message, and `start` also rejects if it has not resolved yet. Native uses
  the message and ignores a rejection for a session that has already ended. After `bad_config` the page can still be started. Report `out_of_memory` when allocating the wasm
  memory fails or QEMU aborts with `OOM`.
- **B7** The page keeps between 1 and 2 MiB of the latest serial output, for boot scripts, `last-run.json` and tests. Positions count from the
  start of the session, so they stay valid when old text is dropped.
- **B8** Counters restart with each session. They are JavaScript numbers, exact up to 2^53.
