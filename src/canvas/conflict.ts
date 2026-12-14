import type { CanvasElement, PatchOp } from '../types/canvas';

/**
 * 元素级的「最后写入者胜」。
 *
 * 之前的规则是**整条 patch 后到覆盖先到**：两个人同时拖同一个框，谁的网络先到
 * 就算谁的，另一个人的拖动直接被抹掉 —— 屏幕上看到的是一次抖动，用户会以为
 * 「我刚才那下没生效」。而且 A 拖了左边、B 拖了右边，最后只剩一个位置。
 *
 * 现在每个元素自带 `meta.updatedAt`，合并时**逐元素**比：谁的那一版更新时间
 * 更晚就留谁的。两条 patch 里改的是不同元素时互不干扰 —— 这才是「合并」，
 * 不是「覆盖」。
 *
 * 三条边界：
 * - **本地更新更晚 → 丢弃远端这一个 op**（不是整条 patch 都丢，其余 op 照常）。
 * - **远端删了个元素，但我这边刚改过它 → 保留我的**（刚改完就消失，比留下更吓人）。
 * - 时间戳缺失或读不出来 → 当作「最旧」，一律应用。老数据里没有就是没有，
 *   不能因为格式不熟就把别人的改动丢掉。
 */

/** 一个元素这一版是什么时候写的。读不出来返回 `Number.NEGATIVE_INFINITY`。 */
export function elementStamp(element: CanvasElement): number {
  const raw = element.meta?.updatedAt ?? element.meta?.createdAt;
  if (typeof raw !== 'string' || raw === '') return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

export interface ResolveOptions {
  /**
   * true = 不做时间比较，全部照单全收。
   *
   * 快照同步要用它：房间快照代表「房间里的真相」，它的时间戳可能比本机正在
   * 画的东西还旧，但**它就是该覆盖本机** —— 进房间时用户还没画什么。
   */
  force?: boolean;
}

export interface ResolveResult {
  /** 真正该应用的 op（顺序不变）。 */
  ops: PatchOp[];
  /** 因为本地更新而被丢掉的 op 数量。 */
  skipped: number;
}

/** 把远端 patch 的 op 逐条过一遍时间检查。 */
export function resolveRemoteOps(
  local: readonly CanvasElement[],
  ops: readonly PatchOp[],
  options: ResolveOptions = {},
): ResolveResult {
  if (options.force === true) return { ops: [...ops], skipped: 0 };

  const byId = new Map(local.map((element) => [element.id, element]));
  const kept: PatchOp[] = [];
  let skipped = 0;

  for (const op of ops) {
    if (op.kind === 'add') {
      const existing = byId.get(op.element.id);
      if (existing !== undefined) {
        if (elementStamp(existing) > elementStamp(op.element)) {
          skipped += 1;
          continue;
        }
        // 本地已有同 id 元素但远端版本更新：不能直接放行 add（store.applyOps 会报 DUPLICATE_ID），
        // 转为 update 以实现安全覆盖。
        kept.push({ kind: 'update', before: existing, after: op.element });
        byId.set(op.element.id, op.element);
        continue;
      }
      kept.push(op);
      byId.set(op.element.id, op.element);
      continue;
    }

    if (op.kind === 'remove') {
      const existing = byId.get(op.element.id);
      // 本地没有它：删除本身是幂等的，直接放行（让 applyOps 保持原有语义）
      if (existing === undefined) {
        kept.push(op);
        continue;
      }
      // 我这边刚改过、比他那份新的还晚 → 保留我的
      if (elementStamp(existing) > elementStamp(op.element)) {
        skipped += 1;
        continue;
      }
      kept.push(op);
      byId.delete(op.element.id);
      continue;
    }

    const existing = byId.get(op.after.id);
    if (existing === undefined) {
      // 本地没有这个元素：远端更新一条不存在的记录没有意义，跳过而不是报错
      // （报错会让整条 patch 回滚，连带的别的元素也白改了）
      skipped += 1;
      continue;
    }
    if (elementStamp(existing) > elementStamp(op.after)) {
      skipped += 1;
      continue;
    }
    kept.push(op);
    byId.set(op.after.id, op.after);
  }

  return { ops: kept, skipped };
}