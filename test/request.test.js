// test/request.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertRequest, UnsupportedContentError } from '../src/convert/request.js';

test('system 字符串 → 首条 system 消息', () => {
  const req = { model: 'm', system: 'sys', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };
  const out = convertRequest(req);
  assert.equal(out.messages[0].role, 'system');
  assert.equal(out.messages[0].content, 'sys');
});

test('system 数组 → 拼接文本，丢弃 cache_control', () => {
  const req = {
    model: 'm',
    system: [
      { type: 'text', text: 'a', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'b' },
    ],
    messages: [],
  };
  const out = convertRequest(req);
  assert.equal(out.messages[0].content, 'ab');
});

test('user 多文本块合并为字符串', () => {
  const req = {
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }],
  };
  const out = convertRequest(req);
  assert.equal(out.messages[0].role, 'user');
  assert.equal(out.messages[0].content, 'ab');
});

test('user image 块 → 抛 UnsupportedContentError', () => {
  const req = {
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64' } }] }],
  };
  assert.throws(() => convertRequest(req), UnsupportedContentError);
});

test('tool_result 内容含 image 块 → 抛 UnsupportedContentError', () => {
  const req = {
    model: 'm',
    messages: [{
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'call_1',
        content: [
          { type: 'text', text: 'ok' },
          { type: 'image', source: { type: 'base64', data: 'x' } },
        ],
      }],
    }],
  };
  assert.throws(() => convertRequest(req), UnsupportedContentError);
});

test('user tool_result → role=tool 消息', () => {
  const req = {
    model: 'm',
    messages: [{
      role: 'user',
      content: [{
        type: 'tool_result',
        tool_use_id: 'call_1',
        content: [{ type: 'text', text: 'result text' }],
      }],
    }],
  };
  const out = convertRequest(req);
  assert.equal(out.messages[0].role, 'tool');
  assert.equal(out.messages[0].tool_call_id, 'call_1');
  assert.equal(out.messages[0].content, 'result text');
});

test('user 消息 text 与 tool_result 混排时 tool 消息排在 user 文本之前', () => {
  const req = {
    model: 'm',
    messages: [
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: '/a' } }],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: '顺便看下这个' },
          { type: 'tool_result', tool_use_id: 'call_1', content: 'file content' },
        ],
      },
    ],
  };
  const out = convertRequest(req);
  assert.equal(out.messages[1].role, 'tool');
  assert.equal(out.messages[1].tool_call_id, 'call_1');
  assert.equal(out.messages[2].role, 'user');
  assert.equal(out.messages[2].content, '顺便看下这个');
});

test('并行工具调用：assistant 多 tool_use 跟随同序 tool 响应', () => {
  const req = {
    model: 'm',
    messages: [
      {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'call_1', name: 'f1', input: {} },
          { type: 'tool_use', id: 'call_2', name: 'f2', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: 'r1' },
          { type: 'tool_result', tool_use_id: 'call_2', content: 'r2' },
        ],
      },
    ],
  };
  const out = convertRequest(req);
  assert.equal(out.messages[0].role, 'assistant');
  assert.equal(out.messages[0].tool_calls.length, 2);
  assert.equal(out.messages[1].role, 'tool');
  assert.equal(out.messages[1].tool_call_id, 'call_1');
  assert.equal(out.messages[2].role, 'tool');
  assert.equal(out.messages[2].tool_call_id, 'call_2');
});

test('assistant 文本与 tool_use → content + tool_calls', () => {
  const req = {
    model: 'm',
    messages: [{
      role: 'assistant',
      content: [
        { type: 'text', text: 'thinking' },
        { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: '/a' } },
      ],
    }],
  };
  const out = convertRequest(req);
  assert.equal(out.messages[0].content, 'thinking');
  assert.equal(out.messages[0].tool_calls.length, 1);
  assert.equal(out.messages[0].tool_calls[0].id, 'call_1');
  assert.equal(out.messages[0].tool_calls[0].type, 'function');
  assert.equal(out.messages[0].tool_calls[0].function.name, 'read_file');
  assert.equal(out.messages[0].tool_calls[0].function.arguments, JSON.stringify({ path: '/a' }));
});

test('tools 转换 + cache_control 剥离', () => {
  const req = {
    model: 'm',
    messages: [],
    tools: [{
      name: 'read_file',
      description: '读文件',
      input_schema: { type: 'object', properties: { path: { type: 'string' } } },
      cache_control: { type: 'ephemeral' },
    }],
  };
  const out = convertRequest(req);
  assert.equal(out.tools[0].type, 'function');
  assert.equal(out.tools[0].function.name, 'read_file');
  assert.equal(out.tools[0].function.description, '读文件');
  assert.deepEqual(out.tools[0].function.parameters, { type: 'object', properties: { path: { type: 'string' } } });
  assert.equal(out.tools[0].cache_control, undefined);
});

test('tool_choice 映射：any → required', () => {
  const req = { model: 'm', messages: [], tool_choice: { type: 'any' } };
  assert.equal(convertRequest(req).tool_choice, 'required');
});

test('tool_choice 映射：tool+name → function', () => {
  const req = { model: 'm', messages: [], tool_choice: { type: 'tool', name: 'read_file' } };
  assert.deepEqual(convertRequest(req).tool_choice, { type: 'function', function: { name: 'read_file' } });
});

test('tool_choice 映射：auto → auto', () => {
  const req = { model: 'm', messages: [], tool_choice: { type: 'auto' } };
  assert.equal(convertRequest(req).tool_choice, 'auto');
});

test('stop_sequences → stop；stream 加 stream_options', () => {
  const req = { model: 'm', messages: [], stop_sequences: ['x'], stream: true };
  const out = convertRequest(req);
  assert.deepEqual(out.stop, ['x']);
  assert.deepEqual(out.stream_options, { include_usage: true });
});

test('top_k 透传给 OpenAI', () => {
  const req = { model: 'm', messages: [], top_k: 5 };
  assert.equal(convertRequest(req).top_k, 5);
});

test('剥离 Anthropic 专属字段并透传 model', () => {
  const req = { model: 'claude-sonnet-5', messages: [], metadata: { a: 1 }, thinking: { type: 'enabled' }, service_tier: 'x' };
  const out = convertRequest(req);
  assert.equal(out.model, 'claude-sonnet-5');
  assert.equal(out.metadata, undefined);
  assert.equal(out.thinking, undefined);
  assert.equal(out.service_tier, undefined);
});
