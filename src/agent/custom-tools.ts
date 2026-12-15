import type { App } from '../app';
import { applyTool, automaticToolInputs, createToolObjects, toolInputPrompt } from '../core/tooling';
import type { EmbeddedTool, Obj } from '../core/model';
import type { Store } from '../core/store';
import { encodeToolBody } from '../gsp/codec';
import { resolveEmbedded, resolveTool } from '../toolkit';
import { AgentError, invalid, number, string, type Parameters } from './response';
import type { StepResult } from './operations';
import * as s from './tool-schema';

type Resolve = (reference: unknown) => Obj;

export class CustomTools {
  private readonly keys = new WeakMap<EmbeddedTool, string>();

  constructor(private readonly app: App) {}

  *list(store: Store) {
    for (const tool of store.doc.tools ?? []) yield { id: this.key(tool), name: tool.name, source: 'document', tool };
    for (const group of this.app.availableToolGroups) {
      for (const item of group.tools) yield { id: this.key(item.embedded), name: item.name, source: group.file, tool: item.embedded, ref: item };
    }
  }

  private key(tool: EmbeddedTool) {
    let key = this.keys.get(tool);
    if (!key) { key = `custom-${crypto.randomUUID()}`; this.keys.set(tool, key); }
    return key;
  }

  restoreKeys(before: readonly EmbeddedTool[], after: readonly EmbeddedTool[]) {
    after.forEach((tool, index) => {
      const original = before[index], id = original && this.keys.get(original);
      if (id) this.keys.set(tool, id);
    });
  }

  private find(store: Store, id: string) {
    for (const item of this.list(store)) if (item.id === id) return { ...item, tool: item.ref ? resolveTool(item.ref) : resolveEmbedded(item.tool) };
    throw new AgentError('tool_not_found', `没有找到自定义工具 ${id}`);
  }

  describe(store: Store, id: string) {
    const { name, tool, source } = this.find(store, id);
    const inputSchema = s.args({ inputs: { type: 'array', minItems: tool.inputs.length, maxItems: tool.inputs.length,
      items: { type: ['string', 'null'] }, description: '按 inputs 给出的前提顺序传引用，自动匹配用 null' } },
      { seed: { type: 'integer', minimum: 0, maximum: 0xffffffff } });
    return { id, name: name.slice(0, 160), source, comment: tool.comment?.slice(0, 600), blocked: tool.blocked?.slice(0, 600), inputCount: tool.inputs.length, optional: ['seed'],
      ...s.describe(inputSchema, false),
      inputs: tool.inputs.slice(0, 80).map((input, index) => ({ index, kind: input.kind, unit: input.unit, label: input.label?.slice(0, 120), prompt: toolInputPrompt(input) })) };
  }

  run(store: Store, id: string, params: Parameters, resolve: Resolve): StepResult {
    const { tool } = this.find(store, id);
    if (tool.blocked) throw new AgentError('tool_unavailable', tool.blocked);
    if (!Array.isArray(params.inputs) || params.inputs.length !== tool.inputs.length) invalid('inputs', `应按顺序提供 ${tool.inputs.length} 项前提，自动匹配的位置使用 null`);
    const defaults = automaticToolInputs(tool, store.page, store.results);
    const picks = params.inputs.map((value, i) => {
      if (value !== null) return resolve(value).id;
      const automatic = defaults[i];
      if (automatic === undefined) throw new AgentError('missing_input', `无法自动匹配第 ${i + 1} 个前提`);
      return automatic;
    });
    let seed = params.seed === undefined ? undefined : number(params.seed, 'seed', 0, 0xffffffff, true);
    const random = seed === undefined ? undefined : () => ((seed = (Math.imul(seed!, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    return { objects: applyTool(store, tool, picks, () => ({ x: 0, y: 0 }), { random }) };
  }

  create(store: Store, params: Parameters, resolve: Resolve) {
    const name = string(params.name, 'name', 160);
    if (!Array.isArray(params.objects) || !params.objects.length) invalid('objects', '应包含用于创建工具的对象引用');
    if (store.doc.tools?.some(tool => tool.name === name)) throw new AgentError('duplicate_tool', '本课件已有同名工具');
    const comment = params.comment === undefined ? undefined : string(params.comment, 'comment', 2000);
    const body = createToolObjects(store.page, params.objects.map(value => resolve(value).id));
    if ('error' in body) throw new AgentError('invalid_geometry', body.error);
    (store.doc.tools ??= []).push(encodeToolBody(body.objects, name, body.prereq, comment, true));
    return { objects: [], affected: 1 };
  }
}
