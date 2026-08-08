// test/upstream.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { callUpstream, UpstreamError } from '../src/upstream.js';

function startMock() {
  const requests = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      requests.push({ url: req.url, headers: req.headers, body: data });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, requests }));
  });
}

test('转发请求：URL、认证头、JSON 体', async () => {
  const { server, port, requests } = await startMock();
  try {
    const res = await callUpstream({
      upstreamUrl: `http://127.0.0.1:${port}/chat/completions`,
      authorization: 'Bearer token123',
      body: { model: 'm', messages: [] },
      stream: false,
      timeoutMs: 5000,
    });
    assert.equal(res.status, 200);
    assert.equal(requests[0].url, '/chat/completions');
    assert.equal(requests[0].headers.authorization, 'Bearer token123');
    assert.equal(requests[0].headers['content-type'], 'application/json');
    assert.equal(JSON.parse(requests[0].body).model, 'm');
  } finally {
    server.close();
  }
});

test('无认证头时不发送 authorization', async () => {
  const { server, port, requests } = await startMock();
  try {
    await callUpstream({ upstreamUrl: `http://127.0.0.1:${port}/`, authorization: undefined, body: {}, stream: false, timeoutMs: 5000 });
    assert.equal(requests[0].headers.authorization, undefined);
  } finally {
    server.close();
  }
});

test('提供 xApiKey 时转发 x-api-key 头', async () => {
  const { server, port, requests } = await startMock();
  try {
    await callUpstream({
      upstreamUrl: `http://127.0.0.1:${port}/`,
      authorization: 'Bearer token123',
      xApiKey: 'sk-abc-123',
      body: {},
      stream: false,
      timeoutMs: 5000,
    });
    assert.equal(requests[0].headers['x-api-key'], 'sk-abc-123');
    assert.equal(requests[0].headers.authorization, 'Bearer token123');
  } finally {
    server.close();
  }
});
