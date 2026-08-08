# occ — OpenAI ⇄ Anthropic 格式转换服务器 设计文档

日期：2026-08-08
状态：已评审通过，待实现

## 1. 目标与背景

让 **Claude Code**（原生使用 Anthropic Messages API 格式）通过一个本地转换服务器，把请求翻译成 **OpenAI Chat Completions 格式**，转发到 **OpenCode Go 套餐** 的 OpenAI 兼容端点（后端模型为 DeepSeek，如 `deepseek-v4-flash`）。OpenCode Go 端点只接受 OpenAI 格式，不接受 Anthropic 格式，因此中间需要一层协议翻译。

```
Claude Code ──(Anthropic格式)──► occ (本转换服务器) ──(OpenAI格式)──► OpenCode Go 后端
   base URL = http://127.0.0.1:8787          OPENAI_BASE_URL（env 配置）
```

## 2. 核心原则（职责边界）

- **转换器不关心 Claude Code 的 settings.json**——不读取、不解析、不依赖它。settings.json 由 Claude Code 自己读取，并把生效结果体现在它发出的请求里（model、system、tools 等）。
- **模型名透传**：Claude Code 请求里的 `model` 字段原样转发给后端，不做硬编码、不做映射。若后端识别不了，再加可选映射层（后续需求）。
- **认证头透传**：Claude Code 从 settings.json 读出 API key 并以 `Authorization: Bearer <token>` 形式随请求发出；转换器把认证头**原样透传**给后端。若实测后端不认，再考虑加认证头重写能力（可选）。
- **唯一配置**：转换器只需要知道自己要转发去的后端地址 `OPENAI_BASE_URL`（环境变量，默认 `https://opencode.ai/zen/go/v1`）。启动后自动拼 `/chat/completions`。
- **零依赖**：仅用 Node.js 内置模块（`node:http`、全局 `fetch`），不引入任何第三方包，彻底规避 node-gyp 类依赖问题。

## 3. 必须支持的能力

- 流式响应（SSE）——Claude Code 几乎总是流式请求，非流式体验不可接受。
- 工具调用（function calling）——Claude Code 的一切操作（读文件、跑命令）都是工具调用。
- 系统提示词——Claude Code 把 system prompt 放在请求里，转换器透传语义即可。
- 多模态：**暂不支持**。Claude Code 若发来 `image` 内容块，返回明确错误而非静默丢弃。

## 4. 模块划分

```
occ/
  index.js              入口：加载配置、启动 HTTP 服务、优雅处理信号
  src/config.js         读取环境变量，提供配置对象（唯一配置 OPENAI_BASE_URL、PORT）
  src/server.js         HTTP 服务：POST /v1/messages、GET /healthz
  src/upstream.js       向上游后端发起请求（fetch + 认证头透传 + 超时）
  src/sse.js            SSE 行解析器：把响应体拆成 {event, data} 行，处理 [DONE]
  src/convert/request.js    Anthropic 请求 → OpenAI 请求
  src/convert/response.js   OpenAI 非流式响应 → Anthropic 响应
  src/convert/stream.js     OpenAI SSE 流 → Anthropic SSE 流
  src/convert/errors.js     OpenAI 错误 → Anthropic 错误格式
  test/
    fixtures/           测试用的请求/响应 JSON 样本
    request.test.js     请求转换单元测试
    response.test.js    非流式响应转换单元测试
    stream.test.js      流式转换单元测试
    integration.test.js mock OpenAI 后端，验证完整往返（流式/工具/错误）
```

设计原则：每个模块单一职责、通过明确接口通信、可独立测试。

## 5. 请求转换（Anthropic → OpenAI）

| Anthropic 字段 | OpenAI 字段 | 说明 |
|---|---|---|
| `model` | `model` | **透传**，不做映射 |
| `system`（string） | `messages[0]` role=system | 单条 |
| `system`（数组） | `messages[0]` role=system | 拼接各 block 文本，丢弃 `cache_control` |
| `messages` | `messages` | 逐条转换，见下 |
| `tools` | `tools` | `{type:"function", function:{name, description, parameters}}`；丢弃 `cache_control` |
| `tool_choice: "auto"` | `tool_choice: "auto"` | 直通 |
| `tool_choice: "any"` | `tool_choice: "required"` | 语义映射 |
| `tool_choice: {type:"tool", name}` | `tool_choice: {type:"function", function:{name}}` | 映射 |
| `max_tokens` | `max_tokens` | 直通 |
| `stop_sequences` | `stop` | 字段更名 |
| `temperature` / `top_p` | 同 | 直通 |
| `stream: true` | `stream: true` | 直通，另加 `stream_options:{include_usage:true}` |
| Anthropic 专属（`thinking`、`metadata`、`service_tier`、`cache_control`） | 删除 | 剥离 |

### 消息内容块转换

| Anthropic 消息块 | OpenAI 表示 |
|---|---|
| user `text` 块 | 追加到该消息 `content` 字符串（同一条 user 消息多文本块合并） |
| user `image` 块 | **返回明确错误**（多模态未支持） |
| user `tool_result` 块 | 独立 `role:"tool"` 消息：`tool_call_id` 取 `tool_use_id`，`content` 为拼接后的文本。`is_error` 字段丢弃（OpenAI 格式无对应语义，多数兼容后端不区分） |
| assistant `text` 块 | `assistant.content` 字符串 |
| assistant `tool_use` 块 | `assistant.tool_calls`：`id` 直通（保证后续 tool_result 能对上），`type:"function"`，`function:{name, arguments: JSON.stringify(input)}` |

多工具/多文本：assistant 消息的 `tool_calls` 数组按块出现顺序填充。

## 6. 响应转换（OpenAI → Anthropic，非流式）

- 顶层结构：构造 `{type:"message", role:"assistant", content:[...], model, stop_reason, usage, ...}`。
- `choices[0].message.content` → `content[0]` = `{type:"text", text}`。
- `choices[0].message.tool_calls` → 追加 content block `{type:"tool_use", id, name, input}`；`input` 由 `arguments`（JSON 字符串）解析而来，解析失败降级为 `{}` 并保留原始文本到 `input` 内字段。
- `stop_reason`：`stop→end_turn`、`tool_calls→tool_use`、`length→max_tokens`、`content_filter→stop`、其余→`end_turn`。
- `usage`：`prompt_tokens→input_tokens`、`completion_tokens→output_tokens`、`total_tokens` 忽略；DeepSeek 若返回 `prompt_cache_hit_tokens` → `cache_read_input_tokens`。
- 透传 `id`（可加前缀避免歧义）、`model`。

## 7. 流式转换（OpenAI SSE → Anthropic SSE）

OpenAI 流式 chunk 需重组为 Anthropic 的会话事件序列。每条 Anthropic SSE 为 `event: <type>\ndata: <json>\n\n`。

映射规则：

| OpenAI chunk 内容 | Anthropic 事件 |
|---|---|
| 首个 chunk（有 `id`/`model`） | `message_start`（含 message 骨架、空 content、`usage:{input_tokens:0, output_tokens:0}`） |
| `choices[0].delta.content` | `content_block_start`（首次，index 分配）→ `content_block_delta`（`type:"text_delta", text`）→ `content_block_stop` |
| `choices[0].delta.tool_calls[].function.arguments` 碎片 | `content_block_start`（`type:"tool_use", id, name`）→ `content_block_delta`（`type:"input_json_delta", partial_json` 原样转发）→ `content_block_stop` |
| 文本与 tool_call 在 Anthropic 里**共享 content block 序号**，按首次出现顺序分配 index | 上述 |
| 末尾 `choices[0].delta` 为空的 chunk / `[DONE]` | `message_delta`（`stop_reason` 取**最近一个携带 `finish_reason` 的 chunk** 映射而来；`usage` 若含则填）→ `message_stop` |
| 流中错误 | `event: error` + Anthropic 错误 JSON |
| `stream_options:{include_usage:true}` 触发的 usage 块 | 合并进 `message_delta.usage` |

流式 tool_call 还需处理 `delta.tool_calls[].index` 与 `id`/`name` 可能只在首片出现——用 `id` 或 index 稳定识别同一 tool_call，跨 chunk 复用同一 Anthropic content block index。

## 8. 错误映射

后端返回非 2xx 时：

- 读响应体，提取 `error.message`。
- 构造 Anthropic 错误：`{"type":"error","error":{"type":"api_error","message":<后端消息>}}`，`Content-Type: application/json`。
- HTTP 状态码尽量透传（400/401/429/500 等），以便 Claude Code 侧能正确感知配额/认证问题。

## 9. 认证

- 请求进入 occ 时，把请求头里的 `authorization` 原样复制到上游请求。保留 `content-type: application/json`。
- 其余请求头不转发（如 `anthropic-version`、`x-api-key` 备用等）。

## 10. 配置与运行

- 环境变量（不引入 dotenv，直接读 `process.env`）：
  - `PORT`（默认 `8787`）
  - `OPENAI_BASE_URL`（默认 `https://opencode.ai/zen/go/v1`；自动拼 `/chat/completions`）
  - `UPSTREAM_TIMEOUT_MS`（默认 `300000`，Claude Code 长流式场景）
- 启动：`node index.js`
- 健康检查：`GET /healthz` → 200 `{"ok":true}`

## 11. 测试策略

- `node --test`（Node 内置测试框架，保持零依赖）。
- 单元测试：request/response/stream/errors 各转换函数，覆盖表驱动用例。
- 集成测试：内置一个 mock OpenAI 后端（`node:http`），分别模拟——流式文本、流式工具调用、非流式、后端错误、`[DONE]`、usage 块。验证完整请求→转换→转发→响应→转换的往返，以及字段映射正确性。
- 覆盖边界：多文本块合并、多 tool_call、tool_result 无对应 tool_use、arguments JSON 解析失败、image 块报错。

## 12. 已知边界与后续可扩展

- 多模态暂不支持（返回明确错误）。
- 模型映射为可选扩展点（`MODEL_MAP`），当前不做。
- 认证头重写为可选扩展点，当前透传。
- 提示缓存：DeepSeek 为自动前缀缓存，直接丢弃 Anthropic `cache_control` 即可，无需特殊处理。
