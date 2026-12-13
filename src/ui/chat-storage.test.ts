import { describe, expect, it } from 'vitest';
import { createMemoryBackend } from '../canvas/persistence';
import {
  CHAT_STORAGE_VERSION,
  chatKeyFor,
  loadChatState,
  nextBlockId,
  parseChatState,
  removeChatState,
  saveChatState,
  type PersistedChatState,
} from './chat-storage';

function sampleState(): PersistedChatState {
  return {
    version: CHAT_STORAGE_VERSION,
    turn: 2,
    blocks: [
      { kind: 'user', id: 1, turn: 1, text: '画一个流程图' },
      {
        kind: 'tools',
        id: 2,
        turn: 1,
        calls: [
          {
            callId: 'call-1',
            name: 'create_elements',
            title: '创建元素',
            arguments: { elements: [] },
            status: 'succeeded',
            result: { ok: true, data: null, patch: null, message: '已创建 3 个元素' },
          },
        ],
      },
      { kind: 'agent', id: 3, turn: 1, text: '已经画好了。' },
    ],
    messages: [
      { role: 'user', content: '画一个流程图' },
      { role: 'assistant', content: '已经画好了。' },
    ],
    history: [
      {
        id: 'exec-1',
        instruction: '画一个流程图',
        startedAt: '2026-12-01T00:00:00.000Z',
        finishedAt: '2026-12-01T00:00:01.000Z',
        status: 'done',
        toolCalls: [],
        patches: [],
      },
    ],
  };
}

describe('chat-storage · 对话与执行记录持久化', () => {
  it('按项目 id 分 key 存取，互不串线', async () => {
    const backend = createMemoryBackend();
    const stateA = sampleState();
    const stateB: PersistedChatState = {
      version: CHAT_STORAGE_VERSION,
      turn: 1,
      blocks: [{ kind: 'user', id: 1, turn: 1, text: '项目 B 的问题' }],
      messages: [{ role: 'user', content: '项目 B 的问题' }],
      history: [],
    };

    await saveChatState(backend, 'p-a', stateA);
    await saveChatState(backend, 'p-b', stateB);

    const loadedA = await loadChatState(backend, 'p-a');
    const loadedB = await loadChatState(backend, 'p-b');
    expect(loadedA?.blocks[0]).toEqual({ kind: 'user', id: 1, turn: 1, text: '画一个流程图' });
    expect(loadedB?.blocks[0]).toEqual({ kind: 'user', id: 1, turn: 1, text: '项目 B 的问题' });
    expect(loadedA?.history).toHaveLength(1);
    expect(loadedB?.history).toHaveLength(0);
  });

  it('删除项目记录后读不到旧对话', async () => {
    const backend = createMemoryBackend();
    await saveChatState(backend, 'p-a', sampleState());
    await removeChatState(backend, 'p-a');
    expect(await loadChatState(backend, 'p-a')).toBeNull();
  });

  it('恢复时把遗留的 running 状态收口，避免刷新后永远转圈', () => {
    const raw = sampleState();
    raw.blocks[1] = {
      kind: 'tools',
      id: 2,
      turn: 1,
      calls: [
        {
          callId: 'c1',
          name: 'create_elements',
          title: '创建元素',
          arguments: {},
          status: 'running',
        },
        {
          callId: 'c2',
          name: 'delete_elements',
          title: '删除元素',
          arguments: {},
          status: 'pending_approval',
        },
      ],
    };
    raw.history[0]!.status = 'running';

    const parsed = parseChatState(raw);
    expect(parsed).not.toBeNull();
    const toolsBlock = parsed!.blocks[1];
    expect(toolsBlock?.kind).toBe('tools');
    if (toolsBlock?.kind === 'tools') {
      expect(toolsBlock.calls[0]!.status).toBe('failed');
      expect(toolsBlock.calls[1]!.status).toBe('rejected');
    }
    expect(parsed!.history[0]!.status).toBe('aborted');
  });

  it('数据损坏或版本不认识时返回 null，不崩页面', async () => {
    const backend = createMemoryBackend({
      [chatKeyFor('broken')]: { version: 999, blocks: 'bad' },
    });
    expect(await loadChatState(backend, 'broken')).toBeNull();
    expect(parseChatState(null)).toBeNull();
    expect(parseChatState('oops')).toBeNull();
  });

  it('nextBlockId 返回已有最大 id，后续新建块不会撞 key', () => {
    expect(nextBlockId([])).toBe(0);
    expect(nextBlockId(sampleState().blocks)).toBe(3);
  });
});
