/**
 * 房间快照的存储层。
 *
 * 分工是刻意的：**中继只转发、不存文档；快照单独存一份。**
 * 这样中继保持无状态 —— 重启、扩容、随便换台机器都不会丢手里的东西，
 * 而「进房间先看到整张图」由快照接口负责。
 *
 * 两种实现：
 * - `createRedisSnapshotStore` —— 生产用法。只用到 `GET` / `SET ... EX` / `PING` 三个命令，
 *   所以这里手写了一个极简 RESP2 客户端，**不装任何依赖**（这个项目从第一天起就是零运行时依赖）。
 * - `createMemorySnapshotStore` —— 没配 `REDIS_URL` 时的兜底。**只适合本机演示**：
 *   进程一重启快照就没了，多开一台也共享不到。
 *
 * 环境变量：
 *   REDIS_URL=redis://127.0.0.1:6379
 *   REDIS_PASSWORD=...            （可选）
 *   SNAPSHOT_TTL_SECONDS=7200     （可选，默认两小时没人动就过期）
 */

const KEY_PREFIX = 'canvas:room:';
const DEFAULT_TTL_SECONDS = 2 * 60 * 60;

export function snapshotKey(room) {
  return `${KEY_PREFIX}${room}:snapshot`;
}

/* ------------------------------------------------------------ Redis ---- */

/**
 * 把一条命令编码成 RESP2 数组（`*2\r\n$3\r\nGET\r\n$5\r\nhello\r\n`）。
 * 二进制安全的关键是**按字节长度**写，不是按字符数。
 */
export function encodeCommand(args) {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    const text = String(arg);
    parts.push(`$${Buffer.byteLength(text)}\r\n${text}\r\n`);
  }
  return Buffer.from(parts.join(''), 'utf8');
}

/**
 * 从缓冲区里切出一条完整回复。切不出来（还没收全）返回 `{ need: true }`。
 * 只实现本项目用到的几种类型，剩下的按「不认识就报错」处理 ——
 * 静默跳过会让人以为命令成功了。
 */
export function decodeReply(buffer) {
  if (buffer.length === 0) return { need: true };
  const marker = String.fromCharCode(buffer[0]);
  const lineEnd = buffer.indexOf('\r\n');
  if (lineEnd === -1) return { need: true };
  const line = buffer.subarray(1, lineEnd).toString('utf8');

  if (marker === '+') return { value: line, rest: buffer.subarray(lineEnd + 2) };
  if (marker === '-') return { error: new Error(line), rest: buffer.subarray(lineEnd + 2) };
  if (marker === ':') return { value: Number.parseInt(line, 10), rest: buffer.subarray(lineEnd + 2) };

  if (marker === '$') {
    const length = Number.parseInt(line, 10);
    if (!Number.isFinite(length) || length < -1) {
      return { error: new Error(`非法的 bulk 长度：${line}`), rest: buffer.subarray(lineEnd + 2) };
    }
    if (length === -1) return { value: null, rest: buffer.subarray(lineEnd + 2) };
    const start = lineEnd + 2;
    const end = start + length;
    if (buffer.length < end + 2) return { need: true };
    return { value: buffer.subarray(start, end).toString('utf8'), rest: buffer.subarray(end + 2) };
  }

  if (marker === '*') {
    const count = Number.parseInt(line, 10);
    if (!Number.isFinite(count) || count < -1) {
      return { error: new Error(`非法的数组长度：${line}`), rest: buffer.subarray(lineEnd + 2) };
    }
    if (count === -1) return { value: null, rest: buffer.subarray(lineEnd + 2) };
    let rest = buffer.subarray(lineEnd + 2);
    const items = [];
    for (let i = 0; i < count; i += 1) {
      const next = decodeReply(rest);
      if (next.need === true) return { need: true };
      if (next.error !== undefined) return next;
      items.push(next.value);
      rest = next.rest;
    }
    return { value: items, rest };
  }

  return { error: new Error(`不认识的回复类型：${marker}`) };
}

/**
 * 极简 RESP2 客户端。只支持「一条命令一个回复」的用法，够本项目的三个命令用。
 * 断线时立刻 reject 全部挂起请求并通知上层清理引用，下一次调用自动重连。
 */
async function connectRedis(url, options) {
  const parsed = new URL(url);
  const isTls = parsed.protocol === 'rediss:';
  const host = parsed.hostname === '' ? '127.0.0.1' : parsed.hostname;
  const port = parsed.port === '' ? 6379 : Number.parseInt(parsed.port, 10);
  const socket = isTls
    ? (await import('node:tls')).connect({ host, port, servername: host })
    : (await import('node:net')).createConnection({ host, port });

  const queue = [];
  let pending = Buffer.alloc(0);
  let failure = null;
  let disconnected = false;

  const failAll = (error) => {
    if (failure === null) failure = error;
    while (queue.length > 0) queue.shift().reject(failure);
    if (!disconnected) {
      disconnected = true;
      options.onDisconnect?.();
    }
  };

  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      const decoded = decodeReply(pending);
      if (decoded.need === true) break;
      pending = decoded.rest ?? Buffer.alloc(0);
      const waiter = queue.shift();
      if (waiter === undefined) break;
      if (decoded.error !== undefined) waiter.reject(decoded.error);
      else waiter.resolve(decoded.value);
    }
  });

  socket.on('error', (error) => failAll(error));
  socket.on('end', () => failAll(new Error('Redis 连接已由对端关闭')));
  socket.on('close', () => failAll(new Error('Redis 连接已断开')));

  await new Promise((resolve, reject) => {
    const readyEvent = isTls ? 'secureConnect' : 'connect';
    const onReady = () => {
      socket.off('error', onError);
      socket.off('close', onClose);
      resolve();
    };
    const onError = (err) => {
      socket.off(readyEvent, onReady);
      socket.off('close', onClose);
      reject(err);
    };
    const onClose = () => {
      socket.off(readyEvent, onReady);
      socket.off('error', onError);
      reject(new Error('Redis 建连前连接已关闭'));
    };
    socket.once(readyEvent, onReady);
    socket.once('error', onError);
    socket.once('close', onClose);
  });

  const send = (args) =>
    new Promise((resolve, reject) => {
      if (failure !== null) {
        reject(failure);
        return;
      }
      queue.push({ resolve, reject });
      socket.write(encodeCommand(args));
    });

  const password =
    options.password !== undefined && options.password !== ''
      ? options.password
      : parsed.password !== ''
        ? decodeURIComponent(parsed.password)
        : '';
  if (password !== '') {
    await send(['AUTH', password]);
  }

  return {
    send,
    close() {
      socket.end();
    },
  };
}

export function createRedisSnapshotStore(options = {}) {
  const url = options.url;
  const ttlSeconds = Math.max(60, options.ttlSeconds ?? DEFAULT_TTL_SECONDS);
  const connectFn = options.connect ?? connectRedis;
  let client = null;
  let connecting = null;

  const getClient = async () => {
    if (client !== null) return client;
    if (connecting === null) {
      connecting = connectFn(url, {
        password: options.password,
        onDisconnect: () => {
          client = null;
        },
      })
        .then((connected) => {
          client = connected;
          return connected;
        })
        .finally(() => {
          connecting = null;
        });
    }
    return await connecting;
  };

  return {
    kind: 'redis',
    async get(room) {
      const c = await getClient();
      return await c.send(['GET', snapshotKey(room)]);
    },
    async put(room, value) {
      const c = await getClient();
      await c.send(['SET', snapshotKey(room), value, 'EX', String(ttlSeconds)]);
    },
    async close() {
      const active = client;
      client = null;
      active?.close();
    },
  };
}

/* ---------------------------------------------------------- 内存兜底 ---- */

const DEFAULT_MAX_MEMORY_ENTRIES = 500;

export function createMemorySnapshotStore(options = {}) {
  const ttlMs = Math.max(60_000, (options.ttlSeconds ?? DEFAULT_TTL_SECONDS) * 1000);
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_MEMORY_ENTRIES);
  /** @type {Map<string, { value: string; expiresAt: number }>} */
  const entries = new Map();

  const live = (entry) => entry !== undefined && entry.expiresAt > Date.now();

  const evictIfNeeded = () => {
    const now = Date.now();
    for (const [k, v] of entries) {
      if (v.expiresAt <= now) entries.delete(k);
    }
    while (entries.size >= maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
  };

  return {
    kind: 'memory',
    async get(room) {
      const entry = entries.get(room);
      if (!live(entry)) {
        entries.delete(room);
        return null;
      }
      return entry.value;
    },
    async put(room, value) {
      // 更新已有键时不触发多余淘汰；先删再插维持 LRU/FIFO 顺序
      entries.delete(room);
      evictIfNeeded();
      entries.set(room, { value, expiresAt: Date.now() + ttlMs });
    },
    async close() {
      entries.clear();
    },
    /** 调试用：现在存了几个房间。 */
    size() {
      return entries.size;
    },
  };
}

/**
 * 按环境变量挑一个实现。**没配 `REDIS_URL` 就用内存**，
 * 但要把这件事说出来 —— 否则演示跨机器同步时会遇到「为什么对面的图没出现」。
 */
export function createSnapshotStore(env = process.env) {
  const url = env.REDIS_URL;
  if (url === undefined || url.trim() === '') {
    return createMemorySnapshotStore({ ttlSeconds: readTtl(env) });
  }
  return createRedisSnapshotStore({
    url: url.trim(),
    password: env.REDIS_PASSWORD,
    ttlSeconds: readTtl(env),
  });
}

function readTtl(env) {
  const raw = env.SNAPSHOT_TTL_SECONDS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_TTL_SECONDS;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TTL_SECONDS;
}