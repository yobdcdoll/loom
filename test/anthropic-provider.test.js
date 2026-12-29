import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createAnthropicProvider, convertMessages, AnthropicProviderError } from '../src/providers/anthropic.js';
import { runTask } from '../src/runner.js';
import { makeTempDir } from './_helpers.js';

async function startMock(t, handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const record = { method: req.method, url: req.url, headers: req.headers, body, raw };
    requests.push(record);
    await handler(record, res, req);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

function messageResponse(content, usage = { input_tokens: 10, output_tokens: 5 }, stopReason = 'end_turn') {
  return { id: 'msg_test', type: 'message', role: 'assistant', model: 'mock-model', content, stop_reason: stopReason, usage };
}

test('anthropic provider: POST {base}/v1/messages with Bearer auth, anthropic-version, tools schema, and parses text + usage', async (t) => {
  const mock = await startMock(t, (record, res) => {
    sendJson(res, 200, messageResponse([{ type: 'text', text: 'pong' }]));
  });
  const provider = createAnthropicProvider({
    baseUrl: `${mock.baseUrl}/`,
    authToken: 'test-token-secret',
    model: 'test-model',
    maxTokens: 256,
  });
  assert.equal(provider.name, 'anthropic');
  assert.equal(provider.model, 'test-model');

  const response = await provider.complete({
    messages: [
      { role: 'system', content: 'You are a helpful agent.' },
      { role: 'user', content: 'Say pong' },
    ],
    tools: [
      {
        name: 'read_file',
        description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      },
    ],
  });

  assert.deepEqual(response, {
    text: 'pong',
    toolCall: null,
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  });

  assert.equal(mock.requests.length, 1);
  const req = mock.requests[0];
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/v1/messages');
  assert.equal(req.headers.authorization, 'Bearer test-token-secret');
  assert.equal(req.headers['x-api-key'], undefined);
  assert.equal(req.headers['anthropic-version'], '2023-06-01');
  assert.match(req.headers['content-type'], /application\/json/);
  assert.equal(req.body.model, 'test-model');
  assert.equal(req.body.max_tokens, 256);
  assert.equal(req.body.system, 'You are a helpful agent.');
  assert.deepEqual(req.body.messages, [{ role: 'user', content: 'Say pong' }]);
  assert.deepEqual(req.body.tools, [
    {
      name: 'read_file',
      description: 'Read a file',
      input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  ]);
});

test('anthropic provider: uses x-api-key when only ANTHROPIC_API_KEY-style key is configured', async (t) => {
  const mock = await startMock(t, (record, res) => {
    sendJson(res, 200, messageResponse([{ type: 'text', text: 'ok' }]));
  });
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, apiKey: 'key-123', model: 'm', env: {} });
  await provider.complete({ messages: [{ role: 'user', content: 'hi' }] });
  const headers = mock.requests[0].headers;
  assert.equal(headers['x-api-key'], 'key-123');
  assert.equal(headers.authorization, undefined);
  assert.equal(headers['anthropic-version'], '2023-06-01');
});

test('anthropic provider: env resolution (ANTHROPIC_MODEL overrides ANTHROPIC_DEFAULT_SONNET_MODEL; default base URL)', async (t) => {
  const mock = await startMock(t, (record, res) => {
    sendJson(res, 200, messageResponse([{ type: 'text', text: 'ok' }]));
  });

  const withDefault = createAnthropicProvider({
    env: {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_AUTH_TOKEN: 'env-token',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'env-sonnet-model',
    },
  });
  await withDefault.complete({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(mock.requests[0].body.model, 'env-sonnet-model');
  assert.equal(mock.requests[0].headers.authorization, 'Bearer env-token');

  const withExplicitModel = createAnthropicProvider({
    env: {
      ANTHROPIC_BASE_URL: mock.baseUrl,
      ANTHROPIC_AUTH_TOKEN: 'env-token',
      ANTHROPIC_MODEL: 'env-explicit-model',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'env-sonnet-model',
    },
  });
  await withExplicitModel.complete({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(mock.requests[1].body.model, 'env-explicit-model');

  // Default base URL is api.anthropic.com (no request sent here).
  const defaults = { ...process.env };
  delete defaults.ANTHROPIC_BASE_URL;
  const defaultUrl = createAnthropicProvider({
    env: { ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_MODEL: 'm' },
    fetchImpl: async (url) => {
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      return new Response(JSON.stringify(messageResponse([{ type: 'text', text: 'ok' }])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  await defaultUrl.complete({ messages: [{ role: 'user', content: 'hi' }] });
});

test('anthropic provider: parses tool_use (with text + cache tokens) into { text, toolCall, usage }', async (t) => {
  const mock = await startMock(t, (record, res) => {
    sendJson(
      res,
      200,
      messageResponse(
        [
          { type: 'text', text: 'Let me read that file.' },
          { type: 'tool_use', id: 'call_abc', name: 'read_file', input: { path: 'a.txt' } },
        ],
        { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 },
        'tool_use',
      ),
    );
  });
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, authToken: 't', model: 'm' });
  const response = await provider.complete({
    messages: [{ role: 'user', content: 'read a.txt' }],
    tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } }],
  });
  assert.equal(response.text, 'Let me read that file.');
  assert.deepEqual(response.toolCall, { name: 'read_file', arguments: { path: 'a.txt' } });
  assert.deepEqual(response.usage, { inputTokens: 16, outputTokens: 5, totalTokens: 21 });
});

test('anthropic provider: tool_use arguments given as JSON string are parsed; invalid JSON / non-object rejected', async (t) => {
  const replies = [
    messageResponse([{ type: 'tool_use', id: 'call_1', name: 'read_file', input: '{"path":"b.txt"}' }], undefined, 'tool_use'),
    messageResponse([{ type: 'tool_use', id: 'call_2', name: 'read_file', input: '{"path":' }], undefined, 'tool_use'),
    messageResponse([{ type: 'tool_use', id: 'call_3', name: 'read_file', input: ['not', 'object'] }], undefined, 'tool_use'),
  ];
  let i = 0;
  const mock = await startMock(t, (record, res) => sendJson(res, 200, replies[i++]));
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, authToken: 't', model: 'm' });

  const ok = await provider.complete({ messages: [{ role: 'user', content: 'x' }] });
  assert.deepEqual(ok.toolCall, { name: 'read_file', arguments: { path: 'b.txt' } });

  await assert.rejects(
    () => provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => err instanceof AnthropicProviderError && err.code === 'INVALID_TOOL_ARGUMENTS' && /invalid JSON/.test(err.message),
  );
  await assert.rejects(
    () => provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => err instanceof AnthropicProviderError && err.code === 'INVALID_TOOL_ARGUMENTS' && /must be a JSON object/.test(err.message),
  );
});

test('anthropic provider: converts assistant toolCall + tool result into tool_use / tool_result blocks with is_error', async (t) => {
  const mock = await startMock(t, (record, res) => {
    sendJson(res, 200, messageResponse([{ type: 'text', text: 'final' }]));
  });
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, authToken: 't', model: 'm' });
  const toolResultContent = JSON.stringify({ ok: false, exitCode: 1, stdout: '', stderr: 'nope' });
  await provider.complete({
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'fix it' },
      { role: 'assistant', content: '', toolCall: { name: 'read_file', arguments: { path: 'a.txt' } }, callId: 'call_1' },
      { role: 'tool', name: 'read_file', callId: 'call_1', content: toolResultContent },
      { role: 'assistant', content: 'thinking...', toolCall: { name: 'write_file', arguments: { path: 'a.txt', content: 'x' } }, callId: 'call_2' },
      { role: 'tool', name: 'write_file', callId: 'call_2', content: JSON.stringify({ ok: true }) },
    ],
  });
  const body = mock.requests[0].body;
  assert.equal(body.system, 'sys');
  assert.deepEqual(body.messages, [
    { role: 'user', content: 'fix it' },
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.txt' } }],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call_1', content: toolResultContent, is_error: true }],
    },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'thinking...' },
        { type: 'tool_use', id: 'call_2', name: 'write_file', input: { path: 'a.txt', content: 'x' } },
      ],
    },
    {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'call_2', content: JSON.stringify({ ok: true }) }],
    },
  ]);
});

test('anthropic provider: non-2xx errors are classified (HTTP_401 / HTTP_500) and never leak the token', async (t) => {
  let mode = '401';
  const mock = await startMock(t, (record, res) => {
    if (mode === '401') {
      sendJson(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    } else {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('upstream exploded ' + 'x'.repeat(3000));
    }
  });
  const secret = 'super-secret-token-xyz';
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, authToken: secret, model: 'm' });

  await assert.rejects(
    () => provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => {
      assert.equal(err.code, 'HTTP_401');
      assert.equal(err.status, 401);
      assert.match(err.message, /HTTP 401/);
      assert.match(err.message, /invalid x-api-key/);
      assert.equal(JSON.stringify({ message: err.message, stack: err.stack }).includes(secret), false);
      return true;
    },
  );

  mode = '500';
  await assert.rejects(
    () => provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => {
      assert.equal(err.code, 'HTTP_500');
      assert.equal(err.status, 500);
      assert.match(err.message, /upstream exploded/);
      assert.ok(err.message.length < 1200, 'error body should be truncated');
      assert.equal(err.message.includes(secret), false);
      return true;
    },
  );
});

test('anthropic provider: invalid 200 responses (non-JSON / no content / error object) are rejected as INVALID_RESPONSE or API_ERROR', async (t) => {
  const replies = [
    { status: 200, raw: 'not json at all' },
    { status: 200, json: { id: 'msg', type: 'message', role: 'assistant' } },
    { status: 200, json: { id: 'msg', type: 'message', role: 'assistant', content: [{ type: 'thinking', thinking: '...' }] } },
    { status: 200, json: { type: 'error', error: { type: 'overloaded_error', message: 'busy' } } },
  ];
  let i = 0;
  const mock = await startMock(t, (record, res) => {
    const reply = replies[i++];
    if (reply.raw !== undefined) {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(reply.raw);
    } else {
      sendJson(res, reply.status, reply.json);
    }
  });
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, authToken: 't', model: 'm' });

  await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: 'x' }] }), (e) => e.code === 'INVALID_RESPONSE');
  await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: 'x' }] }), (e) => e.code === 'INVALID_RESPONSE');
  await assert.rejects(() => provider.complete({ messages: [{ role: 'user', content: 'x' }] }), (e) => e.code === 'INVALID_RESPONSE');
  await assert.rejects(
    () => provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (e) => e.code === 'overloaded_error' && /busy/.test(e.message),
  );
});

test('anthropic provider: request timeout -> LLM_TIMEOUT; external abort -> AbortError; network error -> NETWORK_ERROR', async (t) => {
  const hanging = await startMock(t, () => {
    /* never respond */
  });
  const provider = createAnthropicProvider({ baseUrl: hanging.baseUrl, authToken: 't', model: 'm', timeoutMs: 60 });
  const started = Date.now();
  await assert.rejects(
    () => provider.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => err.code === 'LLM_TIMEOUT' && /timed out/.test(err.message),
  );
  assert.ok(Date.now() - started < 2_000);

  const slow = await startMock(t, () => {});
  const provider2 = createAnthropicProvider({ baseUrl: slow.baseUrl, authToken: 't', model: 'm', timeoutMs: 5_000 });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('user-stop'), 30);
  await assert.rejects(
    () => provider2.complete({ messages: [{ role: 'user', content: 'x' }], signal: controller.signal }),
    (err) => err.name === 'AbortError',
  );
  clearTimeout(timer);

  const provider3 = createAnthropicProvider({
    baseUrl: 'http://127.0.0.1:1',
    authToken: 't',
    model: 'm',
    timeoutMs: 2_000,
  });
  await assert.rejects(
    () => provider3.complete({ messages: [{ role: 'user', content: 'x' }] }),
    (err) => err.code === 'NETWORK_ERROR' && /LLM request failed/.test(err.message),
  );
});

test('anthropic provider: configuration errors (missing credentials / model / bad base URL) throw CONFIG_ERROR', () => {
  assert.throws(() => createAnthropicProvider({ env: {} }), (e) => e.code === 'CONFIG_ERROR' && /ANTHROPIC_AUTH_TOKEN/.test(e.message));
  assert.throws(
    () => createAnthropicProvider({ env: { ANTHROPIC_AUTH_TOKEN: 't' } }),
    (e) => e.code === 'CONFIG_ERROR' && /ANTHROPIC_MODEL/.test(e.message),
  );
  assert.throws(
    () => createAnthropicProvider({ baseUrl: 'ftp://x', authToken: 't', model: 'm' }),
    (e) => e.code === 'CONFIG_ERROR',
  );
  assert.throws(() => convertMessages([{ role: 'tool', content: 'x' }]), (e) => e.code === 'INVALID_REQUEST');
});

test('anthropic provider end-to-end with runTask (mock server): tool_use -> tool_result -> verify -> final; secrets never enter events', async (t) => {
  const workDir = makeTempDir(t, 'baton-anth-work-');
  const dataDir = makeTempDir(t, 'baton-anth-data-');
  fs.writeFileSync(path.join(workDir, 'hello.txt'), 'hi there', 'utf8');

  const mock = await startMock(t, (record, res) => {
    if (record.body.messages.length === 1) {
      sendJson(
        res,
        200,
        messageResponse(
          [{ type: 'tool_use', id: 'call_real_1', name: 'read_file', input: { path: 'hello.txt' } }],
          { input_tokens: 20, output_tokens: 8 },
          'tool_use',
        ),
      );
      return;
    }
    sendJson(
      res,
      200,
      messageResponse([{ type: 'text', text: '文件内容是 hi there。' }], { input_tokens: 30, output_tokens: 12 }),
    );
  });

  const secret = 'sk-ant-test-secret-do-not-log';
  const provider = createAnthropicProvider({ baseUrl: mock.baseUrl, authToken: secret, model: 'mock-model' });
  const result = await runTask({
    goal: '读取 hello.txt 并告诉我内容',
    verify: { command: `"${process.execPath}" -e "process.exit(0)"` },
    budget: { maxSteps: 5, maxMs: 15_000 },
    provider,
    toolContext: { dir: workDir },
    dataDir,
  });

  assert.equal(result.summary.status, 'succeeded');
  assert.equal(result.summary.finalText, '文件内容是 hi there。');
  assert.equal(result.summary.verified, true);
  assert.deepEqual(result.summary.provider, { name: 'anthropic', model: 'mock-model' });
  assert.equal(result.summary.inputTokens, 50);
  assert.equal(result.summary.outputTokens, 20);
  assert.equal(result.summary.tokensUsed, 70);

  const events = result.events;
  assert.equal(events.find((e) => e.type === 'tool.called').payload.name, 'read_file');
  assert.equal(events.find((e) => e.type === 'tool.result').payload.stdout, 'hi there');
  assert.deepEqual(
    events.filter((e) => e.type === 'llm.responded').map((e) => e.payload.usage),
    [
      { inputTokens: 20, outputTokens: 8, totalTokens: 28 },
      { inputTokens: 30, outputTokens: 12, totalTokens: 42 },
    ],
  );

  // Secrets must never appear in events or the raw log file.
  assert.equal(JSON.stringify(events).includes(secret), false);
  assert.equal(fs.readFileSync(result.logPath, 'utf8').includes(secret), false);
  assert.equal(mock.requests.every((r) => r.headers.authorization === `Bearer ${secret}`), true);

  // Second request carried the tool_result produced by read_file.
  const second = mock.requests[1].body;
  const toolResultMsg = second.messages.find((m) => m.role === 'user' && Array.isArray(m.content) && m.content[0]?.type === 'tool_result');
  assert.ok(toolResultMsg, 'second Anthropic request must include a tool_result block');
  assert.equal(toolResultMsg.content[0].tool_use_id, 'call_1');
  assert.match(toolResultMsg.content[0].content, /hi there/);
  assert.equal(toolResultMsg.content[0].is_error, undefined);
  // Provider tool_use id from the response is replaced by the loop's consistent callId when echoing back.
  const assistantMsg = second.messages.find((m) => m.role === 'assistant');
  assert.equal(assistantMsg.content[0].type, 'tool_use');
  assert.equal(assistantMsg.content[0].id, 'call_1');
});
