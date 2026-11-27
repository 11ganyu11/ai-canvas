import { isConnector, isGeometric, type CanvasElement, type ElementId } from '../types/canvas';
import type { Point, Size } from '../canvas/viewport';

/**
 * 右键菜单「该显示什么」。纯函数 —— 不碰 DOM、不碰 store，输入状态、输出一张表。
 *
 * 拆出来的理由和 `log-groups.ts` 一样：判断逻辑（哪些项该灰、灰的时候说什么）
 * 是最容易写错也最值得测的部分，而它和「怎么把这张表画出来」没有关系。
 */

export type MenuActionId =
  | 'edit-text'
  | 'connect'
  | 'duplicate'
  | 'bring-front'
  | 'send-back'
  | 'delete'
  | 'center-line'
  | 'select-all'
  | 'undo';

export interface MenuItem {
  id: MenuActionId;
  label: string;
  /** 危险动作（会丢东西的），界面上标红 */
  danger?: boolean;
  disabled: boolean;
  /** 变灰的原因。**必须写人话** —— 灰着不说话的菜单，用户只会以为它坏了 */
  hint?: string;
}

export interface MenuContext {
  /** 这次要操作的元素。调用方先过一遍 selectionAfterContextMenu */
  targets: readonly CanvasElement[];
  /** 画布上一共几个元素 */
  elementCount: number;
  /** 撤销栈里有没有东西 */
  canUndo: boolean;
}

/**
 * 右键点下去之后，这次操作的是哪几个。
 *
 * 三条规矩，第一条和第三条都是防事故的：
 * 1. **点在已经选中的元素上 → 整批留着。** 选了五个想一起删，右键点其中一个，
 *    要删的是五个。
 * 2. 点在空白处 → 保持不动（用户只是随手在空白处按了右键，想对已选的那批操作）。
 * 3. **点在没选中的元素上 → 只选它。** 用户指的是它；要是留着原来那批，
 *    接下来点「删除」删掉的是别的东西 —— 这是这个菜单里最危险的一种错。
 */
export function selectionAfterContextMenu(
  current: readonly ElementId[],
  clickedId: ElementId | null,
): ElementId[] {
  if (clickedId === null) return [...current];
  if (current.includes(clickedId)) return [...current];
  return [clickedId];
}

/**
 * 把菜单摆到不越界的位置。
 *
 * 鼠标贴在右下角时，菜单的右半边和下边的项用户根本点不到 —— 而且他不会意识到
 * 那里还有东西，只会觉得「这个菜单少了几项」。
 */
export function clampMenuPosition(point: Point, menu: Size, viewport: Size): Point {
  // 菜单比视口还大时 max 是 0：贴左上角，绝不返回负数。
  const maxX = Math.max(0, viewport.width - menu.width);
  const maxY = Math.max(0, viewport.height - menu.height);
  return {
    x: Math.round(Math.min(Math.max(0, point.x), maxX)),
    y: Math.round(Math.min(Math.max(0, point.y), maxY)),
  };
}

function textHint(context: MenuContext, single: boolean): string | undefined {
  if (single) return undefined;
  if (context.targets.length === 0) return '先选中一个元素';
  if (context.targets.length > 1) return '一次只能改一个元素的文字';
  return '连线上的文字请直接双击改';
}

function connectHint(context: MenuContext, single: boolean): string | undefined {
  if (single) return undefined;
  if (context.targets.length === 0) return '先选中一个元素';
  if (context.targets.length > 1) return '一次只能从一个元素开始';
  return '连线不能再连出一条线';
}

function selectAllHint(context: MenuContext): string | undefined {
  if (context.elementCount === 0) return '画布上还没有元素';
  if (context.elementCount <= context.targets.length) return '已经全选了';
  return undefined;
}

/**
 * 按当前状态生成菜单。
 *
 * **顺序恒定，变灰的项也留着。** 菜单项跟着状态跳来跳去比灰着难用得多 ——
 * 用户第二次右键时闭着眼睛点「删除」的位置，跳走的可能是「撤销」。
 */
export function buildMenu(context: MenuContext): MenuItem[] {
  const only = context.targets.length === 1 ? context.targets[0] : undefined;
  const single = only !== undefined && isGeometric(only);
  const has = context.targets.length > 0;
  const hasLine = context.targets.some((el) => isConnector(el));
  const emptyHint = has ? undefined : '先选中元素';

  return [
    {
      id: 'edit-text',
      label: '编辑文字',
      disabled: !single,
      hint: textHint(context, single),
    },
    {
      id: 'connect',
      label: '从这里连线',
      disabled: !single,
      hint: connectHint(context, single),
    },
    {
      id: 'duplicate',
      label: '复制一份',
      disabled: !has,
      hint: emptyHint,
    },
    {
      id: 'bring-front',
      label: '移到最上层',
      disabled: !has,
      hint: emptyHint,
    },
    {
      id: 'send-back',
      label: '移到最下层',
      disabled: !has,
      hint: emptyHint,
    },
    {
      id: 'delete',
      label: '删除',
      danger: true,
      disabled: !has,
      hint: emptyHint,
    },
    {
      id: 'center-line',
      label: '线段置中',
      disabled: !hasLine,
      ...(hasLine ? {} : { hint: '先选中一条连线' }),
    },
    {
      id: 'select-all',
      label: '全选',
      disabled: selectAllHint(context) !== undefined,
      hint: selectAllHint(context),
    },
    {
      id: 'undo',
      label: '撤销',
      disabled: !context.canUndo,
      hint: context.canUndo ? undefined : '没有可撤销的改动',
    },
  ];
}
