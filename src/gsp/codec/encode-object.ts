/** 按对象定义写出原版记录，无法完整表示时抛出 Unsupported。 */
import { BISECTOR_PARAMETER_SCALE, polygonEdgeAt, tableCellOf } from '../../core/engine';
import { CM, cmToPx } from '../../core/expr';
import {
  baseGeometryDef,
  formatTableCell,
  isArcDef,
  isCircleDef,
  isPointDef,
  isStraightDef,
  parentsOf,
  TEXT_REF,
  type Def,
  type Id,
  type Obj,
  type TableCell,
} from '../../core/model';
import { measureName as measureTitle } from '../../core/object-names';
import { originalFontName } from '../fonts';
import { isCoordinateCacheMarkup } from '../richtext';
import { Buf, enc, fpx, hex, type Out } from './binary';
import { exprTokens, numTokens } from './expressions';
import { AXIS_PX, FUNC_FORMS, MEASURE, PATH_TYPE, Unsupported, type CoordinateSource } from './format';
import { imageResource } from './images';
import {
  animationRecord,
  axisStyle,
  geometryLabelRecord,
  header,
  labelRec,
  nameRecs,
  need,
  objectPrecision,
  parentsRec,
  pictureLayerOf,
  record2311,
  rect2211,
  styleIndex,
  textRec2307,
  transformClass,
  underlyingDef,
  valueDisplayCode,
  valueLabel,
  type Ctx,
} from './object-records';
import { readTableText } from './tables';
import { EMPTY_RUN, equationMarkup, rich2300, richTextMarkup, runT, type Eq } from './text';

export function encodeObject(out: Out, o: Obj, cx: Ctx) {
  const d = o.def;
  if (o.colorBy) throw new Unsupported('按参数着色');
  if (o.unselectable) throw new Unsupported('不可选中的对象');
  const ix = (id: Id) => need(cx.index.get(id), `对象引用 #${id}`);
  const sys = cx.sysRole.get(o.id), role = sys?.role;
  let hdr: Uint8Array; let parents: number[] | undefined; let rec3: Uint8Array | undefined; let tail: [number, Uint8Array][] = [];
  let label = true;
  switch (d.k) {
    case 'free':
      hdr = header(0, 1, role === 'origin' ? 41 : 4, o, 'point');
      { const p = new Buf(16); p.f64(d.x).f64(d.y); tail = [[2201, p.b]]; }
      break;
    case 'onpath': {
      const path = need(cx.page.objects.find(x => x.id === d.path), '路径点的路径');
      const pd = underlyingDef(cx, path.def);   // 变换得到的线/圆等，路径类型取决于最初的原象
      hdr = header(15, 1, 10, o, 'point'); parents = [ix(d.path)];
      let b: Buf;
      const axisRole = path.def.k === 'axis-line' ? (path.def.axis === 'y' ? 'axisY' : 'axisX') : cx.sysRole.get(path.id)?.role;
      if (axisRole === 'axisX' || axisRole === 'axisY') {   // 坐标轴上的点：t 换算成以 200 像素为单位、0.5 在原点
        let px = d.t;
        if (!d.abs) {
          const shp = cx.results.get(path.id)?.shape;
          if (shp?.k !== 'line') throw new Unsupported('坐标轴上的点（坐标轴无定义）');
          px *= Math.hypot(shp.s.b.x - shp.s.a.x, shp.s.b.y - shp.s.a.y);
        }
        b = new Buf(12); b.u16(15).u16(38).f64(0.5 + (px * (axisRole === 'axisY' ? -1 : 1)) / AXIS_PX);
      }
      else if (pd.k === 'seg' || pd.k === 'ray' || pd.k === 'line') { b = new Buf(12); b.u16(15).u16(PATH_TYPE[pd.k]).f64(d.t); }
      else if (path.def.k === 'bisect') {
        if (d.abs) throw new Unsupported('角平分线上按固定像素距离的点');
        b = new Buf(12); b.u16(15).u16(44).f64(d.t / BISECTOR_PARAMETER_SCALE);
      }
      else if (pd.k === 'perp' || pd.k === 'parallel') {
        if (path.def.k !== pd.k) {
          if (d.abs) throw new Unsupported('变换得到的垂线/平行线上的点（绝对距离尚未验证）');
          b = new Buf(12); b.u16(15).u16(PATH_TYPE.line).f64(d.t);
          rec3 = b.b; break;
        }
        // 参照线是坐标轴时单位是 200 页面像素，否则是参照线两个定义点的向量。
        const ref = cx.page.objects.find(x => x.id === pd.line);
        const refRole = ref?.def.k === 'axis-line' ? (ref.def.axis === 'y' ? 'axisY' : 'axisX') : cx.sysRole.get(pd.line)?.role;
        const viaAxis = refRole === 'axisX' || refRole === 'axisY';
        let t = d.t;
        if (viaAxis && !d.abs) { const shp = cx.results.get(path.id)?.shape; if (shp?.k !== 'line') throw new Unsupported('垂线/平行线无定义'); t *= Math.hypot(shp.s.b.x - shp.s.a.x, shp.s.b.y - shp.s.a.y); }
        else if (!viaAxis && d.abs) throw new Unsupported('垂线/平行线上以像素计的点（参照线不是坐标轴）');
        if (refRole === 'axisY') t = -t;
        b = new Buf(12); b.u16(15).u16(pd.k === 'perp' ? 47 : 46).f64(viaAxis ? t / AXIS_PX + 0.5 : t + 0.5);
      }   // 垂线/平行线：文件里 t=0.5 在所过的点，单位是参照线两个定义点的向量（原版采集 pl2/pl3）
      else if (pd.k === 'circle' || pd.k === 'circle-seg') { b = new Buf(20); b.u16(15).u16(28).f64(Math.cos(d.t)).f64(Math.sin(d.t)); }
      else if (pd.k === 'arc-circle' || pd.k === 'arc3' || pd.k === 'arc-center') { b = new Buf(12); b.u16(15).u16(67).f64(d.t); }
      else if (pd.k === 'locus' || pd.k === 'plot' || pd.k === 'pcurve') {
        const pathType = pd.k === 'pcurve' ? 99 : pd.k === 'plot' ? 58 : pd.colored ? 90 : 42;
        b = new Buf(12); b.u16(15).u16(pathType).f64(d.t);
      }
      else if (pd.k === 'circle-int') { b = new Buf(20); b.u16(15).u16(16).f64(Math.cos(d.t)).f64(-Math.sin(d.t)); }
      else if (pd.k === 'poly') {
        let side = d.edge, u = d.t;
        if (side === undefined) {
          const shp = cx.results.get(path.id)?.shape;
          if (shp?.k !== 'poly') throw new Unsupported('多边形上的点（无法将旧周长比例换算为边）');
          ({ edge: side, t: u } = polygonEdgeAt(shp.pts, d.t));
        }
        if (!Number.isInteger(side) || side < 0 || side >= pd.pts.length || side > 0xffff || !Number.isFinite(u)) throw new Unsupported('多边形上的点参数');
        b = new Buf(20); b.u16(15).u16(pd.pts.length === 3 ? 52 : pd.pts.length === 4 ? 53 : pd.pts.length === 5 ? 54 : 55).f64(u).u16(side);
      } else throw new Unsupported(`依附于${pd.k}的点`);
      rec3 = b.b; break;
    }
    case 'mid': hdr = header(1, 1, 11, o, 'point'); parents = [ix(d.seg)]; break;
    case 'inter': {
      if (d.curve) throw new Unsupported('数值曲线交点');
      const aDef = need(cx.page.objects.find(x => x.id === d.a), '交点缺少父对象').def;
      const bDef = need(cx.page.objects.find(x => x.id === d.b), '交点缺少父对象').def;
      const A = baseGeometryDef(cx.page, aDef), B = baseGeometryDef(cx.page, bDef);
      const isRound = (def: Def) => isCircleDef(def) || isArcDef(def);
      const nC = Number(isRound(A)) + Number(isRound(B));
      const isPaths = (def: Def) => def.k === 'locus' || def.k === 'plot' || def.k === 'pcurve';
      if (A.k === 'ray' && B.k === 'poly' && d.branch === 0 && !d.alternate) {
        hdr = header(93, 1, 45, o, 'point'); parents = [ix(d.a), ix(d.b)]; break;
      }
      if (aDef.k === 'plot' && bDef.k === 'plot' && aDef.sys === bDef.sys) {
        const fa = cx.page.objects.find(x => x.id === aDef.func)?.def;
        const fb = cx.page.objects.find(x => x.id === bDef.func)?.def;
        if (fa?.k === 'func' && fb?.k === 'func' && (fa.form ?? 'y=f(x)') === 'y=f(x)' && (fb.form ?? 'y=f(x)') === 'y=f(x)') {
          if (!Number.isInteger(d.branch) || d.branch < 0 || d.branch > 0xffffffff) throw new Unsupported('曲线交点序号');
          hdr = header(98, 1, 45, o, 'point'); parents = [ix(d.a), ix(d.b)];
          rec3 = new Buf(8).u16(98).u16(0).u32(d.branch).b; break;
        }
      }
      if (((isStraightDef(A) || isRound(A)) && isPaths(B)) || ((isStraightDef(B) || isRound(B)) && isPaths(A))) {
        // 方法 98：父对象 [直线型或圆型, 曲线]，2003 = [u16 98][u16 0][u32 序号]。
        if (!Number.isInteger(d.branch) || d.branch < 0 || d.branch > 0xffffffff) throw new Unsupported('曲线交点序号');
        hdr = header(98, 1, 45, o, 'point'); parents = isPaths(A) ? [ix(d.b), ix(d.a)] : [ix(d.a), ix(d.b)];
        const b = new Buf(8); b.u16(98).u16(0).u32(d.branch); rec3 = b.b; break;
      }
      if ([A, B].some(def => !isStraightDef(def) && !isRound(def)) || d.branch < 0 || d.branch > (nC ? 1 : 0)) throw new Unsupported('弧或其它路径的交点');
      const method = nC === 0 ? 9 : nC === 1 ? 11 + d.branch : 13 + d.branch;
      hdr = header(method, 1, 45, o, 'point');
      parents = nC === 1 && isRound(A) ? [ix(d.b), ix(d.a)] : [ix(d.a), ix(d.b)]; break;
    }
    case 'translate': {
      const by = d.by;
      if (role === 'unitX' || role === 'unitY') {
        const unitX = role === 'unitX';
        hdr = header(unitX ? 52 : sys?.two ? 55 : 54, 1, 40, o, 'point', sys?.two && !unitX ? undefined : { b2: role === 'unitY' ? 4 : o.hidden ? 1 : 0 });   // 矩形/三角网格：纵轴单位点是独立的（方法 55，可见，原版采集 probe_grid2）
        parents = [role === 'unitX' ? ix(d.src) : ix(sys!.unitX)];
        const b = new Buf(12); b.u16(unitX ? 52 : sys?.two ? 55 : 54).u16(0).f64(by.mode !== 'rect' ? CM : unitX ? by.dxPx ?? cmToPx(by.dx) : by.dyPx ?? cmToPx(by.dy)); rec3 = b.b; break;
      }
      if (by.mode === 'vector') { hdr = header(16, 1, 4, o, 'point'); parents = [ix(d.src), ix(by.from), ix(by.to)]; }
      else if (by.mode === 'rect') {
        const xMarked = by.dxBy !== undefined, yMarked = by.dyBy !== undefined;
        const method = xMarked ? (yMarked ? 20 : 19) : (yMarked ? 18 : 17);
        hdr = header(method, 1, 4, o, 'point');
        parents = [ix(d.src), ...(xMarked ? [ix(by.dxBy!)] : []), ...(yMarked ? [ix(by.dyBy!)] : [])];
        if (method === 17) {
          const b = new Buf(52); b.u16(17).u16(0).f64(by.dxPx ?? cmToPx(by.dx)).f64(by.dx).u32(1).f64(by.dyPx ?? cmToPx(by.dy)).f64(by.dy).u32(1); rec3 = b.b;
        } else if (method !== 20) {
          const fixed = method === 18 ? by.dx : by.dy;
          rec3 = new Buf(28).u16(method).u16(0).f64((method === 18 ? by.dxPx : by.dyPx) ?? cmToPx(fixed)).f64(fixed).u32(1).u32(0).b;
        }
      } else {
        const dm = 'm' in by.dist, am = 'pts' in by.angle;
        if ('m' in by.angle) {
          const marker = 'marker' in by.angle;
          if ('m' in by.dist) {
            hdr = header(marker ? 118 : 26, 1, 4, o, 'point'); parents = [ix(d.src), ix(by.angle.m), ix(by.dist.m)];
          } else if ('fixed' in by.dist) {
            const method = marker ? 117 : 23;
            hdr = header(method, 1, 4, o, 'point'); parents = [ix(d.src), ix(by.angle.m)];
            rec3 = new Buf(28).u16(method).u16(0).f64(by.distPx ?? cmToPx(by.dist.fixed)).f64(by.dist.fixed).u32(1).u32(0).b;
          } else throw new Unsupported('极坐标平移距离');
          break;
        }
        if (!dm && !('fixed' in by.dist)) throw new Unsupported('极坐标平移距离');
        if (!dm && !am) {
          const th = (((by.angle as { fixed: number }).fixed) * Math.PI) / 180;
          hdr = header(21, 1, 4, o, 'point'); parents = [ix(d.src)];
          const b = new Buf(60); b.u16(21).u16(0).f64(-Math.sin(th)).f64(Math.cos(th)).f64((by.angle as { fixed: number }).fixed).u32(1).f64(by.distPx ?? cmToPx((by.dist as { fixed: number }).fixed)).f64((by.dist as { fixed: number }).fixed).u32(1); rec3 = b.b;
        } else if (dm && !am) {          // 标记距离 + 固定角度：方法 24
          const deg = (by.angle as { fixed: number }).fixed, th = (deg * Math.PI) / 180;
          hdr = header(24, 1, 4, o, 'point'); parents = [ix(d.src), ix((by.dist as { m: Id }).m)];
          const b = new Buf(36); b.u16(24).u16(0).f64(-Math.sin(th)).f64(Math.cos(th)).f64(deg).u32(1).u32(0); rec3 = b.b;
        } else if (!dm && am) {          // 固定距离 + 标记角度：方法 22
          const cmv = (by.dist as { fixed: number }).fixed;
          hdr = header(22, 1, 4, o, 'point'); parents = [ix(d.src), ...(by.angle as { pts: [Id, Id, Id] }).pts.map(ix)];
          const b = new Buf(28); b.u16(22).u16(0).f64(by.distPx ?? cmToPx(cmv)).f64(cmv).u32(1).u32(0); rec3 = b.b;
        } else {                         // 都标记：方法 25
          hdr = header(25, 1, 4, o, 'point'); parents = [ix(d.src), ...(by.angle as { pts: [Id, Id, Id] }).pts.map(ix), ix((by.dist as { m: Id }).m)];
        }
      }
      break;
    }
    case 'rotate': {
      if (d.angle.mode === 'fixed') {
        const th = (d.angle.deg * Math.PI) / 180;
        hdr = header(27, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center)];
        const b = new Buf(36); b.u16(27).u16(0).f64(-Math.sin(th)).f64(Math.cos(th)).f64(d.angle.deg).u32(1).u32(0); rec3 = b.b;
      } else if (d.angle.mode === 'marked') { hdr = header(28, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.angle.a), ix(d.angle.v), ix(d.angle.b)]; }
      else if (d.angle.mode === 'mark') { hdr = header(119, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.angle.m)]; }
      else { hdr = header(29, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.angle.m)]; }   // 角度取自参数/度量值（原版采集 s01/s02）
      break;
    }
    case 'dilate': {
      if (d.ratio.mode === 'fixed') { hdr = header(30, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center)]; const b = new Buf(12); b.u16(30).u16(0).f64(d.ratio.num / d.ratio.den); rec3 = b.b; }
      else if (d.ratio.mode === 'marked' && d.ratio.c !== undefined) { hdr = header(32, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.ratio.a), ix(d.ratio.b), ix(d.ratio.c)]; }   // 三点标记比（原版采集 r3）
      else if (d.ratio.mode === 'marked') { hdr = header(31, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.ratio.a), ix(d.ratio.b)]; }
      else { hdr = header(33, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.center), ix(d.ratio.m)]; }
      break;
    }
    case 'plotxy': hdr = header(d.polar ? 70 : 69, 1, 56, o, 'point'); parents = [ix(d.x), ix(d.y), ix(d.sys)]; break;
    case 'pointval':   // 在路径上绘制点（值）：取自数值对象时方法 95，父对象 [数值, 路径]（样例）；固定值时方法 123，父对象 [路径]，2003 = [u16 123][u16 0][f64 值]（原版采集 pv01）
      if (d.value !== undefined) { hdr = header(95, 1, 56, o, 'point'); parents = [ix(d.value), ix(d.path)]; }
      else { hdr = header(123, 1, 56, o, 'point'); parents = [ix(d.path)]; const b = new Buf(12); b.u16(123).u16(0).f64(d.fixed ?? 0); rec3 = b.b; }
      break;
    case 'axispt': { hdr = header(d.axis === 'y' ? 109 : 110, 1, 56, o, 'point'); parents = [ix(d.value), ix(d.sys)]; const b = new Buf(12); b.u16(d.axis === 'y' ? 109 : 110).u16(0).f64(0); rec3 = b.b; break; }   // 在轴上按数值画点：父对象 [数值, 坐标系]（样例）
    case 'plotfix': { hdr = header(67, 1, 56, o, 'point'); parents = [ix(d.sys)]; const b = new Buf(20); b.u16(67).u16(0).f64(d.x).f64(d.y); rec3 = b.b; break; }   // 固定坐标的点（原版采集 px01）
    case 'reflect': hdr = header(34, 1, 4, o, 'point'); parents = [ix(d.src), ix(d.mirror)]; break;
    case 'seg': case 'ray': case 'line': {
      if (role === 'axisX' || role === 'axisY') {
        hdr = header(58, 9, 38, o, 'plain'); axisStyle(hdr, o); parents = [ix(d.a), ix(d.b)];
        const t = new Buf(4); t.u16(role === 'axisX' ? 1 : 0).u16((role === 'axisX' ? sys?.piX : sys?.piY) ? 1 : 0);
        tail = [[2309, t.b]];
        if (o.label !== undefined) { const [l5, l8] = labelRec(o.label, o.labelShown, true, !!o.toolLabel); tail.push([2005, l5], [2008, l8]); }
        label = false; break;
      }
      const m = d.k === 'seg' ? [2, 14] : d.k === 'ray' ? [64, 13] : [63, 12];
      hdr = header(m[0], 2, m[1], o, 'line'); parents = [ix(d.a), ix(d.b)]; break;
    }
    case 'axis-unit': {
      if (d.direction !== 'y' || d.origin !== undefined) throw new Unsupported('轴单位点的方向或原点');
      const axis = cx.page.objects.find(obj => obj.id === d.axis)?.def;
      const method = d.distance !== undefined ? 55 : axis?.k === 'axis-line' && axis.mode === 'distance' && axis.axis === 'x' ? 56 : 54;
      hdr = header(method, 1, 40, o, 'point', method === 54 || method === 56 ? { b2: 4 } : undefined);
      parents = [ix(d.axis)];
      rec3 = new Buf(12).u16(method).u16(0).f64(d.distance ?? CM).b;
      break;
    }
    case 'axis-line': {
      if (d.mode === 'distance' && d.origin === undefined) throw new Unsupported('距离轴缺少原点');
      if (d.mode === 'circle' && d.origin !== undefined) throw new Unsupported('圆轴带有额外原点');
      hdr = header(d.mode === 'distance' ? 59 : 60, 9, 38, o, 'plain'); axisStyle(hdr, o);
      parents = d.mode === 'distance' ? [ix(d.origin!), ix(d.unit)] : [ix(d.unit)];
      tail = [[2309, new Buf(4).u16(d.axis === 'x' ? 1 : 0).u16(d.pi ? 1 : 0).b]];
      if (o.label !== undefined) { const [l5, l8] = labelRec(o.label, o.labelShown, true, !!o.toolLabel); tail.push([2005, l5], [2008, l8]); }
      label = false; break;
    }
    case 'parallel': hdr = header(6, 2, 46, o, 'line'); parents = [ix(d.pt), ix(d.line)]; break;
    case 'perp': hdr = header(5, 2, 47, o, 'line'); parents = [ix(d.pt), ix(d.line)]; break;
    case 'bisect': hdr = header(7, 2, 44, o, 'line'); parents = [ix(d.a), ix(d.v), ix(d.b)]; break;
    case 'circle': hdr = header(3, 3, 28, o, 'line'); parents = [ix(d.c), ix(d.p)]; break;
    case 'circle-seg': hdr = header(4, 3, 28, o, 'line'); parents = [ix(d.c), ix(d.seg)]; break;
    case 'arc-circle': hdr = header(79, 12, 67, o, 'line'); parents = [ix(d.circle), ix(d.a), ix(d.b)]; break;
    case 'arc3': hdr = header(81, 12, 67, o, 'line'); parents = [ix(d.a), ix(d.b), ix(d.c)]; break;
    case 'arc-center': hdr = header(80, 12, 67, o, 'line'); parents = [ix(d.c), ix(d.a), ix(d.b)]; break;
    case 'poly': hdr = header(8, 4, d.pts.length === 3 ? 52 : d.pts.length === 4 ? 53 : d.pts.length === 5 ? 54 : 55, o, 'region'); parents = d.pts.map(ix); break;
    case 'circle-int': hdr = header(10, 5, 16, o, 'region'); parents = [ix(d.circle)]; break;
    case 'arc-int': hdr = header(d.mode === 'sector' ? 82 : 83, 13, d.mode === 'sector' ? 68 : 69, o, 'region'); parents = [ix(d.arc)]; break;
    case 'colorize': {
      const cls = transformClass(cx, d.src);
      hdr = header(75, cls.cat, cls.kind, o, cls.mode); parents = [ix(d.src), ...d.params.map(ix)];
      const b = new Buf(24); b.u16(75).u16(0).u32(({ color: 0x10, gray: 0x20, rgb: 0x30, hsv: 0x40 }[d.mode]) | ['none', 'one', 'two'].indexOf(d.cycle)).f64(d.from).f64(d.to); rec3 = b.b; break;
    }
    case 'measure': {
      if (d.m === 'coords') {
        const pt = need(cx.page.objects.find(x => x.id === d.refs[0]), '坐标度量缺少父点');
        const shape = cx.results.get(o.id)?.shape;
        let text: string;
        if (shape?.k === 'coords') {
          text = `<?1<H<?1<H<SS2${runT(pt.label ?? 'A')}>${runT(': ')}>>${runT('(')}${runT(shape.x.toFixed(2))}${runT(', ')}${runT(shape.y.toFixed(2))}${runT(')')}>>`;
        } else {
          const cache = (o.src as CoordinateSource | undefined)?.coordinateCache;
          if (cache !== undefined) {
            const bytes = typeof cache === 'string' ? enc.encode(cache) : undefined;
            if (!bytes?.length || bytes.length > 0xffff || !isCoordinateCacheMarkup(bytes)) throw new Unsupported('坐标度量的来源缓存尚不能完整写回');
          }
          text = cache ?? EMPTY_RUN;
        }
        hdr = header(49, 0, 34, o, 'plain'); parents = d.refs.map(ix);
        tail = [[2300, rich2300(text, o.at)], ...valueLabel(o), [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
      }
      if (d.m === 'equation') {
        const sp = cx.page.objects.find(x => x.id === d.refs[0]), eq = (cx.results.get(o.id)?.shape as { eq?: Eq } | undefined)?.eq;
        if (!sp || !eq) throw new Unsupported('方程度量（无数值）');
        const nm = measureTitle(cx.page, cx.results, o);
        hdr = header(eq.kind === 'line' ? 50 : 51, 0, eq.kind === 'line' ? 36 : 37, o, 'plain'); parents = d.refs.map(ix);
        tail = [[2300, rich2300(equationMarkup(nm, eq), o.at)], [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
      }
      const m = MEASURE[d.m];
      if (!m) throw new Unsupported(`度量“${d.m}”`);
      const unit = (cx.results.get(o.id)?.shape as { q?: { u?: string } } | undefined)?.q?.u ?? (m[2] === 48 ? 'distance' : m[2] === 49 ? 'angle' : 'none');
      hdr = header(d.m === 'distance' && cx.results.get(d.refs[1])?.shape?.k === 'line' ? 38 : m[0], m[1], m[2], o, 'plain'); parents = d.refs.map(ix); tail = [[2307, textRec2307(o, objectPrecision(cx, o, unit))], ...valueLabel(o), [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
    }
    case 'param': {
      if (d.slider) throw new Unsupported('参数滑块范围');
      const kind = d.unit === 'angle' ? 81 : d.unit === 'distance' ? 80 : 79;
      hdr = header(0, 11, kind, o, 'plain');
      const [l5, l8] = labelRec(d.name, false, true, !!o.toolLabel); const lb = new Uint8Array(l5); new DataView(lb.buffer).setUint16(0, 7, true);
      tail = [[2311, record2311('param', numTokens(d.value, d.unit, true), { plain: !d.showEdit, decimals: objectPrecision(cx, o, d.unit), unit: d.unit })], [2005, lb], [2008, l8], [2211, rect2211(o.at ?? { x: 10, y: 5 }, 54, 31)]];
      label = false; break;
    }
    case 'calc': case 'func': {
      if (d.k === 'func' && d.derivativeOf !== undefined) throw new Unsupported('保留来源关系的导函数');
      if (d.k === 'func' && d.symbol) throw new Unsupported('用“y=”记号显示的函数');
      const refs = parentsOf(d), isFn = d.k === 'func';
      const result = cx.results.get(o.id)?.shape;
      const u = result?.k === 'num' ? result.q.u : d.k === 'calc' ? d.unit : undefined;
      // 原版另存保留带引用计算（方法 48）的类型号；无引用常量计算按实际结果分类。
      const storedUnit = d.k === 'calc' && refs.length ? d.unit : u;
      const calcKind = storedUnit === 'distance' ? 48 : storedUnit === 'angle' ? 49 : 51;
      hdr = header(refs.length ? (isFn ? 71 : 48) : 0, 11, isFn ? 57 : calcKind, o, 'plain'); parents = refs.length ? refs.map(ix) : undefined;
      const toks = exprTokens(d.expr, id => need(refs.indexOf(id) < 0 ? undefined : refs.indexOf(id), '表达式引用'));
      tail = [[2311, record2311(isFn ? 'func' : 'calc', toks, { refs: refs.length > 0, decimals: isFn ? undefined : objectPrecision(cx, o, u ?? d.unit), valueDisplay: isFn ? undefined : valueDisplayCode(o), at: o.at, form: isFn ? d.form : undefined })]];
      if (!isFn) tail.push(...valueLabel(o), [2008, new Buf(2).u16(cx.measureCount++).b]);
      if (isFn) { const [l5, l8] = labelRec(d.name, false, true, !!o.toolLabel); const lb = new Uint8Array(l5); new DataView(lb.buffer).setUint16(0, 6, true); tail.push([2005, lb], [2008, l8]); }
      if (refs.length === 0) tail.push([2211, rect2211(o.at ?? { x: 10, y: 5 })]);   // 带引用的计算不写位置记录（原版会因此拒绝文件）
      label = false; break;
    }
    case 'button': {
      const a = d.action;
      let A = 0, B = 0, tparents: Id[] = [], rec3b: Uint8Array | undefined, aux = 0;
      if (a.type === 'hideshow') {
        // 第一个数 A 是（将要执行的）动作：0 隐藏、1 显示；第二个数 B 是位标志：1 显示后选定、2 淡入淡出、4 切换（原版采集 hb01，12 种组合）
        const first = a.mode === 'toggle' ? (a.first ?? 'hide') : a.mode;
        A = first === 'hide' ? 0 : 1; B = (a.select === false ? 0 : 1) | (a.fade === false ? 0 : 2) | (a.mode === 'toggle' ? 4 : 0); tparents = a.targets;
      }
      else if (a.type === 'animate') {
        // 2003（36 字节）：偏移 6 的高半字节是方向（0 向前 1 向后 2 双向 3 随机），偏移 8 的 f32 是速度（慢 4、中 24、快 80）。真实鼠标采集
        // 偏移 6 的 u16：位 12–13 是方向，0x8000 位是“只播放一次”（原版采集 v-anim、on01）
        A = 2; tparents = a.targets;
        rec3b = animationRecord(a);
      }
      else if (a.type === 'move') { A = 3; B = { slow: 0, medium: 1, fast: 2, high: 3 }[a.speed]; tparents = [a.from, a.to, ...(a.pairs ?? []).flat()]; aux = a.toInitial ? 1 : a.legacyFinal ? 0x10000 : 0; }
      else if (a.type === 'series') {
        // A=7，B 位标志：1 依序、2 取消选定、4 停止动画、8 清除追踪、16 首动作停止、32 持续时间；+16 的 u32：依序时是动作间暂停、持续时间时是时长（0.1 秒），其余为 600；父对象是被执行的按钮（原版采集 se01）
        A = 7; B = (a.mode === 'seq' ? 1 : 0) | (a.deselect ? 2 : 0) | (a.stopAnim ? 4 : 0) | (a.clearTraces ? 8 : 0) | (a.after === 'first' ? 16 : a.after === 'duration' ? 32 : 0); tparents = a.buttons;
        aux = a.mode === 'seq' ? Math.round((a.seconds ?? 0) * 10) : a.after === 'duration' ? Math.round((a.seconds ?? 0) * 10) : 600;
      }
      else if (a.type === 'link' && a.url) {
        const ub = enc.encode(a.url), total = (26 + ub.length + 1 + 3) & ~3;
        const lb = new Buf(total); lb.u32(2310).u32(total).u32(12).u16(6).u16(0).u32(0).u16(fpx(o.at?.x ?? d.at.x)).u16(fpx(o.at?.y ?? d.at.y)).u16(ub.length); lb.b.set(ub, 26);
        hdr = header(0, 10, 23, o, 'plain'); parents = undefined;
        const [l5] = labelRec(d.text, false, true, !!o.toolLabel); const lab = new Uint8Array(l5); new DataView(lab.buffer).setUint16(0, 6, true);
        const rc = new Buf(8); rc.u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(fpx(d.at.x + d.w)).u16(fpx(d.at.y + d.h));
        tail = [[2310, lb.b], [2005, lab], [2008, new Buf(2).u16(1).b], [2210, rc.b]]; label = false; break;
      }
      else if (a.type === 'link' && !a.url && a.page >= 1) {
        // 链接到页面：方法 0、无父对象；A=5，+16 的 u32 是页序号（从 0 开始）（原版采集 lb01）
        const lb = new Buf(24); lb.u32(2310).u32(24).u32(12).u16(5).u16(0).u32(a.page - 1).u16(fpx(o.at?.x ?? d.at.x)).u16(fpx(o.at?.y ?? d.at.y));
        hdr = header(0, 10, 23, o, 'plain'); parents = undefined;
        const [l5] = labelRec(d.text, false, true, !!o.toolLabel); const lab = new Uint8Array(l5); new DataView(lab.buffer).setUint16(0, 6, true);
        const rc = new Buf(8); rc.u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(fpx(d.at.x + d.w)).u16(fpx(d.at.y + d.h));
        tail = [[2310, lb.b], [2005, lab], [2008, new Buf(2).u16(1).b], [2210, rc.b]]; label = false; break;
      }
      else if (a.type === 'sound') { A = a.funcs.length === 2 ? 9 : 8; tparents = a.funcs; }
      else if (a.type === 'scroll') { A = 4; B = a.where === 'center' ? 1 : 0; tparents = [a.point]; }
      else throw new Unsupported(`${a.type} 按钮`);
      hdr = header(62, 10, 23, o, 'plain');
      parents = tparents.map(ix); rec3 = rec3b;
      const b = new Buf(24); b.u32(2310).u32(24).u32(12).u16(A).u16(B).u32(aux).u16(fpx(o.at?.x ?? d.at.x)).u16(fpx(o.at?.y ?? d.at.y));
      const [l5] = labelRec(d.text, false, true, !!o.toolLabel); const lb = new Uint8Array(l5); new DataView(lb.buffer).setUint16(0, 4, true);
      tail = [[2310, b.b], [2005, lb], [2008, new Buf(2).u16(1).b]]; label = false; break;
    }
    case 'text': {
      const rich = richTextMarkup(d, cx.fonts);
      if (d.anchor !== undefined && !d.off) throw new Unsupported('附着在点上的文本（没有偏移）');
      if (d.anchor !== undefined && !d.refs?.length) throw new Unsupported('附着文本缺少原版需要的引用对象');
      if (d.anchor !== undefined || d.refs?.length) {   // 方法 90 的首个父对象为锚点；方法 73 的父对象全为插入对象。
        const box = cx.results.get(o.id)?.shape as { at?: { x: number; y: number } } | undefined;
        const anchor = d.anchor === undefined ? undefined : cx.results.get(d.anchor);
        // 原版在两直线平行时仍保存附着文本的最后位置。只允许解码器能恢复的居中偏移。
        const cached = anchor?.status === 'undefined' && d.off?.x === -d.w / 2 && d.off.y === -d.h / 2
          && [d.at.x, d.at.y].every(value => Number.isInteger(value) && value === fpx(value));
        const at = d.anchor === undefined || cached ? d.at : box?.at;
        if (!at) throw new Unsupported('附着在点上的文本（无位置）');
        const f = d.font, X = (v: number) => v.toString(16).toUpperCase(), fi = cx.fonts.indexOf(originalFontName(f.name)), [cr, cg, cb] = hex(f.color);
        const attrs = `#${X(Math.max(1, Math.round(f.size)))}P${fi > 0 ? X(fi) : ''}${f.bold ? 'W2' : ''}${f.italic ? 'S2' : ''}${f.underline ? 'U2' : ''}${cr + cg + cb > 0 ? `R${X(cr + 1)}G${X(cg + 1)}L${X(cb + 1)}` : ''}`;
        const lead = d.anchor === undefined ? 1 : 2;
        const runs = d.text.split('\n').map(line => {
          let at = 0, content = '';
          for (const match of line.matchAll(TEXT_REF)) {
            if (match.index > at) content += runT(line.slice(at, match.index));
            const index = Number(match[1]) + lead, mode = match[2] ?? '';
            if (index > 0xffff) throw new Unsupported('文字插入对象序号超出原版格式范围');
            const digits = mode || index >= 10 ? X(index).padStart(4, '0') : X(index);
            content += `<?x${mode}${digits}>`;
            at = match.index + match[0].length;
          }
          if (at < line.length) content += runT(line.slice(at));
          return `<H${content || EMPTY_RUN}>`;
        }).join('');
        const markup = rich ?? `<S${attrs}<VL${runs}>>`, mb = enc.encode(markup);
        hdr = header(d.anchor === undefined ? 73 : 90, 0, 59, o, 'plain'); hdr.set(hex(/^#[0-9a-f]{6}$/i.test(d.font.color) ? d.font.color : '#000000'), 12); parents = [...(d.anchor === undefined ? [] : [ix(d.anchor)]), ...(d.refs ?? []).map(ix)];
        const field = (18 + mb.length + 1 + 1) & ~1, recLen = (18 + mb.length + 1 + 3) & ~3;
        const t = new Buf(recLen); t.u32(0x8fc).u32(field).u32(4).u16(fpx(at.x)).u16(fpx(at.y)).u16(mb.length); t.b.set(mb, 18);
        tail = [[2300, t.b], [2008, new Uint8Array(2)]]; label = false; break;
      }
      hdr = header(0, 0, 19, o, 'plain'); hdr.set(hex(/^#[0-9a-f]{6}$/i.test(d.font.color) ? d.font.color : '#000000'), 12);   // 对象头颜色是文字的缺省颜色
      // <T 后面的十六进制数是该段文字的 UTF-8 字节数（abc→3，“你好 123”→A，line1→5），不是字体号
      // # 后的字号按十六进制写入；原版实测其数字与页面逻辑像素的文字绘制尺寸对应。
      const f = d.font, X = (v: number) => v.toString(16).toUpperCase(), fi = cx.fonts.indexOf(originalFontName(f.name)), [cr, cg, cb] = hex(f.color);
      const attrs = `#${X(Math.max(1, Math.round(f.size)))}P${fi > 0 ? X(fi) : ''}${f.bold ? 'W2' : ''}${f.italic ? 'S2' : ''}${f.underline ? 'U2' : ''}${cr + cg + cb > 0 ? `R${X(cr + 1)}G${X(cg + 1)}L${X(cb + 1)}` : ''}`;
      const markup = rich ?? `<S${attrs}<VL${d.text.split(String.fromCharCode(10)).map(l => `<T${enc.encode(l).length.toString(16).toUpperCase()}x${l}>`).join('')}>>`, mb = enc.encode(markup);
      const field = (18 + mb.length + 1 + 1) & ~1, recLen = (18 + mb.length + 1 + 3) & ~3;
      const t = new Buf(recLen); t.u32(0x8fc).u32(field).u32(4).u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(mb.length); t.b.set(mb, 18);
      const r = new Buf(8); r.u16(fpx(d.at.x)).u16(fpx(d.at.y)).u16(fpx(d.at.x + d.w)).u16(fpx(d.at.y + d.h));
      tail = [[2300, t.b], [2008, new Uint8Array(2)], [2200, r.b]]; label = false; break;
    }
    case 'image': {
      if (d.clip !== undefined) throw new Unsupported('剪裁到多边形的图片');
      const { w, h } = imageResource(d);
      const ri = need(cx.images.get(o), '图片资源');
      const sz = new Buf(16); sz.u32(w).u32(h).u32(w).u32(h);
      tail = [[2316, sz.b]];
      let method = 0;
      const placement = d.placement;
      if (placement?.kind === 'center') {
        method = 99; parents = [ix(placement.center)];
        rec3 = new Buf(28).u16(method).u16(0).f64(placement.sx).f64(placement.sy).f64(placement.angle).b;
      } else if (placement?.kind === 'corners') {
        method = placement.pts.length === 2 ? 85 : 100;
        parents = placement.pts.map(ix);
      } else {
        const [aa, ab, tx, ac, ad, ty] = d.affine ?? [d.w, 0, d.at.x, 0, d.h, d.at.y];
        const a = new Buf(48); a.f64(aa / w).f64(ab / h).f64(tx).f64(ac / w).f64(ad / h).f64(ty);
        tail.push([2216, a.b]);
      }
      hdr = header(method, 16, d.drawing ? 98 : 78, o, 'plain'); new DataView(hdr.buffer).setUint32(20, ri, true);
      tail.push([8004, new Buf(2).u16(ri).b]); label = false; break;
    }
    case 'custom-point': {
      // 方法 101、大类 1、类型 89：父对象 [象点, 原象点, 驱动点, …依赖链]（原版夹具 fixtures-p1/pic96 的最后一个对象）
      hdr = header(101, 1, 89, o, 'point');
      parents = [ix(d.img), ix(d.src), ix(d.pre), ...d.body.map(ix)];
      break;
    }
    case 'custom-image': {
      // 方法 96、大类 6、类型 91：父对象同上，源图片在第二位；2003 = [u16 96][u16 0][f64 允许失真度]；
      // 2306 = [f64 0][f64 1][u32 采样数][u16 4][u16 1]…偏移 32 的 u32 为 1（原版夹具 warp-native.gsp）
      if (!Number.isInteger(d.samples) || d.samples < 1 || d.samples > 0xffffffff || !Number.isFinite(d.distortion)) throw new Unsupported('图片取样变换的参数');
      hdr = header(96, 6, 91, o, 'plain');
      parents = [ix(d.img), ix(d.src), ix(d.pre), ...d.body.map(ix)];
      rec3 = new Buf(12).u16(96).u16(0).f64(d.distortion).b;
      const b = new Buf(40); b.f64(0).f64(1).u32(d.samples).u16(4).u16(1); b.o = 32; b.u32(1);
      tail = [[2306, b.b]]; label = false; break;
    }
    case 'image-clip': {
      hdr = header(108, 16, 78, o, 'plain');
      new DataView(hdr.buffer).setUint32(20, cx.images.size, true);
      parents = [ix(d.src), ix(d.clip)];
      const size = new Buf(16);
      d.size.forEach(n => size.u32(n));
      tail = [[2316, size.b]]; label = false; break;
    }
    case 'table': {
      if (d.cols.length < 1) throw new Unsupported('空表格');
      const cols = d.cols.map(id => {
        const obj = cx.page.objects.find(x => x.id === id), result = cx.results.get(id), shape = result?.shape;
        if (obj?.def.k === 'text' && o.hidden) return { obj, unit: 'text' as const, live: 'undefined' as const, precision: 0 };
        if (obj?.def.k === 'measure' && obj.def.m === 'coords' && shape?.k === 'coords' && Number.isFinite(shape.x) && Number.isFinite(shape.y)) {
          return { obj, unit: 'coords' as const, live: [shape.x, shape.y] as TableCell, precision: Math.min(100, objectPrecision(cx, obj)) };
        }
        const value = obj?.def;
        if (!obj || (value?.k !== 'measure' && value?.k !== 'calc' && value?.k !== 'param') ||
          (shape?.k !== 'num' && !(value.k === 'calc' && result?.status === 'undefined'))) throw new Unsupported('表格的列不是可写入的数值');
        const unit = shape?.k === 'num' ? shape.q.u : value.k === 'calc' ? value.unit : 'none';
        if (unit === 'angle' && cx.display.angleUnit === 'rad' || unit === 'distance' && cx.display.distUnit !== 'cm') throw new Unsupported('表格的数值单位尚待原版验证');
        const precision = Math.min(100, objectPrecision(cx, obj, unit));
        return { obj, unit, live: tableCellOf(shape, precision), precision };
      });
      const invalidCell = (v: TableCell, i: number) => {
        if (cols[i].unit === 'text') return !v || typeof v !== 'object' || Array.isArray(v);
        if (cols[i].unit === 'coords') return !Array.isArray(v) || v.length !== 2 || v.some(n => !Number.isFinite(n));
        return !Number.isFinite(v) && v !== 'undefined' && v !== 'positive-infinity' && v !== 'negative-infinity';
      };
      if (d.rows.some(row => row.length !== cols.length || row.some(invalidCell))) throw new Unsupported('表格包含无法写入的单元格');
      const last = d.rows.at(-1);
      // 原版另存时只重算可见表格的最后一行，隐藏表格仍写缓存。
      if (!o.hidden && last && cols.some(({ live, precision }, i) => {
        const rounded = (v: number) => String(Number(v.toFixed(precision)));
        return formatTableCell(live, rounded) !== formatTableCell(last[i], rounded);
      })) {
        throw new Unsupported('原版会重算与当前列值不同的表格最后一行');
      }
      const run = (t: string) => `<T${enc.encode(t).length.toString(16).toUpperCase()}x${t}>`;
      const textMarkup = (cell: TableCell | null | undefined) => {
        if (cell && typeof cell === 'object' && !Array.isArray(cell) && typeof cell.markup === 'string' && typeof cell.text === 'string' &&
            readTableText(enc.encode(cell.markup))?.text === cell.text) return cell.markup;
        throw new Unsupported('表格包含无法写入的说明文字');
      };
      // 2317 正文是 (列数+2) 个 '0'，各列表头，然后每行 '0' + 各列的值。
      const heads = cols.map(({ obj, unit }, i) => unit === 'text' ? textMarkup(d.textHeaders?.[i])
        : `<H<SS2${run(' ')}><SO2<SS2${run(measureTitle(cx.page, cx.results, obj))}>>>`).join('');
      const text = '0'.repeat(cols.length + 2) + heads + d.rows.map(row => '0' + cols.map(({ unit, precision }, i) => {
        const field = (v: number) => run(v.toFixed(precision).replace(/^-/, '–'));
        const cell = row[i];
        if (unit === 'text') return textMarkup(cell);
        if (Array.isArray(cell)) return `<H<0>${run('(')}${field(cell[0])}${run(', ')}${field(cell[1])}${run(')')}>`;
        if (typeof cell === 'string') return run(formatTableCell(cell, String));
        if (typeof cell !== 'number') throw new Unsupported('表格包含无法写入的单元格');
        const value = field(cell);
        if (unit === 'angle') return `<H<H${value}><!B0>>`;
        if (unit === 'distance') return `<H<H${value}>${run('厘米')}>`;
        return `<H${value}>`;
      }).join('')).join('');
      const tb = enc.encode(text), total = (28 + tb.length + 3) & ~3;
      const t = new Buf(total); t.u32(0x90d).u32(total).u32(0x10).u16(fpx(o.at?.x ?? 10)).u16(fpx(o.at?.y ?? 34)).u16(d.rows.length + 2).u16(cols.length + 1).u16(1); t.b.set(tb, 28);
      hdr = header(91, 17, 83, o, 'plain'); parents = d.cols.map(ix);
      tail = [[2317, t.b], ...valueLabel(o), [2008, new Buf(2).u16(++cx.measureCount).b]]; label = false; break;
    }
    case 'angle-mark': {
      const a = d.appearance;
      if (!a || !Number.isInteger(d.count) || d.count < 1 || d.count > 32) throw new Unsupported('角标外观');
      hdr = header({ minor: 113, reflex: 114, ccw: 115, cw: 116 }[d.mode ?? 'minor'], 18, 95, o, 'region');
      hdr[10] = ((o.style.dash === 'solid' ? 2 : o.style.dash === 'dash' ? 1 : 0) << 4) | o.style.width;
      hdr[11] = a.size;
      parents = [ix(d.a), ix(d.v), ix(d.b)];
      tail = [[2318, new Buf(12).u16(d.count).u16(a.flags).u32(a.reserved).u32(a.fill).b]];
      break;
    }
    case 'segment-mark': {
      if (!Number.isFinite(d.t) || !Number.isInteger(d.count) || d.count < 1 || d.count > 32) throw new Unsupported('线段标记参数');
      hdr = header(121, 19, 96, o, 'line');
      parents = [ix(d.seg)];
      tail = [[2319, new Buf(16).f64(d.t).u16(d.count).u16({ tick: 0, arrow: 1, filled: 3 }[d.mode]).u32(1).b]];
      break;
    }
    case 'locus': {
      if (d.rangeFraction) throw new Unsupported('轨迹的比例采样区间');
      // 轨迹（真实鼠标采集）：父对象 = [被驱动点, 路径, 驱动点, …驱动点到被驱动点之间依赖链上的对象（含被驱动点）]
      const drv = cx.page.objects.find(x => x.id === d.driver);
      if (!drv || (d.parameter ? drv.def.k !== 'param' || d.path !== undefined : !isPointDef(baseGeometryDef(cx.page, drv.def)))) throw new Unsupported('轨迹驱动对象');
      const pathId = d.parameter ? undefined : d.path ?? (drv.def.k === 'onpath' ? drv.def.path : undefined);
      if (!d.parameter && pathId === undefined) throw new Unsupported('轨迹缺少采样路径');
      const out = cx.page.objects.find(x => x.id === d.out);
      if (!out) throw new Unsupported('轨迹的被驱动对象不存在');
      const source = baseGeometryDef(cx.page, out.def);
      const point = isPointDef(source);
      const image = !d.colored && source.k === 'image';
      if (!d.parameter && !point && !image && !['seg', 'ray', 'line', 'parallel', 'perp', 'bisect', 'circle', 'circle-seg', 'arc-circle', 'arc-center', 'arc3', 'poly', 'circle-int', 'arc-int', 'locus', 'plot', 'pcurve', 'iterimg'].includes(source.k)) throw new Unsupported('轨迹对象类型');
      const ids = new Set<Id>([d.driver]), order = cx.page.objects.map(x => x.id);
      const chain = order.filter(id => { if (id === d.driver) return false; const ob = cx.page.objects.find(x => x.id === id)!; return parentsOf(ob.def).some(pp => ids.has(pp)) && (ids.add(id), true); });
      const needed = new Set<Id>([d.out]); for (let i = chain.length - 1; i >= 0; i--) { if (needed.has(chain[i])) for (const pp of parentsOf(cx.page.objects.find(x => x.id === chain[i])!.def)) needed.add(pp); }
      const used = chain.filter(id => needed.has(id));
      if (!used.includes(d.out)) throw new Unsupported('轨迹的被驱动点不依赖驱动点');
      if (d.parameter) {
        const [lo, hi] = d.parameter.range;
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) throw new Unsupported('参数轨迹范围');
        hdr = header(97, 6, d.parameter.shapes ? 43 : 42, o, 'line');
        parents = [ix(d.out), ix(d.driver), ...used.map(ix)];
        const b = new Buf(40);
        b.f64(lo).f64(hi).u32(Math.max(2, Math.round(d.samples))).u16(4).u16(3).u32(0).u32(0).u16(0).u16(drv.def.k === 'param' && drv.def.unit === 'angle' ? 1 : 0).u32(0);
        tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
      }
      const pathShape = cx.results.get(pathId!)?.shape;
      const pathObj = need(cx.page.objects.find(x => x.id === pathId), '轨迹的采样路径不存在');
      const pathDef = baseGeometryDef(cx.page, pathObj.def);
      const circlePath = pathShape?.k === 'circle' || pathShape?.k === 'disk' || (!pathShape && ['circle', 'circle-seg', 'circle-int'].includes(pathDef.k));
      const range: [number, number] = d.pathRange ?? (circlePath ? [0, Math.PI * 2] : [0, 1]);
      hdr = d.colored ? header(102, 6, 90, o, 'line') : header(35, 6, point ? 42 : 43, o, 'line');
      parents = [ix(d.out), ix(pathId!), ix(d.driver), ...used.map(ix)];
      // 依赖链长度已写入 2002。原版方法 35 和 102 的 2306 在偏移 20 使用固定标志 4。
      const samples = image ? d.samples : Math.max(2, Math.round(d.samples));
      if (image && (!Number.isInteger(samples) || samples < 0 || samples > 0xffffffff)) throw new Unsupported('图片轨迹采样数');
      const b = new Buf(40); b.f64(range[0]).f64(range[1]).u32(samples).u32(4).u32(0).u32(0).u32(1).u32(0);
      rec3 = undefined; tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
    }
    case 'picfunc': {
      if (!d.height || d.heightRaster) throw new Unsupported('绘图函数需保存为新版课件');
      hdr = header(122, 11, 97, o, 'plain'); parents = [ix(d.stroke), ix(d.sys)];
      rec3 = new Buf(16).u16(122).u16(0).u32(3).f64(0).b;
      const body = record2311('func', [], { at: o.at });
      const view = new DataView(body.buffer);
      view.setUint32(52, 0, true);
      view.setUint32(64, 2, true);
      view.setUint32(68, 1, true);
      const [l5] = labelRec(o.label ?? 'f', false, true);
      new DataView(l5.buffer).setUint16(0, 6, true);
      tail = [[2311, body], [2005, l5], [2008, new Buf(2).u16(2).b]]; label = false; break;
    }
    case 'itertable': {   // 迭代数据表（原版采集 probe_itertable）：方法 92，大类 17，类型 84，父对象 [迭代, 数值初象…]，2317 只记位置（表内容由迭代现算）
      hdr = header(92, 17, 84, o, 'plain'); parents = [ix(d.iter), ...d.cols.map(ix)];
      const t = new Buf(28); t.u32(0x90d).u32(28).u32(0x10).u16(fpx(o.at?.x ?? 10)).u16(fpx(o.at?.y ?? 64));
      tail = [[2317, t.b], ...valueLabel(o), [2008, new Buf(2).u16(1).b]]; label = false; break;
    }
    case 'pcurve': {
      hdr = header(d.polar ? 127 : 126, 6, 99, o, 'line'); parents = [ix(d.fx), ix(d.fy), ix(d.sys)];
      const b = new Buf(40); b.f64(d.lo).f64(d.hi).u32(Math.max(2, Math.round(d.samples)));   // 原版采集：默认 750 个样本；偏移 20 处 0=直角、2=极坐标，其后与函数图像记录相同
      b.o = 20; b.u16(d.polar ? 2 : 0).u16(3).u16(0).u16(0x20).u16(0x55).u16(0x49).u16(1);
      tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
    }
    case 'plot': {
      if (d.openLo || d.openHi) throw new Unsupported('函数图像的开区间端点');
      hdr = header(72, 6, 58, o, 'line'); parents = [ix(d.func), ix(d.sys)];
      const b = new Buf(40); b.f64(d.lo ?? -15.74).f64(d.hi ?? 15.74).u32(Math.max(2, Math.round(d.samples)));   // 采样数按模型保存，不用默认值猜测来源。
      const fn = cx.page.objects.find(x => x.id === d.func)?.def;
      b.o = 20; b.u16(Math.max(0, FUNC_FORMS.indexOf(fn?.k === 'func' ? fn.form ?? 'y=f(x)' : 'y=f(x)')));
      b.o = 22; b.u16(d.flags ?? 3).u16(0).u16(0x20).u16(0x55).u16(0x49).u32(d.endpointMark ?? 1);
      tail = [[2306, b.b], ...nameRecs(o)]; label = false; break;
    }
    case 'sys': {
      hdr = header(61, 8, 39, o, 'plain'); hdr[10] = 0x20;   // 颜色取对象样式（新建坐标系的样式就是原版缺省的 #c0c0c0，全库另有 #4f4f4f 等）
      hdr[2] = d.showGrid ? 0 : 1;   // 坐标系对象的“隐藏”位就是网格的显示与否（原版采集 g0/g1：隐藏网格只改这一位）
      // 2308：网格样式（1 方形、0 极坐标、2 矩形）、格点显示（g7）
      parents = [ix(d.axisX), ix(d.axisY)]; tail = [[2308, new Uint8Array([{ square: 1, polar: 0, rect: 2, tri: 2 }[d.grid], 0, d.gridPoints ? 1 : 0, 0, 0, 0, 0, 0])]]; label = false; break;
    }
    case 'iterate': {
      if (!d.maps.length || d.maps.some(m => m.length !== d.pre.length)) throw new Unsupported('迭代的映射不完整');
      if (d.random && d.legacyRandom) throw new Unsupported('迭代使用旧新版课件的随机序列');
      const param = 'param' in d.depth ? d.depth.param : undefined;
      const body = [...d.body].map(ix).sort((a, b) => a - b);
      const dv = param !== undefined ? (cx.results.get(param)?.shape as { q?: { v: number } } | undefined)?.q?.v : 'fixed' in d.depth ? d.depth.fixed : undefined;
      hdr = header(param !== undefined ? 89 : 76, 14, 64, o, 'point');
      parents = [...(param !== undefined ? [ix(param)] : []), ...d.pre.map(ix), ...d.maps.flat().map(ix), ...body];
      const b = new Buf(24); b.u16(0).u16(d.random ? 1 : 0).u16(d.finalOnly ? 1 : 0).u16(d.pre.length).u16(d.maps.length).u16(0).u32(d.salt ?? 0x2f5f5538).u32(Math.max(0, Math.round(dv ?? 3))).u32(0);
      b.b[0] = 0; tail = [[2314, b.b]]; label = false; break;
    }
    case 'iterpt': hdr = header(88, 1, 4, o, 'point'); parents = [ix(d.img)]; break;
    case 'iterimg': {
      const src = need(cx.page.objects.find(x => x.id === d.src), '迭代象的原象');
      const mode = isPointDef(src.def) ? 'point' : ['poly', 'circle-int', 'arc-int'].includes(src.def.k) ? 'region' : 'line';
      hdr = header(77, 15, 65, o, mode); parents = [ix(d.src), ix(d.iter)]; label = false; break;
    }
    default: throw new Unsupported(`${d.k} 对象`);
  }
  // 变换得到的非点对象（线段、圆、多边形…）：类别和类型与原象相同，样式位也按原象的种类写
  if ((d.k === 'translate' || d.k === 'rotate' || d.k === 'dilate' || d.k === 'reflect') && !role) {
    const sc = transformClass(cx, d.src);
    if (sc.cat !== 1) hdr = header(hdr[0] | (hdr[1] << 8), sc.cat, sc.kind, o, sc.mode);
    if (sc.cat === 16) {
      const source = need(cx.page.objects.find(x => x.id === d.src), '图片变换的原象');
      const image = underlyingDef(cx, source.def);
      const size = new Buf(16);
      if (image.k === 'image-clip') {
        // 旋转、再平移后的象仍沿用源图宽高与裁剪宽高，不引入新的图片资源。
        image.size.forEach(n => size.u32(n));
      } else {
        if (image.k !== 'image' || image.clip !== undefined) throw new Unsupported('图片变换的原象');
        const { w, h } = imageResource(image);
        size.u32(w).u32(h).u32(w).u32(h);
      }
      tail.push([2316, size.b]);
      label = false;
    }
  }
  const layer = pictureLayerOf(o);
  if ((hdr[6] === 4 || hdr[6] === 16) && layer !== undefined) {
    if (!Number.isInteger(layer) || layer < 0 || layer > 0xffffffff) throw new Unsupported('图片与区域的叠放顺序');
    new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength).setUint32(20, layer, true);
  }
  out.rec(2000, hdr);
  if (parents) out.rec(2002, parentsRec(parents));
  if (rec3) out.rec(2003, rec3);
  // 2008 是对象在本页样式表（1203）里的序号；没有独立字体的对象指向字号为 0 的缺省项
  const styleRec = new Buf(2).u16(styleIndex(cx, o)).b;
  for (const [t, data] of tail) if (t !== 2201) out.rec(t, t === 2008 ? styleRec : data);
  if (label && o.label !== undefined) {
    out.rec(2005, geometryLabelRecord(o));
    out.rec(2008, styleRec);
  }
  for (const [t, data] of tail) if (t === 2201) out.rec(t, data);
  out.rec(2007);
}
