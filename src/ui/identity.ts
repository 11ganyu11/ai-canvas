import type { ActorId } from '../types/canvas';

/**
 * 你是谁。
 *
 * 为什么需要这个：操作日志里每条 patch 都带 `actor`，但在此之前它一直是写死的
 * `'user:local'` —— 同一台电脑上不管谁在改，日志都长一个样。于是「Agent 观察
 * 多人变化并解释谁改了什么」这件事根本无从谈起：**画布上根本没有「谁」**。
 *
 * 这里给的是一份很轻的身份：存在 localStorage 里的一个署名。它不验证、不联网、
 * 不防冒充 —— 一个人换个名字就能变成另一个人。这是刻意的：我们做的是**区分**，
 * 不是**认证**，而区分在演示里是看得见的（开两个窗口，两份日志）。
 *
 * 纯存取，不认识 React，也不认识 store。
 */

export const ACTOR_KEY = 'ai-canvas.actor.v1';

/** 没起名字时的默认用户昵称 —— 日志里读作「我 · 3 次改动」最自然。 */
export const DEFAULT_ACTOR_NAME = '我';

/** 署名上限。日志那一行放不下更长的，而且长名字会把「3 次改动」挤出去。 */
export const MAX_ACTOR_NAME = 12;

export function normalizeActorName(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_ACTOR_NAME;

  const cleaned = raw
    // 控制字符（含换行、制表）先换成空格，再把连续空白压成一个 ——
    // 留着它们能把日志那一行的排版顶开。
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  if (cleaned === '') return DEFAULT_ACTOR_NAME;
  return cleaned.slice(0, MAX_ACTOR_NAME);
}

export function actorIdFor(name: string): ActorId {
  return `user:${normalizeActorName(name)}`;
}

/**
 * 从 ActorId 取回署名。
 *
 * 只认 `user:` 开头的 —— Agent 的 actor 是 `agent:local`，
 * 把它当成「一个人叫 local」会让日志里多出一个不存在的人。
 */
export function nameFromActor(actor: ActorId): string {
  return actor.startsWith('user:') ? actor.slice('user:'.length) : actor;
}

/** 读一份存储；不存在、被禁、或者抛异常都返回 null。 */
function readKey(storage: () => Storage | undefined): string | null {
  try {
    const found = storage();
    if (found === undefined) return null;
    return found.getItem(ACTOR_KEY);
  } catch {
    return null;
  }
}

function sessionOf(): Storage | undefined {
  return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
}

function localOf(): Storage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage;
}

/**
 * 读出这个标签页的署名。
 *
 * **先看 sessionStorage**：一个标签页一份，所以开两个窗口可以一个叫「张三」
 * 一个叫「李四」—— 这正是演示「两个人同时改一张画布」需要的。
 * 自己没有的话就照 localStorage 里那份（新标签页继承上次的名字，不用每次重起），
 * 并且**立刻认领到自己名下**：之后别的标签页改名，不会把这一页也改掉。
 */
export function loadActorName(): string {
  const own = readKey(sessionOf);
  if (own !== null) return normalizeActorName(own);

  const inherited = readKey(localOf);
  if (inherited === null) return DEFAULT_ACTOR_NAME;

  const name = normalizeActorName(inherited);
  try {
    sessionOf()?.setItem(ACTOR_KEY, name);
  } catch {
    // 认领不了就算了，至少这一页读出来的名字是对的。
  }
  return name;
}

/**
 * 存下名字，并**返回真正生效的那个**（已规范化）。
 *
 * 返回值的用处：调用方要拿它去 `store.setActor(actorIdFor(名字))`。
 * 自己再调一次 `normalizeActorName` 也能得到同样的结果，但那等于把
 * 「名字长什么样」这件事拆到两个地方各算一遍 —— 迟早会不一致。
 * 存储写不进去时也照样返回，**界面和 store 该一致还是得一致**。
 *
 * 同时写两处：sessionStorage 是这一页的署名，localStorage 是「下次新开一个
 * 窗口时默认叫什么」。已经开着的别的标签页不受影响（它们各自有一份）。
 */
export function saveActorName(name: string): string {
  const normalized = normalizeActorName(name);
  try {
    sessionOf()?.setItem(ACTOR_KEY, normalized);
  } catch {
    // 存不下就存不下，下次打开又是默认名，不该因此报错。
  }
  try {
    localOf()?.setItem(ACTOR_KEY, normalized);
  } catch {
    // 同上。
  }
  return normalized;
}
