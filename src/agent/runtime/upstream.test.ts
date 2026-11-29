import { describe, expect, it } from 'vitest';
import { LLM_PROXY_BASE, joinUrl, upstreamFor } from './upstream';

describe('upstreamFor · 完整地址走本地代理，相对路径原样走', () => {
  it('完整地址 → /llm + X-LLM-Target', () => {
    const result = upstreamFor('https://api.deepseek.com/v1', '/chat/completions');
    expect(result.url).toBe('/llm/chat/completions');
    expect(result.headers['x-llm-target']).toBe('https://api.deepseek.com/v1');
  });

  it('相对路径 /llm → 原样，不带目标头', () => {
    const result = upstreamFor('/llm', '/chat/completions');
    expect(result.url).toBe('/llm/chat/completions');
    expect(result.headers).toEqual({});
  });

  it('空 baseUrl → 回落默认代理', () => {
    expect(upstreamFor('', '/chat/completions').url).toBe('/llm/chat/completions');
    expect(upstreamFor('   ', '/chat/completions').url).toBe('/llm/chat/completions');
  });

  it('完整地址结尾的斜杠会被吃掉，目标头是规范化后的地址', () => {
    const result = upstreamFor('https://api.deepseek.com/v1/', '/models');
    expect(result.headers['x-llm-target']).toBe('https://api.deepseek.com/v1');
  });

  it('http 和 https 都算完整地址', () => {
    expect(upstreamFor('http://localhost:8000/v1', '/chat/completions').headers['x-llm-target']).toBe(
      'http://localhost:8000/v1',
    );
  });

  it('LLM_PROXY_BASE 和 vite 的 /llm 对齐', () => {
    expect(LLM_PROXY_BASE).toBe('/llm');
  });

  it('joinUrl 吃掉 baseUrl 结尾的斜杠', () => {
    expect(joinUrl('https://a.test/v1///', '/chat/completions')).toBe(
      'https://a.test/v1/chat/completions',
    );
    expect(joinUrl('/llm', 'models')).toBe('/llm/models');
  });
});
