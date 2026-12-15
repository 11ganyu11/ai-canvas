import { describe, expect, it } from 'vitest';
import {
  CURRENT_PROJECT_KEY,
  DEFAULT_PROJECT_NAME,
  PROJECTS_KEY,
  docKeyFor,
  loadCurrentProjectId,
  loadProjectState,
  logKeyFor,
  makeProjectId,
  parseProjects,
  readProject,
  removeFromList,
  renameInList,
  renameProjectDocTitle,
  saveCurrentProjectId,
  sortForDisplay,
  touchInList,
  uniqueProjectName,
  writeProject,
  type ProjectMeta,
} from './projects';
import { CANVAS_DOC_KEY, createMemoryBackend } from './persistence';
import { createEmptyDoc, type CanvasDoc, type ShapeElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function meta(id: string, over: Partial<ProjectMeta> = {}): ProjectMeta {
  return { id, name: id, createdAt: AT, updatedAt: AT, elementCount: 0, ...over };
}

function shape(id: string, x = 0, y = 0): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 100,
    height: 60,
    rotation: 0,
    text: id,
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

function docWith(elements: CanvasDoc['elements'], title = '登录流程'): CanvasDoc {
  return { ...createEmptyDoc('doc-x', title), elements };
}

describe('makeProjectId · id 不能重复', () => {
  it('同一毫秒建两个也不撞', () => {
    let n = 0;
    const random = (): number => (n += 0.37);
    expect(makeProjectId(1000, random)).not.toBe(makeProjectId(1000, random));
  });

  it('长得像个 id，不进 url 里捣乱', () => {
    expect(makeProjectId(1, () => 0)).toMatch(/^p-[0-9a-z]+-[0-9a-z]{4}$/);
  });
});

describe('uniqueProjectName · 撞名了才往后数', () => {
  it('没人叫这个名字就用原名', () => {
    expect(uniqueProjectName([])).toBe(DEFAULT_PROJECT_NAME);
    expect(uniqueProjectName(['别的项目'])).toBe(DEFAULT_PROJECT_NAME);
  });

  it('重名了从 2 开始数', () => {
    expect(uniqueProjectName([DEFAULT_PROJECT_NAME])).toBe(`${DEFAULT_PROJECT_NAME} 2`);
    expect(uniqueProjectName([DEFAULT_PROJECT_NAME, `${DEFAULT_PROJECT_NAME} 2`])).toBe(
      `${DEFAULT_PROJECT_NAME} 3`,
    );
  });
});

describe('parseProjects · 清单坏了别把界面带走', () => {
  it('不是数组、空数组都当没有清单', () => {
    expect(parseProjects(undefined)).toBeNull();
    expect(parseProjects('nope')).toBeNull();
    expect(parseProjects([])).toBeNull();
  });

  it('坏一条只丢那一条，其它项目还在', () => {
    const list = parseProjects([
      meta('a'),
      { id: 'b' }, // 没有名字
      null,
      meta('c', { name: '项目 C' }),
    ]);
    expect(list?.map((item) => item.id)).toEqual(['a', 'c']);
  });

  it('id 重复只留第一条', () => {
    const list = parseProjects([meta('a', { name: '先来的' }), meta('a', { name: '后来的' })]);
    expect(list).toHaveLength(1);
    expect(list?.[0]?.name).toBe('先来的');
  });

  it('老数据没有元素数，当 0', () => {
    const list = parseProjects([{ id: 'a', name: 'a', createdAt: AT, updatedAt: AT }]);
    expect(list?.[0]?.elementCount).toBe(0);
  });
});

describe('清单的增删改', () => {
  it('改名会去掉首尾空格，空名字不生效', () => {
    const list = [meta('a'), meta('b')];
    expect(renameInList(list, 'a', '  流程  ')[0]?.name).toBe('流程');
    expect(renameInList(list, 'a', '   ')[0]?.name).toBe('a');
  });

  it('删除只删那一个', () => {
    expect(removeFromList([meta('a'), meta('b')], 'a').map((item) => item.id)).toEqual(['b']);
  });

  it('touch 只更新指定的项目', () => {
    const list = touchInList([meta('a'), meta('b')], 'b', { elementCount: 3, at: '2026-02-02' });
    expect(list[0]?.elementCount).toBe(0);
    expect(list[1]).toMatchObject({ elementCount: 3, updatedAt: '2026-02-02' });
  });
});

describe('sortForDisplay · 最近改的排最上面', () => {
  it('按时间倒序', () => {
    const list = [
      meta('old', { updatedAt: '2026-01-01T00:00:00.000Z' }),
      meta('new', { updatedAt: '2026-03-01T00:00:00.000Z' }),
      meta('mid', { updatedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    expect(sortForDisplay(list).map((item) => item.id)).toEqual(['new', 'mid', 'old']);
  });

  it('时间坏了沉底，不能排第一', () => {
    const list = [meta('bad', { updatedAt: '不是时间' }), meta('ok', { updatedAt: '2026-01-01' })];
    expect(sortForDisplay(list).map((item) => item.id)).toEqual(['ok', 'bad']);
  });
});

describe('当前项目 id · 存 localStorage，读不出来就当没有', () => {
  it('存进去读得回来', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string): string | null => map.get(key) ?? null,
      setItem: (key: string, value: string): void => void map.set(key, value),
    };
    saveCurrentProjectId('p-1', storage);
    expect(map.get(CURRENT_PROJECT_KEY)).toBe('p-1');
    expect(loadCurrentProjectId(storage)).toBe('p-1');
  });

  it('存储炸了也不抛', () => {
    const boom = {
      getItem: (): string | null => {
        throw new Error('隐私模式');
      },
      setItem: (): void => {
        throw new Error('隐私模式');
      },
    };
    expect(loadCurrentProjectId(boom)).toBeNull();
    expect(() => saveCurrentProjectId('p-1', boom)).not.toThrow();
  });
});

describe('loadProjectState · 老的单画布要平滑变成第一个项目', () => {
  it('老版本只有 doc:current：搬成项目，名字取文档标题', async () => {
    const backend = createMemoryBackend({
      [CANVAS_DOC_KEY]: docWith([shape('a')], '登录流程'),
    });
    const state = await loadProjectState(backend, docWith([], '示例'));
    expect(state.projects).toHaveLength(1);
    expect(state.projects[0]?.name).toBe('登录流程');
    expect(state.projects[0]?.elementCount).toBe(1);
    // 内容复制到了新 key，老 key 还在（当备份）
    expect(await backend.read(docKeyFor(state.currentId))).toBeTruthy();
    expect(await backend.read(CANVAS_DOC_KEY)).toBeTruthy();
    expect(state.doc.elements).toHaveLength(1);
  });

  it('文档没标题就用默认名', async () => {
    const backend = createMemoryBackend({ [CANVAS_DOC_KEY]: docWith([], '') });
    const state = await loadProjectState(backend, docWith([], '示例'));
    expect(state.projects[0]?.name).toBe(DEFAULT_PROJECT_NAME);
  });

  it('已经有清单：直接读当前项目', async () => {
    const backend = createMemoryBackend({
      [PROJECTS_KEY]: [meta('a', { name: '甲' }), meta('b', { name: '乙' })],
      [docKeyFor('b')]: docWith([shape('x')], '乙的画布'),
    });
    const state = await loadProjectState(backend, docWith([], '示例'));
    expect(state.currentId).toBe('a');
    expect(state.doc.elements).toHaveLength(0);
    expect(state.projects).toHaveLength(2);
  });

  it('清单还在、但当前项目的 doc 没了：给空画布，不给示例画布', async () => {
    const backend = createMemoryBackend({ [PROJECTS_KEY]: [meta('a')] });
    const state = await loadProjectState(backend, docWith([shape('sample')], '示例'));
    expect(state.doc.elements).toHaveLength(0);
  });
});

describe('readProject / writeProject', () => {
  it('写进去读得回来，而且读的是这个项目的 key', async () => {
    const backend = createMemoryBackend();
    await writeProject(backend, 'p-1', docWith([shape('a')]), []);
    expect(await backend.read(logKeyFor('p-1'))).toEqual([]);
    const read = await readProject(backend, meta('p-1'));
    expect(read.doc.elements).toHaveLength(1);
  });

  it('两个项目的文档互不覆盖', async () => {
    const backend = createMemoryBackend();
    await writeProject(backend, 'p-1', docWith([shape('a')]), []);
    await writeProject(backend, 'p-2', docWith([shape('b'), shape('c')]), []);
    expect((await readProject(backend, meta('p-1'))).doc.elements.map((el) => el.id)).toEqual(['a']);
    expect((await readProject(backend, meta('p-2'))).doc.elements).toHaveLength(2);
  });

  it('renameProjectDocTitle 会同步更新已落盘项目的文档标题', async () => {
    const backend = createMemoryBackend();
    await writeProject(backend, 'p-2', docWith([shape('b')], '旧名字'), []);
    await renameProjectDocTitle(backend, 'p-2', '  Q3 路线图  ');
    const read = await readProject(backend, meta('p-2', { name: 'Q3 路线图' }));
    expect(read.doc.title).toBe('Q3 路线图');
    expect(read.doc.elements).toHaveLength(1);
  });

  it('renameProjectDocTitle 遇到空白名或不存在的项目不会误写空文档', async () => {
    const backend = createMemoryBackend();
    await renameProjectDocTitle(backend, 'missing', '新名字');
    expect(await backend.read(docKeyFor('missing'))).toBeUndefined();
    await writeProject(backend, 'p-3', docWith([], '原名'), []);
    await renameProjectDocTitle(backend, 'p-3', '   ');
    expect((await readProject(backend, meta('p-3'))).doc.title).toBe('原名');
  });
});