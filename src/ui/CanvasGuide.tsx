import { fitBounds } from '../canvas/viewport';
import { ConnectIcon, PlusIcon } from './icons';
import './guide.css';

// 与 demo-doc 的练习元素共用世界坐标。全览时把说明和新增的图形都算进去。
export function guideView(shell: HTMLElement, content?: { x: number; y: number; width: number; height: number } | null) {
  const x = Math.min(0, content?.x ?? 0);
  const y = Math.min(0, content?.y ?? 0);
  const bounds = {
    x, y,
    width: Math.max(636, content ? content.x + content.width : 0) - x,
    height: Math.max(600, content ? content.y + content.height : 0) - y,
  };
  const width = shell.clientWidth;
  const map = shell.querySelector<HTMLElement>('.canvas-minimap');
  // 提前留出选中元素时浮动属性栏的位置，双击便签时不移动练习区。
  const top = map && map.offsetLeft < (width + bounds.width) / 2 ? map.offsetTop + map.offsetHeight : 50;
  const controls = shell.querySelector<HTMLElement>('.canvas-zoom-dock');
  const bottom = controls ? Math.max(68, shell.clientHeight - controls.offsetTop) : 68;
  const height = Math.max(1, shell.clientHeight - top - bottom);
  const view = fitBounds(bounds, { width, height }, { padding: 12, maxZoom: 1 });
  return { ...view, y: view.y - top / view.zoom };
}

interface GuideProps {
  progress: [boolean, boolean, boolean];
  connecting: boolean;
  from: string | null;
  missing: boolean;
  onHide: () => void;
  onConnect: () => void;
  onPrompt: () => void;
  onCreate: () => void;
  onRestore: () => void;
}

function Step({ n, done, title }: { n: number; done: boolean; title: string }) {
  return (
    <h3 className={done ? 'is-done' : ''}>
      <span aria-label={done ? '已完成' : '第' + n + '步'}>{done ? '✓' : n}</span>
      {title}
    </h3>
  );
}

export function CanvasGuide({ progress, connecting, from, missing, onHide, onConnect, onPrompt, onCreate, onRestore }: GuideProps) {
  const count = progress.filter(Boolean).length;
  return (
    <section className="canvas-guide" aria-label="画布使用指南"
      onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <header>
        <svg width="54" height="54" viewBox="0 0 54 54" fill="none" aria-hidden="true">
          <rect x="2" y="13" width="33" height="35" rx="7" transform="rotate(-12 2 13)" fill="#c7d2fe"/>
          <rect x="15" y="3" width="34" height="39" rx="8" transform="rotate(8 15 3)" fill="#534aea"/>
          <path d="m22 15 16 2.3M21 22l10 1.5" stroke="white" strokeWidth="2.5" strokeLinecap="round"/>
          <path d="m31 28 20 11-9 1-4 9z" fill="#fbbf24" stroke="white" strokeWidth="2.5" strokeLinejoin="round"/>
        </svg>
        <div>
          <h2>画布使用指南</h2>
          <p>{count === 3 ? '练习完成！新建一张画布，开始自己的项目吧。' : '在这里完成三个小练习，熟悉画布的基本操作。'}</p>
        </div>
        <div className="guide-progress" role="status">
          已完成 {count} / 3
          <div>{progress.map((done, i) => <i key={i} className={done ? 'is-done' : ''}/>)}</div>
        </div>
        <button type="button" className="guide-hide" onClick={onHide} title="收起后可从左侧使用指南重新打开">收起指南</button>
      </header>
      <div className="guide-sheet">
        <div className="guide-note">
          <Step n={1} done={progress[0]} title="写下一个想法" />
          <p>双击右侧便签改字，按 <kbd>Enter</kbd> 保存。<br/>想换个位置？直接拖动便签。</p>
        </div>
        <div className="guide-flow">
          <Step n={2} done={progress[1]} title="补上流程中的连线" />
          <p>{connecting && from === 's2' ? '已选中「计划」，现在点击「执行」。'
            : connecting && from ? '起点选错了？点击右侧按钮重新选择。'
            : <>按 <kbd>C</kbd> 或点击连线工具，依次点击「计划」和「执行」。</>}</p>
          {!progress[1] && <button type="button" onClick={onConnect} aria-pressed={connecting}>
            <ConnectIcon />{connecting ? '重新选起点' : '连线工具'}
          </button>}
        </div>
        <div className="guide-ai">
          <Step n={3} done={progress[2]} title={progress[2] ? 'AI 已添加内容' : '让 AI 帮你加一张便签'} />
          {progress[2] ? <p>试试撤销和重做。</p> : <>
            <p>填入示例后，在对话框中按 <kbd>Enter</kbd> 发送。<br/>你也可以先改成自己的想法。</p>
            <button type="button" className="guide-prompt" onClick={onPrompt}>
              <svg width="17" height="17" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M8 2Q9 9 16 10Q9 11 8 18Q7 11 0 10Q7 9 8 2M16 0Q16 4 20 4Q16 5 16 8Q15 5 12 4Q15 4 16 0"/>
              </svg>
              填入示例指令
            </button>
          </>}
        </div>
      </div>
      <footer>
        {missing ? <button type="button" onClick={onRestore}>练习元素已删除，打开新副本</button> :
          <span>滚轮缩放　·　按住中键平移　·　<kbd>Ctrl</kbd> + <kbd>Z</kbd> 撤销</span>}
        <button type="button" onClick={onCreate}><PlusIcon/>新建空白画布</button>
      </footer>
    </section>
  );
}
