import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';

/**
 * `/llm` 动态转发。
 *
 * 浏览器只跟同源的 `/llm` 说话（CORS 拦不到），真正的上游由客户端在
 * `X-LLM-Target` 头里指定；没指定就用下面的默认网关。
 *
 * 为什么值得多写这层：换 key、换套餐、换厂商时端点都不一样
 * （`/v1` vs `/plan/v3`，`tokenhub.tencentmaas.com` vs `api.deepseek.com`…）。
 * 把上游做成**请求头里的数据**之后，用户在设置面板改 Base URL 就能通，
 * 不用再改代码、也不用重启。
 *
 * 安全边界不变：API Key 还是浏览器放在 Authorization 头里，代理只原样转发，
 * 服务端不存任何密钥。
 */
const LLM_TARGET = process.env['LLM_PROXY_TARGET'] ?? 'https://tokenhub.tencentmaas.com';
const LLM_PREFIX = process.env['LLM_PROXY_PREFIX'] ?? '/v1';
const DEFAULT_UPSTREAM = `${LLM_TARGET.replace(/\/+$/u, '')}${LLM_PREFIX}`;

/** 逐跳头（hop-by-hop），不能原样透传给对端。 */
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
  const suffix = req.url ?? '/';

  let upstream: URL;
  try {
    upstream = new URL(`${base}${suffix.startsWith('/') ? '' : '/'}${suffix}`);
  } catch {
    res.statusCode = 400;
    res.end(`代理目标不合法：${base}`);
    return;
  }

  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    res.statusCode = 400;
    res.end(`不支持的代理协议：${upstream.protocol}`);
    return;
  }

  const isHttps = upstream.protocol === 'https:';
  const requestFn = isHttps ? httpsRequest : httpRequest;

  const reqHeaders: Record<string, string | string[] | undefined> = { ...req.headers };
  delete reqHeaders['x-llm-target'];
  delete reqHeaders['host'];
  for (const name of HOP_BY_HOP) delete reqHeaders[name];
  reqHeaders['host'] = upstream.host;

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

  proxyReq.on('error', (error) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.statusCode = 502;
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
