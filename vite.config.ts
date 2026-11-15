import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 浏览器直连模型网关会被 CORS 挡下来（实测 `TypeError: Failed to fetch`），
 * 所以本地开一个转发：页面请求同源的 `/llm/chat/completions`，
 * 由这里转到真正的网关。
 *
 * 这样做还有两个好处：
 * 1. **API Key 不进代码库、不进配置文件** —— 它由浏览器放在 Authorization 头里，
 *    这个代理只是原样转发，服务端不存任何密钥。
 * 2. 换供应商只改一个环境变量，不用改代码：
 *    `LLM_PROXY_TARGET=https://api.openai.com LLM_PROXY_PREFIX=/v1 npm run dev`
 */
const LLM_TARGET = process.env['LLM_PROXY_TARGET'] ?? 'https://tokenhub.tencentmaas.com';
const LLM_PREFIX = process.env['LLM_PROXY_PREFIX'] ?? '/plan/v3';

const llmProxy = {
  '/llm': {
    target: LLM_TARGET,
    changeOrigin: true,
    secure: true,
    rewrite: (path: string): string => path.replace(/^\/llm/, LLM_PREFIX),
    // 流式回答可能想几十秒，别让代理先超时把连接掐了。
    timeout: 300_000,
    proxyTimeout: 300_000,
  },
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, open: false, proxy: llmProxy },
  preview: { port: 4173, open: false, proxy: llmProxy },
});
