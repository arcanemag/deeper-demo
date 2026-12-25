// Mono PCM for the ten metal-disc samples. Yield between blocks so browsers
// without module workers can use the same synthesis without blocking a win.
export function* coinSamples(sr, start = 0) {
  const len = (sr * .42) | 0;
  for (let v = start; v < 10; v++) {
    const d = new Float32Array(len), f0 = 3100 + v * 340 + Math.random() * 220;
    const parts = [[1, 1, 17], [1.513, .62, 23], [2.27, .46, 31], [2.94, .3, 42], [4.12, .18, 58]]
      .map(([r, amp, dec]) => [f0 * r * (1 + (Math.random() - .5) * .012), amp, dec, Math.random() * 6.2832])
      .filter(q => q[0] < sr * .45);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      let x = 0;
      for (const [f, amp, dec, ph] of parts) x += amp * Math.exp(-dec * t) * Math.sin(6.2832 * f * t + ph);
      if (t < .004) x += (Math.random() * 2 - 1) * (1 - t / .004) * 1.3;
      d[i] = x * Math.min(1, t / .0005) * .3;
      if ((i & 255) === 255) yield null;
    }
    yield d;
  }
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data: sr }) => {
    for (const pcm of coinSamples(sr)) if (pcm) self.postMessage(pcm, [pcm.buffer]);
    self.close();
  };
}
