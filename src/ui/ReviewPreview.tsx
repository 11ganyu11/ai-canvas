import { useLayoutEffect, useRef, useState } from 'react';
import type { PendingAction } from '../agent/protocol';
import { createCanvasStore } from '../canvas/store';
import { fitBounds, zoomAt } from '../canvas/viewport';
import { unionBounds, type CanvasElement, type PatchOp } from '../types/canvas';
import { CanvasView } from './CanvasView';
import type { CanvasBackground } from './canvas-prefs';
import './review.css';

function label(el: CanvasElement) {
  if (el.type !== 'connector') return el.text || el.id;
  return el.label || [el.from, el.to].map(p => p.kind === 'element' ? p.elementId : '自由端点').join(' → ');
}

function Change({ op }: { op: PatchOp }) {
  const el = op.kind === 'update' ? op.after : op.element;
  const type = { note: '便签', shape: '图形', connector: '连线', text: '文本' }[el.type];
  const verb = { add: '新增', remove: '删除', update: '修改' }[op.kind];
  return <li>
    <strong>{verb}{type}</strong>
    {op.kind === 'update' && label(op.before) !== label(el) && <del>{label(op.before)}</del>}
    <span>{label(el)}</span>
    <details>
      <summary>查看属性</summary>
      <pre>{JSON.stringify(op.kind === 'update' ? { 修改前: op.before, 修改后: op.after } : el, null, 2)}</pre>
    </details>
  </li>;
}

export function ChangeList({ ops }: { ops: PatchOp[] }) {
  return <ol className="review-changes">{ops.map((op, i) => <Change key={i} op={op} />)}</ol>;
}

export function ReviewPreview({ action, background, onApprove }: {
  action: PendingAction; background?: CanvasBackground; onApprove: () => void;
}) {
  const review = action.review!;
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [store] = useState(() => createCanvasStore({ doc: review.doc }));
  const container = useRef<HTMLDivElement>(null);
  function fit() {
    const root = container.current;
    const bounds = unionBounds(store.listElements(), id => store.getElement(id));
    if (root && bounds) store.setViewport(fitBounds(bounds, { width: root.clientWidth, height: root.clientHeight }, { padding: 36 }));
  }
  function zoom(factor: number) {
    const root = container.current!;
    const view = store.getDoc().viewport;
    store.setViewport(zoomAt(view, { x: root.clientWidth / 2, y: root.clientHeight / 2 }, view.zoom * factor));
  }
  useLayoutEffect(() => {
    if (!open || !container.current) return;
    const observer = new ResizeObserver(fit);
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [open]);
  const ops = review.patch.ops;
  const first = ops[0]!;
  const example = label(first.kind === 'update' ? first.after : first.element);
  return <>
    <div className="review-count">{action.preview} · 可整轮撤销</div>
    <div className="review-example">{example}</div>
    <button className="review-thumbnail" type="button" onClick={() => {
      setOpen(true);
      dialog.current?.showModal();
    }}>
      <span>展开预览与明细 ↗</span>
    </button>
    {review.warnings.length > 0 && <div>有 {review.warnings.length} 步未成功，请展开查看。</div>}
    <dialog className="review-dialog" ref={dialog} aria-label="整轮方案预览" onClose={() => setOpen(false)}
      onKeyDown={event => event.stopPropagation()}>
      {open && <>
        <header>
          <strong>应用后预览</strong>
          <button type="button" onClick={() => zoom(0.8)} aria-label="缩小预览">−</button>
          <button type="button" onClick={fit}>适应窗口</button>
          <button type="button" onClick={() => zoom(1.25)} aria-label="放大预览">＋</button>
          <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
        </header>
        <div className="review-content">
          <div className="review-image" ref={container}>
            <CanvasView store={store} mode="pan" background={background} />
          </div>
          <section>
            <strong>{action.preview}</strong>
            {review.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
            <ChangeList ops={ops} />
          </section>
        </div>
        <footer>
          <span>可拖动和滚轮缩放。批准后可整轮撤销。</span>
          <button type="button" onClick={() => dialog.current?.close()}>返回对话</button>
          <button type="button" onClick={() => { dialog.current?.close(); onApprove(); }}>批准整轮方案</button>
        </footer>
      </>}
    </dialog>
  </>;
}
