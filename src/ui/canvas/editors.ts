/** 画布中的文本、富文本选区和参数输入。编辑器随窗口创建，提交时写入文档事务。 */
import { CM, formatQ, type Unit } from '../../core/expr';
import type { Rect } from '../../core/hit';
import { pageDisplay, type DisplayPrefs, type FontSpec, type Id, type Obj, type TextRun } from '../../core/model';
import { fontAt, replaceText, styleRange } from '../../core/text-runs';
import { parameterEditors, parameterValueParts, wrap, type ParameterEditor } from '../render';
import type { DocView } from '../docview';
import { stepDirection } from './interaction';

export class CanvasEditors {
  constructor(private readonly view: DocView) {}

  textEdit?: { id: Id; ta: HTMLTextAreaElement; preview: HTMLDivElement; runs: TextRun[]; originalRuns?: TextRun[]; composing: boolean; creating: boolean };
  parameterEdit?: { id: Id; input: HTMLInputElement; original: string; unitScale: number };

  // ---- 文本 ----
  createText(r: Rect) {
    const st = this.view.store;
    this.commitText();
    st.begin('构造说明');
    const o = st.add({ k: 'text', text: '', at: { x: r.x0, y: r.y0 }, w: Math.max(40, r.x1 - r.x0), h: Math.max(24, r.y1 - r.y0), font: { ...this.view.app.settings.font } }, { style: { color: '#000000', pointSize: 2, width: 2, dash: 'solid' } });
    this.view.setSel([o.id]);
    this.beginTextEdit(o.id, true);
  }
  beginTextEdit(id: Id, creating = false) {
    this.commitText();
    const o = this.view.store.get(id); if (!o || o.def.k !== 'text') return;
    const ta = document.createElement('textarea');
    ta.className = 'textedit';
    const preview = document.createElement('div');
    preview.className = 'textedit-preview';
    preview.setAttribute('aria-hidden', 'true');
    const f = o.def.font;
    ta.value = o.def.text;
    const shape = this.view.store.results.get(id)?.shape;
    const at = shape?.k === 'box' ? shape.at : o.def.at;
    const bounds = { left: `${at.x - this.view.scroll.x}px`, top: `${at.y - this.view.scroll.y}px`, width: `${Math.max(o.def.w, 60)}px`, height: `${Math.max(o.def.h, 28)}px` };
    Object.assign(ta.style, bounds);
    Object.assign(preview.style, bounds);
    this.view.box.append(preview, ta);
    this.textEdit = { id, ta, preview, runs: structuredClone(o.def.runs ?? [{ text: o.def.text, font: f }]), originalRuns: o.def.runs && structuredClone(o.def.runs), composing: false, creating };
    this.paintTextEditor(f);
    ta.addEventListener('compositionstart', () => {
      if (this.textEdit?.ta !== ta) return;
      this.textEdit.composing = true;
      this.paintTextEditor(f);
    });
    ta.addEventListener('compositionend', () => {
      if (this.textEdit?.ta !== ta) return;
      this.textEdit.composing = false;
      this.paintTextEditor(f);
    });
    ta.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !ev.isComposing && !this.textEdit?.composing) { ev.preventDefault(); this.commitText(); } ev.stopPropagation(); });
    ta.addEventListener('blur', ev => { if (this.textEdit?.ta === ta && !this.view.app.textbar.contains(ev.relatedTarget as Node | null)) this.commitText(); });
    ta.addEventListener('input', () => {
      const te = this.textEdit;
      if (te?.ta === ta) {
        te.runs = replaceText(te.runs, ta.value, f);
        this.paintTextEditor(f);
      }
      this.view.app.refreshTextbar();
    });
    ta.addEventListener('scroll', () => { preview.scrollTop = ta.scrollTop; preview.scrollLeft = ta.scrollLeft; });
    ta.addEventListener('select', () => this.view.app.refreshTextbar());
    ta.focus();
    this.view.app.refreshTextbar(true);
    this.view.invalidate();
  }
  private paintTextEditor(base: FontSpec) {
    const te = this.textEdit;
    if (!te) return;
    const { ta, preview, runs } = te;
    const useRuns = runs.length > 1 && !te.composing;
    const style = (el: HTMLElement, font: FontSpec) => Object.assign(el.style, {
      fontFamily: `${font.name}, 'Microsoft YaHei'`, fontSize: `${font.size}px`,
      fontWeight: font.bold ? 'bold' : 'normal', fontStyle: font.italic ? 'italic' : 'normal',
      color: font.color, textDecoration: font.underline ? 'underline' : 'none',
    });
    const font = runs[0]?.font ?? base;
    style(ta, font);
    ta.style.caretColor = font.color;
    if (useRuns) {
      ta.style.color = 'transparent';
      ta.style.textDecoration = 'none';
    }
    ta.classList.toggle('textedit-mixed', useRuns);
    preview.hidden = !useRuns;
    if (!useRuns) return;
    style(preview, font);
    preview.style.textDecoration = 'none';
    preview.replaceChildren(...runs.map(run => {
      const span = document.createElement('span');
      style(span, run.font);
      span.textContent = run.text;
      return span;
    }));
    preview.scrollTop = ta.scrollTop;
    preview.scrollLeft = ta.scrollLeft;
  }
  textEditFont(): FontSpec | undefined {
    const te = this.textEdit, o = te && this.view.store.get(te.id);
    return te && o?.def.k === 'text' ? fontAt(te.runs, te.ta.selectionStart, o.def.font) : undefined;
  }
  styleTextSelection(apply: (f: FontSpec) => FontSpec) {
    const te = this.textEdit, o = te && this.view.store.get(te.id);
    if (!te || o?.def.k !== 'text') return;
    let start = te.ta.selectionStart, end = te.ta.selectionEnd;
    // 没有选区时沿用文本框整体格式操作；有选区时只改所选文字。
    if (start === end) { start = 0; end = te.ta.value.length; }
    te.runs = styleRange(te.runs, start, end, apply);
    this.paintTextEditor(o.def.font);
    this.view.app.refreshTextbar();
  }
  commitText() {
    const te = this.textEdit; if (!te) return;
    this.textEdit = undefined;
    const text = te.ta.value;
    te.ta.remove();
    te.preview.remove();
    const st = this.view.store, o = st.get(te.id);
    if (o?.def.k === 'text') {
      if (!text.trim()) {
        if (te.creating) st.cancel();
        else st.run('清除说明', () => st.remove([te.id]));
        this.view.sel = this.view.sel.filter(i => i !== te.id);
      } else if (text !== o.def.text || JSON.stringify(te.runs) !== JSON.stringify(te.originalRuns ?? [{ text: o.def.text, font: o.def.font }])) {
        const def = o.def, ctx = this.view.canvas.getContext('2d')!;
        const f = te.runs.length === 1 ? te.runs[0].font : def.font;
        ctx.font = `${f.italic ? 'italic ' : ''}${f.bold ? 'bold ' : ''}${f.size}px ${f.name}`;
        const lines = wrap(ctx, text, o.def.w - 6), h = Math.round(Math.max(24, lines.length * f.size * 1.3 + 8));
        const w = Math.round(Math.min(o.def.w, Math.max(...lines.map(l => ctx.measureText(l).width)) + 10));
        const runs = te.runs.length === 1 ? undefined : te.runs;
        st.run('编辑说明', () => st.update(te.id, { ...def, text, font: f, runs, h, w: Math.max(30, w) }));
        if (te.creating) st.commit();
      }
    }
    this.view.app.refreshTextbar();
    this.view.app.refresh();
    this.view.invalidate();
  }

  private parameterUnitScale(unit: Unit, prefs: DisplayPrefs): number {
    if (unit === 'angle' && prefs.angleUnit === 'rad') return Math.PI / 180;
    if (unit === 'distance' && prefs.distUnit === 'in') return 1 / 2.54;
    if (unit === 'distance' && prefs.distUnit === 'px') return CM;
    return 1;
  }

  beginParameterEdit(o: Obj, layout: ParameterEditor, clickX: number) {
    if (o.def.k !== 'param') return;
    const input = document.createElement('input');
    input.className = 'parameter-edit';
    input.type = 'text';
    input.inputMode = 'decimal';
    input.setAttribute('aria-label', `${o.def.name} 的数值`);
    input.value = layout.text;
    const prefs = pageDisplay(this.view.store.doc, this.view.store.page, this.view.fallbackDisplay);
    const edit = this.parameterEdit = { id: o.id, input, original: layout.text, unitScale: this.parameterUnitScale(o.def.unit, prefs) };
    this.view.setSel([o.id]);
    this.view.box.append(input);
    this.positionParameterEditor();
    input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); this.view.invalidate(); });
    input.addEventListener('blur', () => this.finishParameterEdit());
    input.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        this.finishParameterEdit(e.key === 'Enter', e.key === 'Enter');
        return;
      }
      const direction = stepDirection(e);
      // 选中文字或已经开始输入时，让正负号按普通字符处理。
      if (!direction || input.value !== edit.original || input.selectionStart !== input.selectionEnd) return;
      e.preventDefault();
      const caret = input.selectionStart ?? input.value.length;
      if (this.stepParameters([o.id], direction)) {
        const shape = this.view.store.results.get(o.id)?.shape;
        const text = shape?.k === 'num' && parameterValueParts(formatQ(shape.q, o.decimals, prefs))?.[1];
        if (!text) return;
        input.value = edit.original = text;
        input.setSelectionRange(caret, caret);
        this.view.invalidate();
      }
    });
    input.focus({ preventScroll: true });
    const ctx = this.view.canvas.getContext('2d')!;
    ctx.save();
    ctx.font = layout.font;
    let caret = 0, right = 0;
    while (caret < input.value.length) {
      const next = ctx.measureText(input.value.slice(0, caret + 1)).width;
      if (clickX - layout.x < (right + next) / 2) break;
      caret++;
      right = next;
    }
    ctx.restore();
    input.setSelectionRange(caret, caret);
  }

  positionParameterEditor() {
    const edit = this.parameterEdit;
    if (!edit) return;
    const o = this.view.store.get(edit.id);
    const layout = o && !o.hidden && parameterEditors.get(o);
    if (!layout) { this.finishParameterEdit(false); return; }
    const { bounds, x, width, font, color, paddingY } = layout;
    Object.assign(edit.input.style, { left: `${x - this.view.scroll.x}px`, top: `${bounds.y0 + 1 - this.view.scroll.y}px`,
      width: `${width}px`, height: `${bounds.y1 - bounds.y0 - 2}px`, font, color,
      paddingTop: `${Math.max(0, paddingY)}px`, paddingBottom: `${Math.max(0, -paddingY)}px` });
  }

  finishParameterEdit(commit = true, keepInvalid = false) {
    const edit = this.parameterEdit;
    if (!edit) return;
    const { id, input, original, unitScale } = edit;
    const text = input.value.trim().replace(/[，,]/g, '.').replace(/^[–−]/, '-');
    const value = text ? Number(text) / unitScale : NaN;
    if (keepInvalid && !Number.isFinite(value)) { input.setAttribute('aria-invalid', 'true'); return; }
    this.parameterEdit = undefined;
    input.remove();
    const st = this.view.store, o = st.get(id);
    if (commit && input.value !== original && o?.def.k === 'param' && Number.isFinite(value) && value !== o.def.value) {
      const def = o.def;
      if (this.view.app.anim.involves(this.view, [o])) this.view.app.anim.stopFor(this.view, [o]);
      st.run('更改参数数值', () => st.update(id, { ...def, value }));
    }
    this.view.invalidate();
  }

  stepParameters(ids: Id[], direction: number): boolean {
    const st = this.view.store;
    if (st.inTransaction || st.protectedReason) return false;
    const prefs = pageDisplay(st.doc, st.page, this.view.fallbackDisplay);
    const targets = ids.flatMap(id => {
      const o = st.get(id);
      if (!o || o.hidden || o.def.k !== 'param') return [];
      const { unit, value } = o.def;
      const digits = o.decimals ?? (unit === 'angle' ? prefs.anglePrec : unit === 'distance' ? prefs.distPrec : prefs.otherPrec);
      const scale = this.parameterUnitScale(unit, prefs), factor = 10 ** digits;
      const ticks = (st.ctx.valOverride?.get(id) ?? value) * scale * factor;
      const nearest = Math.round(ticks);
      // 在精度格点上按整数累加，避免长按时逐步累积浮点误差。
      const aligned = Number.isSafeInteger(nearest) && Math.abs(ticks - nearest) <= Math.min(1e-7, Math.abs(ticks) * Number.EPSILON * 2);
      const next = ((aligned ? nearest : ticks) + direction) / factor / scale;
      return Number.isFinite(next) && next !== value ? [{ o, def: { ...o.def, value: next } }] : [];
    });
    if (!targets.length) return false;
    const objects = targets.map(({ o }) => o);
    if (this.view.app.anim.involves(this.view, objects)) this.view.app.anim.stopFor(this.view, objects);
    st.run(direction > 0 ? '增加数值' : '减少数值', () => {
      for (const { o, def } of targets) st.update(o.id, def, false);
      st.recompute(objects.map(o => o.id));
    });
    return true;
  }
}
