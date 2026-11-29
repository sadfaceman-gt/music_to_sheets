/**
 * M3b cycle 10: the model switch on the Stems step (Design 7.3). HT-Demucs 6 separating to six stems, the switch's
 * warning (MB shown, Cancel keeps the stems, Switch deletes them from OPFS), a Custom model (test/htdemucs_embedded.onnx
 * with a manifest written here) checked, refused when its manifest doesn't fit and asked for again when its file is
 * gone, the six-stem mixer and roles across a reload, and a v6 project opening as v7 with its stems.
 *
 * One short generated song (12 s, 120 BPM), section A planned (about 6 s: one segment), WASM. Both model files are
 * served from a small local Range server; without them the spec is skipped (CI restores them from the Actions cache).
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { ana, plan, stems } from './helpers.ts';
import { inst, planOf } from './planFixture.ts';
import { songShort } from './songs.ts';
import type { ChordBlock, KeyBlock, SectionBlock, Timeline } from '../../src/core/timeline/types.ts';

const FILES: Record<string, string> = { 'htdemucs.onnx': 'test/htdemucs_embedded.onnx', 'htdemucs6.onnx': 'test/htdemucs_6s_webgpu.onnx' };
const HT = FILES['htdemucs.onnx']!;
const HT6 = FILES['htdemucs6.onnx']!;
const hasModels = existsSync(HT) && existsSync(HT6);
const SIX = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];
const FOUR = ['drums', 'bass', 'other', 'vocals'];

const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range, content-length, accept-ranges', 'cross-origin-resource-policy': 'cross-origin' };

function modelServer(): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...CORS, 'access-control-allow-headers': 'range', 'access-control-allow-methods': 'GET' }).end();
      return;
    }
    const path = FILES[(req.url ?? '').split('/').pop()!.split('?')[0]!];
    if (!path) {
      res.writeHead(404, CORS).end();
      return;
    }
    const size = statSync(path).size;
    const m = req.headers.range ? /bytes=(\d+)-/.exec(req.headers.range) : null;
    const from = m ? Number(m[1]) : 0;
    const headers: Record<string, string> = { ...CORS, 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes', 'content-length': String(size - from) };
    if (from > 0) headers['content-range'] = `bytes ${from}-${size - 1}/${size}`;
    res.writeHead(from > 0 ? 206 : 200, headers);
    createReadStream(path, { start: from }).pipe(res);
  });
}

test.describe('Stems model switch on a short song', () => {
  test.skip(!hasModels, `The models are missing: put them at ${HT} and ${HT6} (tools/models/README.md) to run this spec.`);
  test.describe.configure({ mode: 'serial', timeout: 240_000 });

  let page: Page;
  let projectId: string;
  let http: Server | null = null;

  async function reloadStems() {
    await page.waitForTimeout(1000);
    await page.reload();
    await stems.waitReady(page);
    await stems.setBackend(page, 'wasm');
  }
  async function separateOnce() {
    await expect(page.getByTestId('stems-separate')).toBeEnabled({ timeout: 120_000 });
    await page.getByTestId('stems-separate').click();
    await expect.poll(async () => (await stems.run(page)).state, { timeout: 200_000 }).toMatch(/done|error/);
    const run = await stems.run(page);
    expect(run.error).toBeNull();
    expect(run.state).toBe('done');
  }
  async function expectStemWavs(stemNames: string[]) {
    const s = await stems.get(page);
    expect(s.ranges.length).toBeGreaterThan(0);
    const files = await stems.files(page, projectId);
    for (const r of s.ranges) {
      expect(r.status).toBe('done');
      for (const stem of stemNames) {
        const name = `${projectId}-r${r.id}-${stem}.wav`;
        expect(files[name], name).toBe(44 + 4 * r.lengthSamples);
        expect(await stems.peak(page, name), `${name} is silent`).toBeGreaterThan(0);
      }
    }
    const wavs = Object.keys(files).filter((n) => n.endsWith('.wav'));
    expect(wavs).toHaveLength(stemNames.length * s.ranges.length);
  }
  async function pickCustom(onnx: string, manifest: unknown) {
    await page.getByTestId('custom-onnx').setInputFiles(onnx);
    await page.getByTestId('custom-manifest').setInputFiles({ name: 'manifest.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(manifest)) });
    await page.getByTestId('custom-use').click();
  }

  test.beforeAll(async ({ browser }: { browser: Browser }, testInfo) => {
    testInfo.setTimeout(180_000);
    const srv = modelServer();
    http = srv;
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/e2e-models`;
    page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await page.addInitScript((b) => {
      localStorage.setItem('mts.firstRunDone', 'yes');
      sessionStorage.setItem('mts.test.modelUrl.htdemucs', `${b}/htdemucs.onnx`);
      sessionStorage.setItem('mts.test.modelUrl.htdemucs6', `${b}/htdemucs6.onnx`);
    }, base);
    await page.goto('./');
    await page.getByTestId('import-input').setInputFiles(songShort());
    await page.getByTestId('analysis-screen').waitFor();
    await ana.waitDone(page);
    projectId = await ana.projectId(page);
    const g = (await ana.grid(page))!;
    const bars = g.downbeats.map((i) => g.beats[i]!);
    const dur = 12;
    let id = 1;
    const key: KeyBlock[] = [{ id: id++, row: 'key', start: 0, end: dur, reviewed: true, name: { tonic: { letter: 'C', accidental: '' }, mode: 'major' } }];
    const edges = [0, ...bars.slice(1), dur];
    const chord: ChordBlock[] = edges.slice(0, -1).map((start, i) => ({
      id: id++,
      row: 'chord',
      start,
      end: edges[i + 1]!,
      reviewed: true,
      name: { kind: 'chord', root: { letter: 'C', accidental: '' }, quality: 'maj', extension: 'none', alterations: [], bass: null },
    }));
    const sEdges = [0, bars[2]!, bars[5]!, dur];
    const names: SectionBlock['name'][] = ['verse', 'chorus', 'outro'];
    const section: SectionBlock[] = sEdges.slice(0, -1).map((start, i) => ({ id: id++, row: 'section', start, end: sEdges[i + 1]!, reviewed: true, name: names[i]! }));
    const tl: Timeline = { key, chord, section, nextId: id };
    await ana.setTimeline(page, tl);
    await expect.poll(() => ana.timeline(page)).toEqual(tl);
    await page.getByTestId('finish-analysis').click();
    await expect(page.getByTestId('finished-badge')).toBeVisible();
    await page.getByTestId('step-plan').click();
    await plan.waitReady(page);
    await plan.set(page, planOf([inst(1, section[0]!.id)]));
    await expect(page.getByTestId('step-stems')).toBeEnabled();
    await page.getByTestId('step-stems').click();
    await stems.waitReady(page);
    await stems.setBackend(page, 'wasm');
  });
  test.afterAll(async () => {
    await page?.close();
    http?.closeAllConnections();
    await new Promise((resolve) => (http ? http.close(resolve) : resolve(undefined)));
  });

  test('the switch lists three models; with nothing separated it switches at once', async () => {
    await expect(page.getByTestId('model-switch')).toContainText('HT-Demucs 6 (Experimental)');
    await expect(page.getByTestId('model-switch')).toContainText('Adds guitar and piano stems; the piano stem bleeds');
    await expect(page.getByTestId('model-switch')).toContainText('Your own HT-Demucs-shaped ONNX model and its manifest');
    expect((await stems.model(page)).id).toBe('htdemucs');
    await page.getByTestId('model-choice-htdemucs6').check();
    await expect.poll(async () => (await stems.model(page)).id).toBe('htdemucs6');
    expect(await stems.switchDialog(page)).toBeNull();
    await expect(page.getByTestId('stems-model')).toHaveAttribute('data-model', 'htdemucs6');
    await expect(page.getByTestId('stems-model')).toContainText('284.8 MB, 6 stems');
  });

  test('HT-Demucs 6 separates one segment to six stems; the six-stem mixer and roles survive a reload', async () => {
    await expect.poll(() => stems.modelState(page)).not.toBe('checking');
    if ((await stems.modelState(page)) !== 'ready') {
      await page.getByTestId('model-download').click();
      await expect(page.getByTestId('model-status')).toHaveText('Model ready (284.8 MB, cached)', { timeout: 180_000 });
    }
    await separateOnce();
    await expectStemWavs(SIX);
    await expect(page.getByTestId('stems-separated')).toContainText('separated');
    // Mixer: Original plus six stems in display order.
    const rows = page.locator('[data-testid^="mixer-"][data-testid$="-volume"]');
    await expect(rows).toHaveCount(7);
    const order = await page.locator('tr[data-testid^="mixer-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(order).toEqual(['mixer-original', 'mixer-vocals', 'mixer-drums', 'mixer-bass', 'mixer-guitar', 'mixer-piano', 'mixer-other']);
    await expect(page.getByTestId('mixer-piano')).toContainText('Piano');
    await expect(page.getByTestId('mixer-guitar-role')).toHaveValue('harmony');
    await page.getByTestId('mixer-guitar-role').selectOption('counterMelody');
    await page.getByTestId('mixer-piano-mute').click();
    await expect.poll(async () => (await stems.mixer(page)).gains['piano']).toBe(0);
    await reloadStems();
    const s = await stems.get(page);
    expect(s.model.id).toBe('htdemucs6');
    expect(s.roles['guitar']).toBe('counterMelody');
    expect(s.mixer['piano']!.mute).toBe(true);
    await expect(page.getByTestId('mixer-guitar-role')).toHaveValue('counterMelody');
    await expect(page.getByTestId('mixer-piano-mute')).toHaveAttribute('aria-pressed', 'true');
  });

  test('switching with stems warns with the MB; Cancel keeps them, Switch deletes them from OPFS', async () => {
    const before = await stems.files(page, projectId);
    const wavBytes = Object.entries(before)
      .filter(([n]) => n.endsWith('.wav'))
      .reduce((n, [, b]) => n + b, 0);
    expect(wavBytes).toBeGreaterThan(0);
    // The radio stays on the current model until the switch is confirmed, so click (not check).
    await page.getByTestId('model-choice-htdemucs').click();
    await expect(page.getByTestId('switch-dialog')).toBeVisible();
    const text = await page.getByTestId('switch-dialog-text').textContent();
    expect(text).toMatch(/^Switch to HT-Demucs\? This deletes the separated stems of HT-Demucs 6 \(Experimental\) \((\d+\.\d) MB\)\. Separating again takes (about|less than) .+\.$/);
    expect(text).toContain(`(${(wavBytes / 1e6).toFixed(1)} MB)`);
    await page.getByTestId('switch-cancel').click();
    await expect(page.getByTestId('switch-dialog')).toHaveCount(0);
    expect((await stems.model(page)).id).toBe('htdemucs6');
    await expect(page.getByTestId('model-choice-htdemucs6')).toBeChecked();
    expect(await stems.files(page, projectId)).toEqual(before);

    await page.getByTestId('model-choice-htdemucs').click();
    await page.getByTestId('switch-confirm').click();
    await expect(page.getByTestId('switch-dialog')).toHaveCount(0);
    await expect.poll(async () => (await stems.model(page)).id).toBe('htdemucs');
    await expect.poll(() => stems.files(page, projectId)).toEqual({});
    const s = await stems.get(page);
    expect(s.ranges.every((r) => r.status === 'pending')).toBe(true);
    expect(Object.keys(s.roles).sort()).toEqual([...FOUR].sort());
    await expect(page.getByTestId('stems-separated')).toHaveText('Nothing separated yet');
    await expect(page.locator('tr[data-testid^="mixer-"]')).toHaveCount(5);
  });

  test('a Custom model whose manifest does not fit is refused with the reason; a fitting one loads and separates', async () => {
    await page.getByTestId('model-choice-custom').check();
    await expect(page.getByTestId('custom-model')).toBeVisible();
    // Kind waveform: the file has two inputs.
    await pickCustom(HT, { name: 'My HT', kind: 'waveform', stems: FOUR });
    await expect(page.getByTestId('custom-problems')).toBeVisible({ timeout: 120_000 });
    expect((await stems.customProblems(page)).join(' ')).toMatch(/input/i);
    expect((await stems.model(page)).id).toBe('htdemucs');
    // Six stems: no output has six.
    await pickCustom(HT, { name: 'My HT', kind: 'demucs-spectrogram', stems: SIX });
    await expect.poll(async () => (await stems.customProblems(page)).join(' '), { timeout: 120_000 }).toMatch(/has 4 stems; the manifest lists 6/);
    await expect(page.getByTestId('custom-problems')).toBeVisible();
    expect((await stems.model(page)).id).toBe('htdemucs');
    // A manifest that isn't valid at all.
    await page.getByTestId('custom-manifest').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"kind":"nope"}') });
    await expect(page.getByTestId('custom-problems')).toContainText('"kind" must be one of');
    // The right one.
    await pickCustom(HT, { name: 'My HT', kind: 'demucs-spectrogram', stems: FOUR });
    await expect.poll(async () => (await stems.model(page)).id, { timeout: 120_000 }).toBe('custom');
    const m = await stems.model(page);
    expect(m.manifest.name).toBe('My HT');
    expect(m.manifest.stems).toEqual(FOUR);
    await expect(page.getByTestId('custom-model')).toHaveCount(0);
    await expect(page.getByTestId('model-status')).toHaveText('Model ready (180.5 MB, on this device)');
    await separateOnce();
    await expectStemWavs(FOUR);
  });

  test('after a reload with the custom file gone, the panel asks for the same file again', async () => {
    const sha = (await stems.model(page)).sha256;
    await page.evaluate(async (s) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('models');
      await dir.removeEntry(`custom-${s}.onnx`);
    }, sha);
    await reloadStems();
    await expect(page.getByTestId('stems-model')).toHaveAttribute('data-state', 'missing');
    await expect(page.getByTestId('model-status')).toContainText("My HT isn't on this device");
    await expect(page.getByTestId('stems-model')).toContainText('Load My HT again (180.5 MB)');
    await expect(page.getByTestId('stems-separate')).toBeDisabled();
    // Another file is refused.
    await page.getByTestId('model-file').setInputFiles({ name: 'other.onnx', mimeType: 'application/octet-stream', buffer: Buffer.from('not the model') });
    await expect(page.getByTestId('model-error')).toHaveAttribute('data-code', 'different');
    await expect(page.getByTestId('model-error')).toContainText("That isn't the same file");
    await page.getByTestId('model-file').setInputFiles(HT);
    await expect(page.getByTestId('model-status')).toHaveText('Model ready (180.5 MB, on this device)', { timeout: 120_000 });
    // The stems are still there.
    await expect(page.getByTestId('stems-separated')).not.toHaveText('Nothing separated yet');
  });

  test('a cycle 9 project (schema v6) opens as v7 on HT-Demucs with its stems', async () => {
    // The custom model above is the HT-Demucs file, so its ranges carry HT-Demucs's SHA-256, as a v6 record would.
    const ranges = (await stems.get(page)).ranges;
    await page.waitForTimeout(2500);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('mts');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction('projects', 'readwrite');
            const store = tx.objectStore('projects');
            const all = store.getAll();
            all.onsuccess = () => {
              for (const row of all.result as Record<string, unknown>[]) {
                row['schemaVersion'] = 6;
                const st = row['stems'] as Record<string, unknown>;
                delete st['model'];
                st['roles'] = { vocals: 'lead', drums: 'drums', bass: 'bass', other: 'harmony' };
                st['mixer'] = Object.fromEntries(['original', 'vocals', 'drums', 'bass', 'other'].map((k) => [k, { mute: false, solo: false, volume: 1 }]));
                store.put(row);
              }
            };
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    await reloadStems();
    const s = await stems.get(page);
    expect(s.model.id).toBe('htdemucs');
    expect(s.ranges).toEqual(ranges);
    expect(Object.keys(s.roles).sort()).toEqual([...FOUR].sort());
    await expect(page.getByTestId('model-choice-htdemucs')).toBeChecked();
    await expect(page.getByTestId('stems-separated')).not.toHaveText('Nothing separated yet');
    await expect(page.getByTestId('stems-separate')).toHaveText('Separated');
    await expectStemWavs(FOUR);
  });
});
