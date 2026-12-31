#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency Node.js Stdio-to-Loopback-HTTP MCP bridge for GitHub Stars Manager.
 * Reads newline-delimited JSON-RPC messages from stdin, forwards them to the local
 * 127.0.0.1 Streamable HTTP /mcp endpoint, and writes JSON-RPC responses to stdout.
 */
const http = require('node:http');
const https = require('node:https');
const readline = require('node:readline');

function parseArgs(argv) {
  const opts = {
    url: process.env.GSM_MCP_URL || 'http://127.0.0.1:3927/mcp',
    token: process.env.GSM_MCP_TOKEN || '',
    redact: process.env.GSM_MCP_REDACT !== '0' && process.env.GSM_MCP_REDACT !== 'false',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      opts.url = argv[++i];
    } else if (arg.startsWith('--url=')) {
      opts.url = arg.slice('--url='.length);
    } else if (arg === '--token' && argv[i + 1]) {
      opts.token = argv[++i];
    } else if (arg.startsWith('--token=')) {
      opts.token = arg.slice('--token='.length);
    } else if (arg === '--no-redact') {
      opts.redact = false;
    } else if (arg === '--redact') {
      opts.redact = true;
    }
  }
  return opts;
}

function redactLogText(text, enabled) {
  if (!enabled) return String(text);
  return String(text)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/\bgsm_mcp_\S+/g, '***[redacted]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '***[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '***[redacted]')
    .replace(
      /([?&](?:token|key|api_key|apikey|access_token|secret|password)=)[^&\s"'<>]+/gi,
      '$1***',
    );
}

function postJsonRpc(endpointUrl, token, bodyString) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(endpointUrl);
    } catch (err) {
      reject(new Error(`Invalid MCP URL: ${err.message}`));
      return;
    }

    const transport = parsed.protocol === 'https:' ? https : http;
    const payload = Buffer.from(bodyString, 'utf8');
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Content-Length': String(payload.length),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        headers,
        timeout: 30000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request to local MCP server timed out'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function writeJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function isJsonRpcNotification(message) {
  return Boolean(
    message &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    !Object.prototype.hasOwnProperty.call(message, 'id'),
  );
}

function isNotificationPayload(message) {
  if (Array.isArray(message)) {
    return message.length > 0 && message.every(isJsonRpcNotification);
  }
  return isJsonRpcNotification(message);
}

function main() {
  const opts = parseArgs(process.argv);
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let queue = Promise.resolve();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    queue = queue.then(async () => {
      let parsedMsg;
      try {
        parsedMsg = JSON.parse(trimmed);
      } catch {
        writeJsonLine({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        });
        return;
      }

      const isNotification = isNotificationPayload(parsedMsg);

      try {
        const response = await postJsonRpc(opts.url, opts.token, trimmed);
        if (isNotification) return;
        if (response.statusCode === 202 || response.statusCode === 204 || !response.body.trim()) {
          return;
        }
        if (response.statusCode >= 400) {
          let errPayload = null;
          try {
            errPayload = JSON.parse(response.body);
          } catch {
            // Non-JSON error
          }
          if (errPayload && errPayload.jsonrpc === '2.0') {
            writeJsonLine(errPayload);
          } else {
            writeJsonLine({
              jsonrpc: '2.0',
              id: parsedMsg && typeof parsedMsg === 'object' ? (parsedMsg.id ?? null) : null,
              error: {
                code: -32000,
                message: redactLogText(
                  `MCP HTTP ${response.statusCode}: ${response.body.slice(0, 300)}`,
                  opts.redact,
                ),
              },
            });
          }
          return;
        }

        // Forward JSON-RPC response line verbatim
        process.stdout.write(`${response.body.trim()}\n`);
      } catch (err) {
        const safeMsg = redactLogText(
          err instanceof Error ? err.message : String(err),
          opts.redact,
        );
        process.stderr.write(`[gsm-mcp-bridge] ${safeMsg}\n`);
        if (!isNotification) {
          writeJsonLine({
            jsonrpc: '2.0',
            id: parsedMsg && typeof parsedMsg === 'object' ? (parsedMsg.id ?? null) : null,
            error: {
              code: -32001,
              message: `Bridge transport error: ${safeMsg}`,
            },
          });
        }
      }
    });
  });

  rl.on('close', () => {
    queue.finally(() => {
      process.exit(0);
    });
  });
}

if (require.main === module) {
  main();
}

module.exports = { isJsonRpcNotification, isNotificationPayload, parseArgs, redactLogText };
