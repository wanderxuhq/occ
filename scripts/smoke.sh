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
