// test/errors.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropicError, toAnthropicErrorFromBody } from '../src/convert/errors.js';
import { UpstreamError } from '../src/upstream.js';

test('从上游错误体提取 message', () => {
  const err = new UpstreamError('upstream returned 401', {
    status: 401,
    statusText: 'Unauthorized',
    bodyText: JSON.stringify({ error: { message: 'Invalid API key' } }),
  });
  const out = toAnthropicError(err);
  assert.equal(out.statusCode, 401);
  assert.equal(out.body.type, 'error');
  assert.equal(out.body.error.type, 'authentication_error');
  assert.equal(out.body.error.message, 'Invalid API key');
});

test('错误 type 按状态码细分', () => {
  const cases = [
    [400, 'invalid_request_error'],
    [401, 'authentication_error'],
    [403, 'permission_error'],
    [404, 'not_found_error'],
    [413, 'request_too_large'],
    [429, 'rate_limit_error'],
    [500, 'api_error'],
    [502, 'api_error'],
    [529, 'overloaded_error'],
  ];
  for (const [status, expected] of cases) {
    const err = new UpstreamError(`upstream returned ${status}`, { status, bodyText: '{}' });
    assert.equal(toAnthropicError(err).body.error.type, expected, `status ${status}`);
  }
});

test('无错误体时用 err.message', () => {
  const err = new UpstreamError('boom', { status: 500, bodyText: 'not json' });
  const out = toAnthropicError(err);
  assert.equal(out.statusCode, 500);
  assert.equal(out.body.error.message, 'boom');
});

test('200 body 错误对象映射为标准 Anthropic 错误', () => {
  const out = toAnthropicErrorFromBody({ type: 'invalid_request_error', message: 'bad request' });
  assert.equal(out.statusCode, 400);
  assert.equal(out.body.error.type, 'invalid_request_error');
  assert.equal(out.body.error.message, 'bad request');
});

test('OpenAI insufficient_quota 映射为可重试的 rate_limit_error', () => {
  const out = toAnthropicErrorFromBody({ type: 'insufficient_quota', message: 'quota exhausted' });
  assert.equal(out.statusCode, 429);
  assert.equal(out.body.error.type, 'rate_limit_error');
});

test('未知 error type 兜底为 invalid_request_error', () => {
  const out = toAnthropicErrorFromBody({ message: 'weird' });
  assert.equal(out.statusCode, 400);
  assert.equal(out.body.error.type, 'invalid_request_error');
  assert.equal(out.body.error.message, 'weird');
});

test('普通错误映射为 502', () => {
  const out = toAnthropicError(new Error('network down'));
  assert.equal(out.statusCode, 502);
  assert.equal(out.body.error.message, 'network down');
});
