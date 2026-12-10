/** 第四十轮：撤消栈与原版一致的行为（原版对照见 docs/兼容性报告.md 第四十轮）。 */
import { describe, expect, it } from 'vitest';
import { ancestors, deletionOrder } from '../src/core/model';
import { Store } from '../src/core/store';

function scene() {
  const st = new Store();
  const a = st.add({ k: 'free', x: 100, y: 100 }).id;
  const b = st.add({ k: 'free', x: 300, y: 100 }).id;
  const c = st.add({ k: 'free', x: 200, y: 200 }).id;
  const edge = st.add({ k: 'seg', a, b }).id;
  const circle = st.add({ k: 'circle', c: b, p: a }).id;
  st.resetHistory();
  return { st, a, b, c, edge, circle };
}

describe('撤消栈', () => {
  it('点型等外观改动不进入撤消栈', () => {
    const { st, a } = scene();
    st.run('点型', () => st.setStyle([a], { pointSize: 3 }), { history: false });
    expect(st.canUndo).toBe(false);
    expect(st.dirty).toBe(true);
  });

  it('撤消较早的构造时保留之后的外观改动', () => {
    const { st, a, b, edge } = scene();
    st.run('构造中点', () => st.add({ k: 'mid', seg: edge }));
    st.run('点型', () => st.setStyle([a], { pointSize: 3 }), { history: false });
    st.run('显示标签', () => { st.showLabel(b, true); }, { history: false });
    expect(st.undoName).toBe('构造中点');
    st.doUndo();
    expect(st.page.objects).toHaveLength(5);
    expect(st.get(a)!.style.pointSize).toBe(3);
    expect(st.get(b)!.labelShown).toBe(true);
    st.doRedo();
    expect(st.page.objects).toHaveLength(6);
    expect(st.get(a)!.style.pointSize).toBe(3);
  });

  it('撤消删除：恢复的对象追加到页面末尾，子对象按页面逆序先序排列，并选中可见对象', () => {
    const { st, a, b, c, edge, circle } = scene();
    expect(deletionOrder(st.page, [c, a])).toEqual([c, a, circle, edge]);
    expect(deletionOrder(st.page, [a, b])).toEqual([a, b, circle, edge]);
    st.setHidden([edge], true);
    st.begin('删除点');
    st.selection = () => [c, a];
    const order = deletionOrder(st.page, [c, a]);
    const gone = st.remove([c, a]);
    st.setUndoInfo({ restoreOrder: order.filter(id => gone.has(id)), undoSel: order.filter(id => gone.has(id) && id !== edge) });
    st.commit();
    expect(st.page.objects.map(o => o.id)).toHaveLength(1);
    const sel = st.doUndo();
    expect(st.page.objects.slice(-4).map(o => o.id)).toEqual([c, a, circle, edge]);
    expect(sel).toEqual([c, a, circle]);
  });

  it('一万多个级联对象的删除与祖先查找不超过调用栈', () => {
    const st = new Store(), base = st.add({ k: 'free', x: 10, y: 10 }, {}, false).id;
    const count = 12_000;
    let last = base;
    for (let i = 1; i < count; i++) last = st.add({ k: 'translate', src: last, by: { mode: 'rect', dx: 1, dy: 0 } }, {}, false).id;
    const order = deletionOrder(st.page, [base]);
    expect(order).toHaveLength(count);
    expect(order.at(-1)).toBe(last);
    const parentOrder = ancestors(st.page, [last]);
    expect(parentOrder.size).toBe(count - 1);
    expect(parentOrder.has(base)).toBe(true);
  });

  it('撤消回到命令开始时的选择；重做的选择由命令声明', () => {
    const { st, a, b } = scene();
    st.selection = () => [b, a];
    const line = st.run('构造线段', () => st.add({ k: 'seg', a: b, b: a }));
    // 只设置撤消信息、没有文档变化的操作不入栈。
    st.run('显示点', () => st.setUndoInfo({ undoSel: [], redoSel: [a] }));
    expect(st.doUndo()).toEqual([b, a]);
    expect(st.doRedo()).toEqual([line.id]);
    st.run('隐藏点', () => {
      st.setHidden([a], true);
      st.setUndoInfo({ undoSel: [], redoSel: [b] });
    });
    expect(st.doUndo()).toEqual([]);
    expect(st.doRedo()).toEqual([b]);
  });
});

describe('外观补丁只用于构造和度量', () => {
  it('撤消属性改动时只保留后来实际修改的外观字段', () => {
    const { st, a } = scene();
    const original = st.get(a)!.style.color;
    st.run('属性', () => st.setStyle([a], { color: '#0000ee' }));
    st.run('点型', () => st.setStyle([a], { pointSize: 4 }), { history: false });
    st.doUndo();
    expect(st.get(a)!.style).toMatchObject({ color: original, pointSize: 4 });
    st.doRedo();
    expect(st.get(a)!.style).toMatchObject({ color: '#0000ee', pointSize: 4 });
  });

  it('颜色命令撤消后恢复旧颜色，仍显示在撤消栈里', () => {
    const { st, a } = scene();
    const before = st.get(a)!.style.color;
    st.run('颜色', () => st.setStyle([a], { color: '#0000ee' }));
    expect(st.undoName).toBe('颜色');
    st.doUndo();
    expect(st.get(a)!.style.color).toBe(before);
    st.doRedo();
    expect(st.get(a)!.style.color).toBe('#0000ee');
  });

  it('编辑说明撤消后恢复旧文字和字体', () => {
    const st = new Store();
    const font = { name: 'Arial', size: 18, bold: false, italic: false, underline: false, color: '#000000' };
    const t = st.add({ k: 'text', text: '甲', at: { x: 10, y: 10 }, w: 40, h: 24, font, runs: [{ text: '甲', font }] }).id;
    st.resetHistory();
    st.run('编辑说明', () => { const o = st.get(t)!; if (o.def.k === 'text') st.update(t, { ...o.def, text: '乙', runs: [{ text: '乙', font: { ...font, bold: true } }], font: { ...font, bold: true } }); });
    st.doUndo();
    const d = st.get(t)!.def;
    expect(d.k === 'text' && d.text).toBe('甲');
    expect(d.k === 'text' && d.runs?.[0].font.bold).toBe(false);
  });

  it('构造时顺带显示的标签在撤消后保留，且只作用于它所在的页', () => {
    const st = new Store();
    const a1 = st.add({ k: 'free', x: 10, y: 10 }).id, b1 = st.add({ k: 'free', x: 90, y: 10 }).id;
    st.addPage(false);
    const a2 = st.add({ k: 'free', x: 10, y: 10 }).id;    // 第二页的 id 与第一页的 a1 相同
    expect(a2).toBe(a1);
    st.resetHistory();
    st.switchPage(0);
    st.run('构造线段', () => { st.add({ k: 'seg', a: a1, b: b1 }); st.showLabel(a1, true); });
    st.switchPage(1);
    st.run('点型', () => st.setStyle([a2], { pointSize: 3 }), { history: false });
    st.switchPage(0);
    st.doUndo();
    expect(st.get(a1)!.labelShown).toBe(true);
    expect(st.doc.pages[0].objects).toHaveLength(2);
    expect(st.doc.pages[1].objects[0].style.pointSize).toBe(3);
    expect(st.doc.pages[0].objects[0].style.pointSize).not.toBe(3);
  });
});

describe('页内运动状态', () => {
  it('插入复制页、删除当前页和撤消不带入上一页同编号的运动状态', () => {
    const st = new Store();
    const point = st.add({ k: 'free', x: 20, y: 40 }).id;
    const displayPoint = () => st.results.get(point)?.shape;
    const move = (x: number) => {
      st.ctx.posOverride = new Map([[point, { x, y: 40 }]]);
      st.recompute([point]);
      expect(displayPoint()).toEqual({ k: 'pt', p: { x, y: 40 } });
    };
    move(100);
    st.run('插入复制页', () => st.addPage(true));
    expect(displayPoint()).toEqual({ k: 'pt', p: { x: 20, y: 40 } });
    move(150);
    st.run('删除当前页', () => st.removePage(1));
    expect(displayPoint()).toEqual({ k: 'pt', p: { x: 20, y: 40 } });
    move(200);
    st.doUndo();
    expect(displayPoint()).toEqual({ k: 'pt', p: { x: 20, y: 40 } });
  });
});
