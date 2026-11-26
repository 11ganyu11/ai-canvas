import { createServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

// 服务端是零依赖的 .mjs，直接按路径引进来 —— 它本身不该藏在 src 之外测不到。
const store = await import('../../server/snapshot-store.mjs');
const { createMemorySnapshotStore, createRedisSnapshotStore, decodeReply, encodeCommand, snapshotKey } = store;

const openSockets: Socket[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const socket of openSockets.splice(0)) socket.destroy();
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

/** 一个只说 RESP2 的假 Redis：够测 GET / SET / AUTH 就够。 */
async function fakeRedis(): Promise<{ port: number; data: Map<string, string>; commands: string[][] }> {
  const data = new Map<string, string>();
  const commands: string[][] = [];
  const server = createServer((socket) => {
    openSockets.push(socket);
    let pending: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer | string) => {
      const piece = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      pending = Buffer.concat([pending, piece]);
      for (;;) {
        const decoded = decodeReply(pending);
        if (decoded.need === true || decoded.rest === undefined) break;
        pending = Buffer.from(decoded.rest);
        if (decoded.error !== undefined) continue;
        const args = (decoded.value as string[]).map((item) => String(item));
        commands.push(args);
        const [name, key, value] = args;
        const upper = String(name).toUpperCase();
        if (upper === 'AUTH') {
          socket.write('+OK\r\n');
        } else if (upper === 'SET') {
          data.set(String(key), String(value));
          socket.write('+OK\r\n');
        } else if (upper === 'GET') {
          const found = data.get(String(key));
          if (found === undefined) socket.write('$-1\r\n');
          else socket.write(`$${Buffer.byteLength(found)}\r\n${found}\r\n`);
        } else {
          socket.write('-ERR unknown command\r\n');
        }
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { port, data, commands };
}

describe('RESP 编解码', () => {
  it('命令按字节长度编码，中文不会算错', () => {
    const buffer = encodeCommand(['SET', 'k', '画布']);
    expect(buffer.toString('utf8')).toBe('*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$6\r\n画布\r\n');
  });

  it('能解简单字符串 / 整数 / 批量字符串', () => {
    expect(decodeReply(Buffer.from('+OK\r\n')).value).toBe('OK');
    expect(decodeReply(Buffer.from(':42\r\n')).value).toBe(42);
    const bulk = decodeReply(Buffer.from('$5\r\nhello\r\n'));
    expect(bulk.value).toBe('hello');
    expect(bulk.rest?.length ?? 0).toBe(0);
  });

  it('批量字符串为 null 时给出 null（键不存在）', () => {
    expect(decodeReply(Buffer.from('$-1\r\n')).value).toBeNull();
  });

  it('错误回复变成 Error，不当成正常值', () => {
    const decoded = decodeReply(Buffer.from('-ERR nope\r\n'));
    expect(decoded.error?.message).toContain('nope');
  });

  it('数组（MGET 之类）也能解', () => {
    const decoded = decodeReply(Buffer.from('*2\r\n$1\r\na\r\n$1\r\nb\r\n'));
    expect(decoded.value).toEqual(['a', 'b']);
  });

  it('数据还没收全时说「还要等」，不能猜半个值出来', () => {
    expect(decodeReply(Buffer.from('$10\r\nabc')).need).toBe(true);
    expect(decodeReply(Buffer.from('*2\r\n$1\r\na\r\n')).need).toBe(true);
  });

  it('不认识的类型直接报错 —— 静默跳过会让人以为命令成功了', () => {
    expect(decodeReply(Buffer.from('?weird\r\n')).error?.message).toContain('不认识的回复类型');
  });
});

describe('内存兜底', () => {
  it('存进去能读出来', async () => {
    const memory = createMemorySnapshotStore();
    await memory.put('demo', '{"doc":1}');
    expect(await memory.get('demo')).toBe('{"doc":1}');
    expect(memory.kind).toBe('memory');
  });

  it('没存过的房间返回 null', async () => {
    expect(await createMemorySnapshotStore().get('nobody')).toBeNull();
  });
});

describe('Redis 快照存储', () => {
  it('key 按房间分开', () => {
    expect(snapshotKey('demo')).toBe('canvas:room:demo:snapshot');
  });

  it('put 写的是带过期时间的 SET，get 读得回来', async () => {
    const redis = await fakeRedis();
    const client = createRedisSnapshotStore({ url: `redis://127.0.0.1:${redis.port}`, ttlSeconds: 120 });
    try {
      await client.put('demo', '{"doc":1}');
      expect(await client.get('demo')).toBe('{"doc":1}');
      const set = redis.commands.find((command) => String(command[0]).toUpperCase() === 'SET');
      expect(set?.[1]).toBe('canvas:room:demo:snapshot');
      expect(set?.slice(3)).toEqual(['EX', '120']);
    } finally {
      await client.close();
    }
  });

  it('房间里没有快照时返回 null', async () => {
    const redis = await fakeRedis();
    const client = createRedisSnapshotStore({ url: `redis://127.0.0.1:${redis.port}` });
    try {
      expect(await client.get('empty')).toBeNull();
    } finally {
      await client.close();
    }
  });

  it('配了密码就先 AUTH', async () => {
    const redis = await fakeRedis();
    const client = createRedisSnapshotStore({
      url: `redis://127.0.0.1:${redis.port}`,
      password: 's3cret',
    });
    try {
      await client.get('demo');
      expect(String(redis.commands[0]?.[0]).toUpperCase()).toBe('AUTH');
      expect(redis.commands[0]?.[1]).toBe('s3cret');
    } finally {
      await client.close();
    }
  });

  it('中文内容字节数算对，不会被截断', async () => {
    const redis = await fakeRedis();
    const client = createRedisSnapshotStore({ url: `redis://127.0.0.1:${redis.port}` });
    try {
      const value = JSON.stringify({ doc: { title: '用户登录流程图', elements: [] } });
      await client.put('中文房间', value);
      expect(await client.get('中文房间')).toBe(value);
    } finally {
      await client.close();
    }
  });
});