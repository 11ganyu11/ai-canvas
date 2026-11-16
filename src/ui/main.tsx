import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createDefaultBackend, loadDoc, loadLog } from '../canvas/persistence';
import { loadDemoDoc } from './demo-doc';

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
  const backend = createDefaultBackend();
  const restored = await loadDoc(backend, loadDemoDoc());
  // 操作日志也要恢复：它和文档是两个 key。不恢复的话，刷新一次
  // 「总结改动历史」就什么都说不出——而那张画布明明是被一点点改出来的。
  const restoredLog = await loadLog(backend);

  createRoot(container!).render(
    <StrictMode>
      <App
        backend={backend}
        initialDoc={restored.doc}
        initialLog={restoredLog}
        restoredFrom={restored.source}
      />
    </StrictMode>,
  );
}

void bootstrap();
