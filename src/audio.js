// Tiny synthesized sound effects (no audio files). The AudioContext is created
// on the first click, because browsers only allow sound after a user gesture.

export function createSound() {
  let ac = null;
  let muted = false;
  try { muted = localStorage.getItem('whisker-muted') === '1'; } catch {}

  function context() {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
    }
    if (ac.state === 'suspended') ac.resume();
    return ac;
  }

  function tone(a, freq, at, dur, { type = 'sine', gain = 0.12, to } = {}) {
    const osc = a.createOscillator();
    const vol = a.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, at + dur);
    vol.gain.setValueAtTime(0.0001, at);
    vol.gain.exponentialRampToValueAtTime(gain, at + 0.01);
    vol.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(vol).connect(a.destination);
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  function noise(a, at, dur, gain, highpass) {
    const buf = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3;
    const src = a.createBufferSource();
    src.buffer = buf;
    const filter = a.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = highpass;
    const vol = a.createGain();
    vol.gain.value = gain;
    src.connect(filter).connect(vol).connect(a.destination);
    src.start(at);
  }

  const play = (fn) => {
    if (muted) return;
    const a = context();
    if (a) fn(a, a.currentTime);
  };

  return {
    unlock: () => context(),
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      try { localStorage.setItem('whisker-muted', muted ? '1' : '0'); } catch {}
      return muted;
    },
    cheese: () => play((a, t) => {
      tone(a, 988, t, 0.09, { type: 'triangle' });
      tone(a, 1480, t + 0.07, 0.14, { type: 'triangle' });
    }),
    snap: () => play((a, t) => {
      noise(a, t, 0.12, 0.6, 1800);
      tone(a, 180, t, 0.25, { type: 'square', gain: 0.07, to: 50 });
    }),
    squeak: () => play((a, t) => tone(a, 2100, t, 0.09, { gain: 0.05, to: 2900 })),
    win: () => play((a, t) => {
      [523, 659, 784, 1047].forEach((f, i) => tone(a, f, t + i * 0.1, 0.22, { type: 'triangle', gain: 0.1 }));
    }),
  };
}
