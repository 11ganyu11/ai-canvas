/**
 * 跨机器同步的极小中继服务器。
 *
 * 只做一件事：**把一间屋子里的 patch 转发给屋子里的其他人。**
 * 不存的数据库、不做冲突合并、不看画布内容 —— 冲突策略仍然沿用契约第 5 条
 * （不锁，后写赢，两条都进日志）。少了这些，它才小到能一页看完。
 *
 * 为什么用 HTTP 轮询而不是 WebSocket：Node 自带 http，不用装任何依赖，
 * `node server/sync.mjs` 就能跑；几百毫秒的延迟对「两个人一起画同一张图」
 * 完全够用，而 WebSocket 要自己实现帧协议（或者多装一个包）。
 *
 *   node server/sync.mjs                  # 默认 5175
 *   SYNC_PORT=6000 node server/sync.mjs
 *
 * 接口：
 *   GET  /health                     → { ok, rooms, snapshots }
 *   POST /rooms/:room                ← { from, patch }  → { seq }
 *   GET  /rooms/:room?since=N        → { seq, messages: [{ seq, from, patch }] }
 *   GET  /rooms/:room/snapshot       → { doc, updatedAt } | 204
 *   PUT  /rooms/:room/snapshot       ← { doc }          → { ok, updatedAt }
 *
 * 关于快照：**中继自己不存文档**。快照交给 `snapshot-store.mjs`（Redis 或内存兜底），
 * 中继只是把请求转过去。所以中继依然可以随便重启、随便扩容 ——
 * 新进来的人先 `GET snapshot` 拿整张图，再靠 `?since=` 接后续的增量。
 */
import { createServer } from 'node:http';
import { parseSnapshot } from './snapshot-parse.mjs';
import { createSnapshotStore } from './snapshot-store.mjs';

const PORT = Number.parseInt(process.env.SYNC_PORT ?? '5175', 10);
/** 每间屋子最多留这么多条 —— 中继不该变成数据库。 */
const MAX_MESSAGES = 500;
/** 内存中最多保留的房间数 —— 防止随机房间名刷爆内存。 */
const MAX_ROOMS = 500;
/** 两个小时没人来的屋子直接扔掉。 */
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;
/** 单条 patch 请求体上限 2 MB。 */
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
/** 快照最大 4 MB —— 一张画布的 JSON 远到不了，超了就是有人在塞别的东西。 */
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

const snapshots = createSnapshotStore();

/** @type {Map<string, { seq: number; messages: Array<{ seq: number; from: string; patch: unknown }>; touched: number }>} */
const rooms = new Map();

function roomOf(name) {
  // 顺手清一遍过期的房间。只在 /health 里清的话，一个没人访问的中继
  // 会一直攒着旧房间。
  prune();
  let room = rooms.get(name);
  if (room === undefined) {
    if (rooms.size >= MAX_ROOMS) {
      // 超出房间上限时淘汰最久未活跃的一间
      let oldestName = null;
      let oldestTouched = Infinity;
      for (const [k, r] of rooms) {
        if (r.touched < oldestTouched) {
          oldestTouched = r.touched;
          oldestName = k;
        }
      }
      if (oldestName !== null) rooms.delete(oldestName);
    }
    room = { seq: 0, messages: [], touched: Date.now() };
    rooms.set(name, room);
  }
  room.touched = Date.now();
  return room;
}

function prune() {
  const now = Date.now();
  for (const [name, room] of rooms) {
    if (now - room.touched > ROOM_TTL_MS) rooms.delete(name);
  }
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  // PUT 是快照那条路（`PUT /rooms/:room/snapshot`）。少写这一个，浏览器就会在
  // 预检里把它挡掉 —— 而 curl 不预检，所以「本机用 curl 试是好的」这件事会骗人。
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'cache-control': 'no-store',
};

function send(res, status, body) {
  if (status === 204) {
    // RFC 9110: 204 No Content 不允许携带响应体。
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...CORS_HEADERS,
  });
  res.end(text);
}

/** 按字节收集请求体，避免多字节 UTF-8 中文跨 chunk 截断；超限立刻销毁连接。 */
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.length;
      if (bytes > maxBytes) {
        const err = new Error('body too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        fail(err);
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, bytes).toString('utf8'));
    });
    req.on('error', fail);
  });
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  } catch {
    send(res, 400, { error: '请求地址或 Host 头不合法' });
    return;
  }
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    send(res, 204);
    return;
  }

  if (path === '/health') {
    prune();
    send(res, 200, {
      ok: true,
      rooms: rooms.size,
      snapshots: snapshots.kind,
    });
    return;
  }

  const snapshotMatch = /^\/rooms\/([A-Za-z0-9_-]{1,64})\/snapshot$/.exec(path);
  if (snapshotMatch !== null) {
    const room = snapshotMatch[1];
    if (req.method === 'GET') {
      let raw = null;
      try {
        raw = await snapshots.get(room);
      } catch (error) {
        send(res, 503, { error: `快照存储不可用：${error instanceof Error ? error.message : String(error)}` });
        return;
      }
      if (raw === null || raw === undefined) {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        });
        res.end();
        return;
      }
      // 快照是别处写进来的字节，坏掉不该把整个中继打挂（JSON.parse 会抛）。
      const parsed = parseSnapshot(raw);
      if (parsed === null) {
        send(res, 500, { error: '这份快照不是合法 JSON，可能写了一半' });
        return;
      }
      send(res, 200, parsed);
      return;
    }

    if (req.method === 'PUT') {
      let body;
      try {
        body = JSON.parse(await readBody(req, MAX_SNAPSHOT_BYTES));
      } catch (error) {
        if (error?.code === 'PAYLOAD_TOO_LARGE') {
          send(res, 413, { error: '快照太大了' });
          return;
        }
        send(res, 400, { error: 'body must be json' });
        return;
      }
      const doc = body?.doc;
      // 只做「够不够像一张画布」的最低限度校验：真正严格的校验在客户端
      // （`parseDoc()`）。中继不认识画布的每一版结构，硬校验只会在升级时打架。
      if (
        typeof doc !== 'object' ||
        doc === null ||
        typeof doc.id !== 'string' ||
        !Array.isArray(doc.elements)
      ) {
        send(res, 400, { error: '需要 { doc }，doc 里至少要有 id 和 elements' });
        return;
      }
      const record = { doc, updatedAt: new Date().toISOString() };
      const raw = JSON.stringify(record);
      if (Buffer.byteLength(raw, 'utf8') > MAX_SNAPSHOT_BYTES) {
        send(res, 413, { error: '快照太大了' });
        return;
      }
      try {
        await snapshots.put(room, raw);
      } catch (error) {
        send(res, 503, { error: `快照存储不可用：${error instanceof Error ? error.message : String(error)}` });
        return;
      }
      send(res, 200, { ok: true, updatedAt: record.updatedAt });
      return;
    }

    send(res, 405, { error: 'method not allowed' });
    return;
  }

  const match = /^\/rooms\/([A-Za-z0-9_-]{1,64})$/.exec(path);
  if (match === null) {
    send(res, 404, { error: 'not found' });
    return;
  }
  const name = match[1];

  if (req.method === 'GET') {
    const room = roomOf(name);
    const since = Number.parseInt(url.searchParams.get('since') ?? '0', 10);
    const from = Number.isFinite(since) && since > 0 ? since : 0;
    send(res, 200, {
      seq: room.seq,
      messages: room.messages.filter((message) => message.seq > from),
    });
    return;
  }

  if (req.method === 'POST') {
    let body;
    try {
      body = JSON.parse(await readBody(req, MAX_PATCH_BYTES));
    } catch (error) {
      if (error?.code === 'PAYLOAD_TOO_LARGE') {
        send(res, 413, { error: '单条改动太大了' });
        return;
      }
      send(res, 400, { error: 'body must be json' });
      return;
    }
    if (typeof body?.from !== 'string' || body?.patch === undefined) {
      send(res, 400, { error: '需要 { from, patch }' });
      return;
    }
    const room = roomOf(name);
    room.seq += 1;
    room.messages.push({ seq: room.seq, from: body.from, patch: body.patch });
    if (room.messages.length > MAX_MESSAGES) room.messages.splice(0, room.messages.length - MAX_MESSAGES);
    send(res, 200, { seq: room.seq });
    return;
  }

  send(res, 405, { error: 'method not allowed' });
}

const server = createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    if (res.writableEnded) return;
    send(res, 500, { error: error instanceof Error ? error.message : '中继内部错误' });
  });
});

server.listen(PORT, () => {
  // 说清楚「这只是个中继」，免得有人以为它存了画布
  console.log(
    `[sync] 中继在 http://localhost:${PORT} 上跑着（房间 ${'`/rooms/<名字>`'} 只转发不存储；` +
      `快照存 ${snapshots.kind === 'redis' ? 'Redis' : '内存（重启就没了，配 REDIS_URL 可持久化）'}）`,
  );
});