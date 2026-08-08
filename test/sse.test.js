// test/sse.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { parseSSE, dataToJSON } from '../src/sse.js';

async function collect(body) {
  const events = [];
  for await (const e of parseSSE(body)) events.push(e);
  return events;
}

test('解析标准 SSE：event + 多行 data', async () => {
  const body = Readable.from([
    'event: message\ndata: {"a":1}\ndata: {"b":2}\n\n',
    'data: [DONE]\n\n',
  ]);
  const events = await collect(body);
  assert.equal(events.length, 2);
  assert.equal(events[0].event, 'message');
  assert.equal(events[0].data, '{"a":1}\n{"b":2}');
  assert.equal(events[1].data, '[DONE]');
});

test('忽略注释行和空行', async () => {
  const body = Readable.from([': comment\nevent: e\ndata: x\n\n\n']);
  const events = await collect(body);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'e');
  assert.equal(events[0].data, 'x');
});

test('data 跨多个 chunk 累积', async () => {
  const body = Readable.from(['data: hello wo', 'rld\n\n']);
  const events = await collect(body);
  assert.equal(events[0].data, 'hello world');
});

test('dataToJSON 解析与 fallback', () => {
  assert.deepEqual(dataToJSON('{"a":1}'), { a: 1 });
  assert.equal(dataToJSON('not json', 'FB'), 'FB');
});
