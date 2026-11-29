/**
 * Reading a safetensors file (https://github.com/huggingface/safetensors): an 8-byte little-endian header length,
 * a JSON header naming each tensor's dtype, shape and byte range, then the raw data. Only float32 is needed here.
 */
export interface Tensor {
  shape: number[];
  data: Float32Array;
}

export function readSafetensors(bytes: ArrayBuffer | Uint8Array): Map<string, Tensor> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength < 8) throw new Error('Not a safetensors file');
  const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
  const headerLength = Number(dv.getBigUint64(0, true));
  if (headerLength <= 0 || 8 + headerLength > view.byteLength) throw new Error('Bad safetensors header');
  const header = JSON.parse(new TextDecoder().decode(view.subarray(8, 8 + headerLength))) as Record<
    string,
    { dtype: string; shape: number[]; data_offsets: [number, number] }
  >;
  const base = 8 + headerLength;
  const tensors = new Map<string, Tensor>();
  for (const [name, entry] of Object.entries(header)) {
    if (name === '__metadata__') continue;
    if (entry.dtype !== 'F32') throw new Error(`${name}: unsupported dtype ${entry.dtype}`);
    const [start, end] = entry.data_offsets;
    const count = entry.shape.reduce((a, b) => a * b, 1);
    if ((end - start) !== count * 4 || base + end > view.byteLength) throw new Error(`${name}: bad byte range`);
    // Copied: the data is not necessarily 4-byte aligned, and the copy does not pin the file's buffer.
    const data = new Float32Array(count);
    new Uint8Array(data.buffer).set(view.subarray(base + start, base + end));
    tensors.set(name, { shape: entry.shape, data });
  }
  return tensors;
}
