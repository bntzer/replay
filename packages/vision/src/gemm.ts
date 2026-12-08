import type { InferenceSession } from 'onnxruntime-node';
import { loadOrt } from './session.ts';

/**
 * Dot products of every row of `a` (n by dim) with every row of `b` (m by
 * dim), as an n by m matrix. Face clustering compares tens of thousands of
 * faces with thousands of groups, which is minutes in a JavaScript loop and
 * about a second as a matrix multiply.
 */
export type DotProducts = (a: Float32Array, n: number, b: Float32Array, m: number, dim: number) => Promise<Float32Array>;

export const jsDotProducts: DotProducts = async (a, n, b, m, dim) => {
  const out = new Float32Array(n * m);
  for (let i = 0; i < n; i++) {
    const ai = i * dim;
    for (let j = 0; j < m; j++) {
      const bj = j * dim;
      let s = 0;
      for (let k = 0; k < dim; k++) s += a[ai + k]! * b[bj + k]!;
      out[i * m + j] = s;
    }
  }
  return out;
};

// Just enough protobuf to write an ONNX model by hand.
const varint = (value: number): number[] => {
  const bytes: number[] = [];
  let v = value;
  while (v > 0x7f) {
    bytes.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v);
  return bytes;
};
const tag = (field: number, wire: number) => varint((field << 3) | wire);
const int = (field: number, value: number) => [...tag(field, 0), ...varint(value)];
const bytesField = (field: number, content: number[]) => [...tag(field, 2), ...varint(content.length), ...content];
const text = (field: number, value: string) => bytesField(field, [...Buffer.from(value, 'utf8')]);

/** A float tensor of two dimensions, both named rather than fixed. */
function matrixInfo(name: string, rows: string, cols: string): number[] {
  const dim = (param: string) => bytesField(1, text(2, param));
  const shape = bytesField(2, [...dim(rows), ...dim(cols)]);
  const tensor = bytesField(1, [...int(1, 1), ...shape]);
  return [...text(1, name), ...bytesField(2, tensor)];
}

/** An ONNX model that is one Gemm: C = A times B transposed. */
export function gemmModel(): Uint8Array {
  const attribute = [...text(1, 'transB'), ...int(3, 1), ...int(20, 2)];
  const node = [...text(1, 'A'), ...text(1, 'B'), ...text(2, 'C'), ...text(3, 'similarity'), ...text(4, 'Gemm'), ...bytesField(5, attribute)];
  const graph = [
    ...bytesField(1, node),
    ...text(2, 'similarity'),
    ...bytesField(11, matrixInfo('A', 'n', 'd')),
    ...bytesField(11, matrixInfo('B', 'm', 'd')),
    ...bytesField(12, matrixInfo('C', 'n', 'm')),
  ];
  const opset = [...text(1, ''), ...int(2, 13)];
  return Uint8Array.from([...int(1, 8), ...text(2, 'replay'), ...bytesField(7, graph), ...bytesField(8, opset)]);
}

/** Cells per multiply, so a large comparison never needs gigabytes at once. */
const MAX_CELLS = 32 * 1024 * 1024;

/** `DotProducts` on onnxruntime's matrix multiply, which uses every core. */
export async function ortDotProducts(options: { threads?: number } = {}): Promise<DotProducts> {
  const ort = await loadOrt();
  const session: InferenceSession = await ort.InferenceSession.create(gemmModel(), {
    logSeverityLevel: 3,
    ...(options.threads ? { intraOpNumThreads: options.threads } : {}),
  });
  return async (a, n, b, m, dim) => {
    const out = new Float32Array(n * m);
    if (n === 0 || m === 0) return out;
    const rowsPerCall = Math.max(1, Math.floor(MAX_CELLS / m));
    for (let start = 0; start < n; start += rowsPerCall) {
      const rows = Math.min(rowsPerCall, n - start);
      const result = await session.run({
        A: new ort.Tensor('float32', a.subarray(start * dim, (start + rows) * dim), [rows, dim]),
        B: new ort.Tensor('float32', b.subarray(0, m * dim), [m, dim]),
      });
      out.set(result.C!.data as Float32Array, start * m);
    }
    return out;
  };
}
