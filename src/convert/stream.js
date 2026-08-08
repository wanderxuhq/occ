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
        yield { event: 'content_block_start', data: { index: textBlockIndex, content_block: { type: 'text', text: '' } } };
      }
      yield { event: 'content_block_delta', data: { index: textBlockIndex, delta: { type: 'text_delta', text: delta.content } } };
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
          data: { index: state.anthropicIndex, content_block: { type: 'tool_use', id: state.id, name: tc.function?.name ?? '' } },
        };
      }
      if (tc.function?.arguments != null) {
        yield {
          event: 'content_block_delta',
          data: { index: state.anthropicIndex, delta: { type: 'input_json_delta', partial_json: tc.function.arguments } },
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
