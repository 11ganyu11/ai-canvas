import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { filterForwardHeaders, validateProxyRequest } from './server/llm-proxy-guard.mjs';

/**
 * `/llm` 动态转发。
 *
 * 浏览器只跟同源的 `/llm` 说话（CORS 拦不到），真正的上游由客户端在
 * `X-LLM-Target` 头里指定；没指定就用下面的默认网关。
 *
 * 安全护栏（见 `server/llm-proxy-guard.mjs`）：
 * - 仅放行 GET / POST 与 OpenAI 兼容端点（`/models`、`/chat/completions`、`/embeddings`）；
 * - 拦截回环、内网、云元数据等非公网地址（本地开发如需连假网关或 Ollama，设 `LLM_PROXY_ALLOW_LOCAL=1`；
 *   如需放行指定内网网关，设 `LLM_PROXY_ALLOWED_HOSTS=host1,host2`）；
 * - 仅白名单透传安全请求头，剔除 Cookie 等敏感头；
 * - 监听客户端断开事件，前端点击「停止」时立即销毁上游连接，避免泄漏与 Token 浪费。
 */
const LLM_TARGET = process.env['LLM_PROXY_TARGET'] ?? 'https://tokenhub.tencentmaas.com';
const LLM_PREFIX = process.env['LLM_PROXY_PREFIX'] ?? '/v1';
const DEFAULT_UPSTREAM = `${LLM_TARGET.replace(/\/+$/u, '')}${LLM_PREFIX}`;
const ALLOW_LOCAL_PROXY = process.env['LLM_PROXY_ALLOW_LOCAL'] === '1';
const ALLOWED_PROXY_HOSTS = (process.env['LLM_PROXY_ALLOWED_HOSTS'] ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter((item) => item !== '');
const UPSTREAM_TIMEOUT_MS = 120_000;

/** 逐跳头（hop-by-hop），不能原样透传给客户端。 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function forward(req: IncomingMessage, res: ServerResponse): void {
  const headerTarget = req.headers['x-llm-target'];
  const base =
    typeof headerTarget === 'string' && headerTarget.trim() !== ''
      ? headerTarget.trim().replace(/\/+$/u, '')
      : DEFAULT_UPSTREAM;

  // connect 挂载在 `/llm` 时已经把前缀剥掉了，这里 req.url 是 `/chat/completions`。
  const checked = validateProxyRequest({
    method: req.method,
    suffix: req.url ?? '/',
    targetBase: base,
    allowLocal: ALLOW_LOCAL_PROXY,
    allowedHosts: ALLOWED_PROXY_HOSTS,
  });

  if (!checked.ok) {
    res.statusCode = checked.status;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end(checked.message);
    return;
  }

  const upstream = checked.upstream;
  const isHttps = upstream.protocol === 'https:';
  const requestFn = isHttps ? httpsRequest : httpRequest;
  const reqHeaders = filterForwardHeaders(req.headers, upstream.host);

  const proxyReq = requestFn(
    {
      protocol: upstream.protocol,
      hostname: upstream.hostname,
      port: upstream.port || (isHttps ? 443 : 80),
      path: `${upstream.pathname}${upstream.search}`,
      method: req.method,
      headers: reqHeaders,
    },
    (proxyRes) => {
      const resHeaders: Record<string, string | string[] | undefined> = { ...proxyRes.headers };
      for (const name of HOP_BY_HOP) delete resHeaders[name];
      res.writeHead(proxyRes.statusCode ?? 502, resHeaders);
      proxyRes.pipe(res);
    },
  );

  proxyReq.setTimeout(UPSTREAM_TIMEOUT_MS, () => {
    proxyReq.destroy(new Error('上游网关响应超时'));
  });

  // 前端中止流式请求（点击「停止」或关闭页面）时立即掐断上游，避免继续消耗 Token。
  const abortUpstream = () => {
    if (!res.writableEnded) proxyReq.destroy();
  };
  req.on('aborted', abortUpstream);
  res.on('close', abortUpstream);

  proxyReq.on('error', (error) => {
    if (res.writableEnded) return;
    if (res.headersSent) {
      res.end();
      return;
    }
    res.statusCode = 502;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end(`代理失败：${error.message}`);
  });

  req.pipe(proxyReq);
}

/** 同一套转发同时装到 dev 和 preview 上 —— 两个入口都要能跑。 */
function llmProxyPlugin(): Plugin {
  return {
    name: 'llm-dynamic-proxy',
    configureServer(server) {
      server.middlewares.use('/llm', forward);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/llm', forward);
    },
  };
}

export default defineConfig({
  plugins: [react(), llmProxyPlugin()],
  server: { port: 5173, open: false },
  preview: { port: 4173, open: false },
});
