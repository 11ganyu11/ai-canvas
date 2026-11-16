import { useEffect, useRef, useState } from 'react';
import { createCanvasStore } from '../canvas/store';
import { screenToWorld, zoomAt } from '../canvas/viewport';
import { findFreeSpot } from '../canvas/placement';
import { attachAutosave, clearDoc, type DocBackend } from '../canvas/persistence';
import {
  ELEMENT_SIZE_DEFAULTS,
  type CanvasDoc,
  type CanvasPatch,
  type CanvasStoreApi,
  type CreateElementSpec,
  type ElementType,
} from '../types/canvas';
import { CanvasView } from './CanvasView';
import {
  DiamondIcon,
  EllipseIcon,
  NoteIcon,
  RectIcon,
  RefreshIcon,
  TextIcon,
  TrashIcon,
  UndoIcon,
} from './icons';
import { ChatPanel } from './ChatPanel';
import { useCanvasState } from './useCanvasState';
import './styles.css';

type ShapeKind = 'rect' | 'ellipse' | 'diamond';

const ZOOM_STEP = 1.25;

export interface AppProps {
  backend: DocBackend;
  initialDoc: CanvasDoc;
  /** 上次会话留下的操作日志。它进的是日志，不是撤销栈。 */
  initialLog: readonly CanvasPatch[];
  /** 这份画布是从哪儿来的，显示在标题栏上 —— 演示视频里要能一眼看出「刷新还在」。 */
  restoredFrom: 'stored' | 'fallback';
}

export function App({ backend, initialDoc, initialLog, restoredFrom }: AppProps) {
  // store 只建一次。放 useState 的惰性初始化里，别在渲染里直接 createCanvasStore()，
  // 那样每次渲染都会把画布清空重建。
  const [store] = useState<CanvasStoreApi>(() =>
    createCanvasStore({ doc: initialDoc, log: initialLog }),
  );
  const { doc, selection } = useCanvasState(store);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const node = shellRef.current;
    if (!node) return;
    const update = (): void => setSize({ width: node.clientWidth, height: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 自动保存：改动停下来 300ms 之后落盘。卸载时 stop()，它会把挂着的最后一次补上。
  useEffect(() => attachAutosave(store, backend), [store, backend]);

  // 「已保存」的小提示：订阅一次，改动后闪一下。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = store.subscribe(() => {
      setSaved(false);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => setSaved(true), 420);
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [store]);

  const centerScreen = { x: size.width / 2, y: size.height / 2 };

  function addElement(type: ElementType, shape?: ShapeKind): void {
    const center = screenToWorld(centerScreen, doc.viewport);
    const box = ELEMENT_SIZE_DEFAULTS[type];
    // 落在视口正中附近，省得用户建完还得满画布找。
    // 用 findFreeSpot 而不是直接写中心：连点三次矩形/椭圆/菱形会精确重叠，
    // 用户只看得见最上面那个，会以为按钮坏了。
    const at = findFreeSpot(box, center, doc.elements);

    const spec: CreateElementSpec =
      type === 'text'
        ? { type: 'text', text: '双击编辑文字', ...at }
        : type === 'note'
          ? { type: 'note', text: '双击编辑便签', ...at }
          : { type: 'shape', shape: shape ?? 'rect', text: '形状', ...at };

    store.createElements([spec], 'user');
  }

  function zoomBy(factor: number): void {
    store.setViewport(zoomAt(doc.viewport, centerScreen, doc.viewport.zoom * factor));
  }

  function resetZoom(): void {
    // 以视口中心为锚点回到 100%，而不是把画面甩到左上角。
    const world = screenToWorld(centerScreen, doc.viewport);
    store.setViewport({ x: world.x - centerScreen.x, y: world.y - centerScreen.y, zoom: 1 });
  }

  const selectedElements = selection
    .map((id) => store.getElement(id))
    .filter((el) => el !== undefined);

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">
          <strong>智能画布</strong>
          <span className="app-subtitle">支持 AI Agent 协作 · 画布数据模型 + 工具协议 + 可撤销改写</span>
        </div>
        <div className="app-meta">
          <span className="save-badge" data-saved={saved}>
            {saved ? '已保存到本地' : restoredFrom === 'stored' ? '本地已恢复' : '示例画布'}
          </span>
          {doc.elements.length} 个元素 · 选中 {selection.length} 个
        </div>
      </header>

      <div className="toolbar">
        {/* 新建元素这五个是一组：给它们一个共同的底，一眼看出是同类操作 */}
        <div className="tool-set">
          <button type="button" onClick={() => addElement('text')} title="加一段文字">
            <TextIcon />
            文本
          </button>
          <button type="button" onClick={() => addElement('note')} title="加一张便签">
            <NoteIcon />
            便签
          </button>
          <button type="button" onClick={() => addElement('shape', 'rect')} title="加一个矩形">
            <RectIcon />
            矩形
          </button>
          <button type="button" onClick={() => addElement('shape', 'ellipse')} title="加一个椭圆">
            <EllipseIcon />
            椭圆
          </button>
          <button type="button" onClick={() => addElement('shape', 'diamond')} title="加一个菱形">
            <DiamondIcon />
            菱形
          </button>
        </div>

        <span className="toolbar-divider" />

        <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} title="缩小">
          −
        </button>
        <button type="button" onClick={resetZoom} title="回到 100%">
          {Math.round(doc.viewport.zoom * 100)}%
        </button>
        <button type="button" onClick={() => zoomBy(ZOOM_STEP)} title="放大">
          +
        </button>

        <span className="toolbar-divider" />

        <button
          type="button"
          onClick={() => store.undo()}
          disabled={store.getHistory().length === 0}
          title="撤销最近一次改动"
        >
          <UndoIcon />
          撤销
        </button>
        <button
          type="button"
          onClick={() => {
            if (selection.length > 0) store.deleteElements(selection, 'user');
          }}
          disabled={selection.length === 0}
          title="删掉当前选中的元素"
        >
          <TrashIcon />
          删除选中
        </button>
        <button
          type="button"
          onClick={() => {
            // 演示视频里需要「回到干净状态重来一遍」，不然上一轮的痕迹会越攒越多。
            if (!window.confirm('清空本地保存，回到示例画布？')) return;
            void clearDoc(backend).then(() => window.location.reload());
          }}
          title="清掉本地保存，重新加载示例画布"
        >
          <RefreshIcon />
          重置画布
        </button>
      </div>

      <main className="app-body">
        <div className="canvas-shell" ref={shellRef}>
          <CanvasView store={store} />
          <div className="canvas-hint">
            拖动空白处平移 · 滚轮缩放 · 双击元素改文字 · Shift 点击多选
          </div>
        </div>

        <aside className="side-panel">
          <section className="panel-section">
            <h2>选中</h2>
            {selectedElements.length === 0 ? (
              <p className="muted">没有选中元素</p>
            ) : (
              <ul className="selection-list">
                {selectedElements.map((el) => (
                  <li key={el.id}>
                    <code>{el.id}</code>
                    <span className="muted">{el.type}</span>
                    {el.type === 'connector' ? null : (
                      <span className="sel-geom">
                        {Math.round(el.x)},{Math.round(el.y)} · {Math.round(el.width)}×{Math.round(el.height)}
                      </span>
                    )}
                    {el.type === 'connector' ? (
                      <span className="sel-text muted">{el.label === '' ? '（没写标签）' : `「${el.label}」`}</span>
                    ) : el.text === '' ? (
                      <span className="sel-text muted">（空）</span>
                    ) : (
                      <span className="sel-text">「{el.text}」</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <ChatPanel store={store} />
        </aside>
      </main>
    </div>
  );
}
