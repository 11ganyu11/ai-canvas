import { describe, expect, it } from 'vitest';
import { checkTargetHost, filterForwardHeaders, validateProxyRequest } from './llm-proxy-guard.mjs';

describe('llm-proxy-guard · /llm 动态代理 SSRF 防护', () => {
  it('允许公网 OpenAI 兼容端点（/models、/chat/completions、/embeddings）', () => {
    for (const suffix of ['/models', '/chat/completions', '/embeddings']) {
      const res = validateProxyRequest({
        method: suffix === '/models' ? 'GET' : 'POST',
        suffix,
        targetBase: 'https://api.deepseek.com/v1',
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.upstream.href).toBe(`https://api.deepseek.com/v1${suffix}`);
      }
    }
  });

  it('拒绝非白名单端点与非法 HTTP 方法', () => {
    expect(
      validateProxyRequest({
        method: 'DELETE',
        suffix: '/models',
        targetBase: 'https://api.deepseek.com/v1',
      }),
    ).toMatchObject({ ok: false, status: 405 });

    expect(
      validateProxyRequest({
        method: 'GET',
        suffix: '/latest/meta-data/',
        targetBase: 'https://api.deepseek.com/v1',
      }),
    ).toMatchObject({ ok: false, status: 403 });

    expect(
      validateProxyRequest({
        method: 'POST',
        suffix: '/../admin',
        targetBase: 'https://api.deepseek.com/v1',
      }),
    ).toMatchObject({ ok: false, status: 403 });
  });

  it('默认拦截回环地址、私网段、云元数据与 IPv4-mapped IPv6', () => {
    const blocked = [
      'localhost',
      '127.0.0.1',
      '127.0.1.1',
      '[::1]',
      '0.0.0.0',
      '169.254.169.254',
      '10.0.0.1',
      '172.16.0.5',
      '192.168.1.10',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      'fe80::1',
      'fc00::1',
    ];
    for (const host of blocked) {
      expect(checkTargetHost(host)).not.toBeNull();
    }
  });

  it('开启 allowLocal 后仅放行回环地址，私网与元数据仍被拦截', () => {
    expect(checkTargetHost('127.0.0.1', { allowLocal: true })).toBeNull();
    expect(checkTargetHost('localhost', { allowLocal: true })).toBeNull();
    expect(checkTargetHost('[::1]', { allowLocal: true })).toBeNull();
    expect(checkTargetHost('169.254.169.254', { allowLocal: true })).not.toBeNull();
    expect(checkTargetHost('10.0.0.2', { allowLocal: true })).not.toBeNull();
  });

  it('配置 allowedHosts 白名单可显式放行指定主机', () => {
    expect(checkTargetHost('10.0.0.2', { allowedHosts: ['10.0.0.2'] })).toBeNull();
  });

  it('filterForwardHeaders 剔除 Cookie / Origin 等头，只保留白名单并重写 host', () => {
    const filtered = filterForwardHeaders(
      {
        authorization: 'Bearer sk-123',
        'content-type': 'application/json',
        cookie: 'session=secret',
        origin: 'http://localhost:5173',
        'x-llm-target': 'https://api.deepseek.com/v1',
      },
      'api.deepseek.com',
    );
    expect(filtered).toEqual({
      authorization: 'Bearer sk-123',
      'content-type': 'application/json',
      host: 'api.deepseek.com',
    });
  });
});
