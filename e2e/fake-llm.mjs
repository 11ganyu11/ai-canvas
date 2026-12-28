/**
 * 本地 OpenAI 兼容测试网关。验证 HTTP、SSE 和工具调用回执，不调用厂商模型。
 *
 * 用法：
 *   node e2e/fake-llm.mjs          # 监听 http://127.0.0.1:8788/v1
 *   PORT=9000 node e2e/fake-llm.mjs
 *
 * 然后在界面设置里：真实模型 / Base URL = http://127.0.0.1:8788/v1 / Key 随便填。
 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';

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

function handleRequest(req, res) {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');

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
                      elements: [{ type: 'shape', shape: 'rect', x: 180, y: 160, text: '工具调用成功' }],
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
              content: '本地测试网关已收到工具回执，矩形已创建。',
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
}

export async function startFakeLlm(port = 0) {
  const server = createServer(handleRequest);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startFakeLlm(Number(process.env.PORT ?? 8788));
  console.log(`假网关（OpenAI 兼容）已启动：http://127.0.0.1:${server.address().port}/v1`);
}
