import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildThumbnail, type Thumbnail } from '../canvas/thumbnail';
import { ancestorIdsOf, filterProjectTree, readProject, type ProjectMeta } from '../canvas/projects';
import type { DocBackend } from '../canvas/persistence';
import { createDeferredSelect } from './deferred-select';
import { EditIcon, PlusIcon, SearchIcon } from './icons';
import type { ReactElement } from 'react';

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
  onGuide: (() => void) | undefined;
  guidePanel?: ReactElement;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

/**
 * 左侧项目栏。
 *
 * 顶部放置通栏浅灰圆角「＋ 新建画布」按钮；下方列表按主画布与下钻子画布的
 * 父子目录树展示，保持稳定顺序不跳位。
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
  onGuide,
  guidePanel,
  onRename,
  onDelete,
}: ProjectPanelProps) {
  const [thumbs, setThumbs] = useState<Record<string, Thumbnail | null>>({});
  /** 记录已算过缩略图的项目指纹（updatedAt + elementCount），避免改名或无关重渲染反复全量读盘。 */
  const thumbSigRef = useRef<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  /** 用户主动折叠了子目录的父项目 ID 集合（默认全部展开）。 */
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  /** 左侧项目栏实时搜索词（空串表示展示完整项目树）。 */
  const [searchQuery, setSearchQuery] = useState('');
  const searching = searchQuery.trim() !== '';

  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const deferred = useMemo(() => createDeferredSelect((id) => selectRef.current(id), 160), []);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // 同步镜像当前正在编辑的项目 id：按回车提交、按 Esc 取消、或直接点另一个项目的铅笔切过去时，
  // 立刻改写这个 ref，旧输入框紧接着触发的 onBlur 会因为 id 不匹配而被安全忽略，绝不会误覆盖。
  const editingIdRef = useRef<string | null>(null);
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

  // 若当前激活项目位于被折叠的父项目之下，自动展开它的祖先目录，避免当前项被隐藏。
  useEffect(() => {
    const ancestors = ancestorIdsOf(projects, currentId);
    if (ancestors.length === 0) return;
    setCollapsedIds((prev) => {
      if (!ancestors.some((id) => prev.has(id))) return prev;
      const next = new Set(prev);
      for (const id of ancestors) next.delete(id);
      return next;
    });
  }, [projects, currentId]);

  function toggleBranch(id: string): void {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const rows = useMemo(
    () => filterProjectTree(projects, searchQuery, collapsedIds),
    [projects, searchQuery, collapsedIds],
  );

  useEffect(() => () => deferred.cancel(), [deferred]);

  function beginRename(meta: ProjectMeta): void {
    deferred.cancel();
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
        {open && onGuide && (
          <button type="button" className="proj-guide" onClick={onGuide} title="打开画布使用指南">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M10 5Q6 2 2 4v12q4-2 8 1 4-3 8-1V4q-4-2-8 1v12" strokeLinejoin="round"/>
            </svg>
            使用指南
          </button>
        )}
        <button
          type="button"
          className="proj-toggle"
          onClick={onToggle}
          aria-label={open ? '收起项目栏' : '展开项目栏'}
          title={open ? '收起项目栏' : '展开项目栏'}
        >
          {open ? '‹' : '›'}
        </button>
      </div>

      {open && (
        <>
          <div className="proj-create-wrap">
            <button type="button" className="proj-create-btn" onClick={onCreate}>
              <PlusIcon width={14} height={14} />
              <span>新建画布</span>
            </button>
            <div className="proj-search-box">
              <SearchIcon width={13} height={13} className="proj-search-icon" />
              <input
                type="text"
                className="proj-search-input"
                value={searchQuery}
                placeholder="搜索项目…"
                aria-label="搜索画布项目"
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Escape') {
                    setSearchQuery('');
                    event.currentTarget.blur();
                  }
                }}
              />
              {searching && (
                <button
                  type="button"
                  className="proj-search-clear"
                  aria-label="清空项目搜索"
                  title="清空搜索"
                  onClick={() => setSearchQuery('')}
                >
                  ×
                </button>
              )}
            </div>
          </div>

          <div className="proj-list">
            {searching && rows.length === 0 && (
              <div className="proj-empty-search" role="status">
                <span>未找到「{searchQuery.trim()}」</span>
                <button type="button" onClick={() => setSearchQuery('')}>
                  清空搜索
                </button>
              </div>
            )}
            {rows.map(({ meta, depth, childCount, matched }) => {
              const active = meta.id === currentId;
              const editing = editingId === meta.id;
              const thumb = thumbs[meta.id];
              const isChild = depth > 0;
              const collapsed = collapsedIds.has(meta.id);
              const indent = Math.min(depth, 3) * 14;
              const isContextAncestor = searching && matched === false;
              const metaSummary =
                childCount > 0 ? `${meta.elementCount} 元素 · ${childCount} 子图` : `${meta.elementCount} 个元素`;

              return (
                <div
                  key={meta.id}
                  className={`proj-item${active ? ' is-active' : ''}${editing ? ' is-editing' : ''}${isChild ? ' is-child' : ''}${isContextAncestor ? ' is-search-context' : ''}`}
                  style={isChild ? { marginLeft: indent } : undefined}
                  data-project={meta.id}
                  data-depth={depth}
                >
                  {isChild && <span className="proj-tree-guide" aria-hidden="true" />}

                  {editing ? (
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
                        <span className="proj-meta">{metaSummary}</span>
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
                      title={`${meta.name} · ${metaSummary}（双击可重命名）`}
                      aria-current={active ? 'true' : undefined}
                    >
                      {renderThumb(thumb)}
                      <span className="proj-text">
                        <span className="proj-name">{meta.name}</span>
                        <span className="proj-meta">{metaSummary}</span>
                      </span>
                      {active && (
                        <span className="proj-check" aria-hidden="true">
                          ✓
                        </span>
                      )}
                    </button>
                  )}

                  {childCount > 0 && !editing && !searching && (
                    <button
                      type="button"
                      className={`proj-branch-toggle${collapsed ? ' is-collapsed' : ''}`}
                      aria-label={
                        collapsed
                          ? `展开「${meta.name}」的 ${childCount} 个子画布`
                          : `收起「${meta.name}」的子画布`
                      }
                      aria-expanded={!collapsed}
                      title={collapsed ? `展开 ${childCount} 个子画布` : '收起子画布'}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleBranch(meta.id);
                      }}
                    >
                      {collapsed ? '▸' : '▾'}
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
                          event.preventDefault();
                          event.stopPropagation();
                          beginRename(meta);
                        }}
                        onClick={(event) => {
                          event.stopPropagation();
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
                      <button
                        type="button"
                        className="is-danger"
                        onClick={() => {
                          setConfirmId(null);
                          onDelete(meta.id);
                        }}
                      >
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
          {guidePanel}
        </>
      )}
    </aside>
  );
}
