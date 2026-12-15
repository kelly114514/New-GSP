import * as G from './geom';
import type { Shape } from './engine';

// 只筛候选。跨格过多、超出数值范围的对象保留在每次必查的列表中。
class Grid<T> {
  private bins = new Map<number, T[]>();
  private rest: T[] = [];
  private refs = 0;
  constructor(private size: number) {}
  private cells(x0: number, y0: number, x1: number, y1: number, fn: (key: number) => void) {
    const a = Math.floor(x0 / this.size), b = Math.floor(y0 / this.size);
    const c = Math.floor(x1 / this.size), d = Math.floor(y1 / this.size);
    if (!(a >= -1e6 && b >= -1e6 && c <= 1e6 && d <= 1e6 && a <= c && b <= d && (c-a+1)*(d-b+1) <= 32)) return false;
    for (let x = a; x <= c; x++) for (let y = b; y <= d; y++) fn(x * 2000001 + y);
    return true;
  }
  add(item: T, x0 = NaN, y0 = NaN, x1 = NaN, y1 = NaN) {
    if (this.refs >= 1500000 || this.bins.size >= 65536 || !this.cells(x0, y0, x1, y1, key => {
      let bin = this.bins.get(key);
      if (!bin) this.bins.set(key, bin = []);
      bin.push(item);
      this.refs++;
    })) this.rest.push(item);
  }
  visit(p: G.Pt, r: number, fn: (item: T) => void) {
    if (!this.cells(p.x-r, p.y-r, p.x+r, p.y+r, key => this.bins.get(key)?.forEach(fn))) return false;
    this.rest.forEach(fn);
    return true;
  }
}

// 求值产生新图形时自动失效。跨格重复访问仅用于取最小距离或判断是否命中。
const regions = new WeakMap<G.Pt[][], Grid<G.Pt[]>>();
export function inCells(cells: G.Pt[][], p: G.Pt) {
  if (cells.length >= 128) {
    let grid = regions.get(cells);
    if (!grid) {
      grid = new Grid(8);
      for (const cell of cells) {
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        for (const v of cell) {
          l = Math.min(l, v.x); t = Math.min(t, v.y);
          r = Math.max(r, v.x); b = Math.max(b, v.y);
        }
        grid.add(cell, l, t, r, b);
      }
      regions.set(cells, grid);
    }
    let inside = false;
    if (grid.visit(p, 0, cell => { inside ||= G.inPolygon(p, cell); })) return inside;
  }
  return cells.some(cell => G.inPolygon(p, cell));
}

const seen = new WeakSet<Shape>(), groups = new WeakMap<Shape, Grid<Shape>>();
export function visitNearby(s: Shape, p: G.Pt, radius: number, visit: (item: Shape) => void) {
  if (s.k !== 'multi' || s.items.length < 1000) return false;
  if (!seen.has(s)) { seen.add(s); return false; }
  let grid = groups.get(s);
  if (!grid) {
    grid = new Grid(24);
    for (const item of s.items) {
      if (item.k === 'pt') grid.add(item, item.p.x, item.p.y, item.p.x, item.p.y);
      else if (item.k === 'line' && item.s.ext === 'segment') {
        const { a, b } = item.s;
        grid.add(item, Math.min(a.x,b.x), Math.min(a.y,b.y), Math.max(a.x,b.x), Math.max(a.y,b.y));
      } else grid.add(item);
    }
    groups.set(s, grid);
  }
  return grid.visit(p, radius, visit);
}
