import { execFileSync } from 'node:child_process';

// Drives a VM running in a Playwright page through its serial console.
const PROMPT = 'bigos# ';

export class VM {
  constructor(page) {
    this.page = page;
    this.logs = [];
    page.on('console', (m) => this.logs.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => this.logs.push(`[pageerror] ${e.message}`));
    page.on('crash', () => this.logs.push('[crash]'));
  }

  /** Boots to the shell prompt and returns the elapsed milliseconds. */
  async boot(config = {}, timeout = 180_000) {
    await this.page.goto('/');
    const t0 = Date.now();
    await this.page.evaluate((c) => { window.bigos.onMessage((m) => { if (m.type === 'error') window.vmError = m; }); window.bigosStarted = true; return window.bigos.start(c); }, config);
    await this.waitFor(PROMPT, 0, timeout);
    return Date.now() - t0;
  }

  /** Waits for text in serial output after an offset; the clock is the page's. Returns [endOffset, pageTimeMs]. */
  async waitFor(text, from, timeout) {
    try {
      const h = await this.page.waitForFunction(([t, f]) => {
        if (!window.bigosStarted) throw new Error('the page was reloaded, so its content process died');
        if (window.vmError) throw new Error(JSON.stringify(window.vmError));
        const i = window.bigos.output.indexOf(t, f);
        return i < 0 ? false : [i + t.length, performance.now()];
      }, [text, from], { timeout, polling: 20 });
      return await h.jsonValue();
    } catch (e) {
      const tail = await this.page.evaluate(() => window.bigos.output.slice(-1500)).catch(() => '(page gone)');
      throw new Error(`waiting for ${JSON.stringify(text)}: ${e.message}\n--- serial ---\n${tail}\n--- console ---\n${this.logs.slice(-20).join('\n')}`);
    }
  }

  /** Runs a shell command and returns its output. */
  async run(command, timeout = 120_000) {
    const from = await this.page.evaluate(() => window.bigos.output.length);
    await this.page.evaluate((c) => window.bigos.sendText(c), `${command}\r`);
    const [end] = await this.waitFor(`\n${PROMPT}`, from, timeout);
    const text = await this.page.evaluate(([a, b]) => window.bigos.output.slice(a, b), [from, end]);
    return text.replace(/\r/g, '').split('\n').slice(1, -1).join('\n');
  }

  /** Runs a guest benchmark and returns seconds, measured outside the guest. */
  async bench(name, mib = 16, timeout = 900_000) {
    const from = await this.page.evaluate(() => window.bigos.output.length);
    await this.page.evaluate((c) => window.bigos.sendText(c), `bench ${name} ${mib}\r`);
    const [a, t0] = await this.waitFor(`BENCH-START ${name}`, from, timeout);
    const [b, t1] = await this.waitFor(`BENCH-END ${name}`, a, timeout);
    await this.waitFor(PROMPT, b, timeout);
    return (t1 - t0) / 1000;
  }

  /** Physical footprint of the content process in MiB (macOS only), as { now, peak }. */
  memory() {
    const pids = execFileSync('pgrep', ['-f', 'ms-playwright.*WebContent'], { encoding: 'utf8' }).trim().split('\n');
    const out = execFileSync('footprint', ['-f', 'bytes', pids.at(-1)], { encoding: 'utf8' });
    const mib = (key) => Math.round(Number(new RegExp(`${key}: (\\d+)`).exec(out)[1]) / 2 ** 20);
    return { now: mib('phys_footprint'), peak: mib('phys_footprint_peak') };
  }

  stats() { return this.page.evaluate(() => window.bigos.stats()); }
}
