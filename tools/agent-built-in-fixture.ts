import { encode } from 'fast-png';

interface Step { tool: string; args?: object; as?: string | string[] }
const use = (tool: string, args?: object, name?: Step['as']): Step => ({ tool, args, as: name });

/** 每个执行组都只通过正式接口建立依赖，覆盖工具箱与主要课件操作。 */
export function builtInFixture() {
  const png = Buffer.from(encode({ width: 2, height: 2, channels: 4, data: new Uint8Array(16).fill(255) })).toString('base64');
  return [
    { label: '绘图工具', steps: [
      use('point', { x: 100, y: 120 }, 'A'), use('point', { x: 250, y: 120 }, 'B'), use('point', { x: 100, y: 270 }, 'C'),
      use('points', { points: [{ x: 255, y: 270 }, { x: 315, y: 220 }] }, ['D', 'E']),
      use('seg', { a: '$A', b: '$B' }, 'AB'), use('ray', { a: '$A', b: '$B' }), use('line', { a: '$A', b: '$C' }, 'AC'),
      use('move_point', { point: '$E', x: 320, y: 230 }),
      use('move_geometry', { mode: 'move', objects: ['$D'], dx: 4, dy: 8 }),
      use('polygon', { points: ['$A', '$B', '$D', '$C'] }, 'quad'), use('polygon', { points: ['$B', '$E', '$D'], mode: 'both' }),
      use('polygon', { points: ['$A', '$B', '$C'], mode: 'edges' }),
      use('circle', { center: '$A', point: '$B' }, 'circle'), use('circle_by_radius', { center: '$C', segment: '$AB' }),
      use('arc_through', { a: '$A', b: '$B', c: '$C' }, 'arc'), use('arc_on_circle', { circle: '$circle', a: '$B', b: '$C' }),
    ] },
    { label: '作图及变换', steps: [
      use('midpoint', { segment: '$AB' }, 'mid'), use('intersection', { a: '$AB', b: '$AC' }),
      use('parallel', { point: '$E', line: '$AB' }), use('perp', { point: '$mid', line: '$AB' }),
      use('bisect', { a: '$B', vertex: '$A', b: '$C' }),
      use('interior', { objects: ['$arc'], mode: 'sector' }), use('interior', { objects: ['$circle'] }),
      use('point_on_path', { path: '$AB', x: 180, y: 110 }, 'driver'),
      use('rotate', { objects: ['$driver'], center: '$A', degrees: 30 }, 'rotated'),
      use('locus', { driver: '$driver', output: '$rotated' }),
      use('angle_marker', { a: '$B', vertex: '$A', b: '$C' }, 'angle'), use('segment_marker', { segment: '$AB' }),
      use('rotate', { objects: ['$B'], center: '$A', angle: '$angle' }),
      use('translate', { objects: ['$B'], dx: 30, dy: 10 }), use('reflect', { objects: ['$B'], mirror: '$AC' }),
      use('dilate', { objects: ['$B'], center: '$A', factor: 2 }),
      use('define_transform', { mode: 'create', name: '参照转换', preimage: '$driver', image: '$rotated' }),
      use('custom_transform', { name: '参照转换', objects: ['$C'] }),
      use('define_transform', { mode: 'rename', name: '参照转换', newName: '旋转自定义' }),
      use('define_transform', { mode: 'remove', name: '旋转自定义' }),
    ] },
    { label: '数据和坐标', steps: [
      use('measure', { kind: 'distance', objects: ['$A', '$B'] }, 'distance'),
      use('parameter', { name: '数值', value: 2 }, 'parameter'), use('set_parameter', { parameter: '$parameter', value: 3 }),
      use('calculate', { expression: 'a+1', bindings: { a: '$parameter' } }, 'computed'),
      use('function', { name: 'f', variable: 'x', expression: 'x^2' }, 'f'), use('derivative', { function: '$f' }, 'fprime'),
      use('coordinate_system', { origin: '$A' }, 'system'), use('grid', { system: '$system', kind: 'square', show: true }),
      use('plot_point', { x: 1, y: 2, system: '$system' }), use('point_by_value', { value: 0.5, path: '$AB' }),
      use('plot', { function: '$f', system: '$system', lo: -1, hi: 1, samples: 40 }),
      use('parametric_curve', { xFunction: '$f', yFunction: '$fprime', system: '$system', lo: -1, hi: 1, samples: 40 }),
      use('table', { columns: ['$parameter', '$computed'] }, 'table'), use('table_rows', { table: '$table', append: 2 }),
      use('plot_table', { table: '$table', xColumn: 0, yColumn: 1, system: '$system' }),
    ] },
    { label: '对象编辑及媒体', steps: [
      use('text', { text: '示例', x: 26, y: 36 }, 'caption'), use('edit_definition', { object: '$caption', text: '例题正文' }),
      use('label', { object: '$E', label: '工具验证' }), use('style', { objects: ['$E'], style: { color: '#ff0000', pointSize: 3 } }),
      use('attributes', { objects: ['$caption'], font: { bold: true } }),
      use('color_by_parameter', { objects: ['$E'], parameter: '$parameter', from: 0, to: 10 }),
      use('stroke', { points: [{ x: 12, y: 24 }, { x: 50, y: 45 }], thick: true }),
      use('image', { data: png, x: 70, y: 60, width: 240, height: 240 }, 'image'), use('clip_image', { image: '$image', polygon: '$quad' }),
      use('button', { action: { type: 'hideshow', targets: ['$E'], mode: 'hide' }, text: '隐藏端点' }, 'button'),
      use('hide', { objects: ['$E'], hidden: false }), use('point', { x: 15, y: 25 }, 'discarded'), use('remove', { objects: ['$discarded'] }),
      use('split_merge', { objects: ['$driver'] }),
    ] },
    { label: '执行按钮', steps: [use('press_button', { button: '$button' })] },
    { label: '选择及标记', steps: [use('select', { objects: ['$A', '$B'] })] },
    { steps: [use('mark', { kind: 'center', objects: ['$A'] })] },
    { steps: [use('mark', { kind: 'system', objects: ['$system'] })] },
    { label: '自定义工具', steps: [use('create_tool', { name: '两点连线', objects: ['$A', '$B', '$AB'] })] },
    { label: '控制动画', steps: [use('animation', { mode: 'toggle', objects: ['$parameter'] })] },
    { steps: [use('animation', { mode: 'reverse' })] },
    { steps: [use('animation', { mode: 'stop' })] },
    { steps: [use('erase_traces')] },
    { label: '视口', steps: [use('view_scroll', { x: 0, y: 0 })] },
    { label: '文档设置', steps: [use('document_options', { showPageTabs: true, angleUnit: 'deg' })] },
    { label: '新增页面', steps: [use('page_create', { name: '迭代' })] },
    { label: '迭代', steps: [
      use('point', { x: 100, y: 100 }, 'origin'), use('point', { x: 200, y: 100 }, 'pre'),
      use('dilate', { center: '$origin', objects: ['$pre'], factor: 0.5 }, 'imagePoint'),
      use('iterate', { pre: ['$pre'], maps: [['$imagePoint']], depth: 6 }, ['iter', 'iterImage']),
      use('last_iteration_point', { image: '$iterImage' }, 'last'),
      use('set_iteration_depth', { iteration: '$iter', depth: 8 }),
    ] },
  ];
}
