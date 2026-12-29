/** 同时用于建议筛选和执行，避免重复补全已有的分支。 */
export function missingNoBranches(
  diamonds: readonly string[], edges: readonly { from: string; label: string }[],
): string[] {
  const complete = new Set<string>();
  const outgoing = new Set<string>();
  for (const { from, label } of edges) {
    if (outgoing.has(from) || /^(否|不通过|不满足|失败|驳回|no|false)$/iu.test(label.trim())) complete.add(from);
    outgoing.add(from);
  }
  return diamonds.filter(id => !complete.has(id));
}
