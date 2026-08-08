# occ — OpenAI ⇄ Anthropic 格式转换服务器 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建一个零依赖的 Node.js 本地服务器，把 Claude Code 的 Anthropic Messages API 请求翻译成 OpenAI Chat Completions 格式，转发到 OpenCode Go 后端，并把响应/SSE 流反向翻译回 Anthropic 格式。

**Architecture:** 一个纯协议翻译器：`POST /v1/messages` 接收 Anthropic 格式请求，经 `src/convert/request.js` 转成 OpenAI 格式，用 `node:fetch` 透传认证头转发到 `OPENAI_BASE_URL/chat/completions`；响应经 `src/convert/response.js`（非流式）或 `src/convert/stream.js`（流式 SSE）翻译回 Anthropic 事件流。全程仅用 Node 内置模块。

**Tech Stack:** Node.js（内置 `node:http`、全局 `fetch`、`node:test`），零第三方依赖，ESM 模块。

## Global Constraints

- **零依赖**：禁止 `npm install` 任何第三方包；仅用 Node.js 内置模块与全局 `fetch`。
- **不读 settings.json**：转换器不读取、不解析、不依赖任何 Claude Code 配置文件。
- **模型名透传**：请求里的 `model` 原样转发，不做映射、不写死。
- **认证头透传**：`authorization` 头原样复制到上游请求。
- **ESM**：项目 `"type": "module"`，所有源码用 `import`/`export`。
- **测试**：用 `node --test`（Node 内置），不引入测试框架依赖。
- 依赖管理：如需安装依赖，先与用户确认，绝不允许引入直接/间接依赖 node-gyp 的包。

---

### Task 1: 项目骨架与配置模块

**Files:**
- Create: `src/config.js`
- Create: `index.js`
- Modify: `package.json`（scripts）

**Interfaces:**
- Consumes: 环境变量 `PORT`、`OPENAI_BASE_URL`、`UPSTREAM_TIMEOUT_MS`
- Produces: `loadConfig()` → `{ port, upstreamUrl, upstreamTimeoutMs, openaiBaseUrl }`
  - `port`: number，默认 8787
  - `openaiBaseUrl`: string，默认 `https://opencode.ai/zen/go/v1`
  - `upstreamUrl`: string，`openaiBaseUrl` 去除尾部 `/` 后 + `/chat/completions`
  - `upstreamTimeoutMs`: number，默认 300000

- [ ] **Step 1: 写失败测试**

创建 `src/config.js` 及测试文件 `test/config.test.js`：

```js
// test/config.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('loadConfig 使用默认值', () => {
  const prev = { ...process.env };
  delete process.env.PORT;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.UPSTREAM_TIMEOUT_MS;
  const cfg = loadConfig();
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.upstreamUrl, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.equal(cfg.upstreamTimeoutMs, 300000);
  process.env = { ...prev };
});

test('loadConfig 读取环境变量', () => {
  const prev = { ...process.env };
  process.env.PORT = '9999';
  process.env.OPENAI_BASE_URL = 'http://example.com/v1';
  process.env.UPSTREAM_TIMEOUT_MS = '5000';
  const cfg = loadConfig();
  assert.equal(cfg.port, 9999);
  assert.equal(cfg.upstreamUrl, 'http://example.com/v1/chat/completions');
  assert.equal(cfg.upstreamTimeoutMs, 5000);
  process.env = { ...prev };
});

test('loadConfig 去除 base url 尾部斜杠', () => {
  const prev = { ...process.env };
  process.env.OPENAI_BASE_URL = 'https://example.com/v1/';
  const cfg = loadConfig();
  assert.equal(cfg.upstreamUrl, 'https://example.com/v1/chat/completions');
  process.env = { ...prev };
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/config.test.js`
Expected: FAIL（`Cannot find module '../src/config.js'`）

- [ ] **Step 3: 实现 `src/config.js`**

```js
// src/config.js
export function loadConfig() {
  const port = Number.parseInt(process.env.PORT ?? '8787', 10);
  const openaiBaseUrl = (process.env.OPENAI_BASE_URL ?? 'https://opencode.ai/zen/go/v1').replace(/\/+$/, '');
  const upstreamTimeoutMs = Number.parseInt(process.env.UPSTREAM_TIMEOUT_MS ?? '300000', 10);
  return {
    port,
    openaiBaseUrl,
    upstreamUrl: `${openaiBaseUrl}/chat/completions`,
    upstreamTimeoutMs,
  };
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/config.test.js`
Expected: PASS（3 tests）

- [ ] **Step 5: 创建最小 `index.js` 入口并更新 package.json**

创建 `index.js`：

```js
// index.js
import { loadConfig } from './src/config.js';

const config = loadConfig();
console.log(`occ converter listening on port ${config.port}`);
console.log(`upstream: ${config.upstreamUrl}`);
```

修改 `package.json` 的 scripts：

```json
"scripts": {
  "test": "node --test test/",
  "start": "node index.js"
}
```

- [ ] **Step 6: 运行完整测试确认**

Run: `node --test test/`
Expected: PASS（3 tests）

- [ ] **Step 7: Commit**

```bash
git add package.json index.js src/config.js test/config.test.js
git commit -m "feat: 项目骨架与配置模块"
```

---

### Task 2: 请求转换（Anthropic → OpenAI）

**Files:**
- Create: `src/convert/request.js`
- Test: `test/request.test.js`

**Interfaces:**
- Consumes: 无（纯函数，输入 Anthropic 请求对象）
- Produces: `convertRequest(anthropicReq)` → `openaiReq`
  - 输入 Anthropic 请求对象：`{ model, system?, messages[], tools?, tool_choice?, max_tokens?, stop_sequences?, temperature?, top_p?, stream?, ...extra }`
  - 输出 OpenAI 请求对象：`{ model, messages[], tools?, tool_choice?, max_tokens?, stop?, temperature?, top_p?, stream?, stream_options? }`
  - 抛错：`UnsupportedContentError`（遇到 image 块时抛，message 描述"多模态暂不支持"）

- [ ] **Step 1: 写失败测试**

创建 `test/request.test.js`：

```js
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

test('stop_sequences → stop；stream 加 stream_options', () => {
  const req = { model: 'm', messages: [], stop_sequences: ['x'], stream: true };
  const out = convertRequest(req);
  assert.deepEqual(out.stop, ['x']);
  assert.deepEqual(out.stream_options, { include_usage: true });
});

test('剥离 Anthropic 专属字段并透传 model', () => {
  const req = { model: 'claude-sonnet-5', messages: [], metadata: { a: 1 }, thinking: { type: 'enabled' }, service_tier: 'x' };
  const out = convertRequest(req);
  assert.equal(out.model, 'claude-sonnet-5');
  assert.equal(out.metadata, undefined);
  assert.equal(out.thinking, undefined);
  assert.equal(out.service_tier, undefined);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/request.test.js`
Expected: FAIL（`Cannot find module '../src/convert/request.js'`）

- [ ] **Step 3: 实现 `src/convert/request.js`**

```js
// src/convert/request.js
export class UnsupportedContentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnsupportedContentError';
  }
}

const ANTHROPIC_ONLY_KEYS = new Set(['metadata', 'thinking', 'service_tier']);

export function convertRequest(anthropicReq) {
  const out = { model: anthropicReq.model, messages: [] };

  if (anthropicReq.system != null) {
    out.messages.push({ role: 'system', content: systemToString(anthropicReq.system) });
  }

  for (const msg of anthropicReq.messages ?? []) {
    out.messages.push(...convertMessage(msg));
  }

  if (anthropicReq.tools != null) {
    out.tools = anthropicReq.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      },
    }));
  }

  if (anthropicReq.tool_choice != null) {
    out.tool_choice = convertToolChoice(anthropicReq.tool_choice);
  }

  if (anthropicReq.max_tokens != null) out.max_tokens = anthropicReq.max_tokens;
  if (anthropicReq.stop_sequences != null) out.stop = anthropicReq.stop_sequences;
  if (anthropicReq.temperature != null) out.temperature = anthropicReq.temperature;
  if (anthropicReq.top_p != null) out.top_p = anthropicReq.top_p;

  if (anthropicReq.stream === true) {
    out.stream = true;
    out.stream_options = { include_usage: true };
  } else if (anthropicReq.stream != null) {
    out.stream = anthropicReq.stream;
  }

  for (const key of ANTHROPIC_ONLY_KEYS) {
    delete out[key];
  }

  return out;
}

function systemToString(system) {
  if (typeof system === 'string') return system;
  return system.map((block) => block.text ?? '').join('');
}

function convertMessage(msg) {
  const { role } = msg;

  if (role === 'assistant') {
    return [convertAssistant(msg)];
  }
  if (role === 'user') {
    return convertUser(msg);
  }
  // 其余角色（如 system 历史消息）原样透传字符串 content
  return [{ role, content: msg.content }];
}

function convertAssistant(msg) {
  const out = { role: 'assistant', content: '', tool_calls: [] };
  for (const block of msg.content ?? []) {
    if (block.type === 'text') {
      out.content += block.text ?? '';
    } else if (block.type === 'tool_use') {
      out.tool_calls.push({
        id: block.id,
        type: 'function',
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }
  if (out.tool_calls.length === 0) delete out.tool_calls;
  return out;
}

function convertUser(msg) {
  const parts = msg.content ?? [];
  if (typeof parts === 'string') {
    return [{ role: 'user', content: parts }];
  }
  const textChunks = [];
  const toolResults = [];
  for (const block of parts) {
    if (block.type === 'image') {
      throw new UnsupportedContentError('多模态暂不支持：收到 image 内容块');
    } else if (block.type === 'tool_result') {
      toolResults.push({
        role: 'tool',
        tool_call_id: block.tool_use_id,
        content: toolResultToString(block),
      });
    } else {
      textChunks.push(block.text ?? '');
    }
  }
  const messages = [];
  if (textChunks.length > 0) {
    messages.push({ role: 'user', content: textChunks.join('') });
  }
  messages.push(...toolResults);
  return messages;
}

function toolResultToString(block) {
  const content = block.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => (c.type === 'text' ? c.text : '')).join('');
  }
  return String(content ?? '');
}

function convertToolChoice(choice) {
  if (choice === 'auto' || choice === 'any') {
    return choice === 'any' ? 'required' : 'auto';
  }
  if (choice && choice.type === 'tool') {
    return { type: 'function', function: { name: choice.name } };
  }
  return choice;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/request.test.js`
Expected: PASS（11 tests）

- [ ] **Step 5: Commit**

```bash
git add src/convert/request.js test/request.test.js
git commit -m "feat: Anthropic 请求转 OpenAI 请求"
```

---

### Task 3: 非流式响应转换（OpenAI → Anthropic）

**Files:**
- Create: `src/convert/response.js`
- Test: `test/response.test.js`

**Interfaces:**
- Consumes: 无（纯函数，输入 OpenAI Chat Completions 响应 JSON）
- Produces:
  - `convertResponse(openaiResp)` → Anthropic 消息对象 `{ type:"message", role:"assistant", content:[...], model, stop_reason, usage, id }`
  - `mapFinishReason(reason)` → Anthropic stop_reason 字符串
  - `convertUsage(usage)` → Anthropic usage 对象（含 `input_tokens`、`output_tokens`，可选 `cache_read_input_tokens`）

- [ ] **Step 1: 写失败测试**

创建 `test/response.test.js`：

```js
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
  assert.equal(mapFinishReason('length'), 'max_tokens');
  assert.equal(mapFinishReason('content_filter'), 'stop');
  assert.equal(mapFinishReason('weird'), 'end_turn');
});

test('convertUsage 含缓存命中映射', () => {
  const u = convertUsage({ prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 80 });
  assert.equal(u.input_tokens, 100);
  assert.equal(u.output_tokens, 20);
  assert.equal(u.cache_read_input_tokens, 80);
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/response.test.js`
Expected: FAIL（`Cannot find module '../src/convert/response.js'`）

- [ ] **Step 3: 实现 `src/convert/response.js`**

```js
// src/convert/response.js
export function mapFinishReason(reason) {
  switch (reason) {
    case 'stop': return 'end_turn';
    case 'tool_calls': return 'tool_use';
    case 'length': return 'max_tokens';
    case 'content_filter': return 'stop';
    default: return 'end_turn';
  }
}

export function convertUsage(usage = {}) {
  const out = {
    input_tokens: usage.prompt_tokens ?? 0,
    output_tokens: usage.completion_tokens ?? 0,
  };
  if (usage.prompt_cache_hit_tokens != null) {
    out.cache_read_input_tokens = usage.prompt_cache_hit_tokens;
  }
  return out;
}

export function convertResponse(openaiResp) {
  const choice = openaiResp.choices?.[0] ?? {};
  const message = choice.message ?? {};
  const content = [];
  let hasContent = false;

  if (message.content != null) {
    content.push({ type: 'text', text: message.content });
    hasContent = true;
  }

  for (const tc of message.tool_calls ?? []) {
    content.push({
      type: 'tool_use',
      id: tc.id,
      name: tc.function?.name,
      input: parseArguments(tc.function?.arguments),
    });
    hasContent = true;
  }

  if (!hasContent) {
    content.push({ type: 'text', text: '' });
  }

  return {
    type: 'message',
    role: 'assistant',
    content,
    model: openaiResp.model,
    stop_reason: mapFinishReason(choice.finish_reason),
    usage: convertUsage(openaiResp.usage),
    id: openaiResp.id,
  };
}

function parseArguments(args) {
  if (typeof args !== 'string') return {};
  try {
    return JSON.parse(args);
  } catch {
    return {};
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/response.test.js`
Expected: PASS（5 tests）

- [ ] **Step 5: Commit**

```bash
git add src/convert/response.js test/response.test.js
git commit -m "feat: OpenAI 非流式响应转 Anthropic"
```

---

### Task 4: SSE 解析器

**Files:**
- Create: `src/sse.js`
- Test: `test/sse.test.js`

**Interfaces:**
- Consumes: Node ReadableStream / AsyncIterable（响应体 body）
- Produces: `parseSSE(body)` → AsyncIterableIterator<`{ event: string, data: string }`>
  - 按 SSE 协议拆行：`event:` 与 `data:` 字段；同一条事件的 `data:` 多行合并为单个 `data`（用 `\n` 连接）
  - **空行（`\n\n`）是事件分隔符**，触发已累积 data 的产出
  - `[DONE]` 作为 data 时同样产出 `{ event, data: '[DONE]' }`（由调用方判断终止）
  - 忽略注释行（以 `:` 开头）
  - `event` 默认 `'message'`
- 同时导出 `dataToJSON(data, fallback)` → 解析 data 为 JSON；解析失败返回 `fallback`（默认 `null`）

- [ ] **Step 1: 写失败测试**

创建 `test/sse.test.js`：

```js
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
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/sse.test.js`
Expected: FAIL（`Cannot find module '../src/sse.js'`）

- [ ] **Step 3: 实现 `src/sse.js`**

```js
// src/sse.js
export async function* parseSSE(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  let currentEvent = 'message';
  let dataLines = [];

  function flush() {
    if (dataLines.length === 0) return null;
    const event = { event: currentEvent, data: dataLines.join('\n') };
    dataLines = [];
    currentEvent = 'message';
    return event;
  }

  function consumeLine(line) {
    const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (trimmed === '') return flush(); // 空行 = 事件分隔符
    if (trimmed.startsWith(':')) return null; // 注释行
    const colonIdx = trimmed.indexOf(':');
    const field = colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : trimmed.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') {
      currentEvent = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
    return null;
  }

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop();
    for (const line of parts) {
      const emitted = consumeLine(line);
      if (emitted) yield emitted;
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) {
    const emitted = consumeLine(buffer);
    if (emitted) yield emitted;
  }
  const final = flush();
  if (final) yield final;
}

export function dataToJSON(data, fallback = null) {
  try {
    return JSON.parse(data);
  } catch {
    return fallback;
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/sse.test.js`
Expected: PASS（4 tests）

- [ ] **Step 5: Commit**

```bash
git add src/sse.js test/sse.test.js
git commit -m "feat: SSE 流解析器"
```

---

### Task 5: 上游请求模块

**Files:**
- Create: `src/upstream.js`
- Test: `test/upstream.test.js`

**Interfaces:**
- Consumes: `config.upstreamUrl`、`config.upstreamTimeoutMs`、请求头（含 `authorization`）、OpenAI 请求体 JSON、`stream` 布尔
- Produces:
  - `callUpstream({ upstreamUrl, authorization, body, stream, timeoutMs })` → `Response`（Node fetch Response，body 为流）
  - 抛错：`UpstreamError`（网络错误/超时/非 2xx，携带 `status`、`statusText`、`bodyText`）

- [ ] **Step 1: 写失败测试**

创建 `test/upstream.test.js`：

```js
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
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/upstream.test.js`
Expected: FAIL（`Cannot find module '../src/upstream.js'`）

- [ ] **Step 3: 实现 `src/upstream.js`**

```js
// src/upstream.js
export class UpstreamError extends Error {
  constructor(message, { status, statusText, bodyText } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.statusText = statusText;
    this.bodyText = bodyText;
  }
}

export async function callUpstream({ upstreamUrl, authorization, body, stream, timeoutMs }) {
  const headers = {
    'content-type': 'application/json',
  };
  if (authorization) headers.authorization = authorization;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text();
      throw new UpstreamError(`upstream returned ${res.status}`, {
        status: res.status,
        statusText: res.statusText,
        bodyText,
      });
    }
    return res;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new UpstreamError('upstream request timed out', { status: 504 });
    }
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(`upstream request failed: ${err.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/upstream.test.js`
Expected: PASS（2 tests）

- [ ] **Step 5: Commit**

```bash
git add src/upstream.js test/upstream.test.js
git commit -m "feat: 上游请求模块（认证透传 + 超时）"
```

---

### Task 6: 错误映射

**Files:**
- Create: `src/convert/errors.js`
- Test: `test/errors.test.js`

**Interfaces:**
- Consumes: `UpstreamError` 实例或任意 Error
- Produces:
  - `toAnthropicError(err)` → `{ statusCode, body }`
    - `UpstreamError`：`statusCode` 取 `err.status`（若在 400–599 之间）否则 502；`body` 为 Anthropic 错误 JSON：`{"type":"error","error":{"type":"api_error","message":<提取的消息>}}`。消息提取优先 `err.bodyText` 里的 `error.message`（尝试 JSON 解析），否则用 `err.message`。
    - 其他 Error：`statusCode` 502，`body` 同上，`message` 为 `err.message`。

- [ ] **Step 1: 写失败测试**

创建 `test/errors.test.js`：

```js
// test/errors.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropicError } from '../src/convert/errors.js';
import { UpstreamError } from '../src/upstream.js';

test('从上游错误体提取 message', () => {
  const err = new UpstreamError('upstream returned 401', {
    status: 401,
    statusText: 'Unauthorized',
    bodyText: JSON.stringify({ error: { message: 'Invalid API key' } }),
  });
  const out = toAnthropicError(err);
  assert.equal(out.statusCode, 401);
  assert.equal(out.body.type, 'error');
  assert.equal(out.body.error.type, 'api_error');
  assert.equal(out.body.error.message, 'Invalid API key');
});

test('无错误体时用 err.message', () => {
  const err = new UpstreamError('boom', { status: 500, bodyText: 'not json' });
  const out = toAnthropicError(err);
  assert.equal(out.statusCode, 500);
  assert.equal(out.body.error.message, 'boom');
});

test('普通错误映射为 502', () => {
  const out = toAnthropicError(new Error('network down'));
  assert.equal(out.statusCode, 502);
  assert.equal(out.body.error.message, 'network down');
});
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/errors.test.js`
Expected: FAIL（`Cannot find module '../src/convert/errors.js'`）

- [ ] **Step 3: 实现 `src/convert/errors.js`**

```js
// src/convert/errors.js
import { UpstreamError } from '../upstream.js';

export function toAnthropicError(err) {
  let statusCode = 502;
  let message = err.message ?? 'unknown error';

  if (err instanceof UpstreamError) {
    if (err.status != null && err.status >= 400 && err.status <= 599) {
      statusCode = err.status;
    }
    const extracted = extractMessage(err.bodyText);
    if (extracted) message = extracted;
  }

  return {
    statusCode,
    body: {
      type: 'error',
      error: {
        type: 'api_error',
        message,
      },
    },
  };
}

function extractMessage(bodyText) {
  if (!bodyText) return null;
  try {
    const parsed = JSON.parse(bodyText);
    if (typeof parsed?.error?.message === 'string') return parsed.error.message;
  } catch {
    // 非 JSON，忽略
  }
  return null;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/errors.test.js`
Expected: PASS（3 tests）

- [ ] **Step 5: Commit**

```bash
git add src/convert/errors.js test/errors.test.js
git commit -m "feat: 错误映射为 Anthropic 错误格式"
```

---

### Task 7: 流式转换（OpenAI SSE → Anthropic SSE）

**Files:**
- Create: `src/convert/stream.js`
- Test: `test/stream.test.js`

**Interfaces:**
- Consumes: 一个 async iterable，元素为 **OpenAI chunk JSON 对象**或字符串 `'[DONE]'`（由调用方把 parseSSE 的 `{event,data}` 解包为 `data` 字符串后再喂入）
- Produces: `convertStream(events)` → AsyncIterableIterator<`{ event: string, data?: object }`>
  - 内部状态机：
    - `contentIndex` 计数器：文本与 tool_call 共享，按首次出现顺序分配 Anthropic content block index
    - `textBlockIndex`：当前文本块 index（null 表示未开启）；**工具调用开始时先关闭文本块**
    - `toolCalls: Map<openaiIndex, { anthropicIndex, id, started }>` —— **按 OpenAI 的 `delta.tool_calls[].index` 稳定识别同一 tool_call**（后续 chunk 可能不带 `id`）
  - 只产 `content_block_start` / `content_block_delta` / `content_block_stop` / `message_delta` / `message_stop`；`message_start` 由调用方（server.js）自行发出
  - 每个事件 `data` 为 Anthropic 事件 JSON 对象（含 `type` 字段），由调用方序列化

- [ ] **Step 1: 写失败测试**

创建 `test/stream.test.js`：

```js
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
  assert.equal(events[0].data.type, 'text');
  assert.equal(events[0].data.index, 0);
  assert.equal(events[1].data.delta.type, 'text_delta');
  assert.equal(events[1].data.delta.text, 'hel');
  assert.equal(events[2].data.delta.text, 'lo');
  const md = events.find((e) => e.event === 'message_delta');
  assert.equal(md.data.delta.stop_reason, 'end_turn');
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
  assert.equal(start.data.type, 'tool_use');
  assert.equal(start.data.id, 'call_1');
  assert.equal(start.data.name, 'read_file');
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
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/stream.test.js`
Expected: FAIL（`Cannot find module '../src/convert/stream.js'`）

- [ ] **Step 3: 实现 `src/convert/stream.js`**

```js
// src/convert/stream.js
import { dataToJSON } from '../sse.js';
import { mapFinishReason, convertUsage } from './response.js';

export async function* convertStream(events) {
  let contentIndex = 0;
  let textBlockIndex = null; // 当前文本块 index，null = 未开启
  const toolCalls = new Map(); // openaiIndex -> { anthropicIndex, id, started }

  function* closeTextBlock() {
    if (textBlockIndex !== null) {
      yield { event: 'content_block_stop', data: { index: textBlockIndex } };
      textBlockIndex = null;
    }
  }

  function* closeAllToolBlocks() {
    for (const [, state] of toolCalls) {
      if (state.started) {
        state.started = false;
        yield { event: 'content_block_stop', data: { index: state.anthropicIndex } };
      }
    }
  }

  for await (const evt of events) {
    if (evt === '[DONE]') {
      yield* closeTextBlock();
      yield* closeAllToolBlocks();
      yield { event: 'message_stop' };
      return;
    }
    const chunk = typeof evt === 'string' ? dataToJSON(evt) : evt;
    if (!chunk || typeof chunk !== 'object') continue;

    const choice = chunk.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};

    if (delta.content) {
      if (textBlockIndex === null) {
        textBlockIndex = contentIndex++;
        yield { event: 'content_block_start', data: { type: 'text', index: textBlockIndex, text: '' } };
      }
      yield { event: 'content_block_delta', data: { type: 'text_delta', index: textBlockIndex, text: delta.content } };
    }

    for (const tc of delta.tool_calls ?? []) {
      const openaiIndex = tc.index ?? toolCalls.size;
      let state = toolCalls.get(openaiIndex);
      if (!state) {
        yield* closeTextBlock(); // 工具调用开始 → 文本块结束
        const anthropicIndex = contentIndex++;
        state = { anthropicIndex, id: tc.id ?? `tool_${openaiIndex}`, started: false };
        toolCalls.set(openaiIndex, state);
      }
      if (tc.id) state.id = tc.id;
      if (!state.started) {
        state.started = true;
        yield {
          event: 'content_block_start',
          data: { type: 'tool_use', index: state.anthropicIndex, id: state.id, name: tc.function?.name ?? '' },
        };
      }
      if (tc.function?.arguments != null) {
        yield {
          event: 'content_block_delta',
          data: { type: 'input_json_delta', index: state.anthropicIndex, partial_json: tc.function.arguments },
        };
      }
    }

    if (choice.finish_reason) {
      yield* closeTextBlock();
      yield* closeAllToolBlocks();
      const md = { type: 'message_delta', delta: { stop_reason: mapFinishReason(choice.finish_reason) } };
      if (chunk.usage) md.usage = convertUsage(chunk.usage);
      yield { event: 'message_delta', data: md };
    }
  }
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/stream.test.js`
Expected: PASS（4 tests）

- [ ] **Step 5: Commit**

```bash
git add src/convert/stream.js test/stream.test.js
git commit -m "feat: OpenAI SSE 流转 Anthropic 事件序列"
```

---

### Task 8: HTTP 服务器

**Files:**
- Create: `src/server.js`
- Modify: `index.js`

**Interfaces:**
- Consumes: `config`、`convertRequest`、`callUpstream`、`toAnthropicError`、`parseSSE`、`convertStream`、`convertResponse`
- Produces:
  - `createServer(config)` → `http.Server`
  - 路由：
    - `GET /healthz` → 200 `{"ok":true}`
    - `POST /v1/messages` → 完整转换流程
    - 其他 → 404
  - 流式响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`
  - 非流式响应头：`Content-Type: application/json`
  - 内部：`sseDataIterator(parseIter)` 辅助 —— 把 parseSSE 产出的 `{event,data}` 解包为 `data` 字符串喂给 `convertStream`（`convertStream` 的输入契约是裸字符串 chunk 或 `'[DONE]'`）

- [ ] **Step 1: 写失败测试**

创建 `test/server.test.js`：

```js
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

function startApp(upstreamUrl) {
  const server = createApp({ upstreamUrl, upstreamTimeoutMs: 5000, port: 0 });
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
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/server.test.js`
Expected: FAIL（`Cannot find module '../src/server.js'`）

- [ ] **Step 3: 实现 `src/server.js`**

```js
// src/server.js
import { createServer as httpCreateServer } from 'node:http';
import { convertRequest, UnsupportedContentError } from './convert/request.js';
import { convertResponse } from './convert/response.js';
import { convertStream } from './convert/stream.js';
import { toAnthropicError } from './convert/errors.js';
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
      anthropicReq = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON body' } }));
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
      const upstreamJson = await upstreamRes.json();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(convertResponse(upstreamJson)));
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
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
      for await (const evt of convertStream(sseDataIterator(parseSSE(upstreamRes.body)))) {
        if (evt.event === 'message_stop') {
          res.write(formatSse('message_stop', { type: 'message_stop' }));
          res.end();
          return;
        }
        res.write(formatSse(evt.event, { type: evt.event, ...evt.data }));
      }
    } catch (err) {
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function formatSse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test test/server.test.js`
Expected: PASS（5 tests）

- [ ] **Step 5: 更新 `index.js` 使用真实服务器**

```js
// index.js
import { loadConfig } from './src/config.js';
import { createServer } from './src/server.js';

const config = loadConfig();
const server = createServer(config);

server.listen(config.port, () => {
  console.log(`occ converter listening on http://127.0.0.1:${config.port}`);
  console.log(`upstream: ${config.upstreamUrl}`);
});

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
```

- [ ] **Step 6: 运行完整测试套件**

Run: `node --test test/`
Expected: PASS（全部测试）

- [ ] **Step 7: Commit**

```bash
git add src/server.js index.js test/server.test.js
git commit -m "feat: HTTP 服务器与完整转换流程"
```

---

### Task 9: 集成测试与手工验证脚本

**Files:**
- Create: `test/integration.test.js`
- Create: `scripts/smoke.sh`

**Interfaces:**
- Consumes: 全部模块（通过真实启动服务器）
- Produces: 端到端验证，确认整个流程可用

- [ ] **Step 1: 写失败测试**

创建 `test/integration.test.js`：

```js
// test/integration.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttp } from 'node:http';
import { createServer } from '../src/server.js';

function startMockUpstream() {
  const server = createHttp((req, res) => {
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
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/chat/completions` }));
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
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test test/integration.test.js`
Expected: FAIL（`Cannot find module '../src/server.js'` 等——若此前任务已完成则直接进入 Step 4）

- [ ] **Step 3: 创建冒烟脚本 `scripts/smoke.sh`**

创建 `scripts/smoke.sh`：

```bash
#!/usr/bin/env bash
# 冒烟测试：本地起 mock 后端 + occ，验证一次流式对话。
set -euo pipefail

# 1. 起一个简易 mock OpenAI 后端（用 node -e 单行脚本）
node -e '
  const http = require("node:http");
  http.createServer((req, res) => {
    res.setHeader("content-type", "text/event-stream");
    const chunk = (o) => `data: ${JSON.stringify(o)}\n\n`;
    res.write(chunk({ id: "c", model: "deepseek-v4-flash", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] }));
    res.write(chunk({ choices: [{ index: 0, delta: { content: "hello from upstream" }, finish_reason: null }] }));
    res.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    res.end(chunk("[DONE]"));
  }).listen(9191, "127.0.0.1", () => console.log("mock upstream on 9191"));
' &
MOCK_PID=$!

# 2. 起 occ，指向 mock
OPENAI_BASE_URL=http://127.0.0.1:9191/v1 PORT=8787 node index.js &
OCC_PID=$!
sleep 1

# 3. 发请求
curl -s -N http://127.0.0.1:8787/v1/messages \
  -H 'content-type: application/json' \
  -d '{"model":"deepseek-v4-flash","max_tokens":50,"stream":true,"messages":[{"role":"user","content":[{"type":"text","text":"hi"}]}]}'

# 4. 清理
kill $OCC_PID $MOCK_PID 2>/dev/null || true
```

- [ ] **Step 4: 运行全部测试**

Run: `node --test test/`
Expected: PASS（全部）

- [ ] **Step 5: 运行冒烟脚本**

Run: `bash scripts/smoke.sh`
Expected: 输出含 `event: message_start`、`text_delta`、`hello from upstream`、`event: message_stop`

- [ ] **Step 6: Commit**

```bash
git add test/integration.test.js scripts/smoke.sh
git commit -m "feat: 端到端集成测试与冒烟脚本"
```

---

### Task 10: README 与收尾

**Files:**
- Create: `README.md`

**Interfaces:**
- 无代码接口；文档化配置、启动、测试、与 Claude Code 的对接方式。

- [ ] **Step 1: 写 README**

创建 `README.md`：

```markdown
# occ — OpenAI ⇄ Anthropic 格式转换服务器

零依赖的本地转换服务器：把 Claude Code 的 Anthropic Messages API 请求翻译成 OpenAI Chat Completions 格式，转发到 OpenAI 兼容后端，并把响应/流反向翻译回 Anthropic 格式。

## 用途

让 Claude Code 通过任何 OpenAI 兼容端点（如 OpenCode Go 套餐的 DeepSeek 模型）工作——这些端点通常不支持 Anthropic 格式。

```
Claude Code ──(Anthropic格式)──► occ ──(OpenAI格式)──► OpenAI 兼容后端
   base URL = http://127.0.0.1:8787
```

## 配置（环境变量）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 本地监听端口 |
| `OPENAI_BASE_URL` | `https://opencode.ai/zen/go/v1` | 上游 OpenAI 兼容端点基址，自动拼 `/chat/completions` |
| `UPSTREAM_TIMEOUT_MS` | `300000` | 上游请求超时（毫秒） |

## 运行

```bash
node index.js
# 或
npm start
```

## 测试

```bash
npm test        # 单元 + 集成测试
bash scripts/smoke.sh   # 冒烟验证
```

## 与 Claude Code 对接

1. 启动本服务器。
2. 在 Claude Code 的 settings.json 中**只改** `ANTHROPIC_BASE_URL` 为 `http://127.0.0.1:8787`，其余配置不变。
3. Claude Code 发出的 `Authorization` 头会原样透传给上游（前提是 settings.json 里的 key 就是上游的 key）。

## 设计要点

- **零依赖**：仅 Node 内置模块，规避 node-gyp 问题。
- **模型名透传**：不做映射，Claude Code 发什么 model 就转发什么。
- **认证透传**：`authorization` 头原样转发。
- **不读 settings.json**：转换器只管协议翻译。
- **多模态**：暂不支持，收到 image 块返回明确错误。

## 支持的能力

- 流式响应（SSE）完整事件序列：`message_start → content_block_* → message_delta → message_stop`
- 工具调用（function calling），含流式 `input_json_delta`
- 系统提示词透传
- 错误映射为 Anthropic 错误格式
```

- [ ] **Step 2: 运行完整测试确认一切正常**

Run: `node --test test/`
Expected: PASS（全部测试）

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: README 与对接说明"
```

---

## Self-Review 记录

- **Spec 覆盖**：请求转换（Task 2）、响应转换（Task 3）、SSE 解析（Task 4）、流式转换（Task 7）、错误映射（Task 6）、认证透传（Task 5/8）、配置（Task 1）、HTTP 路由与 healthz（Task 8）、集成测试（Task 9）、README（Task 10）。全部 spec 章节均有对应任务。
- **占位符扫描**：所有步骤含完整代码与命令，无 TBD/TODO。
- **类型一致性**：
  - `convertStream`（Task 7）输入契约为裸 chunk 字符串或 `'[DONE]'`，Task 8 用 `sseDataIterator` 解包 parseSSE 输出后喂入，契约一致。
  - `message_delta` 结构 `{ type, delta: { stop_reason }, usage? }`，测试断言 `md.data.delta.stop_reason` 与 `md.data.usage`。
  - `convertRequest` 抛 `UnsupportedContentError`，Task 8 捕获。
  - `callUpstream` 签名 `{ upstreamUrl, authorization, body, stream, timeoutMs }` 在 Task 5/8/9 一致。
  - `toAnthropicError` 返回 `{ statusCode, body }`，Task 8 解构使用。
  - `convertResponse` / `mapFinishReason` / `convertUsage`（Task 3）被 Task 7/8 复用。
- **关键决策备注**：工具调用跨 chunk 用 OpenAI 的 `tool_calls[].index`（而非 `id`）稳定识别，因为后续 chunk 常不带 `id`；文本块在工具调用开始时先关闭，保证 content block 序号正确。
