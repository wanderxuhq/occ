// src/convert/errors.js
import { UpstreamError } from '../upstream.js';

// 状态码 → Anthropic 错误 type。429/529 可重试，SDK 会据此退避重试。
const STATUS_TO_TYPE = {
  400: 'invalid_request_error',
  401: 'authentication_error',
  403: 'permission_error',
  404: 'not_found_error',
  413: 'request_too_large',
  429: 'rate_limit_error',
  500: 'api_error',
  529: 'overloaded_error',
};

const TYPE_TO_STATUS = Object.fromEntries(Object.entries(STATUS_TO_TYPE).map(([s, t]) => [t, Number(s)]));

// OpenAI 特有类型 → Anthropic 类型（配额用尽 ≈ 限流，SDK 会退避重试）
const OPENAI_TYPE_ALIASES = {
  insufficient_quota: 'rate_limit_error',
};

// 部分 OpenAI 兼容后端在 HTTP 200 的 JSON body 里携带 { error: {...} }。
// 直接从错误对象构造 Anthropic 错误，避免被当成功响应吞掉。
export function toAnthropicErrorFromBody(error) {
  const rawType = typeof error?.type === 'string' ? error.type : null;
  const type = OPENAI_TYPE_ALIASES[rawType] ?? (rawType && TYPE_TO_STATUS[rawType] ? rawType : 'invalid_request_error');
  const statusCode = TYPE_TO_STATUS[type] ?? 400;
  return {
    statusCode,
    body: {
      type: 'error',
      error: {
        type,
        message: typeof error?.message === 'string' ? error.message : 'upstream returned error',
      },
    },
  };
}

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
        type: STATUS_TO_TYPE[statusCode] ?? 'api_error',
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
