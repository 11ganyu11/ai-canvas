/* ============================================================================
 * AI 出布局：把「怎么摆」交给模型，脚本只负责校验和应用
 * ============================================================================
 * 规则式排版追不上真实图形：并查集分组 → 分层 → 虚拟节点 → 重心法 → 回边绕左，
 * 每加一条都在补上一个特例的漏洞。模型在图结构理解上更强（它知道「否」该往
 * 左下拉、同层的两个分支该并排），只是不擅长自己一个个挪 —— 所以让它**一次
 * 给出全部坐标**，我们负责校验。
 *
 * 永远不抛：模型不给、给坏、给不全 → 返回 null，调用方退回脚本排版。
 * ========================================================================== */
import type { CanvasElement, ElementId } from '../types/canvas';
import { isConnector, isGeometric } from '../types/canvas';
import type { TidyMove } from '../canvas/tidy';
import type { ModelConfig } from './model-config';

export const LAYOUT_MAX_MOVE = 40000;

export interface LayoutRequest {
  config: ModelConfig;
  elements: readonly CanvasElement[];
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/** 给模型看的画布摘要：每个元素一行，连线一行。 */
export function describeCanvas(elements: readonly CanvasElement[]): string {
  const lines: string[] = [];
  for (const el of elements) {
    if (!isGeometric(el)) continue;
    const text = el.text;
    lines.push(
      `${el.id} | ${el.type}${el.type === 'shape' ? `:${el.shape}` : ''} | ${Math.round(el.x)},${Math.round(el.y)} | ${Math.round(el.width)}x${Math.round(el.height)} | ${text.slice(0, 30)}`,
    );
  }
  for (const el of elements) {
    if (!isConnector(el)) continue;
    const from = el.from.kind === 'element' ? el.from.elementId : '点';
    const to = el.to.kind === 'element' ? el.to.elementId : '点';
    lines.push(`EDGE ${from} -> ${to}`);
  }
  return lines.join('\n');
}

export const LAYOUT_SYSTEM_PROMPT = [
  '你是流程图排版器。给你一张画布上所有元素（id | 类型 | 左上角坐标 | 宽x高 | 文字）和连线，',
  '请重新给出**每个几何元素**的左上角坐标，让这张图看起来像一张专业流程图。',
  '',
  '规则：',
  '- 有流向关系的图：主干竖直往下排，同一层（同一深度）的元素横向并排、垂直居中对齐；',
  '- 判断节点的两个分支：一个是/否 各占左右一侧，不要叠在一起；',
  '- 往回指的边（重试、循环）走的路径留在整列外侧，不要穿过别的元素；',
  '- 元素之间留 40 以上的空隙，不要重叠；标题类的大字放在它所属那张图的上方；',
  '- 坐标从 0 开始就行，不要用负数。',
  '',
  '只输出 JSON，不要解释，不要 Markdown 代码块：',
  '{"moves":[{"id":"s1","x":100,"y":40}]}',
].join('\n');

/** 把模型输出读成 moves。宽容一点：允许代码块、允许只给数组。 */
export function parseLayout(raw: string, elements: readonly CanvasElement[]): TidyMove[] | null {
  const known = new Set(elements.filter(isGeometric).map((el) => el.id as string));
  const body = raw.replace(/```(?:json)?/giu, '').trim();
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    const start = body.indexOf('[');
    const end = body.lastIndexOf(']');
    if (start < 0 || end <= start) return null;
    try {
      data = JSON.parse(body.slice(start, end + 1));
    } catch {
      return null;
    }
  }

  const list = Array.isArray(data)
    ? data
    : typeof data === 'object' && data !== null && Array.isArray((data as { moves?: unknown }).moves)
      ? (data as { moves: unknown[] }).moves
      : null;
  if (list === null) return null;

  const moves: TidyMove[] = [];
  const seen = new Set<ElementId>();
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as { id?: unknown; x?: unknown; y?: unknown };
    if (typeof record.id !== 'string' || !known.has(record.id) || seen.has(record.id)) continue;
    const x = Number(record.x);
    const y = Number(record.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (Math.abs(x) > LAYOUT_MAX_MOVE || Math.abs(y) > LAYOUT_MAX_MOVE) continue;
    seen.add(record.id);
    moves.push({ id: record.id, x: Math.round(x), y: Math.round(y) });
  }
  // 少于一半元素给了坐标就别用：剩下那些会留在原地，反而更乱
  if (moves.length === 0 || moves.length * 2 < known.size) return null;
  return moves;
}

/** 让模型排一次版。永久不抛；拿不到可用结果就返回 null。 */
export async function requestLayout(request: LayoutRequest): Promise<TidyMove[] | null> {
  const { config, elements } = request;
  if (config.useMock || config.apiKey.trim() === '') return null;
  if (!elements.some(isGeometric)) return null;

  const fetchImpl = request.fetchImpl ?? fetch;
  try {
    const endpoint = `${config.baseUrl.replace(/\/+$/u, '')}/chat/completions`;
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 3000,
        stream: false,
        messages: [
          { role: 'system', content: LAYOUT_SYSTEM_PROMPT },
          { role: 'user', content: describeCanvas(elements) },
        ],
      }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
    };
    const message = payload.choices?.[0]?.message;
    const content = typeof message?.content === 'string' ? message.content.trim() : '';
    if (content !== '') {
      const parsed = parseLayout(content, elements);
      if (parsed !== null) return parsed;
    }
    // 推理型模型会把话都写在 reasoning_content 里，content 是空的
    // （max_tokens 被思考吃掉时会这样，finish_reason = 'length'）。
    // 坐标就在那段思考里，捞一次也比整批退回规则排版强。
    const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content : '';
    return reasoning === '' ? null : parseLayout(reasoning, elements);
  } catch {
    return null;
  }
}
