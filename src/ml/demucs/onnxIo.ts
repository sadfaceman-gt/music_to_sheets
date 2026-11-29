/**
 * Reads an ONNX model's graph inputs and outputs (names and shapes) straight from its protobuf bytes (M3b cycle 10),
 * so a Custom model can be checked against its manifest (checkModelIo) without building an onnxruntime session: no
 * second copy of the weights in WASM memory and no seconds of session start-up. Pure; no dependency.
 *
 * The fields read (onnx.proto3): ModelProto.graph = 7; GraphProto.initializer = 5, input = 11, output = 12;
 * ValueInfoProto.name = 1, type = 2; TypeProto.tensor_type = 1; TypeProto.Tensor.shape = 2;
 * TensorShapeProto.dim = 1; Dimension.dim_value = 1, dim_param = 2; TensorProto.name = 8.
 * Graph inputs that are initializers (IR version < 4 lists weights as inputs) are left out, as onnxruntime does.
 */
import type { ModelIo } from '../../core/stems/models.ts';

type Dim = number | string | null;

class Reader {
  pos: number;
  readonly end: number;
  readonly buf: Uint8Array;
  constructor(buf: Uint8Array, start = 0, end = buf.length) {
    this.buf = buf;
    this.pos = start;
    this.end = end;
  }
  get done(): boolean {
    return this.pos >= this.end;
  }
  /** A varint as a signed int64 (exact, via BigInt; for dims, which may be negative). */
  int64(): number {
    let result = 0n;
    for (let i = 0n; i < 10n; i++) {
      if (this.pos >= this.end) throw new Error('ONNX: truncated varint');
      const b = this.buf[this.pos++]!;
      result |= BigInt(b & 0x7f) << (7n * i);
      if ((b & 0x80) === 0) return Number(BigInt.asIntN(64, result));
    }
    throw new Error('ONNX: varint too long');
  }
  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new Error('ONNX: truncated varint');
      const b = this.buf[this.pos++]!;
      result += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return result;
      mul *= 128;
    }
    throw new Error('ONNX: varint too long');
  }
  /** A tag's field number and wire type. */
  tag(): [number, number] {
    const t = this.varint();
    return [Math.floor(t / 8), t & 7];
  }
  /** A length-delimited field's [start, end). */
  bytes(): [number, number] {
    const n = this.varint();
    const start = this.pos;
    if (start + n > this.end) throw new Error('ONNX: truncated field');
    this.pos += n;
    return [start, start + n];
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`ONNX: unsupported wire type ${wire}`);
    if (this.pos > this.end) throw new Error('ONNX: truncated field');
  }
  sub([start, end]: [number, number]): Reader {
    return new Reader(this.buf, start, end);
  }
}

const decoder = new TextDecoder();
const text = (r: Reader, [s, e]: [number, number]): string => decoder.decode(r.buf.subarray(s, e));

/** Calls `fn` for each field of the message in `r`; skips the rest. */
function fields(r: Reader, fn: (field: number, wire: number, r: Reader) => boolean): void {
  while (!r.done) {
    const [field, wire] = r.tag();
    if (!fn(field, wire, r)) r.skip(wire);
  }
}

function readDim(r: Reader): Dim {
  let dim: Dim = null;
  fields(r, (f, w, rr) => {
    if (f === 1 && w === 0) {
      dim = rr.int64();
      return true;
    }
    if (f === 2 && w === 2) {
      dim = text(rr, rr.bytes());
      return true;
    }
    return false;
  });
  return dim;
}

function readShape(r: Reader): Dim[] {
  const dims: Dim[] = [];
  fields(r, (f, w, rr) => {
    if (f === 1 && w === 2) {
      dims.push(readDim(rr.sub(rr.bytes())));
      return true;
    }
    return false;
  });
  return dims;
}

function readValueInfo(r: Reader): { name: string; shape: Dim[] } {
  let name = '';
  let shape: Dim[] = [];
  fields(r, (f, w, rr) => {
    if (f === 1 && w === 2) {
      name = text(rr, rr.bytes());
      return true;
    }
    if (f === 2 && w === 2) {
      // TypeProto: tensor_type (1) -> shape (2)
      fields(rr.sub(rr.bytes()), (tf, tw, tr) => {
        if (tf === 1 && tw === 2) {
          fields(tr.sub(tr.bytes()), (sf, sw, sr) => {
            if (sf === 2 && sw === 2) {
              shape = readShape(sr.sub(sr.bytes()));
              return true;
            }
            return false;
          });
          return true;
        }
        return false;
      });
      return true;
    }
    return false;
  });
  return { name, shape };
}

/** An initializer's name (TensorProto field 8), skipping its data. */
function readInitializerName(r: Reader): string {
  let name = '';
  fields(r, (f, w, rr) => {
    if (f === 8 && w === 2) {
      name = text(rr, rr.bytes());
      return true;
    }
    return false;
  });
  return name;
}

/** The model's graph inputs and outputs. Throws when the bytes aren't an ONNX model with a graph. */
export function readOnnxIo(bytes: Uint8Array): ModelIo {
  const top = new Reader(bytes);
  let graph: [number, number] | null = null;
  fields(top, (f, w, r) => {
    if (f === 7 && w === 2) {
      graph = r.bytes();
      return true;
    }
    return false;
  });
  if (!graph) throw new Error("That file isn't an ONNX model (it has no graph).");
  const inputs: ModelIo['inputs'] = [];
  const outputs: ModelIo['outputs'] = [];
  const initializers = new Set<string>();
  fields(top.sub(graph), (f, w, r) => {
    if (w !== 2) return false;
    if (f === 11) inputs.push(readValueInfo(r.sub(r.bytes())));
    else if (f === 12) outputs.push(readValueInfo(r.sub(r.bytes())));
    else if (f === 5) initializers.add(readInitializerName(r.sub(r.bytes())));
    else return false;
    return true;
  });
  if (outputs.length === 0) throw new Error("That file isn't an ONNX model (its graph has no outputs).");
  return { inputs: inputs.filter((i) => !initializers.has(i.name)), outputs };
}
