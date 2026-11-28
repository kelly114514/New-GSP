import { encode as encodePng } from 'fast-png';

/** 旧课件8002记录：12字节容器头后是标准DIB。补BMP文件头供浏览器解码，不改像素。 */
export function legacyBitmap(record: Uint8Array): { bytes: Uint8Array; width: number; height: number } | undefined {
  if (record.length < 52 || String.fromCharCode(...record.subarray(0, 4)) !== ' DIB') return;
  const dib = record.subarray(12), v = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  const header = v.getUint32(0, true), width = v.getInt32(4, true), height = Math.abs(v.getInt32(8, true));
  const bits = v.getUint16(14, true), compression = v.getUint32(16, true);
  if (header < 40 || header > dib.length || v.getUint16(12, true) !== 1 || ![1, 4, 8, 16, 24, 32].includes(bits) || ![0, 3].includes(compression) || width <= 0 || height <= 0 || width * height > 25000000) return;
  const colors = v.getUint32(32, true) || (bits <= 8 ? 2 ** bits : 0);
  const offset = header + colors * 4 + (header === 40 && compression === 3 ? 12 : 0);
  const size = Math.ceil(width * bits / 32) * 4 * height;
  if (offset > dib.length || size > dib.length - offset) return;
  const bytes = new Uint8Array(14 + dib.length), b = new DataView(bytes.buffer);
  bytes.set([66, 77]); b.setUint32(2, bytes.length, true); b.setUint32(10, 14 + offset, true); bytes.set(dib, 14);
  return { bytes, width, height };
}

/** BITMAPINFOHEADER 的 24/32 位 BI_RGB 按 BGR 存储。32 位的第四字节不参与显示。 */
export function bitmapPng(bytes: Uint8Array, transparentWhite = false): Uint8Array | undefined {
  if (bytes.length < 54 || bytes[0] !== 66 || bytes[1] !== 77) return;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = v.getUint32(10, true), width = v.getInt32(18, true), signedHeight = v.getInt32(22, true);
  const height = Math.abs(signedHeight), bits = v.getUint16(28, true);
  if (v.getUint32(14, true) !== 40 || v.getUint16(26, true) !== 1 || v.getUint32(30, true) !== 0 ||
      (bits !== 24 && bits !== 32) || width <= 0 || height === 0 || width * height > 25000000 || offset < 54) return;
  const step = bits / 8, stride = Math.ceil(width * step / 4) * 4;
  if (offset + stride * height > bytes.length) return;
  const channels = transparentWhite ? 4 : 3;
  const pixels = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const row = offset + (signedHeight > 0 ? height - 1 - y : y) * stride;
    for (let x = 0; x < width; x++) {
      const at = row + x * step, out = (y * width + x) * channels;
      const r = bytes[at + 2], g = bytes[at + 1], b = bytes[at];
      if (transparentWhite && r === 255 && g === 255 && b === 255) continue;
      pixels[out] = r; pixels[out + 1] = g; pixels[out + 2] = b;
      if (transparentWhite) pixels[out + 3] = 255;
    }
  }
  return encodePng({ width, height, channels, data: pixels });
}
