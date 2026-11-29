import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTOR_KEY,
  DEFAULT_ACTOR_NAME,
  MAX_ACTOR_NAME,
  actorIdFor,
  loadActorName,
  nameFromActor,
  normalizeActorName,
  saveActorName,
} from './identity';

/**
 * node 环境里没有 localStorage，存取的测试要自己搭一个。
 * 照抄 execution-mode.test.ts 的做法。
 */
function stubStorage(initial: Record<string, string> = {}, options: { throws?: boolean } = {}): Map<string, string> {
  const store = new Map(Object.entries(initial));
  vi.stubGlobal('sessionStorage', undefined); // Node 22+ 内置 sessionStorage，压掉避免跨用例残留
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => {
      if (options.throws === true) throw new Error('读不了');
      return store.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (options.throws === true) throw new Error('写不了');
      store.set(key, value);
    },
  });
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('normalizeActorName · 什么样的名字都能变成一个能用的署名', () => {
  it('前后空格去掉', () => {
    expect(normalizeActorName('  张三  ')).toBe('张三');
  });

  it('中间的连续空白压成一个空格 —— 不然日志里那一行的排版会歪', () => {
    expect(normalizeActorName('张   三')).toBe('张 三');
    expect(normalizeActorName('张\t\n三')).toBe('张 三');
  });

  it('太长就截断，不是报错', () => {
    expect(normalizeActorName('一二三四五六七八九十十一十二十三')).toHaveLength(MAX_ACTOR_NAME);
  });

  it('空字符串回落默认名，不是空署名', () => {
    // 空署名会让日志里出现「 · 3 次改动」，看起来像渲染坏了。
    expect(normalizeActorName('')).toBe(DEFAULT_ACTOR_NAME);
    expect(normalizeActorName('   ')).toBe(DEFAULT_ACTOR_NAME);
    expect(normalizeActorName(undefined)).toBe(DEFAULT_ACTOR_NAME);
    expect(normalizeActorName(123)).toBe(DEFAULT_ACTOR_NAME);
  });

  it('控制字符和换行会被换成空格 —— 它们能把日志那一行顶开', () => {
    // 换成一个空格而不是直接删掉：直接删会让「张\n三」变成「张三」，
    // 看着像是两个人重名了，实际是同一个名字里夹了个换行。
    expect(normalizeActorName('张\u0000三')).toBe('张 三');
    expect(normalizeActorName('张\n三')).toBe('张 三');
    expect(normalizeActorName('张\u001b[31m三')).toBe('张 [31m三');
  });
});

describe('actorIdFor / nameFromActor · 署名和 ActorId 互转', () => {
  it('署名拼成 user: 开头的 ActorId', () => {
    expect(actorIdFor('张三')).toBe('user:张三');
  });

  it('传进去的名字先过一遍规范化', () => {
    expect(actorIdFor('  张三  ')).toBe('user:张三');
    expect(actorIdFor('')).toBe(`user:${DEFAULT_ACTOR_NAME}`);
  });

  it('能从 ActorId 里取回署名', () => {
    expect(nameFromActor('user:张三')).toBe('张三');
  });

  it('不是 user: 开头的就原样返回 —— Agent 是 agent:local，别把它写成「local」', () => {
    expect(nameFromActor('agent:local')).toBe('agent:local');
    expect(nameFromActor('local')).toBe('local');
  });

  it('来回转一圈还是同一个名字', () => {
    for (const name of ['张三', '小李', DEFAULT_ACTOR_NAME]) {
      expect(nameFromActor(actorIdFor(name))).toBe(name);
    }
  });
});

describe('存和取 · 存储坏了也不能让界面起不来', () => {
  it('没存过就给默认名', () => {
    stubStorage();
    expect(loadActorName()).toBe(DEFAULT_ACTOR_NAME);
  });

  it('返回真正存下去的那个名字 —— 调用方要拿它去填 store.actor', () => {
    stubStorage();
    expect(saveActorName('  张三  ')).toBe('张三');
    expect(saveActorName('')).toBe(DEFAULT_ACTOR_NAME);
  });

  it('存了就读回来', () => {
    const store = stubStorage();
    saveActorName('张三');
    expect(store.get(ACTOR_KEY)).toBe('张三');
    expect(loadActorName()).toBe('张三');
  });

  it('别人往这个 key 里写了垃圾也不炸', () => {
    stubStorage({ [ACTOR_KEY]: '{{{不是字符串' });
    expect(loadActorName()).toBe('{{{不是字符串');
  });

  it('存储里放的是空白，回落默认名', () => {
    stubStorage({ [ACTOR_KEY]: '   ' });
    expect(loadActorName()).toBe(DEFAULT_ACTOR_NAME);
  });

  it('读的时候抛异常，回落默认名而不是崩掉整个界面', () => {
    stubStorage({}, { throws: true });
    expect(loadActorName()).toBe(DEFAULT_ACTOR_NAME);
  });

  it('写的时候抛异常，静默失败 —— 起个名字失败不该挡住用户画图', () => {
    stubStorage({}, { throws: true });
    expect(() => saveActorName('张三')).not.toThrow();
    // 存不下也要把「本来打算存的名字」还回去，否则界面和 store 会不一致。
    expect(saveActorName('张三')).toBe('张三');
  });
});

describe('署名是按标签页分开的 · 开两个窗口就是两个人', () => {
  /** 只搭 sessionStorage，localStorage 由 stubStorage 负责。 */
  function stubSession(initial: Record<string, string> = {}): Map<string, string> {
    const store = new Map(Object.entries(initial));
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    });
    return store;
  }

  it('这一页自己有名字，就用自己那份，不看 localStorage', () => {
    stubStorage({ [ACTOR_KEY]: '张三' });
    stubSession({ [ACTOR_KEY]: '李四' });
    expect(loadActorName()).toBe('李四');
  });

  it('自己没有名字时继承上一次那份，并且认领到这一页名下', () => {
    stubStorage({ [ACTOR_KEY]: '张三' });
    const session = stubSession({});
    expect(loadActorName()).toBe('张三');
    // 认领了：之后别的标签页改名，不会把这一页也改掉。
    expect(session.get(ACTOR_KEY)).toBe('张三');
  });

  it('两处都没有就是默认名', () => {
    stubStorage({});
    stubSession({});
    expect(loadActorName()).toBe(DEFAULT_ACTOR_NAME);
  });

  it('改名同时写这一页和「下次新开窗口时的默认名」', () => {
    const local = stubStorage({});
    const session = stubSession({});
    saveActorName('王五');
    expect(session.get(ACTOR_KEY)).toBe('王五');
    expect(local.get(ACTOR_KEY)).toBe('王五');
  });

  it('一个窗口改名，另一个窗口的署名不受影响', () => {
    stubStorage({ [ACTOR_KEY]: '张三' });
    const first = stubSession({ [ACTOR_KEY]: '张三' });
    const second = stubSession({ [ACTOR_KEY]: '李四' });
    // 第二个窗口改名 —— 它改的是自己的 sessionStorage 和 localStorage。
    saveActorName('李四');
    expect(second.get(ACTOR_KEY)).toBe('李四');
    // 第一个窗口自己存着「张三」，读出来还是张三。
    expect(first.get(ACTOR_KEY)).toBe('张三');
  });

  it('sessionStorage 根本不存在（node / 老浏览器）时照常工作', () => {
    stubStorage({ [ACTOR_KEY]: '张三' });
    vi.stubGlobal('sessionStorage', undefined);
    expect(loadActorName()).toBe('张三');
    expect(saveActorName('王五')).toBe('王五');
  });
});
