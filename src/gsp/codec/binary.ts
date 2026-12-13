/** 记录缓冲区、字节顺序、原版文字及像素换算。 */
import { CM, cmToPx } from '../../core/expr';

export const enc = new TextEncoder(), dec = new TextDecoder('utf-8');
const gbk = new TextDecoder('gbk');
/** 老工具混用 UTF-8 与简体中文代码页；先严格解 UTF-8，失败才按 GBK 解，原始工具段仍原样保留。 */
export function legacyText(bytes: Uint8Array, preferGbk = false): string {
  if (preferGbk) return gbk.decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return gbk.decode(bytes); }
}
/** 文件里的位置是 96 dpi 的逻辑像素（原版实测：150% 缩放下用真实鼠标在物理 300 像素处放点，文件里是 200；文本框命中范围 = 文件里的矩形 × 1.5）。新版的页面坐标也是逻辑像素（视图按屏幕缩放放大），所以读写不需要换算，只取整。 */
export const fpx = (v: number) => Math.max(-32768, Math.min(32767, Math.round(v)));   // 有符号 16 位，写入时按补码存放
export const upx = (v: number) => v;
export const hex = (c: string) => c.length === 7 ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : [0, 0, 0];
export const rgb = (r: number, g: number, b: number) => `#${[r, g, b].map(x => x.toString(16).padStart(2, '0')).join('')}`;

/** 对默认厘米换算不能精确复原的记录，额外保留原始像素数。 */
export function exactPixels<K extends string>(field: K, px: number): Partial<Record<K, number>> {
  return cmToPx(px / CM) === px ? {} : { [field]: px } as Record<K, number>;
}

// ======================= 编码 =======================
export class Out {
  chunks: Uint8Array[] = [];
  rec(tag: number, data: Uint8Array = new Uint8Array()) {
    const b = new Uint8Array(8 + data.length), v = new DataView(b.buffer);
    v.setUint32(0, data.length, true); v.setUint32(4, tag, true); b.set(data, 8); this.chunks.push(b);
  }
  bytes(): Uint8Array { const n = this.chunks.reduce((s, c) => s + c.length, 0), r = new Uint8Array(n); let o = 0; for (const c of this.chunks) { r.set(c, o); o += c.length; } return r; }
}
export class Buf {
  v: DataView; b: Uint8Array; o = 0;
  constructor(n: number) { this.b = new Uint8Array(n); this.v = new DataView(this.b.buffer); }
  u16(x: number) { this.v.setUint16(this.o, x, true); this.o += 2; return this; }
  i16(x: number) { this.v.setInt16(this.o, x, true); this.o += 2; return this; }
  u32(x: number) { this.v.setUint32(this.o, x, true); this.o += 4; return this; }
  f64(x: number) { this.v.setFloat64(this.o, x, true); this.o += 8; return this; }
  skip(n: number) { this.o += n; return this; }
}

export function compat(kind: 'file' | 'page' | 'tool'): Uint8Array {
  const prefix = new Uint8Array(16), view = new DataView(prefix.buffer);
  const versions = { file: [5, 5, 5, 3, 3, 4], page: [1, 4, 4, 1, 1, 2], tool: [2, 4, 4, 3, 3, 4] };
  versions[kind].forEach((v, i) => view.setUint16(i * 2, v, true));
  const msg = enc.encode('文档内容暂不兼容。');
  const part = (n: number) => { const b = new Uint8Array(2 + n + 1); new DataView(b.buffer).setUint16(0, n, true); b.fill(32, 2, 2 + n); b.set(msg, 2); return b; };
  const bits = kind === 'file' ? [prefix, part(121), part(121), part(87)] :
    kind === 'tool' ? [prefix, new Uint8Array(4), part(120), new Uint8Array([6]), part(93)] :
      [prefix, new Uint8Array(4), part(66), new Uint8Array(1), part(121)];
  const out = new Uint8Array(bits.reduce((s, b) => s + b.length, 0)); let i = 0; for (const b of bits) { out.set(b, i); i += b.length; } return out;
}

// ======================= 自定义工具 =======================
export const cat = (parts: Uint8Array[]) => { const r = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { r.set(p, o); o += p.length; } return r; };
export const recBytes = (tag: number, data: Uint8Array = new Uint8Array()) => { const b = new Uint8Array(8 + data.length), v = new DataView(b.buffer); v.setUint32(0, data.length, true); v.setUint32(4, tag, true); b.set(data, 8); return b; };
