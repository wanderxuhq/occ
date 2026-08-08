// src/upstream.js
export class UpstreamError extends Error {
  constructor(message, { status, statusText, bodyText } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.statusText = statusText;
    this.bodyText = bodyText;
  }
}

export async function callUpstream({ upstreamUrl, authorization, xApiKey, body, stream, timeoutMs }) {
  const headers = {
    'content-type': 'application/json',
  };
  if (authorization) headers.authorization = authorization;
  if (xApiKey) headers['x-api-key'] = xApiKey;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(upstreamUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const bodyText = await res.text();
      throw new UpstreamError(`upstream returned ${res.status}`, {
        status: res.status,
        statusText: res.statusText,
        bodyText,
      });
    }
    return res;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new UpstreamError('upstream request timed out', { status: 504 });
    }
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(`upstream request failed: ${err.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}
