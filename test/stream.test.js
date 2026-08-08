// test/stream.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertStream } from '../src/convert/stream.js';

async function toEvents(chunks) {
  const out = [];
  for await (const e of convertStream(chunks)) out.push(e);
  return out;
}

test('纯文本流', async () => {
  const chunks = [
    { id: 'chatcmpl-1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: 'hel' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const types = events.map((e) => e.event);
  assert.deepEqual(types, ['content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.equal(events[0].data.content_block.type, 'text');
  assert.equal(events[0].data.index, 0);
  assert.equal(events[1].data.delta.type, 'text_delta');
  assert.equal(events[1].data.delta.text, 'hel');
  assert.equal(events[2].data.delta.text, 'lo');
  const md = events.find((e) => e.event === 'message_delta');
  assert.equal(md.data.delta.stop_reason, 'end_turn');
  assert.equal(md.data.delta.stop_sequence, null);
});

test('工具调用流：arguments 碎片 + 按 index 识别', async () => {
  const chunks = [
    { id: 'chatcmpl-2', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"/a"}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const start = events.find((e) => e.event === 'content_block_start');
  assert.equal(start.data.content_block.type, 'tool_use');
  assert.equal(start.data.content_block.id, 'call_1');
  assert.equal(start.data.content_block.name, 'read_file');
  const deltas = events.filter((e) => e.event === 'content_block_delta');
  assert.equal(deltas.length, 2);
  assert.equal(deltas[0].data.delta.type, 'input_json_delta');
  assert.equal(deltas[0].data.delta.partial_json, '{"pa');
  assert.equal(deltas[1].data.delta.partial_json, 'th":"/a"}');
  const md = events.find((e) => e.event === 'message_delta');
  assert.equal(md.data.delta.stop_reason, 'tool_use');
});

test('文本与工具调用共享 content block 序号，文本在工具后重开', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'first' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: 'second' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const starts = events.filter((e) => e.event === 'content_block_start');
  assert.equal(starts[0].data.index, 0);
  assert.equal(starts[1].data.index, 1);
  const textDeltas = events.filter((e) => e.event === 'content_block_delta' && e.data.delta.type === 'text_delta');
  assert.equal(textDeltas[0].data.index, 0);
  assert.equal(textDeltas[1].data.index, 2);
});

test('usage 块合并进 message_delta', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const md = events.find((e) => e.event === 'message_delta');
  assert.deepEqual(md.data.usage, { input_tokens: 5, output_tokens: 3 });
});

test('独立 include_usage 块（choices 为空）合并进 message_delta', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 7, completion_tokens: 4 } },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const md = events.find((e) => e.event === 'message_delta');
  assert.equal(md.data.delta.stop_reason, 'end_turn');
  assert.deepEqual(md.data.usage, { input_tokens: 7, output_tokens: 4 });
});

test('流中出现 error chunk 时转 event:error 并终止', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] },
    { error: { type: 'overloaded_error', message: 'Overloaded' } },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const errEvent = events.find((e) => e.event === 'error');
  assert.ok(errEvent, '应发出 error 事件');
  assert.equal(errEvent.data.type, 'error');
  assert.equal(errEvent.data.error.type, 'overloaded_error');
  assert.equal(errEvent.data.error.message, 'Overloaded');
  // error 后不再发 message_delta / message_stop
  const last = events[events.length - 1];
  assert.equal(last.event, 'error');
});

test('usage 块早到（内容块未关）时 message_delta 仍排在 content_block_stop 之后', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] },
    { choices: [], usage: { prompt_tokens: 3, completion_tokens: 1 } }, // usage 块在 finish 前早到
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const mdIdx = events.findIndex((e) => e.event === 'message_delta');
  const lastStopIdx = [...events.keys()].reverse().find((i) => events[i].event === 'content_block_stop');
  assert.ok(mdIdx !== -1, '应发出 message_delta');
  assert.ok(lastStopIdx !== -1 && mdIdx > lastStopIdx, 'message_delta 必须排在最后一个 content_block_stop 之后');
  const md = events[mdIdx];
  assert.deepEqual(md.data.usage, { input_tokens: 3, output_tokens: 1 });
});

test('error chunk 前已开的内容块先关闭再发 error', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: null }] },
    { error: { type: 'overloaded_error', message: 'Overloaded' } },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const types = events.map((e) => e.event);
  assert.deepEqual(types, ['content_block_start', 'content_block_delta', 'content_block_stop', 'error']);
  const errEvent = events[events.length - 1];
  assert.equal(errEvent.event, 'error');
  assert.equal(errEvent.data.error.type, 'overloaded_error');
});

test('流中 error chunk 无 error 字段时用默认 api_error', async () => {
  const chunks = [
    { error: { message: 'boom' } },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const errEvent = events.find((e) => e.event === 'error');
  assert.equal(errEvent.data.error.type, 'api_error');
  assert.equal(errEvent.data.error.message, 'boom');
});

test('流自然结束（无 [DONE] 无 finish_reason）时补发 content_block_stop', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'partial' }, finish_reason: null }] },
  ];
  const events = await toEvents(chunks);
  const types = events.map((e) => e.event);
  // 先关掉未完成的内容块，再补 message_delta，保证事件序列完整
  assert.deepEqual(types, ['content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta']);
  const md = events.find((e) => e.event === 'message_delta');
  assert.equal(md.data.delta.stop_reason, 'end_turn');
});

test('文本-工具-文本交错时 content_block_stop 按升序发出', async () => {
  const chunks = [
    { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'first' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{}' } }] }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: 'second' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    '[DONE]',
  ];
  const events = await toEvents(chunks);
  const stops = events.filter((e) => e.event === 'content_block_stop').map((e) => e.data.index);
  assert.deepEqual(stops, [0, 1, 2]); // 文本0早停 → 工具1 → 文本2，收尾按 [1,2] 升序
  const md = events.find((e) => e.event === 'message_delta');
  assert.equal(md.data.delta.stop_reason, 'end_turn');
  assert.equal(md.data.delta.stop_sequence, null);
});
