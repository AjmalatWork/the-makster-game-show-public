'use strict';
// Synthesises the default sound effects into media/sfx/*.wav (no internet or samples needed).
// Replace any of these files with your own .wav of the same name to customise the sounds.
const fs = require('fs');
const path = require('path');

const SR = 44100;
const OUT = path.join(__dirname, '..', 'media', 'sfx');

function buffer(sec) { return new Float32Array(Math.ceil(sec * SR)); }

function osc(type, phase) {
  const p = phase % 1;
  switch (type) {
    case 'square': return p < 0.5 ? 1 : -1;
    case 'saw': return 2 * p - 1;
    case 'triangle': return 1 - 4 * Math.abs(p - 0.5);
    default: return Math.sin(2 * Math.PI * p);
  }
}

// Add a note to buf. env: attack/decay (exponential) or hold+release.
function note(buf, { start = 0, dur, freq, freqEnd, type = 'sine', vol = 0.3, attack = 0.005, release = 0.08, decay = 0, vibrato = 0, vibRate = 6, harmonics = null, lp = 0 }) {
  const s0 = Math.floor(start * SR);
  const n = Math.floor(dur * SR);
  let phase = 0;
  let y = 0;
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const t = i / SR;
    const f0 = freqEnd ? freq * Math.pow(freqEnd / freq, t / dur) : freq;
    const f = f0 * (1 + vibrato * Math.sin(2 * Math.PI * vibRate * t));
    phase += f / SR;
    let v;
    if (harmonics) {
      v = 0;
      harmonics.forEach((a, h) => { v += a * Math.sin(2 * Math.PI * phase * (h + 1)); });
    } else v = osc(type, phase);
    if (lp) { y += lp * (v - y); v = y; }
    let env = Math.min(1, t / attack);
    if (decay) env *= Math.exp(-t / decay);
    const rem = dur - t;
    if (rem < release) env *= rem / release;
    buf[s0 + i] += v * vol * env;
  }
}

function noise(buf, { start = 0, dur, vol = 0.2, lpFrom = 0.05, lpTo = 0.6, attack = 0.01, release = 0.1, decay = 0 }) {
  const s0 = Math.floor(start * SR);
  const n = Math.floor(dur * SR);
  let y = 0;
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const t = i / SR;
    const a = lpFrom + (lpTo - lpFrom) * (t / dur);
    y += a * ((Math.random() * 2 - 1) - y);
    let env = Math.min(1, t / attack);
    if (decay) env *= Math.exp(-t / decay);
    const rem = dur - t;
    if (rem < release) env *= rem / release;
    buf[s0 + i] += y * vol * env;
  }
}

const BELL = [1, 0.45, 0.2, 0.12, 0.05];
const BRASS = [1, 0.7, 0.5, 0.35, 0.25, 0.15, 0.1];
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12); // MIDI -> Hz

function writeWav(file, buf) {
  let peak = 0;
  for (const v of buf) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 ? 0.89 / peak : 1;
  const data = Buffer.alloc(buf.length * 2);
  for (let i = 0; i < buf.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[i] * gain)) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([h, data]));
  console.log('wrote', path.relative(process.cwd(), file));
}

const sounds = {
  // Contestant buzzes in: bright two-tone "ba-ding".
  'buzz.wav'() {
    const b = buffer(0.7);
    note(b, { dur: 0.12, freq: hz(79), type: 'square', vol: 0.25, lp: 0.3 });
    note(b, { start: 0.1, dur: 0.6, freq: hz(84), harmonics: BELL, vol: 0.5, decay: 0.25 });
    note(b, { start: 0.1, dur: 0.6, freq: hz(88), harmonics: BELL, vol: 0.3, decay: 0.25 });
    return b;
  },
  // Correct: rising bell arpeggio.
  'correct.wav'() {
    const b = buffer(1.2);
    [72, 76, 79, 84].forEach((m, i) => note(b, { start: i * 0.08, dur: 1.2 - i * 0.08, freq: hz(m), harmonics: BELL, vol: 0.35, decay: 0.35 }));
    return b;
  },
  // Wrong: harsh double buzzer.
  'wrong.wav'() {
    const b = buffer(0.9);
    [0, 0.42].forEach((s) => {
      note(b, { start: s, dur: 0.36, freq: 98, type: 'saw', vol: 0.35, lp: 0.25, release: 0.03 });
      note(b, { start: s, dur: 0.36, freq: 103, type: 'square', vol: 0.2, lp: 0.2, release: 0.03 });
    });
    return b;
  },
  // Board reveal: sparkling upward sweep.
  'board.wav'() {
    const b = buffer(1.8);
    noise(b, { dur: 0.6, vol: 0.25, lpFrom: 0.02, lpTo: 0.5, attack: 0.4, release: 0.15 });
    [60, 64, 67, 72, 76, 79, 84, 88].forEach((m, i) => note(b, { start: 0.25 + i * 0.05, dur: 1.2, freq: hz(m), harmonics: BELL, vol: 0.2, decay: 0.4 }));
    [48, 55, 60].forEach((m) => note(b, { start: 0.55, dur: 1.2, freq: hz(m), harmonics: BRASS, vol: 0.18, attack: 0.02, release: 0.5, lp: 0.2 }));
    return b;
  },
  // Generic reveal: whoosh + chime.
  'reveal.wav'() {
    const b = buffer(1.2);
    noise(b, { dur: 0.45, vol: 0.35, lpFrom: 0.02, lpTo: 0.35, attack: 0.3, release: 0.1 });
    note(b, { start: 0.38, dur: 0.8, freq: hz(81), harmonics: BELL, vol: 0.35, decay: 0.3 });
    note(b, { start: 0.38, dur: 0.8, freq: hz(88), harmonics: BELL, vol: 0.2, decay: 0.3 });
    return b;
  },
  // Win: brassy fanfare.
  'win.wav'() {
    const b = buffer(2.4);
    const seq = [[67, 0, 0.16], [67, 0.18, 0.12], [67, 0.32, 0.12], [72, 0.48, 1.8]];
    seq.forEach(([m, s, d]) => {
      note(b, { start: s, dur: d, freq: hz(m), harmonics: BRASS, vol: 0.3, attack: 0.02, release: 0.08, lp: 0.35, vibrato: d > 1 ? 0.006 : 0 });
    });
    [64, 67, 76].forEach((m) => note(b, { start: 0.48, dur: 1.8, freq: hz(m), harmonics: BRASS, vol: 0.2, attack: 0.03, release: 0.6, lp: 0.3, vibrato: 0.005 }));
    noise(b, { start: 0.48, dur: 1.4, vol: 0.12, lpFrom: 0.6, lpTo: 0.6, decay: 0.4 });
    return b;
  },
  // Lose: sad trombone "wah wah wah waaah".
  'lose.wav'() {
    const b = buffer(2.4);
    [[62, 0, 0.42], [61, 0.45, 0.42], [60, 0.9, 0.42], [59, 1.35, 1.0]].forEach(([m, s, d], i) => {
      note(b, { start: s, dur: d, freq: hz(m), harmonics: BRASS, vol: 0.35, attack: 0.04, release: 0.15, lp: 0.15, vibrato: i === 3 ? 0.03 : 0.004, vibRate: i === 3 ? 5 : 6 });
    });
    return b;
  },
  // Intro sting: drum roll into a chord hit.
  'intro.wav'() {
    const b = buffer(2.6);
    for (let i = 0; i < 22; i++) noise(b, { start: i * 0.045, dur: 0.06, vol: 0.12 + i * 0.012, lpFrom: 0.3, lpTo: 0.3, attack: 0.002, release: 0.04 });
    noise(b, { start: 1.0, dur: 1.4, vol: 0.4, lpFrom: 0.7, lpTo: 0.7, decay: 0.35 });
    [48, 55, 60, 64, 67, 72].forEach((m) => note(b, { start: 1.0, dur: 1.6, freq: hz(m), harmonics: BRASS, vol: 0.2, attack: 0.01, release: 0.7, lp: 0.35, vibrato: 0.004 }));
    note(b, { start: 1.0, dur: 0.8, freq: 55, freqEnd: 40, vol: 0.6, decay: 0.2 });
    return b;
  },
  // Drum roll (prize / final standings).
  'drumroll.wav'() {
    const b = buffer(2.2);
    for (let i = 0; i < 44; i++) noise(b, { start: i * 0.04, dur: 0.05, vol: 0.1 + i * 0.006, lpFrom: 0.25, lpTo: 0.25, attack: 0.002, release: 0.035 });
    noise(b, { start: 1.78, dur: 0.4, vol: 0.5, lpFrom: 0.8, lpTo: 0.8, decay: 0.12 });
    note(b, { start: 1.78, dur: 0.4, freq: 60, freqEnd: 42, vol: 0.6, decay: 0.12 });
    return b;
  },
  // Double points tile: rising siren into a big brass hit.
  'double.wav'() {
    const b = buffer(2.6);
    [0, 0.28, 0.56].forEach((s, i) => note(b, { start: s, dur: 0.26, freq: hz(60 + i * 5), freqEnd: hz(76 + i * 5), type: 'saw', vol: 0.22, lp: 0.3, release: 0.04 }));
    noise(b, { start: 0.84, dur: 1.2, vol: 0.4, lpFrom: 0.7, lpTo: 0.7, decay: 0.3 });
    [48, 60, 64, 67, 72].forEach((m) => note(b, { start: 0.84, dur: 1.7, freq: hz(m), harmonics: BRASS, vol: 0.2, attack: 0.01, release: 0.7, lp: 0.35, vibrato: 0.006 }));
    [84, 88, 91, 96].forEach((m, i) => note(b, { start: 1.0 + i * 0.1, dur: 1.1, freq: hz(m), harmonics: BELL, vol: 0.18, decay: 0.35 }));
    note(b, { start: 0.84, dur: 0.8, freq: 62, freqEnd: 40, vol: 0.6, decay: 0.2 });
    return b;
  },
  // Tile select blip.
  'select.wav'() {
    const b = buffer(0.35);
    note(b, { dur: 0.3, freq: hz(76), freqEnd: hz(83), harmonics: BELL, vol: 0.4, decay: 0.12 });
    return b;
  },
  // Buzzers open: quick rising tick.
  'open.wav'() {
    const b = buffer(0.3);
    note(b, { dur: 0.08, freq: hz(84), type: 'triangle', vol: 0.35 });
    note(b, { start: 0.09, dur: 0.18, freq: hz(91), type: 'triangle', vol: 0.35, decay: 0.08 });
    return b;
  },
  // Round 2 hint ping.
  'hint.wav'() {
    const b = buffer(0.9);
    note(b, { dur: 0.9, freq: hz(76), harmonics: BELL, vol: 0.35, decay: 0.3 });
    note(b, { start: 0.12, dur: 0.75, freq: hz(83), harmonics: BELL, vol: 0.25, decay: 0.3 });
    return b;
  }
};

// Placeholder question audio: a public-domain melody (Beethoven, "Ode to Joy").
function odeToJoy() {
  const tune = [[64, 1], [64, 1], [65, 1], [67, 1], [67, 1], [65, 1], [64, 1], [62, 1], [60, 1], [60, 1], [62, 1], [64, 1], [64, 1.5], [62, 0.5], [62, 2]];
  const beat = 0.36;
  const total = tune.reduce((n, [, d]) => n + d, 0) * beat + 1;
  const b = buffer(total);
  let t = 0;
  for (const [m, d] of tune) {
    note(b, { start: t, dur: d * beat + 0.3, freq: hz(m + 12), harmonics: [1, 0.3, 0.15, 0.05], vol: 0.4, decay: 0.5, release: 0.25 });
    note(b, { start: t, dur: d * beat, freq: hz(m - 12), harmonics: [1, 0.2], vol: 0.12, decay: 0.4 });
    t += d * beat;
  }
  return b;
}

for (const [name, fn] of Object.entries(sounds)) writeWav(path.join(OUT, name), fn());

// Optional: node scripts/make-sfx.js <path.wav> also writes the placeholder 'name that tune' clip.
if (process.argv[2]) writeWav(path.resolve(process.argv[2]), odeToJoy());
