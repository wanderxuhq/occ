// test/config.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('loadConfig 使用默认值', () => {
  const prev = { ...process.env };
  delete process.env.PORT;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.UPSTREAM_TIMEOUT_MS;
  const cfg = loadConfig();
  assert.equal(cfg.port, 8787);
  assert.equal(cfg.upstreamUrl, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.equal(cfg.upstreamTimeoutMs, 300000);
  process.env = { ...prev };
});

test('loadConfig 读取环境变量', () => {
  const prev = { ...process.env };
  process.env.PORT = '9999';
  process.env.OPENAI_BASE_URL = 'http://example.com/v1';
  process.env.UPSTREAM_TIMEOUT_MS = '5000';
  const cfg = loadConfig();
  assert.equal(cfg.port, 9999);
  assert.equal(cfg.upstreamUrl, 'http://example.com/v1/chat/completions');
  assert.equal(cfg.upstreamTimeoutMs, 5000);
  process.env = { ...prev };
});

test('loadConfig 去除 base url 尾部斜杠', () => {
  const prev = { ...process.env };
  process.env.OPENAI_BASE_URL = 'https://example.com/v1/';
  const cfg = loadConfig();
  assert.equal(cfg.upstreamUrl, 'https://example.com/v1/chat/completions');
  process.env = { ...prev };
});
