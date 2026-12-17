import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createDefaultBackend } from '../canvas/persistence';
import { roomFromSearch } from '../canvas/http-sync';
import { loadInitialWorkspace } from './initial-workspace';
import { applyTheme, loadTheme } from './canvas-prefs';

const container = document.getElementById('root');
if (container === null) throw new Error('找不到 #root —— index.html 被改坏了');

/**
 * 先把存下来的画布读出来，再挂载界面。
 *
 * 为什么不在 App 里读：那样 App 得先渲染一个「加载中」，然后切换成画布 ——
 * 而 store 是在 useState 的惰性初始化里建的，只建一次。等异步结果回来再改
 * store 的 doc，等于让每个组件都面对「doc 可能被换掉」这件事。
 * 在挂载之前 await 一次，store 从出生起就是对的。
 *
 * 读失败也没关系：loadDoc 内部已经把「打不开 / 坏了 / 版本不认识」都吞成了
 * 兜底文档，这里拿到的一定是一份能用的画布。
 */
async function bootstrap(): Promise<void> {
  applyTheme(loadTheme());
  const backend = createDefaultBackend();
  // 项目清单 + 当前项目 + 它的文档/日志，一次读齐。
  //
  // 老版本只有一条 `doc:current`：`loadProjectState` 会当场把它迁移成
  // 列表里的第一个项目（内容复制到 `doc:<id>`，老 key 留着当备份），
  // 所以升级之后用户手上那张图不会丢。
  const state = await loadInitialWorkspace(backend, roomFromSearch(location.search) !== null);

  createRoot(container!).render(
    <StrictMode>
      <App
        backend={backend}
        initialDoc={state.doc}
        initialLog={state.log}
        initialChat={state.chat}
        restoredFrom={state.source}
        initialProjects={state.projects}
        initialProjectId={state.currentId}
      />
    </StrictMode>,
  );
}

void bootstrap();
