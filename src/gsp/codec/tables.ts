/** 读回数据表的文字、列和数值。 */
import type { Def, TableCell, TableTextCell } from '../../core/model';
import { isTableTextMarkup, readRichText } from '../richtext';
import { dec } from './binary';

export function readTableText(bytes: Uint8Array): TableTextCell | undefined {
  if (bytes.includes(0) || !isTableTextMarkup(bytes)) return undefined;
  let markup: string;
  try { markup = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return undefined; }
  const text = readRichText(bytes, 0, 1);
  return text === undefined ? undefined : { text, markup };
}

/** 表格 2317 的文字：开头 (列数+2) 个“0”和各列表头，之后每行一个“0”再接每列一个单元。 */
export function tableRows(bytes: Uint8Array, columns: ('number' | 'coords' | 'text')[]): Pick<Extract<Def, { k: 'table' }>, 'rows' | 'textHeaders'> {
  const nc = columns.length, cells: TableCell[] = [];
  let i = 0;
  const marks: number[] = [];
  const number = (text = '') => {
    const value = Number(text.replace(/[–−]/g, '-').replace(/,/g, ''));
    return text.trim() !== '' && Number.isFinite(value) ? value : undefined;
  };
  while (i < bytes.length) {
    if (bytes[i] === 48 && bytes[i + 1] !== 46) { marks.push(cells.length); i++; continue; }
    if (bytes[i] !== 60) { i++; continue; }
    // 一个顶层元素：按尖括号配对，跳过 <T…x…> 的文字载荷
    const start = i, parts: string[] = [];
    let depth = 0, symbolic = false;
    while (i < bytes.length) {
      if (bytes[i] === 60 && bytes[i + 1] === 84) {
        const prefix = dec.decode(bytes.subarray(i, i + 12));
        const m = /^<T([0-9A-Fa-f]+)x/.exec(prefix);
        if (m) {
          const start = i + m[0].length, end = start + parseInt(m[1], 16);
          if (end >= bytes.length || bytes[end] !== 62) return { rows: [] };
          parts.push(dec.decode(bytes.subarray(start, end)));
          i = end + 1;
          if (depth === 0) break;
          continue;
        }
        if (prefix.startsWith("<T''>")) { i += 5; if (depth === 0) break; continue; }
      }
      if (bytes[i] === 60) {
        if (bytes[i + 1] === 63 || (bytes[i + 1] === 33 && !/^<!B0>/i.test(dec.decode(bytes.subarray(i, i + 5))))) symbolic = true;
        depth++;
      } else if (bytes[i] === 62 && --depth === 0) { i++; break; }
      i++;
    }
    const column = cells.length < nc ? cells.length : cells.length - (marks.at(-1) ?? 0);
    if (columns[column] === 'text') {
      cells.push(readTableText(bytes.subarray(start, i)) ?? 'unrecognized');
      continue;
    }
    const text = parts.length === 1 ? parts[0].trim() : undefined;
    // 数值格式的第 2 个备选项才是无穷大。弧度及含 π 的有限值也带同一个字形。
    const markup = symbolic ? dec.decode(bytes.subarray(start, i)) : '';
    const infinity = /^(<H<!103>)?<H<H(<T''>|<T3x[–−]>)<\?2<\+<H<!D7><T2x10>><T''>><!A5>/u.exec(markup);
    if (infinity) cells.push(!infinity[1] && infinity[2] === "<T''>" ? 'positive-infinity' : 'negative-infinity');
    else if (markup === '<!A5>' || markup === '<H<!103><!A5>>') cells.push(markup === '<!A5>' ? 'positive-infinity' : 'negative-infinity');
    else if (!symbolic && (text === '∞' || text === '−∞' || text === '–∞')) cells.push(text === '∞' ? 'positive-infinity' : 'negative-infinity');
    else if (!symbolic && text === '未定义') cells.push('undefined');
    else if (symbolic) cells.push('unrecognized'); // 未识别的公式保留单元位置并在写回时提示。
    else if (cells.length >= nc && columns[column] === 'coords') {
      const [open, x, comma, y, close] = parts;
      const a = number(x), b = number(y);
      cells.push(open === '(' && comma?.trim() === ',' && close === ')' && parts.length === 5 && a !== undefined && b !== undefined ? [a, b] : 'unrecognized');
    } else cells.push(number(parts[0]) ?? 'unrecognized');
  }
  // 表头：第一批 nc 个单元前的标记都属于开头
  const rows: TableCell[][] = [];
  const start = marks.findIndex((m, k) => k > 0 && m >= nc);
  for (let k = Math.max(0, start); k < marks.length; k++) {
    const from = marks[k], row = cells.slice(from, from + nc);
    if (from < nc || row.length < nc) continue;
    rows.push(row);
  }
  const textHeaders = cells.slice(0, nc).map(cell => cell && typeof cell === 'object' && !Array.isArray(cell) ? cell : null);
  return { rows, ...(textHeaders.some(Boolean) ? { textHeaders } : {}) };
}
