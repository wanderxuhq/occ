// test/integration.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttp } from 'node:http';
import { createServer } from '../src/server.js';

function startMockUpstream() {
  const seenHeaders = [];
  const server = createHttp((req, res) => {
    seenHeaders.push(req.headers);
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const toolCallId = `call_${Math.random().toString(36).slice(2)}`;
      if (parsed.stream) {
        res.setHeader('content-type', 'text/event-stream');
        const chunks = [
          `data: ${JSON.stringify({ id: 'c1', model: parsed.model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Let me look' }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: toolCallId, type: 'function', function: { name: 'read_file', arguments: '{"path"' } }] }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '":"/etc/hosts"}' } }] }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
          'data: [DONE]\n\n',
        ];
        res.write(chunks.join(''));
        res.end();
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          id: 'c2',
          model: parsed.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/chat/completions`, seenHeaders }));
  });
}

test('端到端：流式工具调用 + 认证透传', async () => {
  const upstream = await startMockUpstream();
  const app = createServer({ upstreamUrl: upstream.url, upstreamTimeoutMs: 5000, port: 0 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const port = app.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer upstream-key' },
      body: JSON.stringify({
        model: 'deepseek-v4-flash',
        max_tokens: 200,
        stream: true,
        system: 'You are helpful',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'read /etc/hosts' }] }],
        tools: [{ name: 'read_file', description: 'read', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }],
      }),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.match(text, /event: message_start/);
    assert.match(text, /event: content_block_start/);
    assert.match(text, /"type":"tool_use"/);
    assert.match(text, /"type":"input_json_delta"/);
    assert.match(text, /event: content_block_stop/);
    assert.match(text, /"stop_reason":"tool_use"/);
    assert.match(text, /"usage"/);
    assert.match(text, /event: message_stop/);
    assert.equal(upstream.seenHeaders[0]?.authorization, 'Bearer upstream-key');
  } finally {
    app.close();
    upstream.server.close();
  }
});

test('端到端：非流式响应', async () => {
  const upstream = await startMockUpstream();
  const app = createServer({ upstreamUrl: upstream.url, upstreamTimeoutMs: 5000, port: 0 });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const port = app.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.type, 'message');
    assert.equal(body.content[0].text, 'done');
    assert.equal(body.stop_reason, 'end_turn');
  } finally {
    app.close();
    upstream.server.close();
  }
});
