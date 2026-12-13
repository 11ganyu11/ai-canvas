import { useEffect, useState } from 'react';
import { elapsedLabel } from './wait-timer';

/**
 * 运行中的等待读数：每秒刷新一次。
 *
 * 只用 `since` 的首次值做基准（后续变化来自新一轮 pump 的重新挂载），
 * 计时器在卸载时清掉，避免多轮对话后留下孤立的 interval。
 */
export function WaitTimer({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="chat-wait" aria-live="off">
      {elapsedLabel(now - since)}
    </span>
  );
}
