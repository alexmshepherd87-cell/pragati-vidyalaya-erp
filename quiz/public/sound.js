// Quiz show sounds, made in the browser so that they work without internet.
// To use a real recording instead, put heartbeat.mp3, cheer.mp3 or aww.mp3 next to this file.
const Sounds = (() => {
  let ctx = null;
  const files = {};

  function noise(c, seconds) {
    const buffer = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const source = c.createBufferSource();
    source.buffer = buffer;
    return source;
  }

  // A volume control that rises and falls along [time, level] points.
  function envelope(c, out, t, points) {
    const gain = c.createGain();
    gain.gain.value = 0.0001; // silent until the first point, even if the sound starts earlier
    gain.gain.setValueAtTime(0.0001, t);
    for (const [at, level] of points) gain.gain.exponentialRampToValueAtTime(level, t + at);
    gain.connect(out);
    return gain;
  }

  function filter(c, type, frequency, q) {
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.Q.value = q;
    return f;
  }

  const make = {
    // "lub-dub"
    heartbeat(c, out, t) {
      for (const [at, level] of [[0, 0.7], [0.22, 0.45]]) {
        for (const [type, from, to, share] of [['sine', 110, 45, 1], ['triangle', 180, 80, 0.35]]) {
          const tone = c.createOscillator();
          tone.type = type;
          tone.frequency.setValueAtTime(from, t + at);
          tone.frequency.exponentialRampToValueAtTime(to, t + at + 0.14);
          tone.connect(envelope(c, out, t + at, [[0.015, level * share], [0.17, 0.001]]));
          tone.start(t + at);
          tone.stop(t + at + 0.2);
        }
      }
    },

    // A stadium crowd: a roar, hundreds of claps and a few shouts.
    cheer(c, out, t) {
      for (const [pitch, level] of [[700, 0.5], [1500, 0.35], [3000, 0.12]]) {
        const roar = noise(c, 4.5);
        roar.connect(filter(c, 'bandpass', pitch, 0.8)).connect(envelope(c, out, t, [[0.35, level], [2.2, level * 0.8], [4.4, 0.001]]));
        roar.start(t);
      }
      for (let i = 0; i < 260; i++) {
        const at = 0.1 + Math.random() * 3.6;
        const clap = noise(c, 0.04);
        clap.connect(filter(c, 'bandpass', 1200 + Math.random() * 1800, 2))
          .connect(envelope(c, out, t + at, [[0.003, 0.12 + Math.random() * 0.12], [0.035, 0.001]]));
        clap.start(t + at);
      }
      for (let i = 0; i < 14; i++) {
        const at = Math.random() * 1.8, pitch = 400 + Math.random() * 500;
        const shout = c.createOscillator();
        shout.type = 'sawtooth';
        shout.frequency.setValueAtTime(pitch, t + at);
        shout.frequency.linearRampToValueAtTime(pitch * 1.4, t + at + 0.3);
        shout.frequency.linearRampToValueAtTime(pitch * 1.1, t + at + 0.9);
        shout.connect(filter(c, 'bandpass', 1100, 3)).connect(envelope(c, out, t + at, [[0.15, 0.05], [0.9, 0.001]]));
        shout.start(t + at);
        shout.stop(t + at + 1);
      }
    },

    // The crowd's disappointed "awww".
    aww(c, out, t) {
      for (let i = 0; i < 16; i++) {
        const pitch = 170 + Math.random() * 150;
        const voice = c.createOscillator();
        voice.type = 'sawtooth';
        voice.frequency.setValueAtTime(pitch, t);
        voice.frequency.exponentialRampToValueAtTime(pitch * 0.62, t + 1.6);
        voice.connect(filter(c, 'lowpass', 750, 2)).connect(envelope(c, out, t + Math.random() * 0.1, [[0.2, 0.05], [1.6, 0.001]]));
        voice.start(t);
        voice.stop(t + 1.8);
      }
    },
  };

  function play(name) {
    if (ctx?.state !== 'running') return;
    if (!files[name]) return make[name](ctx, ctx.destination, ctx.currentTime);
    const source = ctx.createBufferSource();
    source.buffer = files[name];
    // Recordings differ in loudness, so bring the loudest point of each up to the same level.
    let peak = 0.01;
    for (const v of files[name].getChannelData(0)) peak = Math.max(peak, Math.abs(v));
    const volume = ctx.createGain();
    volume.gain.value = Math.min(6, 0.9 / peak);
    source.connect(volume).connect(ctx.destination);
    source.start();
  }

  // Browsers allow sound only after one tap on the screen.
  async function unlock() {
    if (ctx) return ctx.resume();
    ctx = new AudioContext();
    for (const name of Object.keys(make)) {
      try {
        const res = await fetch(`/${name}.mp3`);
        if (res.ok) files[name] = await ctx.decodeAudioData(await res.arrayBuffer());
      } catch { /* keep the built-in sound */ }
    }
  }

  let beating = null;
  function heartbeat(on) {
    if (on && !beating) { play('heartbeat'); beating = setInterval(() => play('heartbeat'), 900); }
    if (!on && beating) { clearInterval(beating); beating = null; }
  }

  return { unlock, play, heartbeat, make, ready: () => ctx?.state === 'running' };
})();
