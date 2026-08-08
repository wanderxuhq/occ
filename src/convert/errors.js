// src/convert/errors.js
import { UpstreamError } from '../upstream.js';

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
        type: 'api_error',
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
