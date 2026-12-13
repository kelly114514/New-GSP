/** 位图资源、PNG 字节与图片编号。 */
import type { Doc } from '../../core/model';
import { bitmapPng } from '../bitmap';
import { Unsupported } from './format';

// ---- 图片（1300 资源 + 类别 16 对象）：原版样本 i01–i03 及 205 个样例 ----
export function b64ToBytes(b64: string): Uint8Array { const bin = atob(b64), r = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) r[i] = bin.charCodeAt(i); return r; }
export function bytesToB64(b: Uint8Array): string { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); }
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** PNG 的像素宽高（IHDR）；不是 PNG 返回 undefined。 */
export function pngSize(b: Uint8Array): { w: number; h: number } | undefined {
  if (b.length < 24 || PNG_MAGIC.some((m, i) => b[i] !== m)) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return { w: v.getUint32(16), h: v.getUint32(20) };
}
/** 原版文件里 1300 记录补过偶数字节，PNG 末尾可能多一个字节：按 IEND 截断。 */
export function trimPng(b: Uint8Array): Uint8Array {
  for (let i = b.length - 8; i >= 8; i--) if (b[i] === 0x49 && b[i + 1] === 0x45 && b[i + 2] === 0x4e && b[i + 3] === 0x44) return b.subarray(0, i + 8);
  return b;
}
export function imageResource(d: { data: string; mime: string }): { bytes: Uint8Array; w: number; h: number } {
  if (d.mime !== 'image/png') throw new Unsupported(`图片格式 ${d.mime}（只有 PNG 能写成原版格式）`);
  const bytes = b64ToBytes(d.data), sz = pngSize(bytes);
  if (!sz || !sz.w || !sz.h) throw new Unsupported('图片数据不是有效的 PNG');
  return { bytes, w: sz.w, h: sz.h };
}
export function rec1300(bytes: Uint8Array, w: number, h: number): Uint8Array {
  const n = (8 + bytes.length + 1) & ~1, b = new Uint8Array(n), v = new DataView(b.buffer); v.setUint32(0, w, true); v.setUint32(4, h, true); b.set(bytes, 8); return b;
}

/** 只在写出 PNG 的路径替换旧 BMP 数据。来源课件及 .ngsp 的模型保留 BMP。 */
export function bitmapImagesForGsp(doc: Doc, readBack?: Doc): Doc {
  const converted = new Map<string, string>();
  const pages = doc.pages.map((page, pi) => {
    if (!page.objects.some(o => o.def.k === 'image' && o.def.mime === 'image/bmp')) return page;
    const objects = page.objects.map((o, i) => {
      if (o.def.k !== 'image' || o.def.mime !== 'image/bmp') return o;
      const stored = readBack?.pages[pi]?.objects[i]?.def;
      if (readBack && (stored?.k !== 'image' || stored.mime !== 'image/png')) return o;
      const transparentWhite = (o.src as { whiteBitmapKey?: true } | undefined)?.whiteBitmapKey === true;
      const key = `${Number(transparentWhite)}:${o.def.data}`;
      let data = converted.get(key);
      if (data === undefined) {
        const png = bitmapPng(b64ToBytes(o.def.data), transparentWhite);
        if (!png) throw new Unsupported('旧位图不是可无损转换的 24/32 位无压缩 BMP');
        data = bytesToB64(png);
        converted.set(key, data);
      }
      return { ...o, def: { ...o.def, mime: 'image/png', data } };
    });
    return { ...page, objects };
  });
  return converted.size ? { ...doc, pages } : doc;
}
