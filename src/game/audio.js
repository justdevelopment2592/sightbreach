/**
 * 100% offline procedural Web Audio synthesizer for futuristic tactical laser/plasma SFX.
 * Multi-layered synthesis (sub-bass kinetic punch + resonant laser beam sweep + ionized air crack + saturation).
 */
export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuffer = null;
    this.driveCurve = null;
    this.buffers = {
      reload: null,
      shotgun: null,
      rifle: null,
      rifleReload: null
    };
    this._rawAudio = {};
    this._rifleSliceIdx = 0;
    this._prefetchCustomSamples();
  }

  _prefetchCustomSamples() {
    const urls = {
      reload: './assets/audio/reload.mp3',
      shotgun: './assets/audio/shotgun.mp3',
      rifle: './assets/audio/rifle.mp3',
      rifleReload: './assets/audio/rifle_reload.mp3'
    };
    for (const [key, url] of Object.entries(urls)) {
      fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((arr) => {
          if (!arr) return;
          this._rawAudio[key] = arr;
          if (this.ctx) {
            this._decodeSample(key, arr);
          }
        })
        .catch(() => { });
    }
  }

  _decodeSample(key, arrayBuf) {
    if (!this.ctx || !arrayBuf || this.buffers[key]) return;
    // Slice a copy so decodeAudioData never detaches the stored buffer if retried
    this.ctx
      .decodeAudioData(arrayBuf.slice(0))
      .then((decoded) => {
        this.buffers[key] = decoded;
      })
      .catch(() => { });
  }

  _playSample(key, volume = 0.65, pitchJitter = 0.03, offset = 0, duration = null, delay = 0) {
    const buf = this.buffers[key];
    if (!buf || !this.ctx || this.muted || volume <= 0.02) return false;
    const now = this.ctx.currentTime + Math.max(0, delay);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    if (pitchJitter > 0) {
      src.playbackRate.value = 1 + (Math.random() * 2 - 1) * pitchJitter;
    }
    const gain = this.ctx.createGain();
    const targetGain = Math.min(1.25, volume);
    gain.gain.setValueAtTime(targetGain, now);
    if (duration !== null && duration > 0.05) {
      // Smooth short fade-out at end of slice so single taps & rapid sprays never click!
      const fadeStart = now + Math.max(0.02, duration - 0.045);
      gain.gain.setValueAtTime(targetGain, fadeStart);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    }
    src.connect(gain);
    gain.connect(this.ctx.destination);
    if (duration !== null) {
      src.start(now, Math.max(0, offset), duration + 0.01);
    } else {
      src.start(now, Math.max(0, offset));
    }
    return true;
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.noiseBuffer = this._createNoiseBuffer();
      this.driveCurve = this._createDriveCurve(28);
      for (const [key, arr] of Object.entries(this._rawAudio)) {
        this._decodeSample(key, arr);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => { });
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }

  _createNoiseBuffer() {
    const length = this.ctx.sampleRate * 1.2;
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  _createDriveCurve(amount = 24) {
    const n = 2048;
    const curve = new Float32Array(n);
    const deg = Math.PI / 180;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + amount) * x * 20 * deg) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  playGunshot(type = 'pistol', volume = 0.35) {
    this.playShot(type, volume);
  }

  playShot(type = 'pistol', volume = 0.35) {
    if (this.muted || !this.ctx || volume <= 0.02) return;

    // Use custom uploaded real Shotgun SFX for BREACHER-12 (SHORT) and K-9 Pistol!
    if ((type === 'shotgun' || type === 'pistol') && this._playSample('shotgun', volume * (type === 'pistol' ? 1.45 : 1.65), 0.035)) {
      return;
    }

    // Use custom uploaded real Rifle SFX for KOBRA-76 (MEDIUM) — crisp per-shot transient slices
    // cycling cleanly through real shots so single taps & full-auto sprays sound punchy with zero mud!
    if (type === 'rifle' && this.buffers.rifle) {
      const offsets = [0.085, 0.32, 0.56, 0.8, 1.04, 1.28, 2.15];
      const off = offsets[this._rifleSliceIdx % offsets.length];
      this._rifleSliceIdx++;
      const dur = off >= 2.1 ? 0.34 : 0.19;
      if (this._playSample('rifle', volume * 1.35, 0.025, off, dur)) {
        return;
      }
    }

    const now = this.ctx.currentTime;
    // Slight per-shot pitch variance so rapid fire feels alive and organic
    const pitchVar = 0.96 + Math.random() * 0.08;

    const presets = {
      // SHORT: Suppressed stealth ion sidearm (tight crisp zap + muted thump)
      pistol: {
        dur: 0.11,
        laserStart: 2250,
        laserEnd: 340,
        laserQ: 5.5,
        laserGain: 0.42,
        subStart: 210,
        subEnd: 52,
        subGain: 0.48,
        crackFreq: 3400,
        crackGain: 0.34,
        tailFreq: 0
      },
      // SHORT: High-ROF rapid pulse-laser PDW
      smg: {
        dur: 0.085,
        laserStart: 2750,
        laserEnd: 460,
        laserQ: 6.2,
        laserGain: 0.44,
        subStart: 230,
        subEnd: 62,
        subGain: 0.44,
        crackFreq: 3800,
        crackGain: 0.38,
        tailFreq: 0
      },
      // MEDIUM: Heavy cyan energy-core plasma rifle (Valorant Ion / Prime Vandal style!)
      rifle: {
        dur: 0.155,
        laserStart: 3150,
        laserEnd: 240,
        laserQ: 5.8,
        laserGain: 0.56,
        subStart: 195,
        subEnd: 42,
        subGain: 0.68,
        crackFreq: 2900,
        crackGain: 0.52,
        tailFreq: 1480
      },
      // MEDIUM: Wide scatter plasma blast cannon
      shotgun: {
        dur: 0.25,
        laserStart: 1850,
        laserEnd: 115,
        laserQ: 3.8,
        laserGain: 0.62,
        subStart: 155,
        subEnd: 32,
        subGain: 0.88,
        crackFreq: 1800,
        crackGain: 0.72,
        tailFreq: 860
      },
      // LONG: Hyper-velocity sci-fi railgun beam cannon
      sniper: {
        dur: 0.38,
        laserStart: 4400,
        laserEnd: 140,
        laserQ: 7.2,
        laserGain: 0.68,
        subStart: 160,
        subEnd: 26,
        subGain: 0.95,
        crackFreq: 2400,
        crackGain: 0.74,
        tailFreq: 2600
      }
    };
    const p = presets[type] || presets.pistol;

    // Master soft-clip saturator bus for realistic high-energy firearm bite
    const bus = this.ctx.createGain();
    bus.gain.setValueAtTime(Math.min(1.0, volume * 1.15), now);

    const shaper = this.ctx.createWaveShaper();
    shaper.curve = this.driveCurve;
    shaper.oversample = '2x';
    bus.connect(shaper);
    shaper.connect(this.ctx.destination);

    // -----------------------------------------------------------------------
    // Layer 1: Heavy Sub-Bass Kinetic Plasma Punch (gives real firearm weight)
    // -----------------------------------------------------------------------
    const subOsc = this.ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(p.subStart * pitchVar, now);
    subOsc.frequency.exponentialRampToValueAtTime(p.subEnd, now + p.dur * 0.72);

    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(p.subGain, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + p.dur * 0.85);

    subOsc.connect(subGain);
    subGain.connect(bus);
    subOsc.start(now);
    subOsc.stop(now + p.dur);

    // -----------------------------------------------------------------------
    // Layer 2: Dual-Harmonic Resonant Laser Beam Sweep (signature sci-fi crack)
    // -----------------------------------------------------------------------
    const laserFilter = this.ctx.createBiquadFilter();
    laserFilter.type = 'bandpass';
    laserFilter.Q.setValueAtTime(p.laserQ, now);
    laserFilter.frequency.setValueAtTime(p.laserStart * pitchVar, now);
    laserFilter.frequency.exponentialRampToValueAtTime(p.laserEnd * 1.35, now + p.dur * 0.78);

    const laserGain = this.ctx.createGain();
    laserGain.gain.setValueAtTime(0.001, now);
    laserGain.gain.linearRampToValueAtTime(p.laserGain, now + 0.004);
    laserGain.gain.exponentialRampToValueAtTime(0.001, now + p.dur * 0.92);

    const oscA = this.ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(p.laserStart * pitchVar, now);
    oscA.frequency.exponentialRampToValueAtTime(p.laserEnd, now + p.dur * 0.7);

    const oscB = this.ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(p.laserStart * 1.495 * pitchVar, now);
    oscB.frequency.exponentialRampToValueAtTime(p.laserEnd * 0.74, now + p.dur * 0.65);

    oscA.connect(laserFilter);
    oscB.connect(laserFilter);
    laserFilter.connect(laserGain);
    laserGain.connect(bus);

    oscA.start(now);
    oscB.start(now);
    oscA.stop(now + p.dur);
    oscB.stop(now + p.dur);

    // -----------------------------------------------------------------------
    // Layer 3: Superheated Ionized Air Crack (crisp high-energy transient snap)
    // -----------------------------------------------------------------------
    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const hp = this.ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(p.crackFreq * pitchVar, now);
      hp.frequency.exponentialRampToValueAtTime(Math.max(420, p.crackFreq * 0.28), now + p.dur * 0.85);
      hp.Q.value = 1.15;

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(p.crackGain, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + p.dur * 0.88);

      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(bus);
      noise.start(now);
      noise.stop(now + p.dur);
    }

    // -----------------------------------------------------------------------
    // Layer 4: Energy Core Capacitor Whine Tail (Rifle / Shotgun / Railgun)
    // -----------------------------------------------------------------------
    if (p.tailFreq > 0) {
      const tailOsc = this.ctx.createOscillator();
      tailOsc.type = 'sine';
      tailOsc.frequency.setValueAtTime(p.tailFreq * pitchVar, now + 0.012);
      tailOsc.frequency.exponentialRampToValueAtTime(p.tailFreq * 0.36, now + p.dur);

      const tailGain = this.ctx.createGain();
      tailGain.gain.setValueAtTime(0.001, now);
      tailGain.gain.linearRampToValueAtTime(0.14, now + 0.018);
      tailGain.gain.exponentialRampToValueAtTime(0.001, now + p.dur);

      tailOsc.connect(tailGain);
      tailGain.connect(bus);
      tailOsc.start(now + 0.01);
      tailOsc.stop(now + p.dur + 0.01);
    }
  }

  playHitmarker() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Crisp crystalline sci-fi energy hit confirm
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(2150, now);
    osc.frequency.exponentialRampToValueAtTime(1120, now + 0.042);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.052);
  }

  playShotgunPump(volume = 0.28) {
    if (this.muted || !this.ctx || volume <= 0.02) return;
    // Skip synthetic pump beep when custom shotgun.mp3 sample is loaded (already has full blast & action!)
    if (this.buffers.shotgun) return;
    const now = this.ctx.currentTime;
    // Two-stroke futuristic magnetic pump-action rack ("chk-chkk")
    const strokes = [
      { delay: 0.0, f0: 540, f1: 310, dur: 0.075 },
      { delay: 0.145, f0: 420, f1: 760, dur: 0.085 }
    ];
    for (const s of strokes) {
      const t = now + s.delay;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(s.f0, t);
      osc.frequency.exponentialRampToValueAtTime(s.f1, t + s.dur);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(volume * 0.45, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + s.dur + 0.01);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + s.dur + 0.015);

      if (this.noiseBuffer) {
        const n = this.ctx.createBufferSource();
        n.buffer = this.noiseBuffer;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(s.f1 * 3.2, t);
        bp.Q.value = 3.2;
        const ng = this.ctx.createGain();
        ng.gain.setValueAtTime(volume * 0.55, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + s.dur);
        n.connect(bp);
        bp.connect(ng);
        ng.connect(this.ctx.destination);
        n.start(t);
        n.stop(t + s.dur + 0.01);
      }
    }
  }

  playSniperBolt(volume = 0.26) {
    if (this.muted || !this.ctx || volume <= 0.02) return;
    const now = this.ctx.currentTime;
    // Crisp high-tech Ion Operator bolt draw + magnetic chamber lock
    const steps = [
      { delay: 0.0, f0: 980, f1: 520, dur: 0.08 },
      { delay: 0.18, f0: 620, f1: 1280, dur: 0.095 }
    ];
    for (const s of steps) {
      const t = now + s.delay;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(s.f0, t);
      osc.frequency.exponentialRampToValueAtTime(s.f1, t + s.dur);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(volume * 0.42, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + s.dur + 0.015);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + s.dur + 0.02);
    }
  }

  playReload(volumeOrWeapon = 0.72, weaponId = null) {
    if (this.muted || !this.ctx) return;
    const wid = typeof volumeOrWeapon === 'string' ? volumeOrWeapon : weaponId;
    const volume = typeof volumeOrWeapon === 'number' ? volumeOrWeapon : 0.72;

    // Use custom uploaded Rifle Reload sequence synced to KOBRA-76's 1.95s reload!
    if (wid === 'rifle' && this.buffers.rifleReload) {
      // Mag-out click (1.20s) + crisp mag-in & double bolt-rack finish (7.18s..8.65s)
      this._playSample('rifleReload', volume * 1.15, 0.015, 1.2, 0.36, 0);
      this._playSample('rifleReload', volume * 1.15, 0.015, 7.18, 1.48, 0.45);
      return;
    }

    // Use custom uploaded real Reload SFX across all other weapons!
    if (this._playSample('reload', volume, 0.02)) {
      return;
    }
    const now = this.ctx.currentTime;
    // Magnetic cell lock click + ascending plasma core charge hum
    const click = this.ctx.createOscillator();
    click.type = 'triangle';
    click.frequency.setValueAtTime(680, now);
    click.frequency.exponentialRampToValueAtTime(290, now + 0.05);
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.12, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    click.connect(cg);
    cg.connect(this.ctx.destination);
    click.start(now);
    click.stop(now + 0.06);

    const charge = this.ctx.createOscillator();
    charge.type = 'sine';
    charge.frequency.setValueAtTime(340, now + 0.11);
    charge.frequency.exponentialRampToValueAtTime(1040, now + 0.25);
    const chg = this.ctx.createGain();
    chg.gain.setValueAtTime(0.001, now + 0.11);
    chg.gain.linearRampToValueAtTime(0.11, now + 0.15);
    chg.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
    charge.connect(chg);
    chg.connect(this.ctx.destination);
    charge.start(now + 0.11);
    charge.stop(now + 0.28);
  }

  playExplosion(volume = 0.7) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;

    // Deep plasma shockwave boom
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(120, now);
    sub.frequency.exponentialRampToValueAtTime(24, now + 0.52);
    const sg = this.ctx.createGain();
    sg.gain.setValueAtTime(Math.min(1, volume * 0.9), now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
    sub.connect(sg);
    sg.connect(this.ctx.destination);
    sub.start(now);
    sub.stop(now + 0.58);

    // Filtered ionized blast tail
    if (this.noiseBuffer) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(760, now);
      filter.frequency.exponentialRampToValueAtTime(75, now + 0.65);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(Math.min(1, volume), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      noise.start(now);
      noise.stop(now + 0.74);
    }
  }

  /**
   * Iconic Valorant Spike-style detonation audio:
   * 1) Brief high-energy implosion suction pull (0.00s - 0.25s)
   * 2) Massive sub-bass drop + resonant radianite metallic BWOOOOM + shockwave crackle tail (0.25s - 2.6s)
   */
  playSpikeDetonation() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const dropAt = now + 0.24;

    // 1. Implosion suction whine (pulls inward right before the drop)
    const pull = this.ctx.createOscillator();
    pull.type = 'sawtooth';
    pull.frequency.setValueAtTime(160, now);
    pull.frequency.exponentialRampToValueAtTime(1280, dropAt);
    const pullFilter = this.ctx.createBiquadFilter();
    pullFilter.type = 'bandpass';
    pullFilter.frequency.setValueAtTime(520, now);
    pullFilter.frequency.exponentialRampToValueAtTime(2200, dropAt);
    pullFilter.Q.value = 2.6;
    const pullGain = this.ctx.createGain();
    pullGain.gain.setValueAtTime(0.004, now);
    pullGain.gain.exponentialRampToValueAtTime(0.24, dropAt - 0.02);
    pullGain.gain.exponentialRampToValueAtTime(0.001, dropAt + 0.04);
    pull.connect(pullFilter);
    pullFilter.connect(pullGain);
    pullGain.connect(this.ctx.destination);
    pull.start(now);
    pull.stop(dropAt + 0.05);

    // 2. Massive sub-bass shock drop
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(135, dropAt);
    sub.frequency.exponentialRampToValueAtTime(34, dropAt + 0.42);
    sub.frequency.exponentialRampToValueAtTime(20, dropAt + 2.0);
    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(0.001, dropAt);
    subGain.gain.linearRampToValueAtTime(0.95, dropAt + 0.025);
    subGain.gain.exponentialRampToValueAtTime(0.001, dropAt + 2.15);
    sub.connect(subGain);
    subGain.connect(this.ctx.destination);
    sub.start(dropAt);
    sub.stop(dropAt + 2.2);

    // 3. Signature dark radianite metallic harmonic roar (Valorant Spike BWOOOM)
    const freqs = [65.4, 98.0, 123.5, 196.0];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(f * 1.45, dropAt);
      osc.frequency.exponentialRampToValueAtTime(f * 0.72, dropAt + 1.85);

      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(1600 - idx * 200, dropAt);
      flt.frequency.exponentialRampToValueAtTime(140, dropAt + 1.9);
      flt.Q.value = 3.2;

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, dropAt);
      g.gain.linearRampToValueAtTime(0.18 / (1 + idx * 0.35), dropAt + 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, dropAt + 2.05);

      osc.connect(flt);
      flt.connect(g);
      g.connect(this.ctx.destination);
      osc.start(dropAt);
      osc.stop(dropAt + 2.1);
    });

    // 4. Electric ionized blast crackle & sweeping wind shockwave
    if (this.noiseBuffer) {
      // Suction whoosh into drop
      const whoosh = this.ctx.createBufferSource();
      whoosh.buffer = this.noiseBuffer;
      const wf = this.ctx.createBiquadFilter();
      wf.type = 'bandpass';
      wf.frequency.setValueAtTime(280, now);
      wf.frequency.exponentialRampToValueAtTime(1800, dropAt);
      const wg = this.ctx.createGain();
      wg.gain.setValueAtTime(0.005, now);
      wg.gain.exponentialRampToValueAtTime(0.32, dropAt - 0.01);
      wg.gain.exponentialRampToValueAtTime(0.001, dropAt + 0.03);
      whoosh.connect(wf);
      wf.connect(wg);
      wg.connect(this.ctx.destination);
      whoosh.start(now);
      whoosh.stop(dropAt + 0.05);

      // Main blast roar & electric rumble
      const blast = this.ctx.createBufferSource();
      blast.buffer = this.noiseBuffer;
      const bf = this.ctx.createBiquadFilter();
      bf.type = 'lowpass';
      bf.frequency.setValueAtTime(3400, dropAt);
      bf.frequency.exponentialRampToValueAtTime(110, dropAt + 2.2);
      const bg = this.ctx.createGain();
      bg.gain.setValueAtTime(0.001, dropAt);
      bg.gain.linearRampToValueAtTime(0.88, dropAt + 0.02);
      bg.gain.exponentialRampToValueAtTime(0.001, dropAt + 2.35);
      blast.connect(bf);
      bf.connect(bg);
      bg.connect(this.ctx.destination);
      blast.start(dropAt);
      blast.stop(dropAt + 2.4);
    }
  }

  playBombBeep(urgent = false) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(urgent ? 2350 : 1850, now);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  playKillConfirm(killNum = 1, isAce = false) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (isAce) {
      // Dramatic Valorant Ion-style ACE fanfare (sub impact + radiant ascending chord!)
      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(140, now);
      sub.frequency.exponentialRampToValueAtTime(42, now + 0.55);
      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.32, now);
      sg.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
      sub.connect(sg);
      sg.connect(this.ctx.destination);
      sub.start(now);
      sub.stop(now + 0.62);

      const fanfare = [587.33, 739.99, 880.0, 1174.66]; // D5 -> F#5 -> A5 -> D6 radiant major fanfare
      fanfare.forEach((freq, i) => {
        const t = now + i * 0.085;
        const osc = this.ctx.createOscillator();
        osc.type = i === fanfare.length - 1 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freq, t);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.22, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t + (i === fanfare.length - 1 ? 0.85 : 0.35));
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(t);
        osc.stop(t + 0.9);
      });
      return;
    }

    // Ascending per-kill resonant ion confirm pitch (1K -> 2K -> 3K -> 4K)
    const ladder = [587.33, 739.99, 880.0, 987.77, 1174.66];
    const baseFreq = ladder[Math.min(ladder.length - 1, Math.max(0, (killNum || 1) - 1))];
    const oscA = this.ctx.createOscillator();
    oscA.type = 'triangle';
    oscA.frequency.setValueAtTime(baseFreq, now);
    oscA.frequency.exponentialRampToValueAtTime(baseFreq * 1.25, now + 0.08);
    const gA = this.ctx.createGain();
    gA.gain.setValueAtTime(0.2, now);
    gA.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    oscA.connect(gA);
    gA.connect(this.ctx.destination);
    oscA.start(now);
    oscA.stop(now + 0.3);

    const oscB = this.ctx.createOscillator();
    oscB.type = 'sine';
    oscB.frequency.setValueAtTime(baseFreq * 1.5, now + 0.03);
    const gB = this.ctx.createGain();
    gB.gain.setValueAtTime(0.14, now + 0.03);
    gB.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    oscB.connect(gB);
    gB.connect(this.ctx.destination);
    oscB.start(now + 0.03);
    oscB.stop(now + 0.34);
  }

  playWeaponSwap() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Crisp metallic draw / holster snap
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.055);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.08);

    const click = this.ctx.createOscillator();
    click.type = 'square';
    click.frequency.setValueAtTime(1450, now + 0.055);
    click.frequency.exponentialRampToValueAtTime(620, now + 0.095);
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.06, now + 0.055);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    click.connect(cg);
    cg.connect(this.ctx.destination);
    click.start(now + 0.055);
    click.stop(now + 0.105);
  }

  playJump() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Crisp tactical boot push-off + light air whoosh
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.085);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(900, now);
      f.frequency.exponentialRampToValueAtTime(1700, now + 0.09);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.06, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      n.connect(f);
      f.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 0.11);
    }
  }

  playLand(volume = 0.24) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.09);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.35, volume), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(620, now);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(Math.min(0.28, volume * 0.7), now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      n.connect(f);
      f.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 0.1);
    }
  }

  playJump() {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Crisp tactical boot push-off + light air whoosh
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(220, now + 0.085);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(900, now);
      f.frequency.exponentialRampToValueAtTime(1700, now + 0.09);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.06, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      n.connect(f);
      f.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 0.11);
    }
  }

  playLand(volume = 0.24) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.09);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.35, volume), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);

    if (this.noiseBuffer) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(620, now);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(Math.min(0.28, volume * 0.7), now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      n.connect(f);
      f.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(now);
      n.stop(now + 0.1);
    }
  }

  playChime(win = true) {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = win ? [523, 659, 784] : [392, 330, 261];
    notes.forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.11);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.14, now + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + i * 0.11);
      osc.stop(now + i * 0.11 + 0.24);
    });
  }
}
