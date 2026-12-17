import { fitBounds } from '../canvas/viewport';
import { PlusIcon } from './icons';
import './guide.css';

// Only the native canvas elements are fitted. This status panel stays in the project sidebar.
export function guideView(shell: HTMLElement, content?: { x: number; y: number; width: number; height: number } | null) {
  const x = Math.min(0, content?.x ?? 0);
  const y = Math.min(0, content?.y ?? 0);
  const bounds = {
    x, y,
    width: Math.max(960, content ? content.x + content.width : 0) - x,
    height: Math.max(560, content ? content.y + content.height : 0) - y,
  };
  const width = shell.clientWidth;
  const top = 36;
  const controls = shell.querySelector<HTMLElement>('.canvas-zoom-dock');
  const bottom = controls ? Math.max(68, shell.clientHeight - controls.offsetTop) : 68;
  const height = Math.max(1, shell.clientHeight - top - bottom);
  const view = fitBounds(bounds, { width, height }, { padding: 24, maxZoom: 1 });
  return { ...view, y: view.y - top / view.zoom };
}

interface GuideStatusProps {
  progress: [boolean, boolean, boolean];
  missing: boolean;
  modelLabel: string;
  onPrompt: () => void;
  onCreate: () => void;
  onRestore: () => void;
  onHide: () => void;
}

export function CanvasGuideStatus({ progress, missing, modelLabel, onPrompt, onCreate, onRestore, onHide }: GuideStatusProps) {
  const count = progress.filter(Boolean).length;
  return (
    <section className="guide-status" aria-label="指南进度">
      <div className="guide-status-head">
        <strong>指南进度</strong>
        <span>{count} / 3</span>
      </div>
      <div className="guide-status-track" aria-hidden="true">
        {progress.map((done, index) => <i key={index} className={done ? 'is-done' : ''} />)}
      </div>
      <ol>
        <li className={progress[0] ? 'is-done' : ''}>修改练习便签</li>
        <li className={progress[1] ? 'is-done' : ''}>连接「计划」和「执行」</li>
        <li className={progress[2] ? 'is-done' : ''}>让助手添加便签</li>
      </ol>
      <p className="guide-model">当前助手：{modelLabel}</p>
      {missing ? (
        <button type="button" className="guide-status-action" onClick={onRestore}>打开新的指南副本</button>
      ) : !progress[2] ? (
        <button type="button" className="guide-status-action" onClick={onPrompt}>填入 AI 练习指令</button>
      ) : null}
      <button type="button" className="guide-status-create" onClick={onCreate}><PlusIcon />新建空白画布</button>
      <button type="button" className="guide-status-create" onClick={onHide}>收起指南</button>
    </section>
  );
}
