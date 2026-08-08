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
| `MAX_BODY_BYTES` | `10485760` | 请求体大小上限（字节），超限返回 413 |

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

## 已知限制

- `/v1/messages/count_tokens` 未实现（返回 404）——若 Claude Code 流程调用它会降级或报错。
- 上游超时（`UPSTREAM_TIMEOUT_MS`）只覆盖响应头，不覆盖流式响应体中途停顿。
- 多模态暂不支持：请求或 tool_result 中出现 image 内容块会返回明确错误。
- 服务器只监听 `127.0.0.1`；认证同时支持透传 `Authorization` 与 `x-api-key`（取决于 Claude Code 的认证方式）。
- 健康检查端点：`GET /healthz`。
