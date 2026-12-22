import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { applyDiagramTheme, commonTheme, DIAGRAM_THEMES, diagramThemeById, themedElements, themeTargets,
  type DiagramTheme } from '../canvas/diagram-themes';
import { createCanvasStore } from '../canvas/store';
import { fitBounds } from '../canvas/viewport';
import { unionBounds, type CanvasDoc, type CanvasStoreApi, type ElementId } from '../types/canvas';
import { CanvasView } from './CanvasView';
import type { CanvasBackground } from './canvas-prefs';
import './diagram-themes.css';

interface Props {
  store: CanvasStoreApi;
  doc: CanvasDoc;
  selection: readonly ElementId[];
  background: CanvasBackground;
  onNotice: (text: string) => void;
}

function sampleDoc() {
  const sample = createCanvasStore();
  sample.createElements([
    { type: 'shape', shape: 'rounded', ref: 'start', text: '提交申请', x: 0, y: 60, width: 132, height: 56 },
    { type: 'shape', shape: 'diamond', ref: 'check', text: '通过？', x: 190, y: 30, width: 144, height: 116 },
    { type: 'shape', shape: 'rounded', ref: 'publish', text: '发布', x: 410, y: 0, width: 132, height: 56 },
    { type: 'shape', shape: 'rounded', ref: 'edit', text: '修改', x: 410, y: 120, width: 132, height: 56 },
    { type: 'connector', from: { ref: 'start' }, to: { ref: 'check' } },
    { type: 'connector', from: { ref: 'check' }, to: { ref: 'publish' }, label: '是' },
    { type: 'connector', from: { ref: 'check' }, to: { ref: 'edit' }, label: '否' },
  ]);
  return sample.getDoc();
}

function Swatch({ theme }: { theme: DiagramTheme }) {
  const radius = Math.min(9, theme.radius / 2.5);
  return (
    <svg aria-hidden="true" viewBox="0 0 124 60" fill="none" strokeWidth={theme.weight}>
      <path d="M26 30H44M72 30H80Q84 30 84 26V16Q84 13 88 13H97M80 30Q84 30 84 34V44Q84 47 88 47H97" stroke={theme.line} />
      <rect x="2" y="21" width="28" height="18" rx={radius} fill={theme.root.fill} stroke={theme.root.stroke} />
      <path d="M58 16 73 30 58 44 43 30Z" fill={theme.decision.fill} stroke={theme.decision.stroke} />
      <rect x="94" y="4" width="28" height="18" rx={radius} fill={theme.step.fill} stroke={theme.step.stroke} />
      <rect x="94" y="38" width="28" height="18" rx={radius} fill={theme.end.fill} stroke={theme.end.stroke} />
    </svg>
  );
}

function ThemeDialog({ store, doc, selection, background, onNotice, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const empty = !doc.elements.length;
  const sample = useMemo(() => empty ? sampleDoc() : null, [empty]);
  const elements = sample?.elements ?? doc.elements;
  const [partial, setPartial] = useState(selection.length > 0);
  const ids = partial ? selection : [];
  const targets = useMemo(() => themeTargets(elements, partial ? selection : []), [elements, partial, selection]);
  const current = empty ? diagramThemeById(doc.initialDiagramTheme) : commonTheme(targets);
  const [theme, setTheme] = useState(current ?? DIAGRAM_THEMES[0]!);
  const [original, setOriginal] = useState(false);
  const [preview] = useState(() => createCanvasStore());
  const next = useMemo(() => themedElements(elements, targets, theme), [elements, targets, theme]);
  const changed = empty ? current !== theme : next.some((el, i) => el !== elements[i]);
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    const root = container.current!;
    function fit() {
      const bounds = unionBounds(targets, id => preview.getElement(id));
      if (bounds) preview.setViewport(fitBounds(bounds, { width: root.clientWidth, height: root.clientHeight },
        { padding: 30, maxZoom: partial ? 1.35 : 1 }));
    }
    preview.replaceDoc({ ...(sample ?? doc), elements: original ? elements : next });
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(root);
    return () => observer.disconnect();
  }, [preview, targets, next, elements, original, doc, sample, partial]);

  function apply() {
    if (empty) {
      store.setInitialDiagramTheme(theme.id);
      onNotice(`新元素将使用「${theme.name}」主题。`);
    } else {
      const count = applyDiagramTheme(store, theme, ids);
      onNotice(`已为 ${count} 个元素应用「${theme.name}」，可按 Ctrl+Z 撤销。`);
    }
    close();
  }

  return (
    <dialog ref={dialog} className="diagram-dialog" aria-label="图表主题" onClose={close}
      onKeyDown={event => event.stopPropagation()} onClick={e => { if (e.target === dialog.current) close(); }}>
      <header>
        <h2>图表主题</h2>
        {selection.length > 0 && <div className="diagram-scope" role="group" aria-label="应用范围">
          <button type="button" aria-pressed={!partial} onClick={() => setPartial(false)}>整张图</button>
          <button type="button" aria-pressed={partial} onClick={() => setPartial(true)}>选中部分</button>
        </div>}
        <button type="button" className="ghost diagram-close" aria-label="关闭图表主题" onClick={close}>×</button>
      </header>
      <div className="diagram-body">
        <div className="diagram-options" role="group" aria-label="选择图表主题">
          {DIAGRAM_THEMES.map(item =>
            <button key={item.id} type="button" className="diagram-option" aria-pressed={item === theme}
              onClick={() => { setTheme(item); setOriginal(false); }}>
              <Swatch theme={item} />
              <span>{item.name}</span>
              {item === theme && <i aria-hidden="true">✓</i>}
            </button>)}
        </div>
        <section className="diagram-preview">
          <div className="diagram-caption">
            <strong>{empty ? '示例流程图' : original ? '原图' : theme.name + ' · 预览'}</strong>
            {!empty && <button type="button" aria-pressed={original} onClick={() => setOriginal(!original)}>
              {original ? '返回预览' : '查看原图'}
            </button>}
          </div>
          <div className="diagram-view" ref={container}>
            <CanvasView store={preview} mode="pan" background={background} />
          </div>
        </section>
      </div>
      <footer>
        <span>{empty ? '仅预览示例，新元素将采用所选主题。' :
          (partial ? '选中部分及内部连线' : '整张图') + ` · ${targets.length} 个元素 · 保留布局`}</span>
        <button type="button" className="ghost" onClick={close}>取消</button>
        <button type="button" className="diagram-apply" disabled={!changed || original} onClick={apply}>
          {empty ? '设为初始主题' : '应用主题'}
        </button>
      </footer>
    </dialog>
  );
}

export function DiagramThemes(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="header-action-btn diagram-trigger" aria-haspopup="dialog"
      aria-label="图表主题" title="图表主题" onClick={() => setOpen(true)}>
      <svg width="15" height="15" viewBox="0 0 18 18" aria-hidden="true">
        <rect x="1" y="3" width="6" height="12" rx="2" fill="currentColor" />
        <rect x="8" y="3" width="4" height="12" rx="1.5" fill="currentColor" opacity=".65" />
        <rect x="13" y="3" width="4" height="12" rx="1.5" fill="currentColor" opacity=".36" />
      </svg>
      <span>图表主题</span>
    </button>
    {open && <ThemeDialog {...props} close={() => setOpen(false)} />}
  </>;
}
