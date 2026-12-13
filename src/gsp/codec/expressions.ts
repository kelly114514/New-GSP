/** 数值及表达式与原版令牌之间的转换。 */
import { EXPR_PRECEDENCE, type Expr } from '../../core/expr';
import type { Id } from '../../core/model';
import { Unsupported } from './format';

// ---- 表达式/参数记录（2311）：令牌流。数字 0-9、小数点 0x0a、( 0x0b、) 0x0c、x 0x0f；+ - * / ^ 为 0x1000..0x1004；引用第 i 个父对象为 0x6000+i；度/厘米单位 0x0101/0x0201 ----
const OPS = { '+': 0x1000, '-': 0x1001, '*': 0x1002, '/': 0x1003, '^': 0x1004 } as const;
const OPS_BY_TOKEN = new Map<number, keyof typeof OPS>(Object.entries(OPS).map(([k, v]) => [v, k as keyof typeof OPS]));
/** 函数令牌 0x2000+n，后面是自变量，以 ) 结束（原版真实鼠标采集 + 画板截图核对数值得出）。 */
const FN_NAMES = ['sin', 'cos', 'tan', 'arcsin', 'arccos', 'arctan', 'abs', 'sqrt', 'ln', 'log', 'sgn', 'round', 'trunc'] as const;
const UNIT_TOKEN = { angle: 0x0101, distance: 0x0201 } as const;

export function numTokens(v: number, unit?: 'angle' | 'distance' | 'none', scientific = false): number[] {
  const t: number[] = [];
  if (!Number.isFinite(v)) throw new Unsupported('非有限数值');
  if (v < 0) t.push(0x1001);
  const [mantissa, exponent] = String(Math.abs(v)).split('e');
  const exp = Number(exponent);
  let literal = mantissa;
  // 原版计算把小常量保存成连续的十进制数字，不能改写成会改变表达式结构的乘方。
  if (exponent !== undefined && !scientific) {
    const digits = mantissa.replace('.', '');
    literal = exp < 0 ? '0.' + '0'.repeat(-exp - 1) + digits : digits + '0'.repeat(exp + 1 - digits.length);
  }
  for (const ch of literal) t.push(ch === '.' ? 0x0a : ch.charCodeAt(0) - 48);
  if (unit && unit !== 'none') t.push(UNIT_TOKEN[unit]);
  if (exponent !== undefined && scientific) {
    const decoded = Number(mantissa) * Math.pow(10, exp);
    if (!Number.isFinite(decoded) || Math.abs(decoded / Math.abs(v) - 1) > 1e-11) throw new Unsupported('科学计数法的数值超出可写精度');
    t.push(OPS['*'], 1, 0, OPS['^'], ...numTokens(exp));
  }
  return t;
}

export function exprTokens(e: Expr, refIndex: (id: Id) => number, out: number[] = [], parent = 0): number[] {
  switch (e.t) {
    case 'num': { if (e.c && !e.u) { out.push(e.c === 'pi' ? 0x0d : 0x0e); return out; } const n = numTokens(e.v, e.u); if (e.v < 0 && parent > 0) out.push(0x0b, ...n, 0x0c); else out.push(...n); return out; }
    case 'x': out.push(0x0f); return out;
    case 'ref': out.push(0x6000 + refIndex(e.id)); return out;
    case 'neg': { const wrap = parent >= 4; if (wrap) out.push(0x0b); out.push(0x1001); exprTokens(e.a, refIndex, out, 3); if (wrap) out.push(0x0c); return out; }   // (−1)^x 的负号要加括号，否则读回来成了 −(1^x)
    case 'bin': {
      const p = EXPR_PRECEDENCE[e.op], wrap = p < parent, power = e.op === '^';
      if (wrap) out.push(0x0b);
      exprTokens(e.a, refIndex, out, power ? p + 1 : p); out.push(OPS[e.op]); exprTokens(e.b, refIndex, out, power ? p : p + 1);
      if (wrap) out.push(0x0c);
      return out;
    }
    case 'fn': { const i = (FN_NAMES as readonly string[]).indexOf(e.name); if (i < 0) throw new Unsupported(`函数 ${e.name}`); out.push(0x2000 + i); exprTokens(e.a, refIndex, out, 0); out.push(0x0c); return out; }
    case 'y': case 'conditional': case 'relation': case 'choice': case 'inverse': case 'slope': throw new Unsupported('扩展表达式');
    case 'call': out.push(0x7000 + refIndex(e.func)); exprTokens(e.a, refIndex, out, 0); out.push(0x0c); return out;   // 自定义函数：0x7000+父对象序号，后接自变量和 )（原版采集：点画板上的函数）
  }
}

export function tokensToExpr(tokens: number[], refId: (i: number) => Id): Expr {
  let i = 0;
  const peek = () => tokens[i];
  function number(): Expr {
    let s = '';
    while (i < tokens.length && (tokens[i] <= 9 || tokens[i] === 0x0a)) { s += tokens[i] === 0x0a ? '.' : String(tokens[i]); i++; }
    let u: 'angle' | 'distance' | undefined;
    if (peek() === 0x0100) { i++; return { t: 'num', v: Number(s) * 180 / Math.PI, u: 'angle' }; }
    if (peek() === 0x0101 || peek() === 0x0102) { u = 'angle'; i++; } else if (peek() === 0x0201) { u = 'distance'; i++; }
    return { t: 'num', v: Number(s), u };
  }
  function atom(): Expr {
    const t = peek();
    if (t === undefined) throw new Unsupported('表达式不完整');
    if (t === 0x0b) { i++; const e = sum(); if (peek() !== 0x0c) throw new Unsupported('括号不配对'); i++; return e; }
    if (t === 0x0f) { i++; return { t: 'x' }; }
    if (t === 0x0d || t === 0x0e) { i++; return { t: 'num', v: t === 0x0d ? Math.PI : Math.E, c: t === 0x0d ? 'pi' : 'e' }; }
    if (t >= 0x2000 && t < 0x2000 + FN_NAMES.length) { i++; const a = sum(); if (peek() !== 0x0c) throw new Unsupported('函数括号不配对'); i++; return { t: 'fn', name: FN_NAMES[t - 0x2000], a }; }
    if (t >= 0x6000 && t < 0x7000) { i++; return { t: 'ref', id: refId(t - 0x6000) }; }
    if (t >= 0x7000 && t < 0x8000) { i++; const a = sum(); if (peek() !== 0x0c) throw new Unsupported('函数括号不配对'); i++; return { t: 'call', func: refId(t - 0x7000), a }; }
    if (t <= 9 || t === 0x0a) return number();
    throw new Unsupported(`表达式令牌 0x${t.toString(16)}`);
  }
  function primary(): Expr {
    const a = atom(), t = peek();
    if (t === 0x0100 || t === 0x0101 || t === 0x0102 || t === 0x0201) {
      i++;
      return { t: 'bin', op: '*', a, b: { t: 'num', v: t === 0x0100 ? 180 / Math.PI : 1, u: t === 0x0201 ? 'distance' : 'angle' } };
    }
    return a;
  }
  function power(): Expr { const a = primary(); if (peek() === OPS['^']) { i++; return { t: 'bin', op: '^', a, b: unary() }; } return a; }
  function unary(): Expr { if (peek() === OPS['+']) { i++; return unary(); } /* 0x1005 是旧式负号：原版另存时写成 0x1001 */ if (peek() === OPS['-'] || peek() === 0x1005) { i++; return { t: 'neg', a: unary() }; } return power(); }
  function prod(): Expr { let a = unary(); while (peek() === OPS['*'] || peek() === OPS['/']) { const op = OPS_BY_TOKEN.get(tokens[i++])!; a = { t: 'bin', op: op as '*' | '/', a, b: unary() }; } return a; }
  function sum(): Expr { let a = prod(); while (peek() === OPS['+'] || peek() === OPS['-']) { const op = OPS_BY_TOKEN.get(tokens[i++])!; a = { t: 'bin', op: op as '+' | '-', a, b: prod() }; } return a; }
  const e = sum();
  if (i < tokens.length) throw new Unsupported('表达式有多余内容');
  return e;
}
