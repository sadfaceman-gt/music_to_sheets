// Usage: node separate.mjs <model.onnx> <input.mp3|input.wav> <outDir> [--start <s>] [--duration <s>] [--threads <n>] [--stems a,b,...]
// Runs the same demucs-web JS pipeline the browser would use, with onnxruntime-node (CPU) as the backend.
// A model with one input is a 'waveform' model (mix [1,2,N] -> stems [1,S,2,N], e.g. HT-Demucs 6): it runs through
// demucs-web's segment loop and cross-fade without the spectrogram, and writes all S stems (names from --stems, else
// HT-Demucs 6's order for 6 stems, else stem0, stem1, ...).
// --start/--duration separate a clip (seconds, after resampling to 44.1 kHz). A .wav input must be 16-bit PCM (e.g.
// the app's stored 44.1 kHz stereo copy), read as src/storage/wav.ts parseWav does. The clip that was separated is
// written to <outDir>/input.wav too.
import fs from 'node:fs';
import path from 'node:path';
import * as ort from 'onnxruntime-node';
import { DemucsProcessor } from 'demucs-web';
import { MPEGDecoder } from 'mpg123-decoder';

const positional = [];
const flags = {};
let stemsFlag = null;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--stems') stemsFlag = argv[++i];
  else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = Number(argv[++i]);
  else positional.push(argv[i]);
}
const [modelPath, inPath, outDir] = positional;
if (!outDir) {
  console.error('usage: node separate.mjs <model.onnx> <input.mp3|input.wav> <outDir> [--start <s>] [--duration <s>] [--threads <n>]');
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

function resample(ch, from, to) {
  if (from === to) return ch;
  const ratio = from / to, n = Math.floor(ch.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio, i0 = Math.floor(x), f = x - i0;
    out[i] = ch[i0] * (1 - f) + (ch[i0 + 1] ?? ch[i0]) * f;
  }
  return out;
}

function writeWav(file, left, right, sr) {
  const n = left.length, buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, left[i])), r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r * 32767), 46 + i * 4);
  }
  fs.writeFileSync(file, buf);
}

function readWav(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a WAV file');
  let pos = 12, nch = 0, sr = 0;
  while (pos + 8 <= b.length) {
    const id = b.toString('latin1', pos, pos + 4), size = b.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      if (b.readUInt16LE(pos + 8) !== 1 || b.readUInt16LE(pos + 22) !== 16) throw new Error('only 16-bit PCM WAV');
      nch = b.readUInt16LE(pos + 10); sr = b.readUInt32LE(pos + 12);
    } else if (id === 'data') {
      const frames = Math.floor(Math.min(size, b.length - pos - 8) / (nch * 2));
      const ch = Array.from({ length: nch }, () => new Float32Array(frames));
      let o = pos + 8;
      for (let i = 0; i < frames; i++) for (let c = 0; c < nch; c++, o += 2) { const s = b.readInt16LE(o); ch[c][i] = s < 0 ? s / 32768 : s / 32767; }
      return { sampleRate: sr, channelData: ch };
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error('WAV has no data chunk');
}

let dec;
if (inPath.toLowerCase().endsWith('.wav')) dec = readWav(inPath);
else {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  dec = decoder.decode(new Uint8Array(fs.readFileSync(inPath)));
  decoder.free();
}
let [L, R] = dec.channelData;
R = R ?? L;
console.log(`decoded: ${dec.sampleRate} Hz, ${(L.length / dec.sampleRate).toFixed(1)} s, ${dec.channelData.length} ch`);
L = resample(L, dec.sampleRate, 44100);
R = resample(R, dec.sampleRate, 44100);
if (flags.start !== undefined || flags.duration !== undefined) {
  const s = Math.round((flags.start ?? 0) * 44100);
  const e = flags.duration !== undefined ? Math.min(L.length, s + Math.round(flags.duration * 44100)) : L.length;
  L = L.slice(s, e);
  R = R.slice(s, e);
  console.log(`clip: samples ${s}..${e} (${((e - s) / 44100).toFixed(1)} s)`);
}
writeWav(path.join(outDir, 'input.wav'), L, R, 44100);

const SEGMENT = 343980; // demucs-web TRAINING_SAMPLES
const SIX_STEMS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano']; // HT-Demucs 6 output order

/**
 * A 'waveform' model (one input, mix [1,2,N] -> stems [1,S,2,N], e.g. HT-Demucs 6): demucs-web's separate() loop
 * (same segments, 25% overlap, same cross-fade window and weight division) without its spectrogram front end.
 */
async function separateWaveform(session, L, R, names) {
  const total = L.length;
  const stride = Math.floor(SEGMENT * 0.75);
  const numSegments = Math.ceil((total - SEGMENT) / stride) + 1;
  let outputs = null;
  const weights = new Float32Array(total);
  let done = 0;
  for (let start = 0; start < total; start += stride) {
    const segLen = Math.min(start + SEGMENT, total) - start;
    const mix = new Float32Array(2 * SEGMENT);
    mix.set(L.subarray(start, start + segLen), 0);
    mix.set(R.subarray(start, start + segLen), SEGMENT);
    const res = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', mix, [1, 2, SEGMENT]) });
    const out = Object.values(res).find((t) => t.dims.length === 4 && t.dims[2] === 2);
    if (!out) throw new Error(`no [1,S,2,N] output: ${Object.entries(res).map(([k, t]) => `${k} [${t.dims}]`).join(', ')}`);
    const [, S, C, N] = out.dims;
    if (!outputs) outputs = Array.from({ length: S }, () => ({ left: new Float32Array(total), right: new Float32Array(total) }));
    const win = new Float32Array(segLen);
    for (let i = 0; i < segLen; i++) win[i] = Math.min(Math.min(i / (stride * 0.5), 1), Math.min((segLen - i) / (stride * 0.5), 1));
    for (let t = 0; t < S; t++) {
      for (let i = 0; i < segLen; i++) {
        outputs[t].left[start + i] += out.data[(t * C) * N + i] * win[i];
        outputs[t].right[start + i] += out.data[(t * C + 1) * N + i] * win[i];
      }
    }
    for (let i = 0; i < segLen; i++) weights[start + i] += win[i];
    done++;
    console.log(`segment ${done}/${numSegments} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  }
  for (const o of outputs) for (let i = 0; i < total; i++) if (weights[i] > 0) { o.left[i] /= weights[i]; o.right[i] /= weights[i]; }
  const stemNames = names ?? (outputs.length === 6 ? SIX_STEMS : outputs.map((_, i) => `stem${i}`));
  if (stemNames.length !== outputs.length) throw new Error(`--stems names ${stemNames.length} stems; the model gives ${outputs.length}`);
  return Object.fromEntries(stemNames.map((n, i) => [n, outputs[i]]));
}

const t0 = Date.now();
const mbytes = fs.readFileSync(modelPath);
const probe = await ort.InferenceSession.create(mbytes, { executionProviders: ['cpu'], intraOpNumThreads: flags.threads ?? 10 });
if (probe.inputNames.length === 1) {
  console.log(`waveform model loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s; inputs=${probe.inputNames} outputs=${probe.outputNames}`);
  const names = stemsFlag ? stemsFlag.split(',') : null;
  const t1 = Date.now();
  const res = await separateWaveform(probe, L, R, names);
  const secs = (Date.now() - t1) / 1000;
  console.log(`separated in ${secs.toFixed(1)} s (${(secs / (L.length / 44100)).toFixed(2)}x real time)`);
  await probe.release();
  for (const [name, o] of Object.entries(res)) writeWav(path.join(outDir, `${name}.wav`), o.left, o.right, 44100);
  let err = 0, sig = 0;
  const all = Object.values(res);
  for (let i = 0; i < L.length; i += 7) {
    let s = 0;
    for (const o of all) s += o.left[i];
    err += (s - L[i]) ** 2; sig += L[i] ** 2;
  }
  console.log(`stem-sum vs mix: ${(10 * Math.log10(sig / err)).toFixed(1)} dB SNR`);
  console.log('wrote', fs.readdirSync(outDir).join(', '));
  process.exit(0);
}
await probe.release();

let lastPct = -10;
const proc = new DemucsProcessor({
  ort,
  sessionOptions: { executionProviders: ['cpu'], intraOpNumThreads: flags.threads ?? 10 },
  onProgress: (p) => {
    const pct = Math.floor(p.progress * 100);
    if (pct >= lastPct + 10) { lastPct = pct; console.log(`progress ${pct}% (segment ${p.currentSegment}/${p.totalSegments}, ${((Date.now() - t0) / 1000).toFixed(0)} s)`); }
  },
  onLog: (phase, msg) => console.log(`[${phase}] ${msg}`),
});
await proc.loadModel(mbytes.buffer.slice(mbytes.byteOffset, mbytes.byteOffset + mbytes.byteLength));
console.log(`model loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s; inputs=${proc.session.inputNames} outputs=${proc.session.outputNames}`);

const t1 = Date.now();
const res = await proc.separate(L, R);
const secs = (Date.now() - t1) / 1000;
console.log(`separated in ${secs.toFixed(1)} s (${(secs / (L.length / 44100)).toFixed(2)}x real time)`);

for (const name of ['vocals', 'drums', 'bass', 'other']) {
  writeWav(path.join(outDir, `${name}.wav`), res[name].left, res[name].right, 44100);
}
// Residual check: sum of stems vs input (should be small)
let err = 0, sig = 0;
for (let i = 0; i < L.length; i += 7) {
  const s = res.vocals.left[i] + res.drums.left[i] + res.bass.left[i] + res.other.left[i];
  err += (s - L[i]) ** 2; sig += L[i] ** 2;
}
console.log(`stem-sum vs mix: ${(10 * Math.log10(sig / err)).toFixed(1)} dB SNR`);
console.log('wrote', fs.readdirSync(outDir).join(', '));
