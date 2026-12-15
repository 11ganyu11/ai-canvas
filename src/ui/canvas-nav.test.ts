import { describe, expect, it } from 'vitest';
import {
  MAX_NAV_DEPTH,
  deriveSubCanvasName,
  popNavTo,
  pushNavCrumb,
  pruneNavTrail,
  trailFromParentChain,
  type NavCrumb,
} from './canvas-nav';

describe('canvas-nav · 画布下钻导航栈', () => {
  it('正常逐层下钻并记住来源节点', () => {
    let trail: NavCrumb[] = [];
    trail = pushNavCrumb(trail, 'p-root', 'p-order', 'el-1');
    trail = pushNavCrumb(trail, 'p-order', 'p-pay', 'el-2');
    expect(trail).toEqual([
      { projectId: 'p-root', elementId: 'el-1' },
      { projectId: 'p-order', elementId: 'el-2' },
    ]);
  });

  it('环形链接跳回祖先画布时自动截断，避免无限叠栈', () => {
    const trail: NavCrumb[] = [
      { projectId: 'p-root', elementId: 'el-1' },
      { projectId: 'p-order', elementId: 'el-2' },
    ];
    expect(pushNavCrumb(trail, 'p-pay', 'p-root', 'el-3')).toEqual([]);
    expect(pushNavCrumb(trail, 'p-pay', 'p-order', 'el-3')).toEqual([
      { projectId: 'p-root', elementId: 'el-1' },
    ]);
  });

  it('跳向当前画布自身不会压栈', () => {
    const trail: NavCrumb[] = [{ projectId: 'p-root' }];
    expect(pushNavCrumb(trail, 'p-order', 'p-order')).toEqual(trail);
  });

  it('超出最大深度时只保留最近的 MAX_NAV_DEPTH 层', () => {
    let trail: NavCrumb[] = [];
    for (let i = 0; i < MAX_NAV_DEPTH + 4; i += 1) {
      trail = pushNavCrumb(trail, `p-${i}`, `p-${i + 1}`);
    }
    expect(trail).toHaveLength(MAX_NAV_DEPTH);
    expect(trail[0]?.projectId).toBe('p-4');
  });

  it('点击面包屑某一层可一步回到该层并截断后续', () => {
    const trail: NavCrumb[] = [
      { projectId: 'p-a', elementId: 'n1' },
      { projectId: 'p-b', elementId: 'n2' },
      { projectId: 'p-c', elementId: 'n3' },
    ];
    expect(popNavTo(trail, 0)).toEqual({
      target: { projectId: 'p-a', elementId: 'n1' },
      nextTrail: [],
    });
    expect(popNavTo(trail, 1)).toEqual({
      target: { projectId: 'p-b', elementId: 'n2' },
      nextTrail: [{ projectId: 'p-a', elementId: 'n1' }],
    });
    expect(popNavTo(trail, -1)).toBeNull();
    expect(popNavTo(trail, 3)).toBeNull();
  });

  it('删除项目后自动清理已失效的祖先层', () => {
    const trail: NavCrumb[] = [{ projectId: 'p-a' }, { projectId: 'p-b' }, { projectId: 'p-c' }];
    expect(pruneNavTrail(trail, new Set(['p-a', 'p-c']))).toEqual([
      { projectId: 'p-a' },
      { projectId: 'p-c' },
    ]);
  });

  it('deriveSubCanvasName 从节点文字取首行并自动避重名', () => {
    expect(deriveSubCanvasName('  订单与支付\n  第二行说明 ', [])).toBe('订单与支付');
    expect(deriveSubCanvasName('订单与支付', ['订单与支付'])).toBe('订单与支付 2');
    expect(deriveSubCanvasName('   \n  ', [])).toBe('未命名子画布');
    expect(deriveSubCanvasName('a'.repeat(40), [])).toHaveLength(24);
  });

  it('trailFromParentChain 能从 parentId 链还原根到父级的面包屑', () => {
    const AT = '2026-01-01T00:00:00.000Z';
    const projects = [
      { id: 'p-root', name: '总图', createdAt: AT, updatedAt: AT, elementCount: 3 },
      { id: 'p-sub', name: '模块A', createdAt: AT, updatedAt: AT, elementCount: 2, parentId: 'p-root' },
      { id: 'p-leaf', name: '接口明细', createdAt: AT, updatedAt: AT, elementCount: 1, parentId: 'p-sub' },
    ];
    expect(trailFromParentChain(projects, 'p-root')).toEqual([]);
    expect(trailFromParentChain(projects, 'p-leaf')).toEqual([
      { projectId: 'p-root' },
      { projectId: 'p-sub' },
    ]);
  });
});
