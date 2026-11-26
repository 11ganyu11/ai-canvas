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
 *   GET  /health                     → { ok, rooms }
 *   POST /rooms/:room                ← { from, patch }  → { seq }
 *   GET  /rooms/:room?since=N        → { seq, messages: [{ seq, from, patch }] }
 */
import { createServer } from 'node:http';

const PORT = Number.parseInt(process.env.SYNC_PORT ?? '5175', 10);
/** 每间屋子最多留这么多条 —— 中继不该变成数据库。 */
const MAX_MESSAGES = 500;
/** 两个小时没人来的屋子直接扔掉。 */
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;

/** @type {Map<string, { seq: number; messages: Array<{ seq: number; from: string; patch: unknown }>; touched: number }>} */
const rooms = new Map();

function roomOf(name) {
  let room = rooms.get(name);
  if (room === undefined) {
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

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'cache-control': 'no-store',
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      // 单条 patch 不该这么大；超了直接掐断，别让人拿它塞满内存
      if (raw.length > 2_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    send(res, 204, {});
    return;
  }

  if (path === '/health') {
    prune();
    send(res, 200, { ok: true, rooms: rooms.size });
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
      body = JSON.parse(await readBody(req));
    } catch {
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
});

server.listen(PORT, () => {
  // 说清楚「这只是个中继」，免得有人以为它存了画布
  console.log(`[sync] 中继在 http://localhost:${PORT} 上跑着（房间 ${'`/rooms/<名字>`'}，只转发不存储）`);
});