/** 本地代理前缀。和 `vite.config.ts` 里的 `/llm` 对齐。 */
export const LLM_PROXY_BASE = '/llm';

/** 拼 URL。baseUrl 结尾的斜杠要吃掉，否则会拼出 `//chat/completions`。 */
export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/u, '');
  const tail = path.startsWith('/') ? path : `/${path}`;
  return `${base}${tail}`;
}

export interface UpstreamRequest {
  /** 实际要 fetch 的地址（同源 `/llm/...`，或用户填的相对路径）。 */
  url: string;
  /** 额外要带的请求头（完整地址时带 `X-LLM-Target`）。 */
  headers: Record<string, string>;
}

const ABSOLUTE_URL = /^https?:\/\//iu;

/**
 * 把「用户填的 baseUrl + 接口路径」变成一条真实请求。
 *
 * - **完整地址**（如 `https://api.deepseek.com/v1`）→ 走本地代理，带上
 *   `X-LLM-Target` 头，由 dev server 转发到那个地址 —— 浏览器只跟同源的
 *   `/llm` 说话，CORS 拦不到，换厂商/换 key 都不用改代码。
 * - **相对路径**（默认 `/llm`）→ 原样交给本地代理的默认目标（环境变量那套）。
 *
 * 这个函数是纯的：不发请求，只决定「打哪儿、带什么头」，方便单测。
 */
export function upstreamFor(baseUrl: string, path: string): UpstreamRequest {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '');
  if (trimmed === '') {
    return { url: joinUrl(LLM_PROXY_BASE, path), headers: {} };
  }
  if (ABSOLUTE_URL.test(trimmed)) {
    return { url: joinUrl(LLM_PROXY_BASE, path), headers: { 'x-llm-target': trimmed } };
  }
  return { url: joinUrl(trimmed, path), headers: {} };
}
