// test/response.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertResponse, mapFinishReason, convertUsage } from '../src/convert/response.js';

test('纯文本响应', () => {
  const openai = {
    id: 'chatcmpl-1',
    model: 'deepseek-v4-flash',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hello' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  };
  const out = convertResponse(openai);
  assert.equal(out.type, 'message');
  assert.equal(out.role, 'assistant');
  assert.equal(out.content[0].type, 'text');
  assert.equal(out.content[0].text, 'hello');
  assert.equal(out.stop_reason, 'end_turn');
  assert.equal(out.usage.input_tokens, 10);
  assert.equal(out.usage.output_tokens, 5);
  assert.equal(out.model, 'deepseek-v4-flash');
  assert.equal(out.stop_sequence, null);
});

test('工具调用响应', () => {
  const openai = {
    id: 'chatcmpl-2',
    model: 'm',
    choices: [{
      index: 0,
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'read_file', arguments: '{"path":"/a"}' },
        }],
      },
    }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  };
  const out = convertResponse(openai);
  assert.equal(out.stop_reason, 'tool_use');
  assert.equal(out.content[0].type, 'tool_use');
  assert.equal(out.content[0].id, 'call_1');
  assert.equal(out.content[0].name, 'read_file');
  assert.deepEqual(out.content[0].input, { path: '/a' });
});

test('arguments 解析失败 → input 空对象', () => {
  const openai = {
    id: 'x',
    model: 'm',
    choices: [{
      index: 0,
      finish_reason: 'tool_calls',
      message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: '{bad json' } }] },
    }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  };
  const out = convertResponse(openai);
  assert.deepEqual(out.content[0].input, {});
});

test('mapFinishReason 映射', () => {
  assert.equal(mapFinishReason('stop'), 'end_turn');
  assert.equal(mapFinishReason('tool_calls'), 'tool_use');
  assert.equal(mapFinishReason('function_call'), 'tool_use');
  assert.equal(mapFinishReason('length'), 'max_tokens');
  assert.equal(mapFinishReason('content_filter'), 'refusal');
  assert.equal(mapFinishReason('stop_sequence'), 'stop_sequence');
  assert.equal(mapFinishReason('model_context_window_exceeded'), 'model_context_window_exceeded');
  assert.equal(mapFinishReason('weird'), 'end_turn');
});

test('convertUsage 含缓存命中映射', () => {
  const u = convertUsage({ prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 });
  assert.equal(u.input_tokens, 100);
  assert.equal(u.output_tokens, 20);
  assert.equal(u.cache_read_input_tokens, 80);
});
