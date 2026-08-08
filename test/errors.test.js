// test/errors.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAnthropicError } from '../src/convert/errors.js';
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
  assert.equal(out.body.error.type, 'api_error');
  assert.equal(out.body.error.message, 'Invalid API key');
});

test('无错误体时用 err.message', () => {
  const err = new UpstreamError('boom', { status: 500, bodyText: 'not json' });
  const out = toAnthropicError(err);
  assert.equal(out.statusCode, 500);
  assert.equal(out.body.error.message, 'boom');
});

test('普通错误映射为 502', () => {
  const out = toAnthropicError(new Error('network down'));
  assert.equal(out.statusCode, 502);
  assert.equal(out.body.error.message, 'network down');
});
