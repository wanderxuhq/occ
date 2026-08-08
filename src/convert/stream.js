// src/convert/stream.js
import { dataToJSON } from '../sse.js';
import { mapFinishReason, convertUsage } from './response.js';

export async function* convertStream(events) {
  let contentIndex = 0;
  let textBlockIndex = null; // 当前文本块 index，null = 未开启
  let lastFinishReason = null;
  let deltaEmitted = false;
  const toolCalls = new Map(); // openaiIndex -> { anthropicIndex, id, started }

  function* closeTextBlock() {
    if (textBlockIndex !== null) {
      yield { event: 'content_block_stop', data: { index: textBlockIndex } };
      textBlockIndex = null;
    }
  }

  function* closeAllBlocks() {
    const toClose = [];
    if (textBlockIndex !== null) toClose.push(textBlockIndex);
    for (const [, state] of toolCalls) if (state.started) toClose.push(state.anthropicIndex);
    toClose.sort((a, b) => a - b);
    for (const idx of toClose) yield { event: 'content_block_stop', data: { index: idx } };
    textBlockIndex = null;
    for (const [, state] of toolCalls) state.started = false;
  }

  function* maybeEmitMessageDelta(usage) {
    if (deltaEmitted) return;
    deltaEmitted = true;
    const md = { type: 'message_delta', delta: { stop_reason: mapFinishReason(lastFinishReason ?? 'stop') } };
    if (usage) md.usage = convertUsage(usage);
    yield { event: 'message_delta', data: md };
  }

  for await (const evt of events) {
    if (evt === '[DONE]') {
      yield* closeAllBlocks();
      yield* maybeEmitMessageDelta(null);
      yield { event: 'message_stop' };
      return;
    }
    const chunk = typeof evt === 'string' ? dataToJSON(evt) : evt;
    if (!chunk || typeof chunk !== 'object') continue;

    // 独立的 include_usage 块：choices 为空数组但带 usage
    if (chunk.usage && !(Array.isArray(chunk.choices) && chunk.choices.length > 0)) {
      yield* maybeEmitMessageDelta(chunk.usage);
      continue;
    }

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
        yield* closeTextBlock();
        const anthropicIndex = contentIndex++;
        state = { anthropicIndex, id: tc.id ?? `tool_${openaiIndex}`, started: false };
        toolCalls.set(openaiIndex, state);
      }
      if (tc.id) state.id = tc.id;
      if (!state.started) {
        state.started = true;
        yield {
          event: 'content_block_start',
          data: { index: state.anthropicIndex, content_block: { type: 'tool_use', id: state.id, name: tc.function?.name ?? '', input: {} } },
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
      lastFinishReason = choice.finish_reason;
      yield* closeAllBlocks();
      // finish 块自身带 usage 时立即发 message_delta；否则延迟到独立的
      // include_usage 块、[DONE] 或流自然结束，避免标准排序（finish 在 usage 前）
      // 下 usage 被丢弃。
      if (chunk.usage) yield* maybeEmitMessageDelta(chunk.usage);
    }
  }
  // 流自然结束（未收到 [DONE]）时兜底补发 message_delta
  yield* maybeEmitMessageDelta(null);
}
