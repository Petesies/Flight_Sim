// A small pool of module workers running terrainWorker.js. Jobs are prioritised by the caller.

export class WorkerPool {
  constructor(seed, size = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 2))) {
    this.workers = [];
    this.queue = [];
    this.callbacks = new Map();
    this.nextId = 1;
    this.errors = [];
    for (let k = 0; k < size; k++) {
      const w = new Worker(new URL('./terrainWorker.js', import.meta.url), { type: 'module' });
      w.busy = 0;
      w.onmessage = (e) => this._onMessage(w, e.data);
      w.onerror = (e) => { this.errors.push(e.message || String(e)); console.error('Terrain worker error', e); };
      w.postMessage({ type: 'init', seed });
      this.workers.push(w);
    }
  }

  /** Queue a job. priority: lower runs first. Returns a cancel function. */
  request(msg, priority, callback) {
    const id = this.nextId++;
    const job = { id, msg: { ...msg, id }, priority, callback, cancelled: false };
    this.queue.push(job);
    this.callbacks.set(id, job);
    this._pump();
    return () => { job.cancelled = true; };
  }

  /** Re-prioritise queued jobs (e.g. after the camera moved). */
  reprioritise(fn) {
    for (const job of this.queue) job.priority = fn(job);
  }

  get pending() { return this.queue.length + this.workers.reduce((n, w) => n + w.busy, 0); }

  _pump() {
    if (!this.queue.length) return;
    this.queue.sort((a, b) => a.priority - b.priority);
    for (const w of this.workers) {
      while (w.busy < 2 && this.queue.length) {
        const job = this.queue.shift();
        if (job.cancelled) { this.callbacks.delete(job.id); continue; }
        w.busy++;
        w.postMessage(job.msg);
      }
    }
  }

  _onMessage(w, data) {
    if (data.type === 'ready') return;
    w.busy = Math.max(0, w.busy - 1);
    const job = this.callbacks.get(data.id);
    this.callbacks.delete(data.id);
    if (data.type === 'error') { this.errors.push(data.message); console.error('Worker job failed', data.message); }
    else if (job && !job.cancelled) job.callback(data);
    this._pump();
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    this.workers = [];
    this.queue = [];
  }
}
