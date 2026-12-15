import { b64ToBytes } from './gsp/codec/images';
import { loadToolFile, type ToolGroup } from './toolkit';

// 只打包新版自制的工具文件。内联后启动不需要工具目录、网络或额外的文件访问权限。
const files = import.meta.glob<string>('./builtin-tools/*.gsp', {
  eager: true, import: 'default', query: '?url&inline',
});

export const builtinGroups = Object.keys(files).sort().map(path => {
  const file = path.split('/').at(-1)!;
  const group = loadToolFile(file, b64ToBytes(files[path].split(',')[1]));
  if (!group || group.original) throw new Error(`内置工具文件无效：${file}`);
  // 先放坐标系，再放早期单独提供的空间点。保留原工具记录，便于识别已安装的副本。
  const space = group.tools.findIndex(r => r.name.startsWith('空间点（'));
  if (space >= 0) group.tools.splice(1, 0, ...group.tools.splice(space, 1));
  for (const ref of group.tools) {
    const labels = ref.name.startsWith('空间点（')
      ? ['原点 O', '红轴尖 X', '绿轴尖 Y', '蓝轴尖 Z', '滑轨左端']
      : ref.embedded.comment?.split('。')[0].split(' → ');
    if (labels?.length === ref.prereqCount) ref.inputLabels = labels;
  }
  return group;
});

const bundled = new Set(builtinGroups.flatMap(g => g.tools.map(t => t.embedded.data)));

/** 仅略过内容完全相同的副本。用户修改过的同名工具和原版分组均保留。 */
export function availableGroups(folder: ToolGroup[]): ToolGroup[] {
  const groups = [...builtinGroups];
  for (const group of folder) {
    if (group.original) continue;
    const tools = group.tools.filter(t => !bundled.has(t.embedded.data));
    if (group.tools.length && !tools.length) continue;
    const name = builtinGroups.some(g => g.name === group.name) ? `${group.name}（文件夹）` : group.name;
    groups.push({ ...group, name, tools: name === group.name ? tools : tools.map(t => ({ ...t, group: name })) });
  }
  return groups.concat(folder.filter(g => g.original));
}
