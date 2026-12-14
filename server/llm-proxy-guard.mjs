/**
 * `/llm` 动态代理的安全护栏（纯函数，可直接单元测试）。
 *
 * 目标：防止开发/预览服务器上的 `/llm` 代理沦为无限制开放代理（SSRF），
 * 同时保留对合法 OpenAI 兼容网关与显式开启后的本地网关（如 Ollama / fake-llm）的支持。
 */

const ALLOWED_METHODS = new Set(['GET', 'POST']);
const ALLOWED_ENDPOINTS = new Set(['/models', '/chat/completions', '/embeddings']);
const ALLOWED_FORWARD_HEADERS = new Set([
  'authorization',
  'content-type',
  'accept',
  'accept-encoding',
  'user-agent',
  'x-request-id',
]);

/** 解析 IPv4 四个八位组；不是纯 IPv4 返回 null。 */
function parseIpv4(host) {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

/** 从 IPv4-mapped IPv6（如 `::ffff:127.0.0.1` 或 `::ffff:7f00:1`）提取内嵌 IPv4。 */
function extractMappedIpv4(host) {
  const lower = host.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const rest = lower.slice('::ffff:'.length);
  const dotted = parseIpv4(rest);
  if (dotted !== null) return dotted;
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (hexMatch === null) return null;
  const hi = Number.parseInt(hexMatch[1], 16);
  const lo = Number.parseInt(hexMatch[2], 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

function classifyIpv4(nums) {
  const [a, b] = nums;
  if (a === 127) return 'loopback';
  if (a === 0) return 'reserved';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // CGNAT
  return 'public';
}

/**
 * 判定主机名是否属于受限目标（回环 / 内网 / 云元数据）。
 *
 * 返回 `null` 表示允许；返回字符串表示拦截原因。
 */
export function checkTargetHost(rawHost, options = {}) {
  const allowLocal = options.allowLocal === true;
  const allowedHosts = new Set(
    (options.allowedHosts ?? []).map((h) => h.trim().toLowerCase()).filter((h) => h !== ''),
  );

  // URL.hostname 对 IPv6 会保留方括号 `[::1]`，统一剥离。
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === '') return '代理目标缺少主机名';

  if (allowedHosts.has(host)) return null;

  // 显式回环主机名
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') {
    return allowLocal
      ? null
      : '已拦截回环地址代理（如需连接本地模型或假网关，请设置环境变量 LLM_PROXY_ALLOW_LOCAL=1）';
  }

  // 未指定地址
  if (host === '::' || host === '0:0:0:0:0:0:0:0') {
    return '已拦截保留地址代理';
  }

  // IPv4 或 IPv4-mapped IPv6
  const ipv4 = parseIpv4(host) ?? extractMappedIpv4(host);
  if (ipv4 !== null) {
    const kind = classifyIpv4(ipv4);
    if (kind === 'public') return null;
    if (kind === 'loopback') {
      return allowLocal
        ? null
        : '已拦截回环地址代理（如需连接本地模型或假网关，请设置环境变量 LLM_PROXY_ALLOW_LOCAL=1）';
    }
    return '已拦截内网或保留地址代理（如需放行指定主机，请配置 LLM_PROXY_ALLOWED_HOSTS）';
  }

  // 纯 IPv6 私网 / 链路本地（fc00::/7、fe80::/10）
  if (host.includes(':')) {
    const firstGroup = host.split(':')[0] ?? '';
    const head = Number.parseInt(firstGroup || '0', 16);
    if (!Number.isNaN(head)) {
      if ((head & 0xfe00) === 0xfc00 || (head & 0xffc0) === 0xfe80) {
        return '已拦截内网或链路本地 IPv6 地址代理';
      }
    }
  }

  return null;
}

/** 校验请求方法、转发后缀与目标地址，全部通过才返回上游 URL。 */
export function validateProxyRequest(params) {
  const method = (params.method ?? '').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return { ok: false, status: 405, message: `代理仅允许 GET / POST，收到 ${method || '未知方法'}` };
  }

  const rawSuffix = params.suffix ?? '/';
  const normalizedSuffix = rawSuffix.startsWith('/') ? rawSuffix : `/${rawSuffix}`;
  let suffixPath;
  try {
    // 只用于解析路径并阻止 `..` 路径穿越
    const parsedSuffix = new URL(normalizedSuffix, 'http://proxy.local');
    suffixPath = parsedSuffix.pathname.replace(/\/+$/u, '') || '/';
  } catch {
    return { ok: false, status: 400, message: `代理路径不合法：${rawSuffix}` };
  }

  if (!ALLOWED_ENDPOINTS.has(suffixPath)) {
    return {
      ok: false,
      status: 403,
      message: `代理仅放行 OpenAI 兼容接口（/models、/chat/completions、/embeddings），已拒绝：${suffixPath}`,
    };
  }

  const base = (params.targetBase ?? '').trim().replace(/\/+$/u, '');
  let upstream;
  try {
    upstream = new URL(`${base}${normalizedSuffix}`);
  } catch {
    return { ok: false, status: 400, message: `代理目标不合法：${base}` };
  }

  if (upstream.protocol !== 'http:' && upstream.protocol !== 'https:') {
    return { ok: false, status: 400, message: `不支持的代理协议：${upstream.protocol}` };
  }

  if (upstream.username !== '' || upstream.password !== '') {
    return { ok: false, status: 400, message: '代理目标不允许包含内嵌凭据' };
  }

  const hostBlock = checkTargetHost(upstream.hostname, {
    allowLocal: params.allowLocal,
    allowedHosts: params.allowedHosts,
  });
  if (hostBlock !== null) {
    return { ok: false, status: 403, message: hostBlock };
  }

  return { ok: true, upstream };
}

/** 只透传白名单请求头，剔除 Cookie / Origin / Hop-by-Hop 等头。 */
export function filterForwardHeaders(rawHeaders, upstreamHost) {
  const out = {};
  for (const [key, value] of Object.entries(rawHeaders ?? {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (ALLOWED_FORWARD_HEADERS.has(lower)) {
      out[lower] = value;
    }
  }
  out.host = upstreamHost;
  return out;
}
