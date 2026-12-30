// One slot per logical resource, including when a packed variant needs a fallback.
export class VaultLoader {
  constructor(report, signal, timeout = 15000) {
    this.report = report;
    this.signal = signal;
    this.timeout = timeout;
    this.active = 0;
    this.queue = [];
    this.jobs = new Map();
    this.waiting = new Map();
  }
  update() {
    const slots = [...this.jobs.values()].filter(s => !s.background);
    if (!slots.length) return;
    const decoding = slots.every(s => s.fetched);
    const value = slots.reduce((n, s) => n + s.progress, 0) / slots.length;
    const stalled = this.waiting.size > 0;
    // A single failed model can be retried while other downloads or decoders
    // are still running. Don't offer a renderer switch during that work.
    const canSwitch = stalled && slots.every(s => s.progress === 1 || this.waiting.has(s));
    this.report({ value: value * .92, unknown: slots.some(s => s.unknown),
      stage: decoding ? 'Decoding models' : 'Downloading vault', stalled, canSwitch });
  }
  retry() {
    for (const resume of [...this.waiting.values()]) resume();
  }
  load(name, urls, decode, { background = false, required = false, firstResponseMs = 0 } = {}) {
    if (this.jobs.has(name)) return this.jobs.get(name).promise;
    const slot = { background, progress: 0 };
    this.jobs.set(name, slot);
    // Register the complete foreground manifest before the first progress event.
    slot.promise = Promise.resolve().then(async () => {
      for (;;) {
        for (const url of urls) {
          this.signal.throwIfAborted();
          slot.responseLimit = url === urls[0] && urls.length > 1 ? firstResponseMs : 0;
          try {
            const bytes = await this.read(url, slot);
            slot.fetched = true;
            slot.unknown = false;
            if (!background) this.update();
            const result = await decode(bytes, url);
            this.signal.throwIfAborted();
            slot.progress = 1;
            if (!background) this.update();
            return result;
          } catch (error) {
            this.signal.throwIfAborted();
            slot.fetched = slot.unknown = false;
            if (error.name === 'TimeoutError') break;
          }
        }
        if (!required) {
          slot.unknown = false;
          slot.progress = 1;
          slot.fetched = true;
          if (!background) this.update();
          return null;
        }
        // Each explicit retry restarts only failed resources, never the renderer.
        await new Promise((resolve, reject) => {
          const cancel = () => { this.waiting.delete(slot); reject(this.signal.reason); };
          const resume = () => {
            this.signal.removeEventListener('abort', cancel);
            this.waiting.delete(slot);
            this.update();
            resolve();
          };
          this.waiting.set(slot, resume);
          this.signal.addEventListener('abort', cancel, { once: true });
          this.update();
        });
      }
    });
    // A substitute model can be registered after a different job has stalled.
    if (!background && this.waiting.size) this.update();
    return slot.promise;
  }
  async read(url, slot) {
    // Do not start the inactivity clock while queued behind other transfers.
    if (this.active >= 5) await new Promise(resolve => this.queue.push(resolve));
    else this.active++;
    try {
      this.signal.throwIfAborted();
      return await this.transfer(url, slot);
    } finally {
      if (this.queue.length) this.queue.shift()();
      else this.active--;
    }
  }
  async transfer(url, slot) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    this.signal.addEventListener('abort', cancel, { once: true });
    let timer;
    const arm = (limit = 0) => {
      clearTimeout(timer);
      // Later-room art can tolerate a longer first-byte delay without blocking play.
      timer = setTimeout(() => controller.abort(new DOMException('No data', limit ? 'VariantError' : 'TimeoutError')),
        limit || (slot.background ? 60000 : this.timeout));
    };
    try {
      // Switch once to the original only before headers. Never interrupt a flowing body.
      arm(slot.responseLimit);
      const response = await fetch(url, { signal: controller.signal, priority: slot.background ? 'low' : 'high' });
      if (!response.ok) { controller.abort(); throw Error(response.statusText); }
      const total = !response.headers.has('Content-Encoding') && Number(response.headers.get('Content-Length'));
      slot.unknown = !total;
      const reader = response.body.getReader(), chunks = [];
      let received = 0;
      for (;;) {
        arm();
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (total) slot.progress = Math.max(slot.progress, .95 * Math.min(received / total, 1));
        if (!slot.background) this.update();
      }
      return new Blob(chunks);
    } catch (error) {
      throw controller.signal.reason || error;
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', cancel);
    }
  }
}
