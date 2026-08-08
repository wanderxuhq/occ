// src/convert/response.js
// OpenAI finish_reason → Anthropic stop_reason。
// stop_sequence / model_context_window_exceeded / pause_turn / refusal 已是 Anthropic 官方枚举值，
// 部分 OpenAI 兼容后端（网关、聚合服务）会直接透传这些值，显式恒等映射避免被 default 吞掉。
const FINISH_TO_STOP = {
  stop: 'end_turn',
  length: 'max_tokens',
  tool_calls: 'tool_use',
  function_call: 'tool_use', // OpenAI 旧 API
  content_filter: 'refusal', // 内容被拦截 ≈ 拒绝产出
  stop_sequence: 'stop_sequence',
  model_context_window_exceeded: 'model_context_window_exceeded',
  pause_turn: 'pause_turn',
  refusal: 'refusal',
};

export function mapFinishReason(reason) {
  return FINISH_TO_STOP[reason] ?? 'end_turn';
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
    stop_sequence: null, // OpenAI 不返回命中的 stop 序列，规范要求该字段存在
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
