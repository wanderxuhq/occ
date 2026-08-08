// src/server.js
import { createServer as httpCreateServer } from 'node:http';

export class BodyTooLargeError extends Error {
  constructor() {
    super('request body too large');
    this.name = 'BodyTooLargeError';
  }
}
import { convertRequest } from './convert/request.js';
import { convertResponse } from './convert/response.js';
import { convertStream } from './convert/stream.js';
import { toAnthropicError, toAnthropicErrorFromBody } from './convert/errors.js';
import { parseSSE } from './sse.js';
import { callUpstream } from './upstream.js';

export function createServer(config) {
  return httpCreateServer(async (req, res) => {
    const { method, url } = req;
    const parsedUrl = new URL(url, 'http://localhost');

    if (method === 'GET' && parsedUrl.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (method !== 'POST' || parsedUrl.pathname !== '/v1/messages') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not found' } }));
      return;
    }

    let anthropicReq;
    try {
      anthropicReq = JSON.parse(await readBody(req, config.maxBodyBytes));
    } catch (err) {
      const tooLarge = err instanceof BodyTooLargeError;
      res.writeHead(tooLarge ? 413 : 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        type: 'error',
        error: {
          type: tooLarge ? 'request_too_large' : 'invalid_request_error',
          message: tooLarge ? 'Request body too large' : 'Invalid JSON body',
        },
      }));
      return;
    }

    let openaiReq;
    try {
      openaiReq = convertRequest(anthropicReq);
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: err.message } }));
      return;
    }

    const isStream = openaiReq.stream === true;
    const authorization = req.headers.authorization;

    let upstreamRes;
    try {
      upstreamRes = await callUpstream({
        upstreamUrl: config.upstreamUrl,
        authorization,
        xApiKey: req.headers['x-api-key'],
        body: openaiReq,
        stream: isStream,
        timeoutMs: config.upstreamTimeoutMs,
      });
    } catch (err) {
      const { statusCode, body } = toAnthropicError(err);
      res.writeHead(statusCode, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }

    if (!isStream) {
      try {
        const upstreamJson = await upstreamRes.json();
        // 部分兼容后端在 200 的 body 里返回 { error: {...} }，须识别而非当成功响应
        if (upstreamJson?.error != null) {
          const { statusCode, body } = toAnthropicErrorFromBody(upstreamJson.error);
          res.writeHead(statusCode, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(convertResponse(upstreamJson)));
        return;
      } catch {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'upstream returned invalid JSON' } }));
        return;
      }
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    let clientGone = false;
    res.on('error', () => {});
    req.on('close', () => {
      if (!res.writableEnded) {
        clientGone = true;
        try { upstreamRes.body?.cancel(); } catch { /* ignore */ }
      }
    });

    const messageId = `msg_${Date.now().toString(36)}`;
    const model = anthropicReq.model ?? '';

    res.write(formatSse('message_start', {
      type: 'message_start',
      message: {
        id: messageId,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }));

    try {
      let ended = false;
      for await (const evt of convertStream(sseDataIterator(parseSSE(upstreamRes.body)))) {
        if (evt.event === 'message_stop') {
          ended = true;
          res.write(formatSse('message_stop', { type: 'message_stop' }));
          res.end();
          return;
        }
        res.write(formatSse(evt.event, { type: evt.event, ...evt.data }));
      }
      if (!ended) {
        if (clientGone) {
          res.end();
        } else {
          res.write(formatSse('message_stop', { type: 'message_stop' }));
          res.end();
        }
      }
    } catch (err) {
      if (clientGone) {
        res.end();
        return;
      }
      res.write(formatSse('error', { type: 'error', error: { type: 'api_error', message: err.message } }));
      res.end();
    }
  });
}

// 把 parseSSE 的 {event, data} 解包为裸 data 字符串，匹配 convertStream 的输入契约
async function* sseDataIterator(parseIter) {
  for await (const evt of parseIter) {
    yield evt.data;
  }
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (err) => {
      if (done) return;
      done = true;
      req.off('data', onData);
      req.on('data', () => {}); // 丢弃剩余数据，让连接自然走完，客户端才能收到 413 响应
      req.resume();
      reject(err);
    };
    const onData = (c) => {
      size += c.length;
      if (maxBytes != null && size > maxBytes) {
        fail(new BodyTooLargeError());
        return;
      }
      chunks.push(c);
    };
    req.on('data', onData);
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function formatSse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
