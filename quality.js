// Rendering policy only. No game state, device names, or persistent device classification.
const steps = [0.75, 0.875, 1, 1.25, 1.5, 1.75, 2];
const presets = { LOW: 2, MEDIUM: 4, HIGH: 6 };

const profileAt = i => i > 4 ? 'HIGH' : i > 2 ? 'MEDIUM' : 'LOW';

export class Quality {
  constructor(mode, { limit, pixels, cores, memory, dpr }) {
    this.ultra = mode === "ULTRA";
    this.auto = !this.ultra && !Object.hasOwn(presets, mode);
    const constrained = limit <= 4096 || (memory <= 4 && cores <= 4);
    const large = pixels * Math.min(dpr, 2) ** 2 > 4000000;
    this.index = this.auto ? (constrained ? 2 : large || cores <= 4 || memory <= 4 ? 4 : 6) : this.ultra ? 6 : presets[mode];
    // A 1366x768 @1.5 first run exceeded 20 ms/frame. Start near
    // 1.7 MP on large screens, then let measured headroom drive recovery.
    if (this.auto && large && !constrained) {
      while (this.index > 2 && pixels * this.ratio(dpr) ** 2 > 1750000) this.index--;
    }
    this.samples = new Float32Array(90);
    this.cooldown = 0;
    this.reset();
  }
  get profile() { return this.ultra ? "ULTRA" : profileAt(this.index); }
  ratio(dpr) { return this.ultra ? dpr : Math.min(dpr, steps[this.index]); }
  reset() { this.n = this.sum = this.good = this.bad = 0; }
  // Native DPR can cap multiple steps. Skip only visually identical steps.
  adjacent(direction, dpr) {
    const ratio = this.ratio(dpr), profile = this.profile;
    for (let i = this.index + direction; i >= 0 && i < steps.length; i += direction) {
      if (Math.min(dpr, steps[i]) !== ratio || profileAt(i) !== profile) return i;
    }
    return this.index;
  }
  calibrate(mean, dpr) {
    if (!this.auto || mean < 22) return;
    // During the first visible burst favor a sustainable pixel budget.
    const target = Math.max(.75, this.ratio(dpr) * Math.sqrt(18 / mean));
    while (this.index && steps[this.index] > target) this.index--;
    this.reset();
  }
  sample(ms, now, dpr) {
    if (!this.auto || !(ms > 0 && ms <= 250)) return false;
    this.samples[this.n++] = ms;
    this.sum += ms;
    if (this.n < this.samples.length) return false;
    const mean = this.sum / this.n, p95 = this.samples.sort()[85];
    this.n = this.sum = 0;
    this.bad = mean > 23 || p95 > 35 ? this.bad + 1 : 0;
    this.good = mean < 18 && p95 < 22 ? this.good + 1 : 0;
    // Keep measuring during cooldown, but never transition inside it.
    if (now < this.cooldown) return false;
    const old = this.index;
    if (this.bad >= 2 || mean > 38) {
      this.index = this.adjacent(-1, dpr);
    } else if (this.good >= 5) this.index = this.adjacent(1, dpr);
    if (old === this.index) return false;
    this.reset();
    this.cooldown = now + (old < this.index ? 6000 : 2500);
    return true;
  }
}
