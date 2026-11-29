/**
 * A model's inputs and outputs, read in the browser so the Stems screen can run checkModelIo on a Custom model
 * (M3b cycle 10). By default straight from the ONNX protobuf (readOnnxIo): milliseconds, and no second copy of the
 * weights in WASM memory. `{ session: true }` instead opens a WASM onnxruntime-web session (one thread), reads its
 * inputMetadata and outputMetadata and releases it: slower and needs the model's size again in memory, but also
 * proves onnxruntime can load the file.
 */
import type { ModelIo } from '../../core/stems/models.ts';
import { readOnnxIo } from './onnxIo.ts';

type Dim = number | string | null;

interface ValueMetadata {
  name: string;
  isTensor?: boolean;
  shape?: ReadonlyArray<number | string>;
}

/** onnxruntime's metadata as ModelIo (a non-tensor value gets an empty shape). */
export function ioFromMetadata(inputs: readonly ValueMetadata[], outputs: readonly ValueMetadata[]): ModelIo {
  const conv = (m: ValueMetadata): { name: string; shape: Dim[] } => ({ name: m.name, shape: m.shape ? m.shape.map((d) => (typeof d === 'number' && d < 0 ? null : d)) : [] });
  return { inputs: inputs.map(conv), outputs: outputs.map(conv) };
}

export async function inspectModel(bytes: Uint8Array, options: { session?: boolean } = {}): Promise<ModelIo> {
  if (!options.session) return readOnnxIo(bytes);
  const ort = await import('onnxruntime-web/wasm');
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'disabled' });
  try {
    return ioFromMetadata(session.inputMetadata, session.outputMetadata);
  } finally {
    await session.release();
  }
}
