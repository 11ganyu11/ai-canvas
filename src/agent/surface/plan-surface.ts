/**
 * 计划 → 一张卡。
 *
 * `set_plan` 原本被画成侧栏里一串 `<li>`：模型说「我打算走三步」，界面画三行，
 * 走完再一起变灰。可它其实和卡片是同一件事 —— 一棵由状态驱动的树。
 * 换成 surface 之后，**每一步的执行状态只改一个节点的 tone**（A2UI 的
 * `updateComponents` 思路），界面不用为它单写一套渲染。
 *
 * 不引 A2UI 的 `updateDataModel`：我们的计划最多 8 步，整棵树重画一次
 * 比维护「增量补丁 + 路径绑定」便宜得多，也少一类错位 bug。
 */
import type { PlanStep } from '../protocol';
import type { Surface, SurfaceComponent } from './catalog';

const STATUS_MARK: Record<PlanStep['status'], { mark: string; tone: 'normal' | 'ok' | 'warn' }> = {
  pending: { mark: '·', tone: 'normal' },
  in_progress: { mark: '▸', tone: 'normal' },
  done: { mark: '✓', tone: 'ok' },
  skipped: { mark: '—', tone: 'normal' },
  failed: { mark: '✕', tone: 'warn' },
};

/** 计划最多 8 步（`MAX_PLAN_STEPS`），所以 id 直接用序号，不会有歧义。 */
export function planSurface(steps: readonly PlanStep[]): Surface {
  const components: SurfaceComponent[] = [];
  const rows: string[] = [];

  steps.forEach((step, index) => {
    const rowId = `plan-row-${index + 1}`;
    const markId = `plan-mark-${index + 1}`;
    const textId = `plan-text-${index + 1}`;
    const status = STATUS_MARK[step.status];
    rows.push(rowId);
    components.push({
      id: rowId,
      component: 'row',
      children: [markId, textId],
    });
    components.push({ id: markId, component: 'text', text: status.mark, tone: status.tone });
    components.push({ id: textId, component: 'text', text: step.text, detail: statusText(step.status) });
  });

  components.push({ id: 'plan-card', component: 'card', text: '计划', children: rows });

  return { root: 'plan-card', title: '计划', components };
}

function statusText(status: PlanStep['status']): string | undefined {
  switch (status) {
    case 'done':
      return '完成';
    case 'in_progress':
      return '进行中';
    case 'failed':
      return '失败';
    case 'skipped':
      return '跳过';
    default:
      return undefined;
  }
}