# Native ↔ page bridge

Control messages only. Terminal data stays in the page between xterm.js and QEMU, so it never crosses processes.

**M2 integration contract.** M0 used a separate `probe` handler. Verify this protocol with the
[web controller](../../web/controller.js) after M1. On the tested iPad, both origins reported isolation
and shared worker writes, but only loopback exposed `SharedArrayBuffer`. Require `webAssembly`,
`crossOriginIsolated` and `sharedArrayBuffer` together. `memory64: false` and `jspi: true` were observed;
neither capability is required for the wasm32/Asyncify build.

- **Page to native:** `webkit.messageHandlers.vm.postMessage(message)`
- **Native to page:** `callAsyncJavaScript` with its `arguments` parameter. Never build JavaScript from strings.

## Page to native

```ts
type FromPage =
  | { type: 'hello'; protocol: 1; caps: Caps }
  | { type: 'progress'; loadedBytes: number; totalBytes: number }
  | { type: 'state'; state: 'booting' | 'running' }
  | { type: 'state'; state: 'stopped'; code: number }
  | { type: 'stats'; stats: Stats }                       // once a second after engine initialization
  | { type: 'benchmark'; name: string; seconds: number }
  | { type: 'error'; code: ErrorCode; detail: string };

interface Caps {
  webAssembly: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  memory64: boolean;
  jspi: boolean;
  hardwareConcurrency: number;
}

interface Stats {              // mirrors BigosJitStats in 01-engine.md
  uptimeMs: number;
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

type ErrorCode = 'unsupported' | 'load_failed' | 'out_of_memory' | 'engine_abort';
```

## Native to page

```ts
window.bigos = {
  start(config: VMConfig): Promise<void>,   // rejects if already started
  sendText(text: string): void,             // key row, paste and benchmark scripts
};

interface VMConfig {
  memoryMiB: number;        // 64..192, default 128
  tbCacheMiB: number;       // 16..64, default 64
  jit: {
    enabled: boolean;       // default true
    threshold: number;      // 1..1,000,000,000, default 1500
    maxInstances: number;   // 2..12,000, default 12000
  };
}
```

## Rules

- **B1** Native accepts messages only from the main frame of our own origin, and ignores malformed or unknown ones.
- **B2** The page checks `VMConfig` ranges and builds the QEMU arguments. Native never sends raw arguments.
- **B3** Raise `protocol` on any incompatible change. Native refuses a page with another version.
- **B4** `running` means the first serial byte has arrived, not that Linux has finished booting.
- **B5** Install `window.bigos` before sending `hello`. After validating `hello`, native calls `start`
  once. Its promise resolves when engine creation has been initiated. Use the subsequent state and
  error messages to track startup; `booting` may arrive before the promise resolves.

## Review — 2026-12-27

The control-only bridge keeps terminal traffic local to the page. Before implementing both ends,
agree on these protocol details:

- **Startup errors.** Specify which failures reject `start()` and how to avoid
  reporting the same failure through both a rejection and an `error` message.
- **Session ownership.** Accept messages and asynchronous completions only for the active web view and
  start attempt. Test a delayed `running` message from a discarded view after a new start.
- **Configuration.** Require finite integers for memory, cache, threshold and instance limits.
  Check the combined allocation against the built heap. Specify how invalid settings are reported.
- **Readiness and timing.** Keep B4. Define a separate shell marker for benchmark automation and when
  `sendText` becomes available. Specify how to distinguish marker output from echoed commands.
- **Statistics.** Define the `uptimeMs` origin, conversion of `compile_ns` to milliseconds, handling of
  counters beyond JavaScript's safe integer range and reset on restart. Include the engine's proposed
  collection backlog and time at the instance cap. Apply B3 if the agreed changes are incompatible.
