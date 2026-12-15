import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildThumbnail, type Thumbnail } from '../canvas/thumbnail';
import { readProject, type ProjectMeta } from '../canvas/projects';
import type { DocBackend } from '../canvas/persistence';
import { createDeferredSelect } from './deferred-select';
import { EditIcon } from './icons';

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
  /** 记录已算过缩略图的项目指纹（updatedAt + elementCount），避免改名或无关重渲染反复全量读盘。 */
  const thumbSigRef = useRef<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  /**
   * 单击是「切过去」，双击是「改名」。浏览器在双击之前**总会先派两次 click**，
   * 所以单击得压一小会儿再执行：压住的这段时间里来了第二次，就当成双击。
   */
  // 单击选中要让位给双击改名：攒 160ms 再选，双击一到就取消（兼顾响应速度和双击识别）。
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const deferred = useMemo(() => createDeferredSelect((id) => selectRef.current(id), 160), []);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 同步镜像当前正在编辑的项目 id：按回车提交、按 Esc 取消、或直接点另一个项目的铅笔切过去时，
  // 立刻改写这个 ref，旧输入框紧接着触发的 onBlur 会因为 id 不匹配而被安全忽略，绝不会误覆盖。
  const editingIdRef = useRef<string | null>(null);
  // 只在面板展开时算缩略图：收起状态下没人看，读十几个文档纯属浪费。
  const visible = open;

  // 仅看会影响缩略图的字段（id / updatedAt / elementCount），改名不会触发重新读盘重绘缩略图。
  const thumbKey = projects.map((m) => `${m.id}:${m.updatedAt}:${m.elementCount}`).join('|');

  useEffect(() => {
    if (!visible) return;
    let closed = false;
    const stale = projects.filter(
      (meta) => thumbSigRef.current[meta.id] !== `${meta.updatedAt}:${meta.elementCount}`,
    );
    if (stale.length === 0) return;

    void (async () => {
      const entries = await Promise.all(
        stale.map(async (meta) => {
          const { doc } = await readProject(backend, meta);
          return {
            id: meta.id,
            sig: `${meta.updatedAt}:${meta.elementCount}`,
            thumb: buildThumbnail(doc),
          };
        }),
      );
      if (closed) return;
      for (const item of entries) thumbSigRef.current[item.id] = item.sig;
      setThumbs((prev) => {
        const next = { ...prev };
        for (const item of entries) next[item.id] = item.thumb;
        return next;
      });
    })();
    return () => {
      closed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend, thumbKey, visible]);

  // 用 useLayoutEffect 在浏览器绘制前同步聚焦并全选，点铅笔的同一帧即可直接打字，无滞后感。
  useLayoutEffect(() => {
    if (editingId !== null) {
      const el = inputRef.current;
      if (el !== null) {
        el.focus();
        el.select();
      }
    }
  }, [editingId]);

  // 保持项目列表稳定顺序（新建项目出现在顶部，之后切换/改名/编辑都不跳位重排），
  // 避免用户点选某个项目后顺序乱跳破坏空间记忆。
  const ordered = projects;

  // 只取消攒着的那次，**不能 dispose**：StrictMode 在开发环境会把挂载时的 effect
  // 跑一遍再清理一遍，而 useMemo 造出来的这个实例还会继续用 —— dispose 之后
  // 每次 `later()` 都直接返回，整个项目栏就点不动了（真机上表现为「切项目没反应」）。
  useEffect(() => () => deferred.cancel(), [deferred]);

  function beginRename(meta: ProjectMeta): void {
    deferred.cancel();
    // 如果之前正在编辑另一个项目，先把它的修改落下去再切到新项目。
    if (editingIdRef.current !== null && editingIdRef.current !== meta.id) {
      const prevName = draft.trim();
      if (prevName !== '') onRename(editingIdRef.current, prevName);
    }
    editingIdRef.current = meta.id;
    setConfirmId(null);
    setEditingId(meta.id);
    setDraft(meta.name);
  }

  function commitRename(): void {
    const targetId = editingIdRef.current;
    if (targetId === null) return;
    editingIdRef.current = null;
    setEditingId(null);
    const name = draft.trim();
    if (name !== '') onRename(targetId, name);
  }

  function cancelRename(): void {
    editingIdRef.current = null;
    setEditingId(null);
  }

  function renderThumb(thumb: Thumbnail | null | undefined) {
    return (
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
    );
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
              const editing = editingId === meta.id;
              const thumb = thumbs[meta.id];
              return (
                <div
                  key={meta.id}
                  className={`proj-item${active ? ' is-active' : ''}${editing ? ' is-editing' : ''}`}
                  data-project={meta.id}
                >
                  {editing ? (
                    // 编辑态必须脱离 <button>，且保留下方元素数行，原地只替换标题，高度 0 跳动。
                    <div className="proj-main is-editing">
                      {renderThumb(thumb)}
                      <span className="proj-text">
                        <input
                          ref={inputRef}
                          className="proj-rename"
                          value={draft}
                          autoFocus
                          maxLength={30}
                          aria-label="项目名"
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => setDraft(event.currentTarget.value)}
                          onBlur={() => {
                            if (editingIdRef.current !== meta.id) return;
                            commitRename();
                          }}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            // 中文输入法（IME）选词时按回车不提前提交。
                            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              commitRename();
                            } else if (event.key === 'Escape') {
                              event.preventDefault();
                              cancelRename();
                            }
                          }}
                        />
                        <span className="proj-meta">{meta.elementCount} 个元素</span>
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="proj-main"
                      onClick={() => {
                        if (!active) deferred.later(meta.id);
                      }}
                      onDoubleClick={() => beginRename(meta)}
                      title={`${meta.name} · ${meta.elementCount} 个元素（双击可重命名）`}
                      aria-current={active ? 'true' : undefined}
                    >
                      {renderThumb(thumb)}
                      <span className="proj-text">
                        <span className="proj-name">{meta.name}</span>
                        <span className="proj-meta">{meta.elementCount} 个元素</span>
                      </span>
                      {active && (
                        <span className="proj-check" aria-hidden="true">
                          ✓
                        </span>
                      )}
                    </button>
                  )}

                  {!editing && confirmId !== meta.id && (
                    <div className="proj-actions">
                      <button
                        type="button"
                        className="proj-edit"
                        aria-label={`重命名项目「${meta.name}」`}
                        title="重命名项目"
                        onMouseDown={(event) => {
                          if (event.button !== 0) return;
                          // 在按下瞬间立刻切入编辑态并同步聚焦，不等 mouseup/click，手感零延迟且不怕手抖。
                          event.preventDefault();
                          event.stopPropagation();
                          beginRename(meta);
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
                          // 兼容键盘（Tab + Enter/Space）触发；鼠标已在 onMouseDown 处理。
                          if (event.detail === 0) beginRename(meta);
                        }}
                      >
                        <EditIcon width={12} height={12} />
                      </button>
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
                    </div>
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