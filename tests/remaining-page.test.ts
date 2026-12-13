import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { localFixture } from './local-fixture';
import { resolve } from 'node:path';
import { decode as decodePng } from 'fast-png';
import { decodeGsp, encodeFile, encodeGsp } from '../src/gsp/codec';
import { bitmapPng, legacyBitmap } from '../src/gsp/bitmap';
import { evaluatePage } from '../src/core/engine';

describe('原版页面剩余对象的证据回归', () => {
  it('旧式DIB只补文件头，检查步长/颜色表和边界', () => {
    const record = new Uint8Array(12 + 40 + 16), v = new DataView(record.buffer);
    record.set(new TextEncoder().encode(' DIB'));
    v.setUint32(12, 40, true); v.setInt32(16, 2, true); v.setInt32(20, 2, true); v.setUint16(24, 1, true); v.setUint16(26, 24, true);
    const bmp = legacyBitmap(record)!;
    expect(bmp.width).toBe(2); expect(bmp.height).toBe(2);
    expect([...bmp.bytes.subarray(0, 2)]).toEqual([66, 77]);
    expect(bmp.bytes.subarray(14)).toEqual(record.subarray(12));
    expect(legacyBitmap(record.slice(0, -1))).toBeUndefined();
    v.setInt32(16, 0x7fffffff, true); expect(legacyBitmap(record)).toBeUndefined();
  });
  it('无压缩位图转换时保留行序、忽略行填充及 32 位保留字节', () => {
    for (const [bits, height] of [[24, 2], [32, -2]]) {
      const record = new Uint8Array(12 + 40 + 16);
      record.set(new TextEncoder().encode(' DIB'));
      const v = new DataView(record.buffer);
      v.setUint32(12, 40, true); v.setInt32(16, 2, true); v.setInt32(20, height, true);
      v.setUint16(24, 1, true); v.setUint16(26, bits, true);
      const top = bits === 24 ? [0, 0, 255, 0, 255, 0, 7, 8] : [0, 0, 255, 0, 0, 255, 0, 13];
      const bottom = bits === 24 ? [255, 0, 0, 255, 255, 255, 9, 10] : [255, 0, 0, 128, 255, 255, 255, 255];
      record.set(height < 0 ? [...top, ...bottom] : [...bottom, ...top], 52);
      const bmp = legacyBitmap(record)!;
      const encoded = bitmapPng(bmp.bytes);
      if (!encoded) throw Error('位图转换失败');
      const png = decodePng(encoded);
      expect([png.width, png.height, png.channels]).toEqual([2, 2, 3]);
      expect([...png.data]).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
      expect([...decodePng(bitmapPng(bmp.bytes, true)!).data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0]);
      expect(bitmapPng(bmp.bytes.slice(0, -1))).toBeUndefined();
    }
  });
  const fixture = resolve(import.meta.dirname, '../../reference/raw/runtime/fixtures-p1/arc-measure.gsp');
  it.skipIf(!localFixture(fixture))('原版新建三点弧，度量→弧长，方法44读取与重新写入', () => {
    const doc = decodeGsp(new Uint8Array(readFileSync(fixture))).doc;
    const measure = doc.pages[0].objects.at(-1)!;
    expect(measure.def).toEqual({ k: 'measure', m: 'arclength', refs: [4] });
    const value = evaluatePage(doc.pages[0]).get(measure.id)?.shape;
    expect(value?.k === 'num' && value.q.v).toBeCloseTo(100 * Math.PI / (96 / 2.54));
    expect(decodeGsp(encodeGsp(doc)).doc.pages[0].objects.at(-1)?.def).toEqual(measure.def);
  });
  const old = resolve(import.meta.dirname, '../../sketchpad5/Samples/4.x实例/经典实例.gsp');
  it.skipIf(!localFixture(old))('旧课件的8002位图变为可渲染BMP，保留像素载荷', () => {
    const doc = decodeGsp(new Uint8Array(readFileSync(old))).doc;
    const image = doc.pages.flatMap(p => p.objects).find(o => o.def.k === 'image' && o.def.mime === 'image/bmp');
    expect(image?.def.k).toBe('image');
    if (image?.def.k !== 'image') return;
    expect(image.def.w).toBeGreaterThan(0); expect(image.def.h).toBeGreaterThan(0);
    expect(Buffer.from(image.def.data, 'base64').subarray(0, 2).toString()).toBe('BM');
    const saved = encodeFile(doc, undefined);
    if (!saved.ok) throw Error(saved.reason);
    const written = decodeGsp(saved.bytes).doc;
    expect(written.pages[7].objects[38].def).toMatchObject({ k: 'image', mime: 'image/png', at: image.def.at, w: 308, h: 40 });
    const png = written.pages[7].objects[38].def;
    if (png.k !== 'image') throw Error('图片重读失败');
    expect(decodePng(Buffer.from(png.data, 'base64')).data[3]).toBe(0);
    expect([13, 15, 27, 53].map(id => written.pages[0].objects[id - 1].label)).toEqual(['m2', 'm6', 'm1', 'm10']);
    expect(image.def.mime).toBe('image/bmp');
  });
});
