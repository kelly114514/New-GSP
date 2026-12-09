import { expect, it } from 'vitest';
import type { FontSpec } from '../src/core/model';
import { layoutRich } from '../src/ui/mathlayout';

it('富文本公式所在的段落沿用文字行距，并绘出填空处的下划线', () => {
  for (const [name, spacing] of [['Times New Roman', 20], ['Arial', 21], ['宋体', 18]] as const) {
    const font: FontSpec = { name, size: 18, bold: false, italic: false, underline: false, color: '#0000ff' };
    const baselines: number[] = [], strokes: number[][] = [];
    const canvas = {
      save() {},
      restore() {},
      measureText: (text: string) => ({ width: 5 * text.length }),
      fillText: (_text: string, _x: number, y: number) => baselines.push(y),
      fillRect: (...bounds: number[]) => strokes.push(bounds),
    } as unknown as CanvasRenderingContext2D;
    const box = layoutRich(canvas, { t: 'col', items: [
      { t: 'run', text: '题目', font },
      { t: 'run', text: '    ', font: { ...font, underline: true } },
    ] }, () => '', font);
    box.draw(canvas, 10, 20);
    expect(baselines[1] - baselines[0]).toBeCloseTo(spacing);
    expect(strokes).toEqual([[10, 24 + spacing, 20, 1]]);
  }
});
