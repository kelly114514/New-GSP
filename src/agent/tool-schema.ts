/** tool 查询输出的步骤参数。对象引用也接受当前任务中已提交或同组前序步骤的 $别名。 */
type Schema = Record<string, unknown>;
type Properties = Record<string, Schema>;

export const text = { type: 'string' }, num = { type: 'number' }, integer = { type: 'integer' }, bool = { type: 'boolean' };
export const ref = (kind = '对象') => ({ type: 'string', description: `${kind}引用或 $别名` });
export const refs = (kind = '对象') => array(ref(kind));
export const page = { type: 'integer', minimum: 1, description: 'pages 返回的页标识' };
export const numberOrRef = { oneOf: [num, ref('数值')] };
export const choices = (...options: string[]) => ({ type: 'string', enum: options });
export const array = (items: Schema) => ({ type: 'array', items });

export function args(required: Properties = {}, optional: Properties = {}, constraints: Schema = {}) {
  return { type: 'object', properties: { ...required, ...optional }, required: Object.keys(required), ...constraints };
}

export function alternatives(...groups: string[][]) {
  return { oneOf: groups.map(required => ({ required })) };
}

export function describe(inputSchema: ReturnType<typeof args>, singleStep: boolean) {
  const fields = Object.keys(inputSchema.properties).map(key => inputSchema.required.includes(key) ? key : key + '?');
  return { fields, inputSchema, singleStep };
}

export const xy = { x: num, y: num };
export const coordinates = array(args(xy));
export const bothCoordinates = { dependentRequired: { x: ['y'], y: ['x'] } };
export const bindings = { type: 'object', additionalProperties: ref('数值或函数') };
export const font = args({}, { name: text, size: num, color: text, bold: bool, italic: bool, underline: bool });
export const style = args({}, { color: text, pointSize: integer, width: integer, fillAlpha: num, dash: choices('solid', 'dash', 'dot') }, { minProperties: 1 });
export const selection = { objects: refs(), where: args({}, { kind: text, label: text, all: { const: true } },
  { anyOf: ['kind', 'label', 'all'].map(key => ({ required: [key] })) }) };
export const bySelection = alternatives(['objects'], ['where']);
export const radius = ref('线段或非负有限长度值');
export const buttonAction = {
  oneOf: [
    args({ type: { const: 'hideshow' }, targets: refs() }, { mode: choices('toggle', 'show', 'hide'), select: bool }),
    args({ type: { const: 'animate' }, targets: refs() }, { speed: { oneOf: [num, choices('slow', 'medium', 'fast')] },
      direction: choices('forward', 'backward', 'bounce', 'random'), once: bool }),
    args({ type: { const: 'move' }, from: ref(), to: ref() }, { speed: choices('slow', 'medium', 'fast', 'high'), toInitial: bool }),
    args({ type: { const: 'link' } }, { page, url: text }, alternatives(['page'], ['url'])),
    args({ type: { const: 'scroll' }, point: ref('点') }, { where: choices('center', 'topleft') }),
    args({ type: { const: 'sound' }, functions: refs('函数') }),
    args({ type: { const: 'series' }, buttons: refs('按钮') }, { mode: choices('together', 'seq'),
      after: choices('last', 'first', 'duration'), seconds: num, deselect: bool, stopAnim: bool, clearTraces: bool }),
  ],
};
