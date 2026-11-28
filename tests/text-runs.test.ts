import { describe, expect, it, vi } from 'vitest';
import { fontAt, replaceText, styleRange } from '../src/core/text-runs';
import { newDoc, type FontSpec } from '../src/core/model';
import { Store } from '../src/core/store';
import { decodeFile, encodeFile, encodeNgsp } from '../src/gsp/codec';
import { readRecords } from '../src/gsp/records';
import { drawPage, drawRichText, embeddedButtonAt, embeddedText } from '../src/ui/render';
import type { RichNode } from '../src/gsp/richtext';

const f: FontSpec = { name: 'Arial', size: 16, bold: false, italic: false, underline: false, color: '#000000' };
describe('局部文本样式', () => {
  it('编辑保留未修改文字的样式，插入文字继承插入点样式', () => {
    const styled = styleRange([{ text: '甲乙丙', font: f }], 1, 2, x => ({ ...x, bold: true }));
    const edited = replaceText(styled, '甲乙新丙', f);
    expect(edited.map(r => [r.text, r.font.bold])).toEqual([['甲', false], ['乙新', true], ['丙', false]]);
    expect(fontAt(edited, 3, f).bold).toBe(false);
  });
  it('不同字体和颜色的分段样式可写入原版格式并读回', () => {
    const st = new Store(newDoc('文本'));
    st.run('文本', () => st.add({ k: 'text', text: '甲乙', at: { x: 10, y: 10 }, w: 100, h: 30, font: f, runs: [{ text: '甲', font: { ...f, name: 'Times New Roman', color: '#0000ff' } }, { text: '乙', font: { ...f, bold: true, italic: true, underline: true, color: '#ff0000' } }] }));
    const saved = encodeFile(st.doc, undefined);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(decodeFile(saved.bytes, '文本.gsp').doc.pages[0].objects[0].def).toEqual(st.page.objects[0].def);
    expect(decodeFile(encodeNgsp(st.doc), '文本.ngsp').doc.pages[0].objects[0].def).toEqual(st.page.objects[0].def);
  });
  it('同样式的相邻文本段按显示内容比较，不因分段方式不同拒绝保存', () => {
    const st = new Store(newDoc('文本'));
    st.add({ k: 'text', text: '甲乙', at: { x: 10, y: 10 }, w: 100, h: 30, font: f, runs: [{ text: '甲', font: f }, { text: '乙', font: f }] });
    expect(encodeFile(st.doc, undefined).ok).toBe(true);
  });
  it('空白行和空的下标基底使用原版可读的文字占位', () => {
    const st = new Store(newDoc('空白公式'));
    const text = '甲\n\n乙';
    st.add({ k: 'text', text, at: { x: 16, y: 16 }, w: 80, h: 80, font: f,
      runs: [{ text: '甲', font: { ...f, bold: true } }, { text: '\n\n乙', font: f }] });
    const subscript: RichNode = { t: 'sub', base: { t: 'row', items: [] }, sub: { t: 'run', text: 'x', font: f } };
    st.add({ k: 'text', text: '_(x)', at: { x: 16, y: 120 }, w: 80, h: 50, font: f, math: subscript, mathText: '_(x)' });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const markup = readRecords(saved.bytes).records.filter(r => r.tag === 2300).map(r => new TextDecoder().decode(r.data.subarray(18)));
    expect(markup[0]).toContain("<H<T''>>");
    expect(markup[1]).toContain("<-<T''>");
    const [plain, formula] = decodeFile(saved.bytes, '空白公式.gsp').doc.pages[0].objects;
    expect(plain.def).toMatchObject({ text });
    expect(formula.def).toMatchObject({ math: subscript });
  });
  it('分段样式在动态引用展开、换行和原版格式读回后保留', () => {
    const st = new Store(newDoc('文本'));
    const param = st.add({ k: 'param', name: 'a', value: 5.5, unit: 'none', showEdit: true }, { at: { x: 10, y: 10 } });
    const blue = { ...f, name: 'Times New Roman', bold: true, color: '#0000ff' };
    const red = { ...f, italic: true, color: '#ff0000' };
    const underlined = { ...f, underline: true, color: '#0000ff' };
    const text = 'L=0\nDONE';
    const o = st.add({ k: 'text', text, refs: [param.id], at: { x: 20, y: 20 }, w: 50, h: 48, font: f,
      runs: [{ text: 'L=', font: blue }, { text: '0', font: red }, { text: '\n', font: f }, { text: 'DONE', font: underlined }] });
    const layout = embeddedText(st.page, st.results, o);
    expect(layout.text).toBe('L=5.50\nDONE');
    expect(layout.runs?.map(r => [r.text, r.font.color])).toEqual([['L=', '#0000ff'], ['5.50', '#ff0000'], ['\n', '#000000'], ['DONE', '#0000ff']]);
    const calls: { text: string; color: string }[] = [];
    const ctx = { font: '', fillStyle: '', textBaseline: '', save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), measureText: (s: string) => ({ width: s.length * 8 }), fillText(text: string) { calls.push({ text, color: this.fillStyle }); } };
    drawRichText(ctx as unknown as CanvasRenderingContext2D, o, layout.text, { x0: 0, y0: 0, x1: 100, y1: 80 }, false, layout.runs);
    expect(calls.slice(2, 6).map(c => c.color)).toEqual(['#ff0000', '#ff0000', '#ff0000', '#ff0000']);
    const encoded = encodeFile(st.doc, undefined); expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    const back = decodeFile(encoded.bytes, 'x.gsp').doc.pages[0].objects[1].def;
    expect(back).toEqual(o.def);
  });
  it('分段内容与正文不一致时拒绝保存', () => {
    const st = new Store(newDoc('文本'));
    st.add({ k: 'text', text: '甲乙', at: { x: 10, y: 10 }, w: 100, h: 30, font: f, runs: [{ text: '甲', font: f }] });
    expect(encodeFile(st.doc, undefined).ok).toBe(false);
  });
  it('原版格式按 UTF-8 字节对齐字体名称，并保留样式对中文名的引用', () => {
    const st = new Store(newDoc('字体'));
    const font = { ...f, name: 'Microsoft YaHei' };
    const text = st.add({ k: 'text', text: '甲乙x', at: { x: 10, y: 10 }, w: 100, h: 30, font,
      runs: [{ text: '甲', font }, { text: '乙', font: { ...f, name: 'SimSun' } }, { text: 'x', font: { ...f, name: 'Symbol' } }] });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const records = readRecords(saved.bytes).records.filter(r => r.tag === 1201);
    for (const { data } of records) {
      const end = data.indexOf(0, 2);
      expect(end).toBeGreaterThan(2);
      expect(data.length).toBe(((end + 2) & ~1) + 2);
      expect(data.slice(end).every(byte => byte === 0)).toBe(true);
    }
    expect(records.find(r => new TextDecoder().decode(r.data.slice(2, 8)) === 'Symbol')?.data[0]).toBe(9);
    const def = decodeFile(saved.bytes, '文字.gsp').doc.pages[0].objects[0].def;
    expect(def).toMatchObject({ font: { name: '微软雅黑' }, runs: [
      { text: '甲', font: { name: '微软雅黑' } }, { text: '乙', font: { name: '宋体' } }, { text: 'x', font: { name: 'Symbol' } },
    ] });
    expect(text.def).toMatchObject({ font });
  });
  it('会被原版替换的字体可完整存入新版课件', () => {
    const st = new Store(newDoc('字体'));
    st.add({ k: 'text', text: '你好', at: { x: 10, y: 10 }, w: 100, h: 30, font: { ...f, name: 'Arial Narrow' } });
    const saved = encodeFile(st.doc, undefined);
    expect(saved.ok).toBe(false);
    if (!saved.ok) expect(saved.reason).toContain('原版不能保留字体');
    expect(decodeFile(encodeNgsp(st.doc), '文字.ngsp').doc).toEqual(st.doc);
  });
  it('分数公式结构写入原版格式后仍可按公式排版', () => {
    const st = new Store(newDoc('公式'));
    const font = { ...f, name: 'Arial', size: 24, bold: true, color: '#000080' };
    const text = 'z→1z';
    const row: RichNode = { t: 'row', items: [
      { t: 'run', text: 'z→', font },
      { t: 'frac', num: { t: 'run', text: '1', font }, den: { t: 'run', text: 'z', font } },
    ] };
    const objects = ([row, { t: 'col', items: [row] }] satisfies RichNode[]).map((math, index) =>
      st.add({ k: 'text', text, at: { x: 20, y: 20 + index * 70 }, w: 100, h: 50, font, math, mathText: text }));
    const encoded = encodeFile(st.doc, undefined);
    if (!encoded.ok) throw new Error(encoded.reason);
    expect(decodeFile(encoded.bytes, 'x.gsp').doc.pages[0].objects.map(o => o.def)).toEqual(objects.map(o => o.def));
  });
  it('上下标、根号和括号结构写入原版格式后保留', () => {
    const x: RichNode = { t: 'run', text: 'x', font: f }, two: RichNode = { t: 'run', text: '2', font: f };
    const cases: [string, RichNode][] = [
      ['x²', { t: 'sup', base: x, exp: two }], ['x₂', { t: 'sub', base: x, sub: two }],
      ['x', { t: 'root', body: x }], ['x', { t: 'paren', body: x, font: f }],
    ];
    for (const [text, node] of cases) {
      const st = new Store(newDoc('公式')), math: RichNode = { t: 'col', items: [node] };
      const o = st.add({ k: 'text', text, at: { x: 20, y: 20 }, w: 100, h: 50, font: f, math, mathText: text });
      const encoded = encodeFile(st.doc, undefined); expect(encoded.ok).toBe(true);
      if (encoded.ok) expect(decodeFile(encoded.bytes, 'x.gsp').doc.pages[0].objects[0].def).toEqual(o.def);
    }
  });
  it('含公式的文本保留编辑时非数字下标括号的字体样式', () => {
    const st = new Store(newDoc('公式'));
    const font = { ...f, italic: true, color: '#000080' };
    const math: RichNode = { t: 'sub', base: { t: 'run', text: 'Q', font }, sub: { t: 'run', text: 'n', font }, font };
    const text = 'Q_(n)';
    st.add({ k: 'text', text, at: { x: 20, y: 20 }, w: 100, h: 50, font: f,
      math, mathText: text, runs: [{ text, font }] });
    const encoded = encodeFile(st.doc, undefined);
    if (!encoded.ok) throw new Error(encoded.reason);
    const back = decodeFile(encoded.bytes, 'x.gsp').doc.pages[0].objects[0].def;
    expect(back).toMatchObject({ math, mathText: text });
    if (back.k !== 'text') throw new Error('缺公式文本');
    expect(back.runs?.map(r => r.text).join('')).toBe(text);
    expect(back.runs?.every(r => r.font.italic && r.font.color === font.color)).toBe(true);
  });
  it('向量标记重编码后保留括号和分量分隔', () => {
    const st = new Store(newDoc('公式'));
    const components: RichNode[] = [{ t: 'run', text: 'x', font: f }, { t: 'run', text: 'y', font: f }];
    const math: RichNode = { t: 'paren', body: { t: 'row', items: components }, font: f, vector: true };
    const text = '(x, y)';
    st.add({ k: 'text', text, at: { x: 20, y: 20 }, w: 100, h: 50, font: f, math, mathText: text });
    const saved = encodeFile(st.doc, undefined);
    if (!saved.ok) throw new Error(saved.reason);
    const result = decodeFile(saved.bytes, 'x.gsp').doc.pages[0].objects[0].def;
    expect(result).toMatchObject({ math, text });
  });
  it('画布绘制各段字体和颜色', () => {
    const calls: { text: string; font: string; color: string }[] = [];
    const ctx = { font: '', fillStyle: '', textBaseline: '', save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), measureText: (s: string) => ({ width: s.length * 8 }), fillText(text: string) { calls.push({ text, font: this.font, color: this.fillStyle }); } };
    const st = new Store(newDoc('绘制'));
    const o = st.add({ k: 'text', text: '甲乙', at: { x: 0, y: 0 }, w: 100, h: 30, font: f, runs: [{ text: '甲', font: f }, { text: '乙', font: { ...f, bold: true, color: '#ff0000' } }] });
    drawRichText(ctx as unknown as CanvasRenderingContext2D, o, '甲乙', { x0: 0, y0: 0, x1: 100, y1: 30 }, false);
    expect(calls.map(x => [x.text, x.font.includes('bold'), x.color])).toEqual([['甲', false, '#000000'], ['乙', true, '#ff0000']]);
  });
  it('组合文字中的按钮保持可点击，但不绘制额外边框', () => {
    const st = new Store(newDoc('按钮'));
    const pt = st.add({ k: 'free', x: 200, y: 200 }, { hidden: true });
    const button = st.add({ k: 'button', action: { type: 'hideshow', targets: [pt.id], mode: 'toggle' }, text: 'ABC', at: { x: 0, y: 0 }, w: 60, h: 24 }, { hidden: true });
    const text = st.add({ k: 'text', text: '0', refs: [button.id], at: { x: 20, y: 20 }, w: 100, h: 30, font: f });
    const ctx = { font: '', fillStyle: '', textBaseline: '', save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), measureText: (s: string) => ({ width: s.length * 8 }), fillText: vi.fn() };
    const canvas = ctx as unknown as CanvasRenderingContext2D;
    drawPage(canvas, st.page, st.results, { selection: new Set(), hideHidden: true, view: { x0: 0, y0: 0, x1: 300, y1: 300 } });
    expect(ctx.strokeRect).not.toHaveBeenCalled();
    expect(embeddedButtonAt(canvas, st.page, st.results, text, { x: 25, y: 25 })?.id).toBe(button.id);
  });
});
