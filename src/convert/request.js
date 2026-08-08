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
  if (anthropicReq.top_k != null) out.top_k = anthropicReq.top_k;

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
  // OpenAI 要求：assistant 的 tool_calls 必须被紧随其后的 tool 消息响应。
  // 因此同一条 user 消息里 text 与 tool_result 混排时，tool 消息必须排在
  // user 文本之前，否则后端会报 "tool_calls must be followed by tool messages"。
  messages.push(...toolResults);
  if (textChunks.length > 0) {
    messages.push({ role: 'user', content: textChunks.join('') });
  }
  return messages;
}

function toolResultToString(block) {
  const content = block.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    if (content.some((c) => c.type === 'image')) {
      throw new UnsupportedContentError('多模态暂不支持：收到 image 内容块');
    }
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
  if (choice && choice.type === 'any') {
    return 'required';
  }
  if (choice && choice.type === 'auto') {
    return 'auto';
  }
  return choice;
}
