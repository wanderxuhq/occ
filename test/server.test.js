// test/server.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createMock } from 'node:http';
import { createServer as createApp } from '../src/server.js';

async function startMockUpstream(handler) {
  const server = createMock((req, res) => handler(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}/chat/completions` };
}

function startApp(upstreamUrl, overrides = {}) {
  const server = createApp({ upstreamUrl, upstreamTimeoutMs: 5000, port: 0, ...overrides });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function post(port, path, body, headers = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('healthz 返回 ok', async () => {
  const { server, port } = await startApp('http://127.0.0.1:1/chat/completions');
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    server.close();
  }
});

test('非流式往返', async () => {
  const upstream = await startMockUpstream((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      id: 'chatcmpl-1',
      model: 'm',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }));
  });
  const { server, port } = await startApp(upstream.url);
  try {
    const res = await post(port, '/v1/messages', {
      model: 'claude-sonnet-5',
      max_tokens: 100,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    }, { authorization: 'Bearer key123' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.type, 'message');
    assert.equal(body.content[0].text, 'hi');
    assert.equal(body.role, 'assistant');
  } finally {
    server.close();
    upstream.server.close();
  }
});

test('流式往返', async () => {
  const upstream = await startMockUpstream((req, res) => {
    res.setHeader('content-type', 'text/event-stream');
    const chunks = [
      `data: ${JSON.stringify({ id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'he' }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'llo' }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
      'data: [DONE]\n\n',
    ];
    res.write(chunks.join(''));
    res.end();
  });
  const { server, port } = await startApp(upstream.url);
  try {
    const res = await post(port, '/v1/messages', {
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      stream: true,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const text = await res.text();
    assert.match(text, /event: message_start/);
    assert.match(text, /"stop_sequence":null/);
    assert.match(text, /event: content_block_start/);
    assert.match(text, /event: content_block_delta/);
    assert.match(text, /"type":"text_delta"/);
    assert.match(text, /event: message_stop/);
  } finally {
    server.close();
    upstream.server.close();
  }
});

test('后端 401 错误映射', async () => {
  const upstream = await startMockUpstream((req, res) => {
    res.statusCode = 401;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  });
  const { server, port } = await startApp(upstream.url);
  try {
    const res = await post(port, '/v1/messages', {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.type, 'error');
    assert.equal(body.error.message, 'Invalid API key');
  } finally {
    server.close();
    upstream.server.close();
  }
});

test('请求体超过 maxBodyBytes 返回 413', async () => {
  const upstream = await startMockUpstream((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      id: 'x',
      model: 'm',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }],
      usage: {},
    }));
  });
  const { server, port } = await startApp(upstream.url, { maxBodyBytes: 100 });
  try {
    const res = await post(port, '/v1/messages', { model: 'm', messages: [], big: 'x'.repeat(1000) });
    assert.equal(res.status, 413);
    const body = await res.json();
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'request_too_large');
  } finally {
    server.close();
    upstream.server.close();
  }
});

test('上游 200 但 body 含 error 字段时返回错误而非空消息', async () => {
  const upstream = await startMockUpstream((req, res) => {
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { message: 'upstream rejected', type: 'invalid_request_error' } }));
  });
  const { server, port } = await startApp(upstream.url);
  try {
    const res = await post(port, '/v1/messages', {
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'invalid_request_error');
    assert.equal(body.error.message, 'upstream rejected');
  } finally {
    server.close();
    upstream.server.close();
  }
});

test('image 块返回明确错误', async () => {
  const upstream = await startMockUpstream(() => {});
  const { server, port } = await startApp(upstream.url);
  try {
    const res = await post(port, '/v1/messages', {
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64' } }] }],
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.type, 'error');
    assert.match(body.error.message, /多模态/);
  } finally {
    server.close();
    upstream.server.close();
  }
});
