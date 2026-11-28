import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Animator, type AnimatorRuntime } from '../src/anim';
import { Store } from '../src/core/store';
import { buttonSize } from '../src/core/button';
import { animationScalar, makeParameterAnimation, parameterAnimation } from '../src/gsp/animation';
import { decodeGsp, encodeFile } from '../src/gsp/codec';

describe('原版动画记录', () => {
  it.each([[0.001875, 0.03], [0.625, 0.125], [1.2, 0.6], [2.4, 0.2], [10, 0.5], [12, 1], [307200, 300]])('将文件值 %s 换算成 %s', (field, rate) => {
    expect(animationScalar(Math.fround(field))).toBeCloseTo(rate, 5);
  });

  it('角度参数按钮通过正式保存入口读回相同的变化量、周期和范围', () => {
    const st = new Store();
    const angle = st.add({ k: 'param', name: 'a', value: 45, unit: 'angle', showEdit: true }, { at: { x: 10, y: 50 } });
    const action = makeParameterAnimation([angle.id], 'angle', 'forward', { amount: 90, interval: 0.25, min: 0, max: 180, discrete: true, once: true });
    st.add({ k: 'button', text: '动画', at: { x: 12, y: 12 }, ...buttonSize('动画'), action });
    const save = encodeFile(st.doc, undefined);
    if (!save.ok) throw new Error(save.reason);
    const button = decodeGsp(save.bytes).doc.pages[0].objects.find(o => o.def.k === 'button')?.def;
    expect(button).toMatchObject({ k: 'button', action: { type: 'animate', once: true } });
    if (button?.k !== 'button' || button.action.type !== 'animate') throw new Error('缺动画按钮');
    expect(parameterAnimation(button.action, 'angle')).toMatchObject({
      amount: expect.closeTo(90, 4), interval: 0.25, min: 0, max: expect.closeTo(180, 4), discrete: true, once: true,
    });
  });
});

function harness(random: () => number) {
  const st = new Store(), free = st.add({ k: 'free', x: 100, y: 100 }), param = st.add({ k: 'param', name: 'a', value: 10, unit: 'angle', showEdit: true });
  st.recompute();
  let queued: FrameRequestCallback | undefined, now = 1000, frame = 1;
  const runtime: AnimatorRuntime = {
    now: () => now, random,
    requestFrame(cb) { queued = cb; return frame++; }, cancelFrame() { queued = undefined; },
  };
  const view = { store: st, viewRect: () => ({ x0: 0, y0: 0, x1: 1000, y1: 1000 }), invalidate() {} };
  const app = { motion: { show() {}, refresh() {} }, refresh() {} };
  const animator = new Animator(app as never, runtime);
  const tick = (at: number) => { now = at; (animator as unknown as { tick(t: number): void }).tick(at); };
  return { st, free, param, view, animator, tick, queued: () => queued };
}

describe('动画的可控时钟与随机源', () => {
  it('自由点的初始方向可复现，位移按传入时间推进', () => {
    const h = harness(() => 0.25); // 朝屏幕下方
    h.animator.toggle(h.view as never, [h.free], 'medium', 'forward');
    expect(h.queued()).toBeTypeOf('function');
    h.tick(1100);
    expect(h.st.ctx.posOverride?.get(h.free.id)).toEqual({ x: 100, y: 110.5 });
  });

  it('角度参数每秒推进 30 度，反向时速度符号翻转', () => {
    const h = harness(() => 0.5);
    h.animator.toggle(h.view as never, [h.param], 'medium', 'backward');
    h.tick(1100);
    expect(h.st.ctx.valOverride?.get(h.param.id)).toBe(7);
  });

  it('按原版文件值运行点动画，加速只作用于当前运行', () => {
    const h = harness(() => 0);
    h.animator.toggle(h.view as never, [h.free], Math.fround(1.2), 'forward');
    h.tick(1100);
    expect(h.st.ctx.posOverride?.get(h.free.id)?.x).toBeCloseTo(102.1);
    h.animator.speedFor(h.view as never, [h.free], 2);
    h.tick(1200);
    expect(h.st.ctx.posOverride?.get(h.free.id)?.x).toBeCloseTo(106.3);
    expect(h.free.def).toMatchObject({ x: 100 });
  });

  it('选择性的加速使用角度参数自己的速率', () => {
    const h = harness(() => 0);
    h.animator.toggle(h.view as never, [h.param], 'medium');
    h.animator.speedFor(h.view as never, [h.param], 2);
    h.tick(1100);
    expect(h.st.ctx.valOverride?.get(h.param.id)).toBe(16);
  });

  it('参数动画在范围内按速度连续变化，过端点后保留余量', () => {
    const h = harness(() => 0.5);
    const param = h.st.add({ k: 'param', name: 'p', value: 0.95, unit: 'none', showEdit: true });
    const button = makeParameterAnimation([param.id], 'none', 'forward', { amount: 1, interval: 1, min: 0, max: 1, discrete: false, once: false });
    h.animator.toggle(h.view as never, [param], button.speed, button.direction, button);
    h.tick(1100);
    expect(h.st.ctx.valOverride?.get(param.id)).toBeCloseTo(0.05);
    expect(param.def).toMatchObject({ value: 0.95 });
  });

  it('离散动画立即走一步，单次循环回到初值后停止', () => {
    const h = harness(() => 0.5);
    const param = h.st.add({ k: 'param', name: 'p', value: 1, unit: 'none', showEdit: true });
    const button = makeParameterAnimation([param.id], 'none', 'forward', { amount: 1, interval: 0.25, min: 0, max: 2, discrete: true, once: true });
    h.animator.toggle(h.view as never, [param], button.speed, button.direction, button);
    h.tick(1100);
    expect(h.st.ctx.valOverride?.get(param.id)).toBe(2);
    h.tick(1200);
    expect(h.st.ctx.valOverride?.get(param.id)).toBe(2);
    h.tick(1300);
    expect(h.st.ctx.valOverride?.get(param.id)).toBe(1);
    expect(h.animator.running).toBe(false);
  });

  it.each([['slow', 35], ['medium', 105], ['fast', 175]] as const)('移动按钮 %s 按页面像素匀速移动', (speed, rate) => {
    const h = harness(() => 0);
    const target = h.st.add({ k: 'free', x: 370, y: 100 });
    h.animator.moveTo(h.view as never, h.free.id, target.id, speed);
    h.tick(1100);
    expect(h.st.ctx.posOverride?.get(h.free.id)?.x).toBeCloseTo(100 + rate / 10);
    h.animator.setFactor(2);
    h.tick(1200);
    expect(h.st.ctx.posOverride?.get(h.free.id)?.x).toBeCloseTo(100 + 3 * rate / 10);
  });

  it('高速移动在首帧到达且可以撤消', () => {
    const h = harness(() => 0);
    const target = h.st.add({ k: 'free', x: 370, y: 100 });
    h.animator.moveTo(h.view as never, h.free.id, target.id, 'high');
    h.tick(1016);
    expect(h.st.get(h.free.id)?.def).toMatchObject({ x: 370, y: 100 });
    h.st.doUndo();
    expect(h.st.get(h.free.id)?.def).toMatchObject({ x: 100, y: 100 });
  });

  it('随机自由点在给定随机序列下可逐帧复现', () => {
    const values = [0, 0, 0.75]; let i = 0;
    const h = harness(() => values[i++ % values.length]);
    h.animator.toggle(h.view as never, [h.free], 'medium', 'random');
    h.tick(1100); // 触发随机换向量，角度 0
    expect(h.st.ctx.posOverride?.get(h.free.id)).toEqual({ x: 110.5, y: 100 });
  });

  it('不同长度线段与不同半径圆按相同页面速率推进，倍速不改写按钮定义', () => {
    const h = harness(() => 0);
    const p1 = h.st.add({ k: 'free', x: 30, y: 100 }).id;
    const p2 = h.st.add({ k: 'free', x: 740, y: 100 }).id;
    const p3 = h.st.add({ k: 'free', x: 385, y: 100 }).id;
    const longSeg = h.st.add({ k: 'seg', a: p1, b: p2 }).id;
    const shortSeg = h.st.add({ k: 'seg', a: p1, b: p3 }).id;
    const c0 = h.st.add({ k: 'free', x: 320, y: 260 }).id;
    const cBig = h.st.add({ k: 'circle', c: c0, p: h.st.add({ k: 'free', x: 420, y: 260 }).id }).id;
    const cSmall = h.st.add({ k: 'circle', c: c0, p: h.st.add({ k: 'free', x: 370, y: 260 }).id }).id;
    const aLong = h.st.add({ k: 'onpath', path: longSeg, t: 0.1 });
    const aShort = h.st.add({ k: 'onpath', path: shortSeg, t: 0.1 });
    const aBig = h.st.add({ k: 'onpath', path: cBig, t: 0 });
    const aSmall = h.st.add({ k: 'onpath', path: cSmall, t: 0 });
    h.st.recompute();

    const rawSpeed = Math.fround(0.3); // 0.3 * 35 = 10.5 px/s
    const btn = { type: 'animate' as const, targets: [aLong.id, aShort.id, aBig.id, aSmall.id], speed: rawSpeed, direction: 'forward' as const };
    h.animator.toggle(h.view as never, [aLong, aShort, aBig, aSmall], btn.speed, btn.direction, btn);
    h.tick(1100); // 0.1s -> 1.05 px
    const pos = (id: number) => { const s = h.st.results.get(id)?.shape; return s?.k === 'pt' ? s.p : { x: NaN, y: NaN }; };
    expect(pos(aLong.id).x - (30 + 0.1 * 710)).toBeCloseTo(1.05, 5);
    expect(pos(aShort.id).x - (30 + 0.1 * 355)).toBeCloseTo(1.05, 5);
    expect((h.st.ctx.tOverride?.get(aBig.id) ?? 0) * 100).toBeCloseTo(1.05, 5);
    expect((h.st.ctx.tOverride?.get(aSmall.id) ?? 0) * 50).toBeCloseTo(1.05, 5);
    h.animator.setFactor(2);
    expect(btn.speed).toBe(rawSpeed);
  });

  it('路径点“只播放一次”在线段和圆上跑满一圈后回到初值并停止，射线在 [0, 2] 内循环', () => {
    const h = harness(() => 0);
    const a = h.st.add({ k: 'free', x: 80, y: 160 }).id;
    const b = h.st.add({ k: 'free', x: 255, y: 160 }).id; // L = 175 px
    const seg = h.st.add({ k: 'seg', a, b }).id;
    const ptSeg = h.st.add({ k: 'onpath', path: seg, t: 0.2 });
    const c = h.st.add({ k: 'free', x: 300, y: 300 }).id;
    const rPt = h.st.add({ k: 'free', x: 350, y: 300 }).id; // R = 50 -> 2πR ≈ 314.159 px
    const cir = h.st.add({ k: 'circle', c, p: rPt }).id;
    const ptCir = h.st.add({ k: 'onpath', path: cir, t: 0.5 });
    const ray = h.st.add({ k: 'ray', a: h.st.add({ k: 'free', x: 56, y: 442 }).id, b: h.st.add({ k: 'free', x: 96, y: 442 }).id }).id; // L = 40 px
    const ptRay = h.st.add({ k: 'onpath', path: ray, t: 1.9 });
    h.st.recompute();

    const onceBtn = { type: 'animate' as const, targets: [ptSeg.id, ptCir.id], speed: 'fast' as const, direction: 'forward' as const, once: true };
    h.animator.toggle(h.view as never, [ptSeg, ptCir], onceBtn.speed, onceBtn.direction, onceBtn);
    for (let k = 1; k <= 10; k++) h.tick(1000 + k * 100); // 1.0s -> 175 px
    expect(h.st.ctx.tOverride?.get(ptSeg.id)).toBeCloseTo(0.2, 6);
    expect(h.animator.running).toBe(true); // 圆还未跑完一圈
    for (let k = 11; k <= 19; k++) h.tick(1000 + k * 100); // 1.9s -> 332.5 px > 314.159 px
    expect(h.st.ctx.tOverride?.get(ptCir.id)).toBeCloseTo(0.5, 6);
    expect(h.animator.running).toBe(false);

    // 射线路径点超出 t=2 时回绕到 [0, 2) 而非退到负半轴
    h.animator.toggle(h.view as never, [ptRay], 'slow', 'forward'); // 35 px/s, L=40 -> +0.875 t/s
    h.tick(3000); // +0.0875 -> 1.9875
    expect(h.st.ctx.tOverride?.get(ptRay.id)).toBeCloseTo(1.9875, 5);
    h.tick(3100); // +0.0875 -> 2.075 -> wraps in [0, 2) to 0.075
    expect(h.st.ctx.tOverride?.get(ptRay.id)).toBeCloseTo(0.075, 5);
  });

  it('多组移动按钮按最长耗时同步到达，圆上路径点按弧长计耗时，支持目标初始与最终位置', () => {
    const h = harness(() => 0);
    const a1 = h.st.add({ k: 'free', x: 80, y: 140 });
    const b1 = h.st.add({ k: 'free', x: 170, y: 140 }); // 90 px
    const a2 = h.st.add({ k: 'free', x: 80, y: 260 });
    const b2 = h.st.add({ k: 'free', x: 350, y: 260 }); // 270 px
    h.st.recompute();

    h.animator.movePairs(h.view as never, [[a1.id, b1.id], [a2.id, b2.id]], 'fast'); // max = 270 / 175 s
    for (let k = 1; k <= 7; k++) h.tick(1000 + k * 100); // 0.7s < 270/175 (≈1.5429s)，两组都应处于约 45.37% 进度
    const x1Mid = h.st.ctx.posOverride?.get(a1.id)?.x ?? 0;
    const x2Mid = h.st.ctx.posOverride?.get(a2.id)?.x ?? 0;
    expect((x1Mid - 80) / 90).toBeCloseTo((x2Mid - 80) / 270, 5);
    for (let k = 8; k <= 16; k++) h.tick(1000 + k * 100);
    expect(h.st.get(a1.id)?.def).toMatchObject({ x: 170, y: 140 });
    expect(h.st.get(a2.id)?.def).toMatchObject({ x: 350, y: 260 });

    // 圆上路径点 150°（R=120，弧长 100π ≈ 314.159 px，快档耗时 ≈ 1.7952 s，而非弦长 231.82/175 ≈ 1.3247 s）
    const cc = h.st.add({ k: 'free', x: 320, y: 260 }).id;
    const cr = h.st.add({ k: 'free', x: 440, y: 260 }).id;
    const cir = h.st.add({ k: 'circle', c: cc, p: cr }).id;
    const cpFrom = h.st.add({ k: 'onpath', path: cir, t: 0 });
    const cpTo = h.st.add({ k: 'onpath', path: cir, t: (150 * Math.PI) / 180 });
    h.st.recompute();
    h.animator.moveTo(h.view as never, cpFrom.id, cpTo.id, 'fast');
    for (let k = 1; k <= 15; k++) h.tick(2600 + k * 100); // 1.5s 时按弦长早已结束，按弧长仍在运动中
    expect(h.animator.running).toBe(true);
    for (let k = 16; k <= 19; k++) h.tick(2600 + k * 100);
    expect(h.animator.running).toBe(false);
    expect((h.st.get(cpFrom.id)?.def as { t: number }).t).toBeCloseTo((150 * Math.PI) / 180, 5);

    // 目标同时移动：默认跟随终点，toInitial 停在目标初值
    const mA = h.st.add({ k: 'free', x: 80, y: 140 });
    const mB = h.st.add({ k: 'free', x: 220, y: 140 });
    const mC = h.st.add({ k: 'free', x: 420, y: 140 });
    h.st.recompute();
    h.animator.movePairs(h.view as never, [[mA.id, mB.id], [mB.id, mC.id]], 'high', true);
    h.tick(4600);
    expect(h.st.get(mA.id)?.def).toMatchObject({ x: 220, y: 140 });
    expect(h.st.get(mB.id)?.def).toMatchObject({ x: 420, y: 140 });
    h.st.doUndo(); h.st.doUndo();
    h.animator.movePairs(h.view as never, [[mA.id, mB.id], [mB.id, mC.id]], 'high', false);
    h.tick(4700);
    expect(h.st.get(mA.id)?.def).toMatchObject({ x: 420, y: 140 });
    expect(h.st.get(mB.id)?.def).toMatchObject({ x: 420, y: 140 });
  });

  it('距离和角度参数动画按单位换算速率与边界，退化范围不启动运动', () => {
    const h = harness(() => 0.5);
    const distP = h.st.add({ k: 'param', name: 'd', value: 0.5, unit: 'distance', showEdit: true });
    const distBtn = makeParameterAnimation([distP.id], 'distance', 'forward', { amount: 1.5, interval: 0.5, min: 0, max: 3, discrete: false, once: true });
    h.animator.toggle(h.view as never, [distP], distBtn.speed, distBtn.direction, distBtn);
    for (let k = 1; k <= 5; k++) h.tick(1000 + k * 100); // 0.5s -> 0.5 + 1.5 = 2.0 cm
    expect(h.st.ctx.valOverride?.get(distP.id)).toBeCloseTo(2.0, 4);
    for (let k = 6; k <= 11; k++) h.tick(1000 + k * 100); // > 1.0s (span=3cm) -> 回到初值 0.5 并停止
    expect(h.st.ctx.valOverride?.get(distP.id)).toBeCloseTo(0.5, 4);
    expect(h.animator.running).toBe(false);

    // 2003 显式参数块下限 >= 上限时原版保持静止
    const degRec = new Uint8Array(36), dv = new DataView(degRec.buffer);
    dv.setUint16(0, 62, true);
    dv.setFloat32(12, 4, true); // interval = 1
    dv.setFloat32(16, 0, true); // min = 0
    dv.setFloat32(20, 2, true); // max = animationScalar(2) = 0
    const unitless = h.st.add({ k: 'param', name: 'u', value: 1, unit: 'none', showEdit: true });
    const degBtn = { type: 'animate' as const, targets: [unitless.id], speed: 'slow' as const, direction: 'forward' as const, gspOptions: btoa(String.fromCharCode(...degRec)) };
    h.animator.toggle(h.view as never, [unitless], degBtn.speed, degBtn.direction, degBtn);
    expect(h.animator.running).toBe(false);
  });

  it('未参与定标的真实课件（0265、0804、0928）及参数动画课件（0912、0954）与原版三次采样中位数误差小于 5%', () => {
    const sampleDir = '../sketchpad5/Samples/5.x实例';
    if (!existsSync(sampleDir)) return;
    // 原版三次采样中位数（页面像素/秒 或 单位/秒）：0265=13.72, 0804=6.31, 0928地球=10.42, 0928月球=17.22, 0912参数=0.0979, 0954参数=1(离散)
    const checkPointRate = (rel: string, btnId: number, measuredMedianPxPerSec: number) => {
      const doc = decodeGsp(readFileSync(`../sketchpad5/Samples/5.x实例/${rel}`)).doc;
      const st = new Store(doc);
      st.recompute();
      let now = 1000;
      const view = { store: st, viewRect: () => ({ x0: 0, y0: 0, x1: 1200, y1: 800 }), invalidate() {} };
      const animator = new Animator({ motion: { show() {}, refresh() {} }, refresh() {} } as never, {
        now: () => now, random: () => 0, requestFrame: () => 1, cancelFrame() {},
      });
      const btn = st.get(btnId)!;
      if (btn.def.k !== 'button' || btn.def.action.type !== 'animate') throw new Error('非动画按钮');
      const target = st.get(btn.def.action.targets[0])!;
      const p0 = st.results.get(target.id)?.shape;
      if (p0?.k !== 'pt') throw new Error('非点目标');
      animator.toggle(view as never, [target], btn.def.action.speed, btn.def.action.direction, btn.def.action);
      now = 1050; (animator as unknown as { tick(t: number): void }).tick(1050);
      const p1 = st.results.get(target.id)?.shape;
      now = 1150; (animator as unknown as { tick(t: number): void }).tick(1150);
      const p2 = st.results.get(target.id)?.shape;
      if (p1?.k !== 'pt' || p2?.k !== 'pt') throw new Error('求值失败');
      const rate = Math.hypot(p2.p.x - p1.p.x, p2.p.y - p1.p.y) / 0.1;
      expect(Math.abs(rate - measuredMedianPxPerSec) / measuredMedianPxPerSec).toBeLessThan(0.05);
    };
    checkPointRate('孟令岩作品/异速记圈器.gsp', 70, 13.72);
    checkPointRate('群师作品/经典问题集/简易台球.gsp', 39, 6.31);
    checkPointRate('群师作品/综合杂例类/太阳、地球、月亮.gsp', 56, 10.42);
    checkPointRate('群师作品/综合杂例类/太阳、地球、月亮.gsp', 57, 17.22);

    const d0912 = decodeGsp(readFileSync('../sketchpad5/Samples/5.x实例/群师作品/综合杂例类/变幻曲线.gsp')).doc;
    const b0912 = d0912.pages[0].objects.find(o => o.id === 61)?.def;
    if (b0912?.k === 'button' && b0912.action.type === 'animate') {
      const pa = parameterAnimation(b0912.action, 'none', 0)!;
      expect(Math.abs(pa.amount / pa.interval - 0.0979) / 0.0979).toBeLessThan(0.05);
      expect([pa.min, pa.max, pa.discrete]).toEqual([0, 1, false]);
    }
    const d0954 = decodeGsp(readFileSync('../sketchpad5/Samples/5.x实例/群师作品/综合杂例类/新年好.gsp')).doc;
    const b0954 = d0954.pages[0].objects.find(o => o.id === 241)?.def;
    if (b0954?.k === 'button' && b0954.action.type === 'animate') {
      const pa = parameterAnimation(b0954.action, 'none', 0)!;
      expect(pa).toMatchObject({ amount: 1, interval: 1, min: 0, max: 6, discrete: true, once: false });
    }
  });
});
