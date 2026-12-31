'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { isNotificationPayload } = require('./mcpStdioBridge.cjs');

function runBridge(url, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(__dirname, 'mcpStdioBridge.cjs'), '--url', url],
      {
        env: { ...process.env, GSM_MCP_TOKEN: 'test-token' },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('isNotificationPayload recognizes single notifications and all-notification batches', () => {
  assert.equal(isNotificationPayload({ jsonrpc: '2.0', method: 'ping' }), true);
  assert.equal(isNotificationPayload({ jsonrpc: '2.0', id: 1, method: 'ping' }), false);
  assert.equal(
    isNotificationPayload([
      { jsonrpc: '2.0', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]),
    true,
  );
  assert.equal(
    isNotificationPayload([
      { jsonrpc: '2.0', method: 'ping' },
      { jsonrpc: '2.0', id: 2, method: 'ping' },
    ]),
    false,
  );
});

test('stdio bridge writes no stdout for notification requests even if HTTP returns a fake response', async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push(body);
      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        // Keep the fake response for malformed requests.
      }
      const messages = Array.isArray(parsed) ? parsed : [parsed];
      const requestMessage = messages.find(
        (message) =>
          message &&
          typeof message === 'object' &&
          Object.prototype.hasOwnProperty.call(message, 'id'),
      );
      response.writeHead(200, { 'Content-Type': 'application/json' });
      if (requestMessage) {
        const result = { jsonrpc: '2.0', id: requestMessage.id, result: { ok: true } };
        response.end(JSON.stringify(Array.isArray(parsed) ? [result] : result));
      } else {
        response.end(JSON.stringify({ jsonrpc: '2.0', id: null, result: { fake: true } }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/mcp`;

  try {
    const single = await runBridge(
      url,
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    assert.equal(single.code, 0);
    assert.equal(single.stdout, '');
    assert.equal(requests.length, 1);

    const batch = await runBridge(
      url,
      `${JSON.stringify([
        { jsonrpc: '2.0', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
      ])}\n`,
    );
    assert.equal(batch.code, 0);
    assert.equal(batch.stdout, '');
    assert.equal(requests.length, 2);

    const request = await runBridge(
      url,
      `${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' })}\n`,
    );
    assert.equal(request.code, 0);
    assert.match(request.stdout, /"id":7/);
    assert.match(request.stdout, /"ok":true/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
