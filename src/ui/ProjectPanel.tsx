import { useEffect, useMemo, useRef, useState } from 'react';
import { buildThumbnail, type Thumbnail } from '../canvas/thumbnail';
import { readProject, sortForDisplay, type ProjectMeta } from '../canvas/projects';
import type { DocBackend } from '../canvas/persistence';
import { createDeferredSelect } from './deferred-select';

interface ProjectPanelProps {
  backend: DocBackend;
  projects: readonly ProjectMeta[];
  currentId: string;
  /** 收起时只留一条窄边，点一下再展开。 */
  open: boolean;
  /** 用户拖拽调整后的宽度（px）；收起状态忽略。 */
  width?: number;
  /** 正在拖拽调宽时关闭 width 过渡动画，避免迟滞感。 */
  resizing?: boolean;
  onToggle: () => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

/**
 * 左侧项目栏。
 *
 * 缩略图**不在 meta 里存**：那是「上一次存的时候长什么样」，切一次项目、
 * 拖两个框就过期了，而用户会以为它坏了。这里直接读每个项目的文档现画一张 ——
 * 一次读几十 KB，比维护一份会过期的缓存便宜得多。
 */
export function ProjectPanel({
  backend,
  projects,
  currentId,
  open,
  width,
  resizing = false,
  onToggle,
  onSelect,
  onCreate,
  onRename,
  onDelete,
}: ProjectPanelProps) {
  const [thumbs, setThumbs] = useState<Record<string, Thumbnail | null>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  /**
   * 单击是「切过去」，双击是「改名」。浏览器在双击之前**总会先派两次 click**，
   * 所以单击得压一小会儿再执行：压住的这段时间里来了第二次，就当成双击。
   */
  // 单击选中要让位给双击改名：攒 220ms 再选，双击一到就取消（见 ./deferred-select）。
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const deferred = useMemo(() => createDeferredSelect((id) => selectRef.current(id)), []);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 只在面板展开时算缩略图：收起状态下没人看，读十几个文档纯属浪费。
  const visible = open;

  useEffect(() => {
    if (!visible) return;
    let closed = false;
    void (async () => {
      const next: Record<string, Thumbnail | null> = {};
      for (const meta of projects) {
        const { doc } = await readProject(backend, meta);
        if (closed) return;
        next[meta.id] = buildThumbnail(doc);
      }
      if (!closed) setThumbs(next);
    })();
    return () => {
      closed = true;
    };
  }, [backend, projects, visible]);

  useEffect(() => {
    if (editingId !== null) inputRef.current?.select();
  }, [editingId]);

  const ordered = sortForDisplay(projects);

  // 只取消攒着的那次，**不能 dispose**：StrictMode 在开发环境会把挂载时的 effect
  // 跑一遍再清理一遍，而 useMemo 造出来的这个实例还会继续用 —— dispose 之后
  // 每次 `later()` 都直接返回，整个项目栏就点不动了（真机上表现为「切项目没反应」）。
  useEffect(() => () => deferred.cancel(), [deferred]);

  function beginRename(meta: ProjectMeta): void {
    deferred.cancel();
    setConfirmId(null);
    setEditingId(meta.id);
    setDraft(meta.name);
  }

  function commitRename(): void {
    if (editingId === null) return;
    const name = draft.trim();
    if (name !== '') onRename(editingId, name);
    setEditingId(null);
  }

  return (
    <aside
      className={`proj-panel${open ? '' : ' is-collapsed'}${resizing ? ' is-resizing' : ''}`}
      style={open && width !== undefined ? { width } : undefined}
      aria-label="项目"
    >
      <div className="proj-head">
        <span className="proj-title">项目</span>
        <button type="button" className="proj-toggle" onClick={onToggle} aria-label={open ? '收起项目栏' : '展开项目栏'}>
          {open ? '‹' : '›'}
        </button>
      </div>

      {open && (
        <>
          <div className="proj-list">
            {ordered.map((meta) => {
              const active = meta.id === currentId;
              const thumb = thumbs[meta.id];
              return (
                <div
                  key={meta.id}
                  className={`proj-item${active ? ' is-active' : ''}`}
                  data-project={meta.id}
                >
                  <button
                    type="button"
                    className="proj-main"
                    onClick={() => deferred.later(meta.id)}
                    onDoubleClick={() => beginRename(meta)}
                    title={`${meta.name} · ${meta.elementCount} 个元素`}
                    aria-current={active ? 'true' : undefined}
                  >
                    <span className="proj-thumb" aria-hidden="true">
                      {thumb === null || thumb === undefined ? (
                        <span className="proj-thumb-empty" />
                      ) : (
                        <svg viewBox={thumb.viewBox} preserveAspectRatio="xMidYMid meet">
                          {thumb.rects.map((rect) => (
                            <rect
                              key={rect.key}
                              x={rect.x}
                              y={rect.y}
                              width={rect.width}
                              height={rect.height}
                              rx={rect.rx}
                              fill={rect.fill}
                            />
                          ))}
                          {thumb.paths.map((path) => (
                            <path key={path.key} d={path.d} fill="none" stroke={path.stroke} strokeWidth={6} />
                          ))}
                        </svg>
                      )}
                    </span>
                    <span className="proj-text">
                      {editingId === meta.id ? (
                        <input
                          ref={inputRef}
                          className="proj-rename"
                          value={draft}
                          autoFocus
                          maxLength={30}
                          aria-label="项目名"
                          onChange={(event) => setDraft(event.currentTarget.value)}
                          onBlur={commitRename}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') commitRename();
                            if (event.key === 'Escape') setEditingId(null);
                            event.stopPropagation();
                          }}
                        />
                      ) : (
                        <>
                          <span className="proj-name">{meta.name}</span>
                          <span className="proj-meta">{meta.elementCount} 个元素</span>
                        </>
                      )}
                    </span>
                    {active && editingId !== meta.id && (
                      <span className="proj-check" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </button>

                  {editingId !== meta.id && (
                    <button
                      type="button"
                      className="proj-del"
                      aria-label={`删除项目「${meta.name}」`}
                      title="删除这个项目"
                      onClick={(event) => {
                        event.stopPropagation();
                        setConfirmId(confirmId === meta.id ? null : meta.id);
                      }}
                    >
                      ×
                    </button>
                  )}

                  {confirmId === meta.id && (
                    <div className="proj-confirm" role="status">
                      <span>删掉这个项目？</span>
                      <button type="button" className="is-danger" onClick={() => { setConfirmId(null); onDelete(meta.id); }}>
                        删除
                      </button>
                      <button type="button" onClick={() => setConfirmId(null)}>
                        取消
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <button type="button" className="proj-new" onClick={onCreate}>
            <span aria-hidden="true">＋</span> 新建画布项目
          </button>
        </>
      )}
    </aside>
  );
}