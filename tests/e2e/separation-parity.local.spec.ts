// Local only (Done-check 3, M3a): separates 30 s of a test song (60-90 s) in the browser with the real separation
// worker, onnxruntime-web and OPFS, on WASM and then WebGPU when Chromium has a real adapter, and compares each stem
// with the Node reference (tools/stem-test/separate.mjs on the same clip, test/stems-ref/no-60-30/). Pass: every
// stem >= 30 dB SNR, or an error under one 16-bit step (-96 dBFS) for a near-silent stem. Writes test/ref/separation-parity.json.
//
// Runs only with MTS_PARITY=1 and when test/htdemucs_embedded.onnx and the song exist (never in CI; heavy):
//   MTS_PARITY=1 npx playwright test tests/e2e/separation-parity.local.spec.ts --project=chromium
// MTS_MODEL=htdemucs6 (M3b) runs HT-Demucs 6 (test/htdemucs_6s_webgpu.onnx) against test/stems-ref/no-60-30-6s/ and
// writes test/ref/separation-parity-6s.json; its reference:
//   cd tools/stem-test && node separate.mjs ../../test/htdemucs_6s_webgpu.onnx ../../test/stems-ref/app-input-60-30.wav ../../test/stems-ref/no-60-30-6s --threads 6
// The WebGPU pass is skipped (and logged) when nvidia-smi shows more than GPU_BUSY_MB in use by other programs.
// WebGPU: --use-angle=vulkan (below) gives headless Chromium the real GPU; without it the adapter is SwiftShader.
// The reference must be separated from the app's own stored WAV: the browser's mp3 decode differs from the tool's
// (only about 33 dB apart), which alone would cost the stems their 30 dB. Each run writes the app's clip to
// test/stems-ref/no-60-30/app-input.wav; to make the reference from it (once):
//   cd tools/stem-test && node separate.mjs ../../test/htdemucs_embedded.onnx <copy of app-input.wav> ../../test/stems-ref/no-60-30 --threads 6
// The screens have no hook to separate an arbitrary range, so the spec starts its own Vite dev server and imports
// the client modules from it (same worker, runtime and storage code as the built app; only the bundling differs).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { ViteDevServer } from 'vite';

const SONG = 'test/Meghan Trainor - No.mp3';
/** MTS_MODEL=htdemucs6 runs HT-Demucs 6 (M3b) against test/stems-ref/no-60-30-6s; default HT-Demucs. */
const MODEL_ID = process.env['MTS_MODEL'] === 'htdemucs6' ? 'htdemucs6' : 'htdemucs';
const SETUP = {
  htdemucs: { file: 'test/htdemucs_embedded.onnx', refDir: 'test/stems-ref/no-60-30', json: 'test/ref/separation-parity.json' },
  htdemucs6: { file: 'test/htdemucs_6s_webgpu.onnx', refDir: 'test/stems-ref/no-60-30-6s', json: 'test/ref/separation-parity-6s.json' },
}[MODEL_ID];
const MODEL = SETUP.file;
const REF_DIR = SETUP.refDir;
const OUT_JSON = SETUP.json;
/** The WebGPU pass is skipped when other programs hold more GPU memory than this (the RTX 3050 has 4 GB). */
const GPU_BUSY_MB = 1024;
const START = 60;
const DURATION = 30;
const RATE = 44100;
const PORT = 5199;
const BASE = `http://localhost:${PORT}/music_to_sheets/`;
/** The dev server serves the git-ignored local copy (same origin; no 180 MB through Playwright). */
const MODEL_URL = `${BASE}${MODEL}`;

const ready = process.env['MTS_PARITY'] === '1' && existsSync(SONG) && existsSync(MODEL) && !process.env['CI'];

test.describe.configure({ mode: 'serial' });
test.skip(!ready, `local parity check: set MTS_PARITY=1 with ${MODEL} and the song present`);
test.use({ launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'] }, trace: 'off' });
test.setTimeout(30 * 60_000);

/** GPU memory in use (MB) per nvidia-smi, or null without it. */
function gpuUsedMb(): number | null {
  try {
    return Number(execFileSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim().split('\n')[0]);
  } catch {
    return null;
  }
}

function pcm16(buf: Buffer): [Float32Array, Float32Array] {
  // 44-byte header (both writers), stereo 16-bit.
  const n = Math.floor((buf.length - 44) / 4);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = buf.readInt16LE(44 + i * 4);
    const b = buf.readInt16LE(46 + i * 4);
    l[i] = a < 0 ? a / 32768 : a / 32767;
    r[i] = b < 0 ? b / 32768 : b / 32767;
  }
  return [l, r];
}

function snr(ref: [Float32Array, Float32Array], got: [Float32Array, Float32Array]): number {
  const n = Math.min(ref[0].length, got[0].length);
  let sig = 0;
  let err = 0;
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < n; i++) {
      const x = ref[c]![i]!;
      sig += x * x;
      err += (x - got[c]![i]!) ** 2;
    }
  }
  return 10 * Math.log10(sig / Math.max(err, 1e-20));
}

/** RMS of the difference between two stereo signals, in dBFS. */
function errorDbfs(ref: [Float32Array, Float32Array], got: [Float32Array, Float32Array]): number {
  const n = Math.min(ref[0].length, got[0].length);
  let err = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) err += (ref[c]![i]! - got[c]![i]!) ** 2;
  return 10 * Math.log10(Math.max(err / (2 * n), 1e-20));
}

/**
 * Below one 16-bit step (-96 dBFS RMS) a difference can't be stored, so a near-silent stem (HT-Demucs 6's piano in
 * "No" is at -74 dBFS) can miss 30 dB SNR on rounding alone; it passes when its error is under this (cycle 10).
 */
const ERROR_FLOOR_DBFS = -96;

/** Total RSS (MB) of the browser's processes, sampled from ps. */
function browserRssMb(): number {
  try {
    const out = execFileSync('ps', ['-eo', 'rss=,args='], { encoding: 'utf8' });
    let kb = 0;
    for (const line of out.split('\n')) if (/ms-playwright|headless_shell|chrome-linux|chromium/.test(line) && !/ps -eo/.test(line)) kb += Number(line.trim().split(/\s+/)[0]) || 0;
    return Math.round(kb / 1024);
  } catch {
    return -1;
  }
}

async function fetchFile(page: Page, folder: string, name: string, from = 0, to?: number): Promise<Buffer> {
  const b64 = await page.evaluate(
    async ([f, n, a, b]) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(f as string);
      const file = await (await dir.getFileHandle(n as string)).getFile();
      const bytes = new Uint8Array(await file.slice(a as number, (b as number | null) ?? file.size).arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(s);
    },
    [folder, name, from, to ?? null] as const,
  );
  return Buffer.from(b64, 'base64');
}

let server: ViteDevServer | null = null;

test.beforeAll(async () => {
  if (!ready) return;
  const { createServer } = await import('vite');
  server = await createServer({ configFile: path.resolve('vite.config.ts'), server: { port: PORT, strictPort: true }, logLevel: 'warn' });
  await server.listen();
});

test.afterAll(async () => {
  await server?.close();
});

test('the browser separation matches the Node reference (>= 30 dB per stem)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium only (WASM, then WebGPU)');
  const songBytes = readFileSync(SONG);
  const sha = createHash('sha256').update(songBytes).digest('hex');
  const stereoFile = `${sha}-44k.wav`;
  page.on('crash', () => console.log('[page crashed]'));
  page.on('pageerror', (e) => console.log(`[page error] ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') console.log(`[page ${m.type()}] ${m.text()}`);
  });

  // Import the song as a project: the app decodes it and stores the 44.1 kHz stereo WAV in OPFS.
  await page.addInitScript(() => {
    try {
      localStorage.setItem('mts.firstRunDone', 'yes');
    } catch {
      // about:blank has no localStorage
    }
  });
  await page.goto(BASE);
  await page.getByTestId('projects-screen').waitFor({ timeout: 120_000 });
  await page.getByTestId('import-input').setInputFiles(SONG);
  await page.getByTestId('analysis-screen').waitFor({ timeout: 120_000 });
  const projectId = await page.evaluate(() => (globalThis as unknown as { __mtsAnalysis?: { getProjectId(): string } }).__mtsAnalysis!.getProjectId());
  await page.waitForFunction(
    async (name) => {
      try {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('sources');
        return (await (await dir.getFileHandle(name)).getFile()).size > 1000;
      } catch {
        return false;
      }
    },
    stereoFile,
    { timeout: 120_000, polling: 500 },
  );
  // Leave the analysis (it would compete for the CPU); the stored files stay.
  await page.goto('about:blank');
  await page.goto(BASE);
  await page.getByTestId('projects-screen').waitFor();

  // The clip the app separates, for comparing the inputs.
  const startByte = 44 + START * RATE * 4;
  const appSource = await fetchFile(page, 'sources', stereoFile, startByte, startByte + DURATION * RATE * 4);
  mkdirSync(REF_DIR, { recursive: true });
  const refInputPath = path.join(REF_DIR, 'input.wav');
  const header = Buffer.from(readFileSync(refInputPath).subarray(0, 44));
  writeFileSync(path.join(REF_DIR, 'app-input.wav'), Buffer.concat([header, appSource]));
  const inputSnr = snr(pcm16(readFileSync(refInputPath)), pcm16(Buffer.concat([header, appSource])));
  // Low (about 33 dB) when the reference was made from the mp3: then rerun the tool on app-input.wav (see top).
  console.log(`input (app's stored WAV vs the reference's input.wav): ${inputSnr.toFixed(1)} dB`);

  const hasGpu = await page.evaluate(async () => {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<{ info?: { isFallbackAdapter?: boolean; vendor?: string; architecture?: string } } | null> } }).gpu;
    const a = gpu ? await gpu.requestAdapter().catch(() => null) : null;
    return a ? { fallback: !!a.info?.isFallbackAdapter, vendor: a.info?.vendor ?? '', architecture: a.info?.architecture ?? '' } : null;
  });
  console.log(`WebGPU adapter: ${JSON.stringify(hasGpu)}`);
  const gpuUsed = gpuUsedMb();
  const gpuBusy = gpuUsed !== null && gpuUsed > GPU_BUSY_MB;
  if (gpuBusy) console.log(`WebGPU pass skipped: ${gpuUsed} MB of GPU memory in use by other programs`);
  const backends: ('wasm' | 'webgpu')[] = hasGpu && !hasGpu.fallback && !gpuBusy ? ['wasm', 'webgpu'] : ['wasm'];
  const builtIn = await page.evaluate(async (id) => {
    type Models = typeof import('../../src/core/stems/models.ts');
    const at = '/music_to_sheets/src/core/stems/models.ts';
    const { BUILT_IN_MODELS } = (await import(/* @vite-ignore */ at)) as Models;
    const m = BUILT_IN_MODELS[id as 'htdemucs' | 'htdemucs6'];
    return { sha256: m.sha256, bytes: m.bytes, manifest: m.manifest };
  }, MODEL_ID);
  const STEMS = builtIn.manifest.stems;

  const results: Record<string, unknown> = {
    date: new Date().toISOString(),
    song: path.basename(SONG),
    model: MODEL_ID,
    gpuUsedMbBefore: gpuUsed,
    clip: { start: START, duration: DURATION },
    inputSnrDb: Number(inputSnr.toFixed(2)),
    webgpuAdapter: hasGpu,
    runs: [] as unknown[],
  };
  const failures: string[] = [];

  for (const [i, backend] of backends.entries()) {
    const rangeId = 100 + i;
    let peak = 0;
    const timer = setInterval(() => {
      peak = Math.max(peak, browserRssMb());
    }, 1000);
    const before = browserRssMb();
    const run = await page.evaluate(
      async ({ projectId, stereoFile, url, backend, rangeId, start, length, builtIn }) => {
        // Modules from the dev server (typed loosely: the page has no access to the test's imports).
        type Client = typeof import('../../src/workers/separationClient.ts');
        type Model = typeof import('../../src/ml/demucs/model.ts');
        type Ranges = typeof import('../../src/core/stems/ranges.ts');
        const load = (p: string): Promise<unknown> => import(/* @vite-ignore */ `/music_to_sheets/src/${p}`);
        const { startSeparation } = (await load('workers/separationClient.ts')) as Client;
        const { loadModel } = (await load('ml/demucs/model.ts')) as Model;
        const { pendingRange } = (await load('core/stems/ranges.ts')) as Ranges;
        const t0 = performance.now();
        const model = await loadModel({ url, sha256: builtIn.sha256, bytes: builtIn.bytes });
        const loadMs = performance.now() - t0;
        const range = pendingRange(rangeId, { start, end: start + length });
        const saved: number[] = [];
        const etas: (number | null)[] = [];
        const t1 = performance.now();
        const out = await startSeparation(
          { projectId, stereoFile, ranges: [range], model, backend, manifest: builtIn.manifest },
          { onSegmentSaved: () => saved.push(Math.round(performance.now() - t1)), onProgress: (p: { etaSeconds: number | null }) => etas.push(p.etaSeconds) },
        ).promise;
        return { loadMs, wallMs: performance.now() - t1, ...out, segments: range.segmentsTotal, savedAtMs: saved, lastEta: etas.at(-1) ?? null };
      },
      { projectId, stereoFile, url: MODEL_URL, backend, rangeId, start: START * RATE, length: DURATION * RATE, builtIn },
    );
    clearInterval(timer);
    console.log(`${backend}: ${JSON.stringify(run)}; browser RSS ${before} MB before, peak ${peak} MB`);

    const snrs: Record<string, number> = {};
    const errors: Record<string, number> = {};
    for (const stem of STEMS) {
      const got = await fetchFile(page, 'stems', `${projectId}-r${rangeId}-${stem}.wav`);
      writeFileSync(path.join(REF_DIR, `app-${backend}-${stem}.wav`), got);
      const ref = pcm16(readFileSync(path.join(REF_DIR, `${stem}.wav`)));
      const s = snr(ref, pcm16(got));
      const e = errorDbfs(ref, pcm16(got));
      snrs[stem] = Number(s.toFixed(2));
      errors[stem] = Number(e.toFixed(1));
      if (s < 30 && e > ERROR_FLOOR_DBFS) failures.push(`${backend} ${stem}: ${s.toFixed(1)} dB SNR, error ${e.toFixed(1)} dBFS`);
    }
    console.log(`${backend} SNR: ${JSON.stringify(snrs)}; error dBFS: ${JSON.stringify(errors)}`);
    (results['runs'] as unknown[]).push({ requested: backend, ...run, snrDb: snrs, errorDbfs: errors, rssBeforeMb: before, rssPeakMb: peak });
  }

  mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  writeFileSync(OUT_JSON, `${JSON.stringify(results, null, 2)}\n`);
  expect(failures).toEqual([]);
});
