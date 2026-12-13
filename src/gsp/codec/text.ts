/** 富文本、公式及字体的原版标记生成。 */
import { TEXT_REF, type Def } from '../../core/model';
import { originalFontName } from '../fonts';
import type { RichNode } from '../richtext';
import { Buf, enc, fpx, hex } from './binary';
import { Unsupported } from './format';

// ---- 方程度量（2300 富文本）----
export type Eq = { kind: 'line'; vertical: boolean; m: number; b: number; x: number } | { kind: 'circle'; cx: number; cy: number; r: number };
export const runT = (t: string) => `<T${enc.encode(t).length.toString(16).toUpperCase()}x${t}>`;
/** 已观察到替换或仍需复测的字体名，继续提示转存新版格式。 */
export function requireOriginalFont(name: string): string {
  if (!name.trim() || name.includes('\0') || ['arial narrow', '方正姚体'].includes(name.trim().toLowerCase())) {
    throw new Unsupported(`原版不能保留字体 ${name}`);
  }
  return originalFontName(name);
}
/** 文本节点所需的字体：公式的括号和叶节点也可能各自使用独立字体。 */
export function richFonts(node: RichNode): string[] {
  switch (node.t) {
    case 'run': case 'ref': return [node.font.name];
    case 'paren': return [node.font.name, ...richFonts(node.body)];
    case 'row': case 'col': return node.items.flatMap(richFonts);
    case 'frac': return [...richFonts(node.num), ...richFonts(node.den)];
    case 'sup': case 'sub': return [...(node.font ? [node.font.name] : []), ...richFonts(node.base), ...richFonts(node.t === 'sup' ? node.exp : node.sub)];
    case 'root': return richFonts(node.body);
  }
}
function richStyle(f: import('../../core/model').FontSpec, fonts: string[]): string {
  const i = fonts.indexOf(requireOriginalFont(f.name));
  if (i < 0 || !Number.isFinite(f.size) || f.size <= 0 || !/^#[0-9a-f]{6}$/i.test(f.color)) throw new Unsupported('文字字体或颜色');
  const X = (v: number) => v.toString(16).toUpperCase(), [r, g, b] = hex(f.color);
  return `#${X(Math.max(1, Math.round(f.size)))}P${i ? X(i) : ''}W${f.bold ? 2 : 1}S${f.italic ? 2 : 1}U${f.underline ? 2 : 1}R${X(r + 1)}G${X(g + 1)}L${X(b + 1)}`;
}
/** 保留分段样式、嵌入引用和已识别的公式结构。 */
export function richTextMarkup(d: Extract<Def, { k: 'text' }>, fonts: string[]): string | undefined {
  if (!d.runs?.length && !(d.math && d.mathText === d.text)) return undefined;
  const style = (font: import('../../core/model').FontSpec, content: string) => `<S${richStyle(font, fonts)}${content}>`;
  const ref = (index: number, mode = '') => {
    if (!Number.isInteger(index) || index < 0 || index >= (d.refs?.length ?? 0)) throw new Unsupported('文字插入对象序号');
    const n = index + (d.anchor === undefined ? 1 : 2);
    if (n > 0xffff) throw new Unsupported('文字插入对象序号超出原版格式范围');
    const digits = mode || n >= 10 ? n.toString(16).toUpperCase().padStart(4, '0') : n.toString(16).toUpperCase();
    return `<?x${mode}${digits}>`;
  };
  const contents = (text: string) => {
    if (!d.refs?.length) return runT(text);
    let result = '', at = 0;
    for (const match of text.matchAll(TEXT_REF)) {
      if (match.index > at) result += runT(text.slice(at, match.index));
      result += ref(Number(match[1]), match[2]); at = match.index + match[0].length;
    }
    if (at < text.length) result += runT(text.slice(at));
    return result;
  };
  const tree = (node: RichNode): string => {
    switch (node.t) {
      case 'run': return style(node.font, runT(node.text));
      case 'ref': return style(node.font, ref(node.index, node.mode));
      // 原版读取空的水平容器 <H> 时会退出，空文字占位可保留公式的空操作数。
      case 'row': return node.items.length ? `<H${node.items.map(tree).join('')}>` : EMPTY_RUN;
      case 'col': return `<VL${node.items.map(tree).join('')}>`;
      case 'frac': return `</${tree(node.num)}${tree(node.den)}>`;
      case 'sup': case 'sub': {
        const markup = node.t === 'sup' ? `<+${tree(node.base)}${tree(node.exp)}>` : `<-${tree(node.base)}${tree(node.sub)}>`;
        return node.font ? style(node.font, markup) : markup;
      }
      case 'root': return `<R${tree(node.body)}>`;
      case 'paren': {
        if (!node.vector) return style(node.font, `<(${tree(node.body)}>`);
        const items = node.body.t === 'row' ? node.body.items : [node.body];
        return style(node.font, `<{<VL${items.map(tree).join('')}>>`);
      }
    }
  };
  if (d.math && d.mathText === d.text) return style(d.font, tree(d.math));
  if (!d.runs || d.runs.map(r => r.text).join('') !== d.text) throw new Unsupported('文字分段与正文不一致');
  const lines: string[] = [''];
  for (const run of d.runs) {
    const pieces = run.text.split('\n');
    pieces.forEach((piece, i) => { if (i) lines.push(''); if (piece) lines[lines.length - 1] += style(run.font, contents(piece)); });
  }
  return style(d.font, `<VL${lines.map(line => `<H${line || EMPTY_RUN}>`).join('')}>`);
}
export const EMPTY_RUN = "<T''>";
const fix2 = (v: number) => Math.max(0, Math.abs(v) - 1e-9).toFixed(2);   // 恰在 .xx5 的值原版（样本 4.445 → 4.44）按舍去处理
const dashNum = (v: number) => (v < 0 ? '–' : '') + fix2(v);
const dashTerm = (v: number) => ` ${v < 0 ? '–' : '+'} ${fix2(v)}`;
/** 富文本 2300 记录：0x8fc 头（总长、4、x、y、文本长度）+ 标记文本。 */
export function rich2300(text: string, at?: { x: number; y: number }): Uint8Array {
  const tb = enc.encode(text), field = (18 + tb.length + 1 + 1) & ~1, recLen = (18 + tb.length + 1 + 3) & ~3;
  const t = new Buf(recLen); t.u32(0x8fc).u32(field).u32(4).u16(at ? fpx(at.x) : 10).u16(at ? fpx(at.y) : 5).u16(tb.length); t.b.set(tb, 18); return t.b;
}
/** 方程度量的标记文本。原版样本：直线 3 种形式（斜截式、x = 常数、y = 常数），圆 5 种形式；当前适用的形式序号写在最外层 <?N，不适用的形式里数值位置是 <T''>。圆只有一般形式有样本，其余四种按样本的结构推出。 */
export function equationMarkup(name: string, eq: Eq): string {
  const pre = eq.kind === 'line' ? `<?1<H<SO4<SS2${runT(name)}>>${runT(': ')}>>` : `<?1<H<H<!100><SS2${runT(name)}>>${runT(': ')}>>`;
  const X = '<SS2<T1xx>>', Y = '<SS2<T1xy>>';
  if (eq.kind === 'line') {
    const horizontal = !eq.vertical && Math.abs(eq.m) < 0.005;
    const f1 = eq.vertical || horizontal ? `${Y}${runT(' = ')}${EMPTY_RUN}${X}${EMPTY_RUN}` : `${Y}${runT(' = ')}${runT(dashNum(eq.m))}${X}${runT(dashTerm(eq.b))}`;
    const f2 = `${X}${runT(' = ')}${eq.vertical ? runT(dashNum(eq.x)) : EMPTY_RUN}`;
    const f3 = `${Y}${runT(' = ')}${horizontal ? runT(dashNum(eq.b)) : EMPTY_RUN}`;
    return `<?${eq.vertical ? 2 : horizontal ? 3 : 1}<H${pre}${f1}><H${pre}${f2}><H${pre}${f3}>>`;
  }
  const sq = (inner: string) => `<+${inner}<T1x2>>`;
  const par = (v: string, n: number) => `<H${runT('(')}${v}${runT(dashTerm(n))}${runT(')')}>`;
  const blankPar = (v: string) => `<H${runT('(')}${v}${EMPTY_RUN}${runT(')')}>`;
  const f1 = `${sq(par(X, -eq.cx))}${runT(' + ')}${sq(par(Y, -eq.cy))}${runT(' = ')}${sq(runT(fix2(eq.r)))}`;
  const f2 = `${sq(X)}${runT(' + ')}${sq(blankPar(Y))}${runT(' = ')}${sq(EMPTY_RUN)}`;
  const f3 = `${sq(blankPar(X))}${runT(' + ')}${sq(Y)}${runT(' = ')}${sq(EMPTY_RUN)}`;
  const f4 = `${sq(X)}${runT(' + ')}${sq(Y)}${runT(' = ')}${sq(EMPTY_RUN)}`;
  const frac = (a: string) => `</${sq(blankPar(a))}${sq(EMPTY_RUN)}>`;
  const f5 = `${frac(X)}${runT(' + ')}${frac(Y)}${runT(' = 1')}`;
  return `<?1<H${pre}${f1}><H${pre}${f2}><H${pre}${f3}><H${pre}${f4}><H${pre}${f5}>>`;
}
