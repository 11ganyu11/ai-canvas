import { useState } from 'react';
import type { CanvasStoreApi } from '../types/canvas';
import { useCanvasState } from './useCanvasState';
import { MAX_LOG_GROUPS, clockOf, describeGroupBody, detailOf, groupLog, groupTitle } from './log-groups';

/**
 * 操作日志面板。
 *
 * 原来它是塞在对话面板最底下的一坨，于是有两个毛病：
 * 一、对话一长，日志就被顶到看不见的地方，而它默认还是铺开的，
 *     反过来把聊天记录挤成一条缝；
 * 二、它没有「收起来」这个状态 —— 用户不想看的时候只能忍着。
 *
 * 现在它是独立的一块，**默认收起**，只留一行标题（带「最近几段」的计数），
 * 点一下才铺开明细。收起时只占一行，对话框就能拿到整个侧栏的高度。
 *
 * 位置放在对话**上面**：日志是「刚刚发生了什么」，对话是「我们现在在说什么」，
 * 后者是主菜、要占大头，前者扫一眼就够 —— 放上面收起时不会把对话往下压。
 */
export function LogPanel({ store }: { store: CanvasStoreApi }): React.ReactElement {
  // 订阅 store：日志跟着画布一起变，不订阅的话新改动不会出现在这里。
  useCanvasState(store);

  const [open, setOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<readonly string[]>([]);

  function toggleGroup(id: string): void {
    setExpandedGroups((prev) => (prev.includes(id) ? prev.filter((each) => each !== id) : [...prev, id]));
  }

  const log = store.getLog();
  const logGroups = groupLog(log);
  const recentGroups = logGroups.slice(-MAX_LOG_GROUPS).reverse();

  return (
    <section className={`panel-section log-panel${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="panel-toggle"
        aria-expanded={open}
        title={open ? '收起操作日志' : '展开操作日志'}
        onClick={() => setOpen(!open)}
      >
        <span className="log-caret" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        <span className="panel-toggle-title">操作日志</span>
        {logGroups.length > 0 && (
          <span className="muted small">
            最近 {recentGroups.length} / {logGroups.length} 段
          </span>
        )}
      </button>

      {open &&
        (recentGroups.length === 0 ? (
          <p className="muted log-empty">还没有改动</p>
        ) : (
          <ul className="log-list">
            {recentGroups.map((group) => {
              const shown = expandedGroups.includes(group.id);
              return (
                <li className={`log-group is-${group.source}`} key={group.id}>
                  {/* 连着的一类改动折成一段。用户拖一下要挪三个框是三条 patch，
                      一条条铺出来十几行之后就没人看得下去了。 */}
                  <button
                    type="button"
                    className="log-group-head"
                    aria-expanded={shown}
                    onClick={() => toggleGroup(group.id)}
                  >
                    <span className="log-caret" aria-hidden="true">
                      {shown ? '▾' : '▸'}
                    </span>
                    <span className={`log-source is-${group.source}`}>{groupTitle(group)}</span>
                    <span className="log-summary">{describeGroupBody(group)}</span>
                  </button>

                  {shown && (
                    <ul className="log-entries">
                      {[...group.entries].reverse().map((patch) => {
                        const { detail } = detailOf(patch);
                        return (
                          <li key={patch.id}>
                            <div className="log-line">
                              {/* `toolName` 是持久化的，刷新之后还在。
                                  老数据（这个字段还没有的那些记录）就只剩 summary 了，
                                  总比硬编一个名字强。 */}
                              {patch.toolName !== undefined && <strong className="log-tool">{patch.toolName}</strong>}
                              <span>{patch.summary}</span>
                            </div>
                            {detail !== '' && <div className="muted small">{detail}</div>}
                            <div className="muted small">{clockOf(patch.createdAt)}</div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ))}
    </section>
  );
}
