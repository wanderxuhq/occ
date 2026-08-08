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
