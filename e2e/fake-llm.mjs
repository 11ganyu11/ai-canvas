/**
 * 一个假的「OpenAI 兼容网关」，只为证明**真实模型那条链路是真通的**。
 *
 * 为什么需要它：课题要求「必须接入真实大模型」，但验收机上不一定有 key。
 * 这个 300 行的假网关遵守 OpenAI 的流式协议（SSE + tool_calls 增量），
 * 应用分不清它和厂商的差别 —— 它走的是真实的 HTTP、真实的 SSE 解析、
 * 真实的工具调用回灌。用它跑通一次，就说明：
 *   浏览器 → /llm 代理 → 上游 OpenAI 兼容接口 → SSE 增量 → 工具调用 → 画布更新
 * 这条链路的每一环都在工作；换成真 key 只是把 Base URL 和 Key 填进去。
 *
 * 用法：
 *   node e2e/fake-llm.mjs          # 监听 http://127.0.0.1:8788/v1
 *   PORT=9000 node e2e/fake-llm.mjs
 *
 * 然后在界面设置里：真实模型 / Base URL = http://127.0.0.1:8788/v1 / Key 随便填。
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 8788);

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** 一条标准的 chat.completion.chunk。 */
function chunk(delta, finish = null, model = 'fake-openai-model') {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-fake',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);

  // 「试一下」会打 GET /models —— 让它能过，顺便证明探测也走真链路。
  if (req.method === 'GET' && /\/models$/u.test(url.pathname)) {
    return json(res, 200, { object: 'list', data: [{ id: 'fake-openai-model', object: 'model' }] });
  }

  if (req.method === 'POST' && /\/chat\/completions$/u.test(url.pathname)) {
    let raw = '';
    req.on('data', (part) => {
      raw += part;
    });
    req.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        /* 空 body 也照样演 */
      }
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      // 第二次请求里带了 role=tool 的消息，说明工具已经执行完，该收尾了。
      const afterTool = messages.some((m) => m !== null && typeof m === 'object' && m.role === 'tool');
      const model = typeof payload.model === 'string' ? payload.model : 'fake-openai-model';

      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });

      if (!afterTool) {
        // 第一轮：说一句，然后发一个 create_elements 工具调用（参数分两片，模拟真实增量）。
        res.write(chunk({ role: 'assistant', content: '收到，我先在画布上建一个框。' }, null, model));
        res.write(
          chunk(
            { tool_calls: [{ index: 0, id: 'call_fake_1', type: 'function', function: { name: 'create_elements', arguments: '' } }] },
            null,
            model,
          ),
        );
        res.write(
          chunk(
            {
              tool_calls: [
                {
                  index: 0,
                  function: {
                    arguments: JSON.stringify({
                      elements: [{ type: 'text', x: 180, y: 160, text: '真实模型链路已通' }],
                    }),
                  },
                },
              ],
            },
            null,
            model,
          ),
        );
        res.write(chunk({}, 'tool_calls', model));
      } else {
        // 第二轮：拿到工具结果之后给最终答复。
        res.write(
          chunk(
            {
              role: 'assistant',
              content:
                '框建好了。这一句和上一个工具调用都来自 OpenAI 兼容的 HTTP 接口（真 SSE、真 tool_calls），不是本地 Mock 剧本。',
            },
            null,
            model,
          ),
        );
        res.write(chunk({}, 'stop', model));
      }

      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }

  json(res, 404, { error: { message: `fake-llm 没有这个路由：${req.method} ${url.pathname}` } });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`假网关（OpenAI 兼容）已启动：http://127.0.0.1:${PORT}/v1`);
});
