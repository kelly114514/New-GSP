/** 网格驱动的自定义图片变换。 */
import * as G from '../geom';
import { imageBox } from '../image';
import { byId, type Def, type Id, type Page } from '../model';
import { warpBounds, warpCells, warpGrid, warpVertex, type WarpMesh } from '../warp';
import type { Evaluation } from './context';
import { MISSING, OK, UNDEF, type Get, type Result, type Results } from './values';

/** 自定义变换作用于图片（方法 96）：把驱动点放到源图片的各个格点上，求象点的位置。
 * 个别格点无定义时只是不画相邻的格子，定义和依赖都保留；条件恢复后重新求值即可显示。 */
export function evalCustomImage(d: Extract<Def, { k: 'custom-image' }>, get: Get, page: Page, ctx: Evaluation, results: Results): Result {
  const source = get(d.src);
  if (source.status === 'missing' || source.status === 'unsupported') return MISSING;
  const s = source.shape;
  if (source.status !== 'ok' || s?.k !== 'box' || !s.image) return UNDEF;
  if (!byId(page, d.pre) || !byId(page, d.img)) return MISSING;
  const frame = s.image, [c0, c1, , c3] = frame.corners;
  const ex = G.sub(c1, c0), ey = G.sub(c3, c0);
  const srcMesh = frame.mesh;
  const { nx, ny } = srcMesh ?? warpGrid(d.samples, G.len(ex), G.len(ey));
  const body = new Set<Id>([...d.body, d.img]), memo = new Map<Id, Result>();
  let driver: Result = UNDEF, missing = false;
  const g: Get = id => {
    if (id === d.pre) return driver;
    if (!body.has(id)) return get(id);
    const m = memo.get(id); if (m) return m;
    const ob = byId(page, id); if (!ob) return MISSING;
    memo.set(id, UNDEF);   // 打断循环依赖
    const r = ctx.compute(ob, g, page, ctx, results);
    memo.set(id, r);
    return r;
  };
  const pts = new Float64Array((nx + 1) * (ny + 1) * 2);
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const k = (j * (nx + 1) + i) * 2;
    const p = srcMesh ? { x: srcMesh.pts[k], y: srcMesh.pts[k + 1] } : { x: c0.x + ex.x * i / nx + ey.x * j / ny, y: c0.y + ex.y * i / nx + ey.y * j / ny };
    pts[k] = pts[k + 1] = NaN;
    if (!G.finite(p)) continue;
    driver = OK({ k: 'pt', p });
    memo.clear();
    const r = g(d.img);
    if (r.status === 'missing' || r.status === 'unsupported') { missing = true; break; }
    if (r.shape?.k === 'pt' && G.finite(r.shape.p)) { pts[k] = r.shape.p.x; pts[k + 1] = r.shape.p.y; }
  }
  if (missing) return MISSING;
  const mesh: WarpMesh = { nx, ny, pts, cells: new Uint8Array(nx * ny) };
  const clips = frame.clips;
  warpCells(mesh, d.distortion, (i, j) => {
    if (srcMesh && !srcMesh.cells[j * nx + i]) return false;
    if (!clips?.length) return true;
    const u = (i + 0.5) / nx, v = (j + 0.5) / ny;
    const vertices = srcMesh && [warpVertex(srcMesh, i, j), warpVertex(srcMesh, i + 1, j), warpVertex(srcMesh, i + 1, j + 1), warpVertex(srcMesh, i, j + 1)];
    const p = vertices ? { x: vertices.reduce((sum, point) => sum + point.x, 0) / 4, y: vertices.reduce((sum, point) => sum + point.y, 0) / 4 } : { x: c0.x + ex.x * u + ey.x * v, y: c0.y + ex.y * u + ey.y * v };
    return clips.every(clip => G.inPolygon(p, clip));
  });
  const b = warpBounds(mesh);
  if (!b) return UNDEF;
  const corners = [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }];
  return OK({ k: 'box', ...imageBox(corners), image: { data: frame.data, mime: frame.mime, corners, mesh } });
}
