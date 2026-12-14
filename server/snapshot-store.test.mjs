import { describe, expect, it } from 'vitest';
import {
  createMemorySnapshotStore,
  createRedisSnapshotStore,
  decodeReply,
} from './snapshot-store.mjs';

describe('snapshot-store · RESP 解析、内存上限与 Redis 断线重连', () => {
  it('decodeReply 拒绝非法的负长度或 NaN 长度', () => {
    expect(decodeReply(Buffer.from('$-5\r\n')).error).toBeInstanceOf(Error);
    expect(decodeReply(Buffer.from('$abc\r\n')).error).toBeInstanceOf(Error);
    expect(decodeReply(Buffer.from('*-2\r\n')).error).toBeInstanceOf(Error);
  });

  it('内存兜底存储达到 maxEntries 上限时自动淘汰最旧房间', async () => {
    const store = createMemorySnapshotStore({ maxEntries: 2, ttlSeconds: 120 });
    await store.put('r1', 'v1');
    await store.put('r2', 'v2');
    await store.put('r3', 'v3');

    expect(store.size()).toBe(2);
    expect(await store.get('r1')).toBeNull();
    expect(await store.get('r2')).toBe('v2');
    expect(await store.get('r3')).toBe('v3');
  });

  it('Redis 断线触发 onDisconnect 后会自动重连，且并发冷启动只建一条连接', async () => {
    let connectCount = 0;
    const disconnects = [];
    const store = createRedisSnapshotStore({
      url: 'redis://127.0.0.1:6379',
      connect: async (_url, opts) => {
        connectCount += 1;
        const seq = connectCount;
        disconnects.push(opts.onDisconnect);
        return {
          send: async () => `from-conn-${seq}`,
          close: () => {},
        };
      },
    });

    // 并发两次冷启动请求，应复用同一条建连 Promise
    const [a, b] = await Promise.all([store.get('room-a'), store.get('room-b')]);
    expect(connectCount).toBe(1);
    expect([a, b]).toEqual(['from-conn-1', 'from-conn-1']);

    // 模拟连接断开，下一次请求必须重新建连
    disconnects[0]();
    const afterReconnect = await store.get('room-a');
    expect(connectCount).toBe(2);
    expect(afterReconnect).toBe('from-conn-2');
  });
});
