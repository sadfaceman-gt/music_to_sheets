// Reading an ONNX model's inputs and outputs from its protobuf (M3b cycle 10): a hand-made model, and the real model
// files in tools/models (local only, skipped when missing), checked with checkModelIo against the built-ins.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILT_IN_MODELS, checkModelIo } from '../../../src/core/stems/models.ts';
import { inspectModel, ioFromMetadata } from '../../../src/ml/demucs/inspect.ts';
import { readOnnxIo } from '../../../src/ml/demucs/onnxIo.ts';

// ---- a tiny protobuf writer, enough for ModelProto ----
function varint(n: number): number[] {
  const out: number[] = [];
  let v = BigInt.asUintN(64, BigInt(n));
  do {
    let b = Number(v & 127n);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}
const tag = (field: number, wire: number): number[] => varint(field * 8 + wire);
const len = (field: number, body: number[]): number[] => [...tag(field, 2), ...varint(body.length), ...body];
const str = (field: number, s: string): number[] => len(field, [...new TextEncoder().encode(s)]);
const int = (field: number, n: number): number[] => [...tag(field, 0), ...varint(n)];

type D = number | string;
function valueInfo(name: string, dims: D[]): number[] {
  const shape = dims.flatMap((d) => len(1, typeof d === 'number' ? int(1, d) : str(2, d)));
  const tensorType = [...int(1, 1), ...len(2, shape)]; // elem_type FLOAT, shape
  return [...str(1, name), ...len(2, len(1, tensorType))];
}
function tinyModel(inputs: [string, D[]][], outputs: [string, D[]][], initializers: string[] = []): Uint8Array {
  const graph = [
    ...len(1, [...str(1, 'X'), ...str(4, 'Identity')]), // a node (skipped by the reader)
    ...str(2, 'g'),
    ...initializers.flatMap((n) => len(5, [...int(1, 1), ...int(2, 1), ...str(8, n), ...len(9, [0, 0, 128, 63])])),
    ...inputs.flatMap(([n, d]) => len(11, valueInfo(n, d))),
    ...outputs.flatMap(([n, d]) => len(12, valueInfo(n, d))),
  ];
  return new Uint8Array([...int(1, 8), ...str(2, 'test'), ...len(7, graph), ...len(8, [...str(1, ''), ...int(2, 17)])]);
}

describe('readOnnxIo on a hand-made model', () => {
  it('reads names and shapes, symbolic and negative dims, and leaves initializer inputs out', () => {
    const bytes = tinyModel(
      [
        ['mix', [1, 2, 343980]],
        ['w', [3]],
      ],
      [['stems', ['batch', 6, 2, -1]]],
      ['w'],
    );
    expect(readOnnxIo(bytes)).toEqual({ inputs: [{ name: 'mix', shape: [1, 2, 343980] }], outputs: [{ name: 'stems', shape: ['batch', 6, 2, -1] }] });
  });

  it('fits checkModelIo for a 6-stem waveform manifest', () => {
    const io = readOnnxIo(tinyModel([['mix', [1, 2, 343980]]], [['stems', [1, 6, 2, 343980]]]));
    expect(checkModelIo(BUILT_IN_MODELS.htdemucs6.manifest, io)).toEqual([]);
    expect(checkModelIo(BUILT_IN_MODELS.htdemucs.manifest, io).length).toBeGreaterThan(0);
  });

  it('refuses bytes that are not a model', async () => {
    expect(() => readOnnxIo(new TextEncoder().encode('{"name": "not a model"}'))).toThrow();
    expect(() => readOnnxIo(new Uint8Array(0))).toThrow(/ONNX/);
    await expect(inspectModel(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it('ioFromMetadata turns onnxruntime metadata into ModelIo', () => {
    expect(ioFromMetadata([{ name: 'mix', isTensor: true, shape: [1, 2, -1] }], [{ name: 's', isTensor: true, shape: ['b', 6] }])).toEqual({
      inputs: [{ name: 'mix', shape: [1, 2, null] }],
      outputs: [{ name: 's', shape: ['b', 6] }],
    });
  });
});

const files: [string, 'htdemucs' | 'htdemucs6'][] = [
  ['tools/models/htdemucs_embedded.onnx', 'htdemucs'],
  ['tools/models/htdemucs_6s_webgpu.onnx', 'htdemucs6'],
  ['tools/models/htdemucs_6s.onnx', 'htdemucs6'],
];
describe('readOnnxIo on the real models (local)', () => {
  for (const [file, id] of files) {
    it.skipIf(!existsSync(file))(`${file} fits the ${id} manifest`, async () => {
      const io = await inspectModel(readFileSync(file));
      expect(checkModelIo(BUILT_IN_MODELS[id].manifest, io)).toEqual([]);
      const other = id === 'htdemucs' ? 'htdemucs6' : 'htdemucs';
      expect(checkModelIo(BUILT_IN_MODELS[other].manifest, io).length).toBeGreaterThan(0);
    });
  }
});
