import { describe, expect, it } from 'vitest';
// @ts-expect-error —— 中继是 .mjs（`node server/sync.mjs` 直接跑），没有类型声明
import { parseSnapshot } from '../../server/snapshot-parse.mjs';

describe('parseSnapshot · 坏掉的一半字节不该把中继打挂', () => {
  it('完整 JSON 原样读回来', () => {
    const doc = { schemaVersion: 1, id: 'doc-1', elements: [] };
    expect(parseSnapshot(JSON.stringify(doc))).toEqual(doc);
  });

  it('写了一半的 JSON 返回 null（调用方回 500，不是抛异常）', () => {
    expect(parseSnapshot('{"schemaVersion":1,"elements":[')).toBeNull();
  });

  it('空串 / 非字符串当成坏快照', () => {
    expect(parseSnapshot('')).toBeNull();
    expect(parseSnapshot(undefined)).toBeNull();
    expect(parseSnapshot(42)).toBeNull();
  });

  it('合法 JSON 但不是对象也不算数 —— 客户端会拿它当文档读', () => {
    expect(parseSnapshot('null')).toBeNull();
    expect(parseSnapshot('42')).toBeNull();
    expect(parseSnapshot('"文本"')).toBeNull();
    expect(parseSnapshot('[1,2,3]')).toBeNull();
  });
});