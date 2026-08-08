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
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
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
