onmessage = (e) => { Atomics.store(new Int32Array(e.data.buffer), 0, 42); postMessage('ok'); };
