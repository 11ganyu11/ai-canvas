/**
 * 把一张卡画出来。
 *
 * 唯一的渲染入口 —— 计划卡和模型画的卡走同一段代码，所以「加一种组件」
 * 只需要改这里和 `catalog.ts`，不会出现两套长得不一样的清单。
 *
 * 三条渲染原则：
 * ①**未知 id 不炸**：指向不存在的组件就当那一格空白，别的照画 ——
 *   一张卡里有一个坏引用，不该让整条消息消失；
 * ②**元素引用不假装还在**：`element-ref` 只负责喊「选中这个 id」，
 *   元素是不是还在由点下去的那一方判断（它手上有 store）；
 * ③**按钮必须有活干**：没有 action 的按钮渲染成纯文本，省得用户点了没反应。
 */
import type { ReactNode } from 'react';
import type { Surface, SurfaceAction, SurfaceComponent } from '../agent/surface/catalog';

export interface SurfaceViewProps {
  surface: Surface;
  /** 点按钮 / 点元素引用时回调。不传就是只读展示。 */
  onAction?: (action: SurfaceAction) => void;
  className?: string;
}

export function SurfaceView({ surface, onAction, className }: SurfaceViewProps): ReactNode {
  const byId = new Map<string, SurfaceComponent>();
  for (const node of surface.components) byId.set(node.id, node);

  function render(id: string, seen: ReadonlySet<string>, depth: number): ReactNode {
    // 校验已经挡过环，这里再挡一次：渲染器不该依赖调用方一定校验过。
    if (seen.has(id) || depth > 8) return null;
    const node = byId.get(id);
    if (node === undefined) return null;
    const nextSeen = new Set(seen);
    nextSeen.add(id);
    const kids = (node.children ?? []).map((child) => render(child, nextSeen, depth + 1));

    switch (node.component) {
      case 'card':
        return (
          <div className={`surface-card${node.tone === 'warn' ? ' is-warn' : ''}`} key={node.id}>
            {node.text !== undefined && <div className="surface-title">{node.text}</div>}
            {kids}
          </div>
        );
      case 'row':
        return (
          <div className="surface-row" key={node.id}>
            {kids}
          </div>
        );
      case 'column':
        return (
          <div className="surface-col" key={node.id}>
            {kids}
          </div>
        );
      case 'text':
        return (
          <p className={`surface-text${node.tone === 'warn' ? ' is-warn' : ''}${node.tone === 'ok' ? ' is-ok' : ''}`} key={node.id}>
            {node.text}
            {node.detail !== undefined && <span className="surface-detail">{node.detail}</span>}
          </p>
        );
      case 'divider':
        return <div className="surface-divider" key={node.id} />;
      case 'kv':
        return (
          <dl className="surface-kv" key={node.id}>
            {(node.items ?? []).map((item) => (
              <div className="surface-kv-row" key={`${node.id}-${item.label}`}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        );
      case 'chip': {
        const label = node.label ?? '';
        if (node.action === undefined || onAction === undefined) {
          return (
            <span className="surface-chip" key={node.id}>
              {label}
            </span>
          );
        }
        const action = node.action;
        return (
          <button type="button" className="surface-chip is-action" key={node.id} onClick={() => onAction(action)}>
            {label}
          </button>
        );
      }
      case 'button': {
        const label = node.label ?? '';
        const action = node.action;
        if (action === undefined || onAction === undefined) {
          return (
            <span className="surface-text" key={node.id}>
              {label}
            </span>
          );
        }
        return (
          <button
            type="button"
            className={`surface-button${node.tone === 'ok' ? ' is-primary' : ''}`}
            key={node.id}
            onClick={() => onAction(action)}
          >
            {label}
            {node.detail !== undefined && <span className="surface-detail">{node.detail}</span>}
          </button>
        );
      }
      case 'element-ref': {
        const elementId = node.elementId ?? '';
        const label = node.detail ?? elementId;
        if (onAction === undefined || elementId === '') {
          return (
            <span className="surface-ref" key={node.id}>
              {label}
            </span>
          );
        }
        return (
          <button
            type="button"
            className="surface-ref is-action"
            key={node.id}
            title="在画布上选中它"
            onClick={() => onAction({ kind: 'canvas', command: 'select', ids: [elementId] })}
          >
            {label}
          </button>
        );
      }
      default:
        return null;
    }
  }

  return (
    <div className={`surface${className === undefined ? '' : ` ${className}`}`}>
      {surface.title !== undefined && surface.root !== undefined && byId.get(surface.root)?.component !== 'card' && (
        <div className="surface-title">{surface.title}</div>
      )}
      {render(surface.root, new Set<string>(), 0)}
    </div>
  );
}