// src/config.js
export function loadConfig() {
  const port = Number.parseInt(process.env.PORT ?? '8787', 10);
  const openaiBaseUrl = (process.env.OPENAI_BASE_URL ?? 'https://opencode.ai/zen/go/v1').replace(/\/+$/, '');
  const upstreamTimeoutMs = Number.parseInt(process.env.UPSTREAM_TIMEOUT_MS ?? '300000', 10);
  const maxBodyBytes = Number.parseInt(process.env.MAX_BODY_BYTES ?? String(10 * 1024 * 1024), 10);
  return {
    port,
    openaiBaseUrl,
    upstreamUrl: `${openaiBaseUrl}/chat/completions`,
    upstreamTimeoutMs,
    maxBodyBytes,
  };
}
