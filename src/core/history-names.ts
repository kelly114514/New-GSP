/** 撤消/重做菜单里的操作名（第四十轮在原版逐条采到的称呼；原版按新建对象的种类取名，和菜单上的命令名不同）。 */
import type { Obj } from './model';

const NUM = ['', '', '', '三', '四', '五', '六', '七', '八', '九', '十'];
const DISTANCE = new Set(['length', 'distance', 'perimeter', 'circumference', 'arclength', 'radius']);
const ANGLE = new Set(['angle', 'markedangle', 'arcangle', 'coordangle']);

/** created 是该操作新建的对象（创建顺序），lookup 在操作后的页面里按编号找对象；返回 undefined 表示沿用原名。 */
export function historyName(name: string, created: Obj[], lookup: (id: number) => Obj | undefined): string | undefined {
  if (name === '构造角平分线') return '构造平分线';
  if (name === '构造内部') {
    const d = created[0]?.def;
    if (d?.k === 'poly') return `构造${d.pts.length === 3 ? '三角' : d.pts.length === 4 ? '四' : NUM[d.pts.length] ?? String(d.pts.length)}${d.pts.length === 3 ? '形' : '边形'}`;
    if (d?.k === 'circle-int') return '构造圆内部';
    if (d?.k === 'arc-int') return d.mode === 'sector' ? '构造扇形' : '构造弓形';
    return;
  }
  if (name.startsWith('度量')) {
    const m = created.find(o => o.def.k === 'measure')?.def;
    if (m?.k !== 'measure') return;
    if (DISTANCE.has(m.m)) return '构造距离度量值';
    if (ANGLE.has(m.m)) return '构造角度度量值';
    if (m.m === 'area') return '构造面积度量值';
    if (m.m === 'coords') return '构造坐标';
    if (m.m === 'equation') { const target = lookup(m.refs[0])?.def.k; return target === 'circle' || target === 'circle-seg' ? '构造二次方程' : '构造线性方程'; }
    return '构造度量值';
  }
}
