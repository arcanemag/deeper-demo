// DEEPER — sound.
// A small mixer on the Web Audio API: sampled one-shots (Kenney packs, public domain / CC0 — see
// audio/KENNEY-LICENSE.txt) layered with sounds synthesized here (torch fire, tomb room tone, the rumble
// that grows with depth, the collapse, the win motifs). index.html drives it through window.AUDIO.
//
// Rules built in (see reports/DEEPER game sound effects.md):
//  - the outcome sound is chosen from (return, stake): a celebration only when the return is MORE than
//    the stake, a plain neutral tone when it is at or below it, and the collapse for a loss;
//  - tension reads only public state (depth/heat), never the hidden collapse room;
//  - every result is also shown on screen; sound is never the only signal; one mute control stops it all.
(function () {
  const AC = window.AudioContext || window.webkitAudioContext;
  const DIR = 'audio/sfx/';
  // background music: path of one looping track (mp3/ogg/m4a), or '' for none. It plays on the music bus,
  // drops away during a collapse and stops with the mute button like everything else.
  const MUSIC = 'audio/music/deeper_music_embers_game_v001.wav'; // Previous track: audio/music/osiris_tomb_loop.mp3
  // sound name -> sample files (several = variations, never the same one twice running)
  const FILES = {
    // the run: real footsteps on stone (Fantozzi, CC0, see sfx/steps/STEPS-LICENSE.txt; FLAC, which every iPhone decodes)
    step: ['steps/Fantozzi-StoneL1.flac', 'steps/Fantozzi-StoneR1.flac', 'steps/Fantozzi-StoneL2.flac', 'steps/Fantozzi-StoneR2.flac', 'steps/Fantozzi-StoneL3.flac', 'steps/Fantozzi-StoneR3.flac'],
    // the run itself: one real recording of heavy boots running on a stone floor (Vrymaa, CC0, see sfx/run/RUN-LICENSE.txt)
    run: ['run/boots-run-stone.mp3'],
    stepThud: ['footstep_concrete_000', 'footstep_concrete_001', 'footstep_concrete_002', 'footstep_concrete_003', 'footstep_concrete_004'],
    rock: ['impactMining_000', 'impactMining_001', 'impactMining_002', 'impactMining_003', 'impactMining_004'],
    thud: ['impactPunch_heavy_000', 'impactPunch_heavy_001'],
    body: ['impactSoft_heavy_000', 'impactSoft_heavy_001'],
    tick: ['impactGeneric_light_000', 'impactGeneric_light_001', 'impactGeneric_light_002'],
    wood: ['impactPlank_medium_000'],
    coin: ['chips-collide-1', 'chips-collide-2', 'chips-collide-3', 'chips-collide-4', 'chip-lay-1', 'chip-lay-2', 'chip-lay-3'],
    coins: ['handleCoins', 'handleCoins2', 'chips-stack-1', 'chips-stack-2', 'chips-stack-3'],
    // real coins: a pile landing (splash), handfuls (several), and four lengths of coins pouring
    splash: ['coins/Coins_Pouring_02.mp3', 'coins/Coins_Pouring_10.mp3'], splash2: ['coins/coinsplash.ogg'],
    several: ['coins/Coins_Several_01.mp3', 'coins/Coins_Several_02.mp3', 'coins/Coins_Several_04.mp3', 'coins/Coins_Several_05.mp3', 'coins/Coins_Several_09.mp3', 'coins/Coins_Several_11.mp3'],
    pour0: ['coins/Coins_Pouring_13.mp3'], pour1: ['coins/Coins_Pouring_05.mp3'], pour2: ['coins/Coins_Pouring_06.mp3'], pour3: ['coins/Coins_Pouring_08.mp3'],
    latch: ['metalLatch'], door: ['doorOpen_1'], creak: ['creak1', 'creak2', 'creak3'], cloth: ['cloth1', 'cloth2', 'cloth3'],
    // the interface no longer uses sampled clicks: its sounds are the synthesized instruments below (oud, darbuka, sistrum)
  };
  // the scale the game sings in: D "Phrygian dominant", the mode that reads as ancient Egypt
  const SCALE = [0, 1, 4, 5, 7, 8, 10], ROOT = 293.66;   // D4
  const note = i => ROOT * Math.pow(2, (SCALE[((i % 7) + 7) % 7] + 12 * Math.floor(i / 7)) / 12);

  let ctx = null, master, comp, bus = {}, buf = {}, last = {}, beds = null;
  let muted = false, heat = 0, inRound = false, started = false, lastFeed = 0, collapsedUntil = 0;
  let outcomeUntil = 0, duckUntil = 0, musicOn = false, meter = null;   // outcomeUntil: a result is sounding, so background ticks stay out of its way
  // footfalls in the running recording (seconds into the file) that have at least 1.6 s of clean running after them
  const RUN_STARTS = [1.08, 1.37, 2.06, 2.41, 2.81, 3.14, 3.88, 4.25, 5.29, 5.64, 6.05, 7.01, 7.36, 7.76, 8.10, 8.84, 9.20];
  let lastRun = -1;
  let defBus = 'sfx';             // the bus a sound goes to unless it says otherwise; outcome events switch it while they schedule
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ---------- engine ----------
  function boot() {
    if (ctx || !AC) return;
    try { ctx = new AC(); } catch { return; }
    comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = .004; comp.release.value = .2;
    // a limiter after the compressor: the collapse and the big wins hit hard, and this keeps them from going over full level and distorting
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = .001; lim.release.value = .09;
    master = ctx.createGain(); master.gain.value = muted ? 0 : .9; master.connect(comp).connect(lim).connect(ctx.destination);
    meter = ctx.createAnalyser(); meter.fftSize = 2048; lim.connect(meter);   // level meter for _meter(), not heard
    for (const [name, v] of [['ui', .5], ['sfx', .85], ['hit', .6], ['win', .85], ['amb', .55], ['music', .45]]) { bus[name] = ctx.createGain(); bus[name].gain.value = v; bus[name].connect(master); }
    // the tomb's echo: a stone room made from decaying noise. The collapse goes into it hard, the coins a little.
    try {
      const rev = ctx.createConvolver(), sr = ctx.sampleRate, len = (sr * 2.6) | 0, ir = ctx.createBuffer(2, len, sr);
      for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); let lp = 0; for (let i = 0; i < len; i++) { const t = i / len; lp += ((Math.random() * 2 - 1) - lp) * (.55 - .42 * t); d[i] = lp * Math.pow(1 - t, 2.4); } }
      rev.buffer = ir; const out = ctx.createGain(); out.gain.value = .5; rev.connect(out).connect(master);
      for (const [name, send] of [['hit', .42], ['win', .13]]) { const g = ctx.createGain(); g.gain.value = send; bus[name].connect(g).connect(rev); }
    } catch (e) { /* no convolver: the sounds simply play dry */ }
    load();
    prepareTings();
  }
  async function load() {
    const all = [...new Set(Object.values(FILES).flat())];
    const priority = new Set([...FILES.run, ...FILES.door, ...FILES.latch]);   // the first round's sounds load first
    all.sort((a,b) => Number(priority.has(b))-Number(priority.has(a)));
    async function worker() {
      while (all.length) {
        const f = all.shift();
        try {
          const data = await (await fetch(DIR + (f.includes('.') ? f : f + '.ogg'))).arrayBuffer();
          buf[f] = await new Promise((ok, no) => { const p = ctx.decodeAudioData(data, ok, no); if (p && p.catch) p.catch(no); });
        } catch (e) { /* this browser cannot decode the file: the synthesized layer of each event still plays */ }
      }
    }
    await Promise.all(Array.from({length:4},worker));
  }
  const now = () => ctx.currentTime;
  /** play a sampled sound; returns false if it is not available */
  let sampleVoices = 0;
  function play(name, { vol = 1, rate = 1, vary = .06, at = 0, to = defBus, pan = 0 } = {}) {
    if (!ctx || (sampleVoices >= 48 && to !== 'hit' && to !== 'win')) return false;
    const list = (FILES[name] || []).filter(f => buf[f]); if (!list.length) return false;
    let f = list[(Math.random() * list.length) | 0]; if (list.length > 1 && f === last[name]) f = list[(list.indexOf(f) + 1) % list.length]; last[name] = f;
    const s = ctx.createBufferSource(); s.buffer = buf[f]; s.playbackRate.value = rate * (1 + rnd(-vary, vary));
    const g = ctx.createGain(); g.gain.value = vol;
    let out = g; if (pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; g.connect(p); out = p; }
    s.connect(g); out.connect(bus[to]);
    s.onended = () => { sampleVoices--; s.disconnect(); g.disconnect(); if (out !== g) out.disconnect(); };
    s.start(now() + at); sampleVoices++; return true;
  }
  /** a synthesized note: plucked or held */
  function tone(freq, dur, { type = 'triangle', vol = .2, at = 0, slide = 0, attack = .005, to = defBus, detune = 0 } = {}) {
    if (!ctx) return;
    const t = now() + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t); o.detune.value = detune; if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, slide), t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(bus[to]); o.start(t); o.stop(t + dur + .05);
  }
  let noiseBuf = null;
  function noiseSrc() {
    if (!noiseBuf) { const n = ctx.sampleRate * 2; noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1; }
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.loopStart = Math.random(); return s;
  }
  /** a burst of filtered noise: dust, debris, rumble */
  function noise(dur, { vol = .3, at = 0, type = 'lowpass', freq = 600, q = .7, sweep = 0, attack = .01, to = defBus } = {}) {
    if (!ctx) return;
    const t = now() + at, s = noiseSrc(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q; if (sweep) f.frequency.exponentialRampToValueAtTime(Math.max(30, sweep), t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(bus[to]); s.start(t); s.stop(t + dur + .05);
  }

  // ---------- beds: the music, and a faint drone when the music cannot play ----------
  // The continuous noise beds (torch roar, low room air, the rumble that rose with depth) were removed on 2026-11-30:
  // together they read as a train in the background.
  function startBeds() {
    if (beds || !ctx) return;
    beds = {};
    // a faint drone on the game's root note, heard only if the music track is not playing
    { const d = ctx.createGain(), tr = ctx.createGain(); d.gain.value = .0001; tr.gain.value = 1; d.connect(tr).connect(bus.music);   // tr: a slow swell that multiplies the drone, so a silent drone stays silent
      for (const [fr, v] of [[ROOT / 4, 1], [ROOT / 4 * 1.5, .5], [ROOT / 2 * 1.002, .25]]) { const o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'sine'; o.frequency.value = fr; og.gain.value = v; o.connect(og).connect(d); o.start(); }
      const lfo = ctx.createOscillator(), lg = ctx.createGain(); lfo.frequency.value = .09; lg.gain.value = .25; lfo.connect(lg).connect(tr.gain); lfo.start(); beds.drone = d; }
    startMusic(); applyBeds(1.5);
  }
  let musicEl = null, musicG = null;
  function startMusic() {         // streamed, not decoded up front, so a long track costs no load time
    if (!MUSIC || musicEl || !ctx) return;
    musicEl = new Audio(MUSIC); musicEl.loop = true; musicEl.preload = 'auto';
    musicG = ctx.createGain(); musicG.gain.value = .0001;
    ctx.createMediaElementSource(musicEl).connect(musicG).connect(bus.music);
    // while the track really plays, the synthesized drone steps aside so two tonal beds never fight
    musicEl.addEventListener('playing', () => { musicOn = true; applyBeds(2); });
    musicEl.addEventListener('error', () => { musicOn = false; applyBeds(2); });
    musicEl.play().catch(() => {});
  }
  /** an outcome is sounding: pull the music and drone down by about 12 dB for `sec` seconds */
  function duck(sec) { if (!ctx) return; duckUntil = now() + sec; applyBeds(.08); setTimeout(() => applyBeds(1.2), sec * 1000 + 60); }
  function applyBeds(time = .6) {
    if (!beds) return;
    const t = now(), down = t < collapsedUntil, ducked = t < duckUntil;
    beds.drone.gain.setTargetAtTime(down || musicOn ? .0001 : (inRound ? .075 : .05) * (ducked ? .25 : 1), t, time);
    if (musicG) musicG.gain.setTargetAtTime(down ? .04 : ducked ? .15 : .6, t, down || ducked ? .12 : Math.max(time, 1.2));
  }
  // No background noise generators: the torch crackle (a short hiss about four times a second) and the settling
  // creaks were removed with the noise beds. Behind the game's own sounds there is only the music.

  // ---------- win motifs ----------
  function pluck(i, at, vol = .2, dur = .5) { tone(note(i), dur, { type: 'triangle', vol, at }); tone(note(i) * 2, dur * .6, { type: 'sine', vol: vol * .35, at, detune: 6 }); }

  // ---------- the interface's voices: instruments of an Egyptian ensemble, synthesized, in the game's scale ----------
  /** oud: a plucked string. Bright at the pluck, darkening fast through a closing filter, with the small pitch
   *  bend a plectrum gives */
  function oud(freq, { at = 0, vol = .16, dur = .45, to = 'ui' } = {}) {
    if (!ctx) return;
    const t = now() + at, o = ctx.createOscillator(), o2 = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain(), g2 = ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq * 1.012, t); o.frequency.exponentialRampToValueAtTime(freq, t + .04);
    o2.type = 'triangle'; o2.frequency.setValueAtTime(freq * 2, t); o2.detune.value = 5; g2.gain.value = .25;
    f.type = 'lowpass'; f.Q.value = 2; f.frequency.setValueAtTime(Math.min(9000, freq * 10), t); f.frequency.exponentialRampToValueAtTime(freq * 1.4, t + dur * .6);
    g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .004); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(bus[to]);
    o.start(t); o2.start(t); o.stop(t + dur + .05); o2.stop(t + dur + .05);
  }
  /** darbuka (goblet drum): 'tek' is the dry rim stroke, 'dum' the deep stroke in the middle of the skin */
  function darbuka(kind, { at = 0, vol = .18, to = 'ui' } = {}) {
    if (kind === 'dum') { tone(118, .2, { type: 'sine', vol, at, slide: 72, attack: .003, to }); noise(.04, { vol: vol * .35, freq: 380, at, attack: .001, to }); }
    else { noise(.04, { vol, type: 'bandpass', freq: 3300, q: 1.4, at, attack: .001, to }); tone(820, .045, { type: 'sine', vol: vol * .3, at, slide: 610, attack: .001, to }); }
  }
  /** zill: one small finger cymbal (or one disc of a sistrum): partials out of tune with each other, ringing briefly */
  function zill(at, vol, rate = 1, to = 'ui', dur = .32) {
    for (const [r, v] of [[1, 1], [2.76, .45], [5.4, .2]]) tone(2300 * rate * r, dur / Math.pow(r, .4), { type: 'sine', vol: vol * v, at, attack: .001, to });
    noise(.018, { vol: vol * .45, type: 'highpass', freq: 6500, at, attack: .001, to });
  }
  /** sistrum: the temple rattle, a few discs jingling on their rods one after another */
  function sistrum({ at = 0, vol = .09, rate = 1, hits = 3, to = 'ui' } = {}) {
    for (let k = 0; k < hits; k++) zill(at + k * rnd(.024, .036), vol * (1 - k * .25), rate * rnd(.97, 1.03), to, .16);
  }
  /** the acknowledgement of a committed choice (cash out, escape): two oud strings, root then fifth; never a fanfare */
  function oudConfirm(vol = .15) { oud(note(0), { vol }); oud(note(4), { vol: vol * .8, at: .035 }); }
  // Coins. Each "ting" is a small metal disc ringing: a few partials that are not in tune with each other, dying fast,
  // with the click of metal on metal at the front. Ten of them are computed once and then played like samples.
  const tings = [], pendingTings = [];
  // boot runs once per context. Publish completed buffers only. Capture the
  // requested start time and bus if a win beats the first worker message.
  function publishTing(pcm) {
    const b = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
    b.copyToChannel(pcm, 0);
    tings.push(b);
    for (const args of pendingTings) playTing(...args);
    pendingTings.length = 0;
  }
  let synthFailed = false;
  function prepareTings() {
    let worker;
    async function fallback() {
      if (worker) {
        worker.onmessage = worker.onerror = null;
        worker.terminate();
      }
      try {
        const { coinSamples } = await import('./coin-synth.js?v=1');
        const samples = coinSamples(ctx.sampleRate, tings.length);
        let deadline = performance.now() + 2;
        for (const pcm of samples) {
          if (pcm) publishTing(pcm);
          if (performance.now() >= deadline) {
            await new Promise(resolve => setTimeout(resolve, 0));
            deadline = performance.now() + 2;
          }
        }
      } catch {
        // The recorded coins and other win layers still play offline.
        synthFailed = true;
        pendingTings.length = 0;
      }
    }
    try {
      worker = new Worker('./coin-synth.js?v=1', { type: 'module' });
      worker.onmessage = ({ data }) => publishTing(data);
      worker.onerror = fallback;
      worker.postMessage(ctx.sampleRate);
    } catch { fallback(); }
  }
  function ting(at, vol, pan, rate) {
    if (!ctx) return;
    const when = now() + Math.max(0, at);
    if (!tings.length) { if (!synthFailed) pendingTings.push([when, vol, pan, rate, defBus]); return; }
    playTing(when, vol, pan, rate, defBus);
  }
  function playTing(when, vol, pan, rate, to) {
    const s = ctx.createBufferSource(); s.buffer = tings[(Math.random() * tings.length) | 0]; s.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = vol; let out = g; if (ctx.createStereoPanner) { const pn = ctx.createStereoPanner(); pn.pan.value = pan; g.connect(pn); out = pn; }
    s.connect(g); out.connect(bus[to]); s.start(Math.max(now(), when));
  }
  // A long recording (coins pouring) played from `offset` for `dur` seconds, faded in and out. The ones still
  // sounding are remembered so a new round or a collapse can fade them away.
  let pours = [];
  function pour(name, { vol = 1, at = 0, offset = 0, dur = 2, pan = 0, rate = 1, fadeOut = .6 } = {}) {
    if (!ctx) return false; const list = (FILES[name] || []).filter(f => buf[f]); if (!list.length) return false;
    const b = buf[list[(Math.random() * list.length) | 0]], t = now() + at, d = Math.min(dur, (b.duration - offset) / rate);
    const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = b; s.playbackRate.value = rate;
    g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .04); g.gain.setValueAtTime(vol, t + Math.max(.05, d - fadeOut)); g.gain.exponentialRampToValueAtTime(.0001, t + d);
    let out = g; if (pan && ctx.createStereoPanner) { const pn = ctx.createStereoPanner(); pn.pan.value = pan; g.connect(pn); out = pn; }
    s.connect(g); out.connect(bus[defBus]); s.start(t, offset); s.stop(t + d + .05);
    const item = { g, end: t + d }; pours.push(item); pours = pours.filter(x => x.end > now() - .1); return true;
  }
  // A new round or a collapse ends a win that is still sounding: the pours fade, and the whole win bus closes so the
  // coins already scheduled after this moment stay silent. The next win opens the bus again.
  function stopPours(fade = .18) {
    pendingTings.length = 0;
    if (!ctx) return; const t = now();
    for (const x of pours) if (x.end > t) { try { x.g.gain.cancelScheduledValues(t); x.g.gain.setTargetAtTime(.0001, t, fade / 3); } catch (e) { } }
    pours = []; try { bus.win.gain.cancelScheduledValues(t); bus.win.gain.setTargetAtTime(.0001, t, fade / 3); } catch (e) { }
  }
  /**
   * The win. level 0..3 = the game mode it was won on (EASY, MEDIUM, HARD, HARDCORE): a riskier mode gets a bigger,
   * longer pour. A hard splash as the pile lands, then real coins pouring without a break for `len` seconds,
   * with handfuls landing on top and a bright ring over it.
   */
  const WIN_LEN = [2.0, 3.4, 4.9, 6.6];
  function coinsWin(level, at = 0) {
    const L = Math.max(0, Math.min(3, level | 0)), len = WIN_LEN[L], punch = [.8, 1, 1.15, 1.3][L];
    // the splash
    play('splash', { vol: [.7, .85, 1, 1][L], at }); play('splash2', { vol: .7 * punch, at: at + .02, pan: .3 }); if (L >= 2) play('splash', { vol: .8, at: at + .09, pan: -.5, rate: .93 });
    for (let i = 0; i < [6, 9, 13, 17][L]; i++) ting(at + Math.random() * .07, rnd(.4, .75) * punch, rnd(-.9, .9), rnd(.8, 1.25));
    noise(.14, { vol: .18 * punch, type: 'bandpass', freq: 6500, q: .6, at, attack: .002 }); play('body', { vol: .35 * punch, at, rate: 1.3 });
    // the pour: one unbroken stream; the two biggest modes get a second stream on the other side
    pour('pour' + L, { vol: [.8, .9, 1, 1][L], at: at + .08, offset: [0, .5, .4, 1.5][L], dur: len, pan: L >= 2 ? -.3 : 0 });
    if (L >= 2) pour('pour' + (L - 1), { vol: .6, at: at + .45, offset: .3, dur: len - .5, pan: .45, rate: 1.05 });
    // handfuls landing on top, and the ring of single coins
    for (let i = 0; i < [1, 3, 6, 10][L]; i++) play('several', { vol: rnd(.35, .6), at: at + .25 + Math.random() * (len - .8), pan: rnd(-.8, .8), rate: rnd(.92, 1.1) });
    for (let i = 0; i < [8, 16, 28, 42][L]; i++) { const t = at + .1 + Math.pow(Math.random(), 1.3) * (len - .5); ting(t, rnd(.18, .4) * (1 - .4 * (t - at) / len), rnd(-1, 1), rnd(.75, 1.4)); }
  }
  /** n coins over `span` seconds: a hard splash as the first handful lands at once, then a shower that thins out, coins bouncing */
  function coinsBurst(n, span, at = 0, punch = 1) {
    const hit = Math.min(n, Math.round(6 + n * .22));
    for (let i = 0; i < hit; i++) ting(at + Math.random() * .07, rnd(.5, .9) * punch, rnd(-.9, .9), rnd(.8, 1.25));
    noise(.14, { vol: .2 * punch, type: 'bandpass', freq: 6500, q: .6, at, attack: .002 }); noise(.32, { vol: .08 * punch, type: 'highpass', freq: 8000, at: at + .02, attack: .01 });
    play('body', { vol: .35 * punch, at, rate: 1.3 });                                                    // the weight of the pile landing
    for (let i = hit; i < n; i++) {
      const t = at + .06 + Math.pow(Math.random(), 1.8) * span, v = rnd(.25, .6) * (1 - .5 * (t - at) / (span + .1)), pn = rnd(-1, 1), r = rnd(.75, 1.4);
      ting(t, v, pn, r); if (Math.random() < .45) { const gap = rnd(.05, .11); ting(t + gap, v * .55, pn, r * 1.02); if (Math.random() < .5) ting(t + gap * 1.7, v * .3, pn, r * 1.04); }
    }
    for (let i = 0; i < n * .35; i++) play('coin', { vol: rnd(.15, .35), rate: rnd(1.2, 1.8), at: at + Math.pow(Math.random(), 1.5) * span, pan: rnd(-.8, .8) });   // the clack under the ring
    play('coins', { vol: .75, at: at + .02 }); play('coins', { vol: .6, at: at + span * .35, rate: 1.12 }); if (span > 1.2) play('coins', { vol: .5, at: at + span * .7, rate: .95 });
  }
  function winMotif(mult, at) {
    if (mult < 2) { [7, 9, 11].forEach((n, k) => pluck(n, at + k * .09, .2)); }
    else if (mult < 10) { [7, 9, 11, 14].forEach((n, k) => pluck(n, at + k * .1, .22)); pluck(7, at + .42, .16, .9); pluck(11, at + .42, .14, .9); }
    else if (mult < 50) { [7, 8, 9, 11, 12, 14].forEach((n, k) => pluck(n, at + k * .09, .22)); [7, 11, 14, 18].forEach(n => pluck(n, at + .62, .17, 1.4)); noise(1.2, { vol: .05, type: 'highpass', freq: 6000, at: at + .6, attack: .05 }); }
    else { [7, 8, 9, 11, 12, 14, 15, 16, 18].forEach((n, k) => pluck(n, at + k * .085, .22)); for (let r = 0; r < 3; r++)[7, 11, 14, 18, 21].forEach(n => pluck(n, at + .85 + r * .55, .16 - r * .03, 1.6)); noise(2.4, { vol: .06, type: 'highpass', freq: 6000, at: at + .8, attack: .08 }); }
  }

  // ---------- the game's events ----------
  const A = {
    get ready() { return !!ctx; },
    /** testing aid: is the sound engine running, and how many sample files decoded */
    _stats() { return { state: ctx ? ctx.state : 'none', loaded: Object.keys(buf).length, wanted: new Set(Object.values(FILES).flat()).size, muted, heat, inRound, music: musicEl ? { paused: musicEl.paused, time: musicEl.currentTime, duration: musicEl.duration, error: musicEl.error && musicEl.error.code, gain: musicG.gain.value } : null }; },
    /** testing aid: peak and RMS of the final output over the last ~43 ms, in dBFS */
    _meter() { if (!meter) return null; const d = new Float32Array(meter.fftSize); meter.getFloatTimeDomainData(d); let pk = 0, sq = 0; for (const v of d) { pk = Math.max(pk, Math.abs(v)); sq += v * v; } const db = x => +(20 * Math.log10(Math.max(x, 1e-6))).toFixed(1); return { peak: db(pk), rms: db(Math.sqrt(sq / d.length)) }; },
    /** testing aid (sounds.html): switch the music off to hear the effects alone */
    _music(on) { if (ctx) bus.music.gain.setTargetAtTime(on ? .45 : 0, now(), .05); },
    /** call from the first click or key press: browsers keep sound off until the player acts */
    unlock() { boot(); if (!ctx) return; if (ctx.state !== 'running') ctx.resume().catch(() => {}); if (!started) { started = true; startBeds(); } },
    setMuted(m) { muted = m; if (ctx) master.gain.setTargetAtTime(m ? 0 : .9, now(), .03); },
    setHeat(h) { heat = Math.max(0, Math.min(1, h || 0)); applyBeds(.8); },
    setRound(on) { inRound = on; if (!on) heat = 0; applyBeds(.5); },

    /** any button: a soft rim stroke on the darbuka */
    tap() { darbuka('tek', { vol: .14 }); },
    /** a switch (turbo, sound): higher for on, lower for off, so the direction is audible */
    toggle(on = true) { sistrum({ rate: on ? 1.15 : .82, hits: on ? 3 : 2 }); },
    /** stake changed: the pitch follows the stake level. moved=false means the press did nothing (already at the limit) */
    bet(idx, max, moved = true) { if (!moved) return A.denied(); oud(note(idx - 2), { vol: .17, dur: .38 }); },
    /** the press was refused (not enough balance, control locked): short, low, neutral; never a win or loss sound */
    denied() { darbuka('dum', { vol: .13 }); },
    /** a panel opens or closes (help, verify) */
    card(open) { const [a, b] = open ? [4, 7] : [7, 4]; oud(note(a), { vol: .1, dur: .35 }); oud(note(b), { vol: .1, dur: .4, at: .07 }); },
    /** a toast with plain information (credits topped up) */
    notify() { zill(0, .06, .9); },
    /** the result card is dismissed: the same plain click after a win or a loss, nothing that invites another round */
    dismiss() { A.tap(); },

    /** PLAY: the stake is committed — a stone latch, the torch flares */
    roundStart() { stopPours(); play('latch', { vol: .5, rate: .8 }); play('door', { vol: .25, rate: .7, at: .05 }); tone(ROOT / 2, .5, { type: 'sawtooth', vol: .05, slide: ROOT / 2 * 1.5 }); noise(.5, { vol: .07, type: 'bandpass', freq: 500, sweep: 1400, attack: .05 }); },
    /** GO DEEPER pressed: immediate confirm, then the run */
    deeperPress() { darbuka('dum', { vol: .2 }); darbuka('tek', { vol: .13, at: .09 }); play('cloth', { vol: .3 }); noise(.35, { vol: .06, type: 'bandpass', freq: 700, sweep: 1600, attack: .08 }); },
    // Loud enough to sit above the music: at the old level (.3 to .42) a step measured about 2 dB under the track and
    // could not be heard; at this level it is about 6 dB over it.
    // A heavy running step is two real recordings together: a boot landing on stone (nearly all of it above 1 kHz, so a
    // phone speaker carries it; measured about 18 dB over the music in that range) and under it the low concrete thud
    // (almost nothing above 500 Hz: the weight, heard on headphones and PC speakers, silent on a phone).
    step() {
      const a = play('step', { vol: rnd(.32, .42), rate: rnd(.86, .96), pan: rnd(-.15, .15) }), b = play('stepThud', { vol: rnd(.5, .65), rate: rnd(.9, 1.02) });
      if (!a && !b) tone(170, .06, { type: 'sine', vol: .1, slide: 90 });
    },
    /** the run to the next room, `sec` seconds long: a stretch of the real recording of boots running on stone, starting
     *  on a footfall. Nearly all of its sound is above 500 Hz, so a phone speaker carries it (measured about 16 dB over
     *  the music above 1 kHz). Until the recording has loaded, single steps are played instead. */
    run(sec = 1.25) {
      const b = buf[FILES.run[0]];
      if (!ctx || !b) { for (let t = 0; t < sec; t += .17) setTimeout(() => A.step(), t * 1000); return; }
      let off = RUN_STARTS[(Math.random() * RUN_STARTS.length) | 0]; if (off === lastRun) off = RUN_STARTS[(RUN_STARTS.indexOf(off) + 1) % RUN_STARTS.length]; lastRun = off;
      const s = ctx.createBufferSource(), g = ctx.createGain(), t = now(); s.buffer = b; s.playbackRate.value = rnd(1.03, 1.09);
      g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(1.4, t + .02); g.gain.setValueAtTime(1.4, t + sec - .1); g.gain.linearRampToValueAtTime(.0001, t + sec + .12);
      s.connect(g).connect(bus.sfx); s.start(t, Math.max(0, off - .04)); s.stop(t + sec + .15);
    },
    /** a room survived: one more step up a ladder of notes that never comes to rest */
    roomCleared(n) { const i = Math.min(n - 1, 13); pluck(i, 0, .15, .35); play('tick', { vol: .35, rate: 1 + i * .03 }); },
    /** a pebble drops from the ceiling */
    pebble(big) { play('rock', { vol: big ? .3 : rnd(.08, .2), rate: big ? rnd(.9, 1.1) : rnd(1.5, 2.3), pan: rnd(-.8, .8) }); if (big) noise(.5, { vol: .04, type: 'bandpass', freq: 3000, attack: .05 }); },

    /** the vault comes down. cardAt = seconds until the result card appears */
    collapse(cardAt = 1.75) {
      if (!ctx) return;
      stopPours(); collapsedUntil = now() + 6; outcomeUntil = now() + cardAt + 1; applyBeds(.15); defBus = 'hit';
      bus.hit.gain.setValueAtTime(.72, now());
      // a low tone pushed through distortion: the weight is felt on big speakers and still heard on a phone
      const shaped = (freq, slideTo, dur, vol, at, drive) => {
        const t = now() + at, o = ctx.createOscillator(), pre = ctx.createGain(), ws = ctx.createWaveShaper(), g = ctx.createGain(), c = new Float32Array(1024);
        for (let i = 0; i < 1024; i++) c[i] = Math.tanh((i / 512 - 1) * drive); ws.curve = c;
        o.type = 'sine'; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
        pre.gain.setValueAtTime(1, t); pre.gain.exponentialRampToValueAtTime(.05, t + dur);
        g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
        o.connect(pre).connect(ws).connect(g).connect(bus.hit); o.start(t); o.stop(t + dur + .05);
      };
      // the crack: stone splitting overhead
      play('rock', { vol: 1, rate: .5 }); play('rock', { vol: .8, rate: .72, at: .03, pan: -.5 });
      noise(.12, { vol: .7, type: 'highpass', freq: 2200, attack: .001 }); noise(.3, { vol: .4, type: 'bandpass', freq: 1100, q: .8, attack: .002 }); shaped(190, 45, .22, .55, 0, 8);
      // the boom: the ceiling lets go
      shaped(62, 24, 1.9, .75, .07, 5); shaped(96, 34, 1.1, .4, .1, 9);
      noise(2.2, { vol: .7, freq: 700, sweep: 90, at: .07, attack: .02 }); noise(1.4, { vol: .38, type: 'bandpass', freq: 320, q: .9, at: .07, attack: .02 });
      // the fall: blocks landing, thick at first, then spaced out
      for (const t0 of [.3, .42, .55, .66, .8, .92, 1.05, 1.22, 1.4, 1.55, 1.75, 1.95, 2.2, 2.5, 2.85, 3.2]) {
        const t = t0 + rnd(-.04, .04), big = Math.random() < .45, v = (big ? rnd(.75, 1) : rnd(.45, .7)) * (1 - .35 * t0 / 3.2);
        play('rock', { vol: v, rate: big ? rnd(.34, .48) : rnd(.5, .72), at: t, pan: rnd(-.8, .8) }); play('thud', { vol: v * .6, rate: rnd(.45, .7), at: t });
        noise(big ? .16 : .09, { vol: v * .3, type: 'bandpass', freq: rnd(900, 2600), q: .7, at: t, attack: .002 }); if (big) shaped(rnd(52, 70), 28, .4, .38 * v, t, 6);
      }
      // rubble sliding and small stones skittering
      for (let i = 0; i < 22; i++) { const t = .5 + Math.pow(Math.random(), .8) * 3.2; play('rock', { vol: rnd(.12, .3) * (1 - .5 * (t - .5) / 3.2), rate: rnd(1.3, 2.4), at: t, pan: rnd(-1, 1) }); }
      noise(3.2, { vol: .2, type: 'bandpass', freq: 2400, q: .5, sweep: 800, at: .25, attack: .25 });
      play('body', { vol: .6, at: .55 }); play('wood', { vol: .4, at: .78, rate: .8 }); play('tick', { vol: .25, at: .95, rate: .7 });   // he falls; the torch clatters
      noise(2.6, { vol: .07, type: 'highpass', freq: 5000, at: 2.4, attack: .7 });                                                  // dust settling
      tone(196, .5, { type: 'sine', vol: .12, slide: 147, at: cardAt });                                                           // the result: one plain low tone
      defBus = 'sfx';
      setTimeout(() => applyBeds(1.5), 6100);
    },
    /**
     * ESCAPE pressed. A celebration plays only if he takes home more than the stake; at or below it, a plain tone.
     * Its size follows the game mode (level 0..3 = EASY..HARDCORE), not the multiplier.
     */
    escape(ret, stake, cardAt = .95, level = 1) {
      if (!ctx) return;
      oudConfirm();
      if (!(ret > stake)) { outcomeUntil = now() + cardAt + .5; tone(note(4), .25, { type: 'sine', vol: .12, at: cardAt }); return; }
      pluck(7, 0, .14, .3);                                              // the ladder comes home to its root note: wins only
      const L = Math.max(0, Math.min(3, level | 0)), len = WIN_LEN[L];
      outcomeUntil = now() + Math.max(cardAt + [.6, 1.2, 2.2, 3.4][L], len + .2);
      duck(len + .3);                                                    // the music steps back while the coins pour
      bus.win.gain.setValueAtTime([.88, 1, 1.12, 1.2][L], now()); defBus = 'win';
      coinsWin(L, .1);
      winMotif([1.5, 5, 30, 200][L], cardAt);                            // the melody grows with the mode as well
      defBus = 'sfx';
    },
    /**
     * One of two bets is taken out while the round goes on. A plain confirm; coins only once what has been
     * paid out already beats the whole round's stake, so a take at or below the total stake is never celebrated.
     */
    take(paid, stake) { if (!ctx) return; oudConfirm(.14); if (paid > stake) { bus.win.gain.setValueAtTime(.5, now()); defBus = 'win'; coinsBurst(8, .5, .05); defBus = 'sfx'; } },
    jackpot() { if (!ctx) return; outcomeUntil = now() + 4; duck(4); bus.win.gain.setValueAtTime(1, now()); for (let k = 0; k < 14; k++) pluck(7 + k, k * .08, .2, .5); for (let r = 0; r < 4; r++)[7, 11, 14, 18, 21].forEach(n => pluck(n, 1.2 + r * .6, .17, 1.8)); coinsBurst(80, 3, .2); },
    /** another player's result in the live feed: barely there, and never more than a few a second */
    feedTick() { if (!ctx || now() - lastFeed < .35 || now() < outcomeUntil) return; lastFeed = now(); zill(0, .015, rnd(1.1, 1.4), 'ui', .2); },
  };

  // the first gesture anywhere turns sound on; keep listening, because phones suspend it again
  for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, () => A.unlock(), { passive: true });
  document.addEventListener('visibilitychange', () => { if (!ctx) return; if (document.hidden) { ctx.suspend().catch(() => {}); if (musicEl) musicEl.pause(); } else { ctx.resume().catch(() => {}); if (musicEl) musicEl.play().catch(() => {}); } });
  window.AUDIO = A;
})();
