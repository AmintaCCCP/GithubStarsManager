'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  DEFAULT_PROXY_CONFIG,
  buildProxyUrl,
  redactProxyUrl,
  resolveProxyTarget,
  createProxyDispatcher,
} = require('./proxyDispatcher');

function createMockFs(initialJson = null) {
  let stored = initialJson;
  let existsCalls = 0;
  let readCalls = 0;
  let writeCalls = 0;
  return {
    get existsCalls() {
      return existsCalls;
    },
    get readCalls() {
      return readCalls;
    },
    get writeCalls() {
      return writeCalls;
    },
    get stored() {
      return stored;
    },
    existsSync() {
      existsCalls += 1;
      return stored !== null;
    },
    readFileSync() {
      readCalls += 1;
      if (stored === null) {
        throw new Error('ENOENT');
      }
      return stored;
    },
    writeFileSync(_filePath, data) {
      writeCalls += 1;
      stored = data;
    },
  };
}

function createFakeProxyAgentClass(options = {}) {
  const instances = [];
  class FakeProxyAgent {
    constructor(uri) {
      if (options.shouldThrow && options.shouldThrow(uri)) {
        throw options.shouldThrow(uri);
      }
      this.uri = uri;
      this.closed = 0;
      instances.push(this);
    }

    close() {
      this.closed += 1;
      if (options.onClose) {
        return options.onClose(this);
      }
      return Promise.resolve();
    }
  }
  return { FakeProxyAgent, instances };
}

describe('buildProxyUrl & redactProxyUrl', () => {
  it('returns null for disabled or incomplete proxy configs', () => {
    assert.equal(buildProxyUrl(null), null);
    assert.equal(buildProxyUrl(undefined), null);
    assert.equal(
      buildProxyUrl({ enabled: false, type: 'http', host: '127.0.0.1', port: 7890 }),
      null,
    );
    assert.equal(buildProxyUrl({ enabled: true, type: 'http', host: '', port: 7890 }), null);
    assert.equal(buildProxyUrl({ enabled: true, type: 'http', host: '127.0.0.1', port: 0 }), null);
  });

  it('formats HTTP and SOCKS5 URLs with percent-encoded credentials', () => {
    assert.equal(
      buildProxyUrl({ enabled: true, type: 'http', host: '127.0.0.1', port: 7890 }),
      'http://127.0.0.1:7890',
    );
    assert.equal(
      buildProxyUrl({ enabled: true, type: 'socks5', host: 'proxy.local', port: 1080 }),
      'socks5://proxy.local:1080',
    );
    assert.equal(
      buildProxyUrl({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 8080,
        username: 'user@name',
      }),
      'http://user%40name@127.0.0.1:8080',
    );
    assert.equal(
      buildProxyUrl({
        enabled: true,
        type: 'socks5',
        host: '127.0.0.1',
        port: 1080,
        username: 'u:1',
        password: 'p/2@3',
      }),
      'socks5://u%3A1:p%2F2%403@127.0.0.1:1080',
    );
  });

  it('redacts embedded credentials without altering credential-less URLs', () => {
    assert.equal(
      redactProxyUrl('http://alice:p%2F2@127.0.0.1:8080'),
      'http://***:***@127.0.0.1:8080',
    );
    assert.equal(
      redactProxyUrl('socks5://onlyuser@127.0.0.1:1080'),
      'socks5://***:***@127.0.0.1:1080',
    );
    assert.equal(redactProxyUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  });
});

describe('resolveProxyTarget', () => {
  it('prefers configured proxy over environment variables and checks env keys in order', () => {
    const configured = { enabled: true, type: 'http', host: '127.0.0.1', port: 7890 };
    assert.deepEqual(resolveProxyTarget(configured, { HTTPS_PROXY: 'http://env:9000' }), {
      url: 'http://127.0.0.1:7890',
      source: 'configured',
    });

    const disabled = { ...DEFAULT_PROXY_CONFIG };
    assert.deepEqual(
      resolveProxyTarget(disabled, {
        HTTPS_PROXY: 'http://upper-https:1',
        https_proxy: 'http://lower-https:2',
        ALL_PROXY: 'http://upper-all:3',
        all_proxy: 'http://lower-all:4',
      }),
      { url: 'http://upper-https:1', source: 'environment' },
    );
    assert.deepEqual(
      resolveProxyTarget(disabled, {
        https_proxy: 'http://lower-https:2',
        ALL_PROXY: 'http://upper-all:3',
      }),
      { url: 'http://lower-https:2', source: 'environment' },
    );
    assert.deepEqual(
      resolveProxyTarget(disabled, {
        ALL_PROXY: 'http://upper-all:3',
        all_proxy: 'http://lower-all:4',
      }),
      { url: 'http://upper-all:3', source: 'environment' },
    );
    assert.deepEqual(resolveProxyTarget(disabled, { all_proxy: 'http://lower-all:4' }), {
      url: 'http://lower-all:4',
      source: 'environment',
    });
    assert.equal(resolveProxyTarget(disabled, {}), null);
  });
});

describe('createProxyDispatcher', () => {
  it('caches proxy-config.json in memory and performs zero sync disk reads on repeated calls', () => {
    const mockFs = createMockFs(
      JSON.stringify({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
      }),
    );
    const { FakeProxyAgent, instances } = createFakeProxyAgentClass();
    const dispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: mockFs,
      ProxyAgent: FakeProxyAgent,
      env: {},
    });

    const firstConfig = dispatcher.loadProxyConfig();
    assert.equal(firstConfig.host, '127.0.0.1');
    assert.equal(mockFs.existsCalls, 1);
    assert.equal(mockFs.readCalls, 1);

    // Mutating returned object must not corrupt cached config
    firstConfig.host = 'mutated.example';

    for (let i = 0; i < 20; i += 1) {
      const cfg = dispatcher.loadProxyConfig();
      assert.equal(cfg.host, '127.0.0.1');
      dispatcher.getFetchDispatcher();
    }

    assert.equal(mockFs.existsCalls, 1);
    assert.equal(mockFs.readCalls, 1);
    assert.equal(instances.length, 1);
  });

  it('caches default config when file is missing or corrupt without repeating disk reads', () => {
    const missingFs = createMockFs(null);
    const { FakeProxyAgent } = createFakeProxyAgentClass();
    const missingDispatcher = createProxyDispatcher({
      configPath: '/tmp/missing.json',
      fs: missingFs,
      ProxyAgent: FakeProxyAgent,
      env: {},
    });

    assert.deepEqual(missingDispatcher.loadProxyConfig(), DEFAULT_PROXY_CONFIG);
    assert.equal(missingDispatcher.getFetchDispatcher(), undefined);
    assert.equal(missingDispatcher.getFetchDispatcher(), undefined);
    assert.equal(missingFs.existsCalls, 1);
    assert.equal(missingFs.readCalls, 0);

    const errors = [];
    const corruptFs = createMockFs('{not-valid-json');
    const corruptDispatcher = createProxyDispatcher({
      configPath: '/tmp/corrupt.json',
      fs: corruptFs,
      ProxyAgent: FakeProxyAgent,
      env: {},
      onError: (msg, err) => errors.push({ msg, err }),
    });

    assert.deepEqual(corruptDispatcher.loadProxyConfig(), DEFAULT_PROXY_CONFIG);
    assert.equal(corruptDispatcher.getFetchDispatcher(), undefined);
    assert.equal(corruptFs.readCalls, 1);
    assert.equal(errors.length, 1);
  });

  it('reuses the exact same ProxyAgent instance when proxy settings are unchanged', () => {
    const mockFs = createMockFs(
      JSON.stringify({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 8888,
      }),
    );
    const { FakeProxyAgent, instances } = createFakeProxyAgentClass();
    const dispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: mockFs,
      ProxyAgent: FakeProxyAgent,
      env: {},
    });

    const a1 = dispatcher.getFetchDispatcher();
    const a2 = dispatcher.getFetchDispatcher();
    const a3 = dispatcher.getFetchDispatcher();

    assert.ok(a1);
    assert.strictEqual(a1, a2);
    assert.strictEqual(a2, a3);
    assert.equal(instances.length, 1);
    assert.equal(a1.uri, 'http://127.0.0.1:8888');
    assert.equal(a1.closed, 0);
  });

  it('updates cached config and closes superseded ProxyAgent when saveProxyConfig is called', () => {
    const mockFs = createMockFs(
      JSON.stringify({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
      }),
    );
    const { FakeProxyAgent, instances } = createFakeProxyAgentClass();
    const dispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: mockFs,
      ProxyAgent: FakeProxyAgent,
      env: {},
    });

    const first = dispatcher.getFetchDispatcher();
    assert.equal(first.uri, 'http://127.0.0.1:7890');

    // Update port -> old agent is closed immediately on save
    dispatcher.saveProxyConfig({
      enabled: true,
      type: 'http',
      host: '127.0.0.1',
      port: 9090,
    });
    assert.equal(mockFs.writeCalls, 1);
    assert.equal(first.closed, 1);
    assert.equal(dispatcher.loadProxyConfig().port, 9090);
    assert.equal(mockFs.readCalls, 1);

    const second = dispatcher.getFetchDispatcher();
    assert.notStrictEqual(second, first);
    assert.equal(second.uri, 'http://127.0.0.1:9090');
    assert.equal(instances.length, 2);

    // Disable proxy -> active agent is closed and dispatcher returns undefined
    dispatcher.saveProxyConfig({
      enabled: false,
      type: 'http',
      host: '127.0.0.1',
      port: 9090,
    });
    assert.equal(second.closed, 1);
    assert.equal(dispatcher.getFetchDispatcher(), undefined);
    assert.equal(instances.length, 2);
  });

  it('invalidates and closes previous ProxyAgent when environment proxy variables change', () => {
    const mockFs = createMockFs(null);
    const { FakeProxyAgent, instances } = createFakeProxyAgentClass();
    const env = { HTTPS_PROXY: 'http://127.0.0.1:3128' };
    const dispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: mockFs,
      ProxyAgent: FakeProxyAgent,
      env,
    });

    const first = dispatcher.getFetchDispatcher();
    assert.equal(first.uri, 'http://127.0.0.1:3128');
    assert.strictEqual(dispatcher.getFetchDispatcher(), first);

    env.HTTPS_PROXY = 'http://127.0.0.1:3129';
    const second = dispatcher.getFetchDispatcher();
    assert.equal(first.closed, 1);
    assert.notStrictEqual(second, first);
    assert.equal(second.uri, 'http://127.0.0.1:3129');
    assert.equal(instances.length, 2);

    delete env.HTTPS_PROXY;
    assert.equal(dispatcher.getFetchDispatcher(), undefined);
    assert.equal(second.closed, 1);
  });

  it('preserves exact error wrapping messages and cause without leaking credentials', () => {
    const mockFs = createMockFs(
      JSON.stringify({
        enabled: true,
        type: 'http',
        host: 'bad host',
        port: 7890,
        username: 'alice',
        password: 'sample-value',
      }),
    );
    const rootCause = new Error('Invalid URL: http://alice:sample-value@bad host:7890');
    const { FakeProxyAgent } = createFakeProxyAgentClass({
      shouldThrow: () => rootCause,
    });
    const env = {};
    const dispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: mockFs,
      ProxyAgent: FakeProxyAgent,
      env,
    });

    assert.throws(
      () => dispatcher.getFetchDispatcher(),
      (err) => {
        assert.match(err.message, /^Failed to initialize configured proxy agent: /);
        assert.doesNotMatch(err.message, /sample-value/);
        assert.match(err.message, /\*\*\*:\*\*\*@/);
        assert.strictEqual(err.cause, rootCause);
        return true;
      },
    );

    dispatcher.saveProxyConfig({ ...DEFAULT_PROXY_CONFIG });
    env.HTTPS_PROXY = 'bad://env-proxy';
    const envCause = new Error('Invalid environment proxy URL');
    const envDispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: createMockFs(null),
      ProxyAgent: createFakeProxyAgentClass({ shouldThrow: () => envCause }).FakeProxyAgent,
      env,
    });

    assert.throws(
      () => envDispatcher.getFetchDispatcher(),
      (err) => {
        assert.equal(
          err.message,
          'Failed to initialize environment proxy agent: Invalid environment proxy URL',
        );
        assert.strictEqual(err.cause, envCause);
        return true;
      },
    );
  });

  it('closes active ProxyAgent on shutdown and never throws on close failures', () => {
    const mockFs = createMockFs(
      JSON.stringify({
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
      }),
    );
    const { FakeProxyAgent, instances } = createFakeProxyAgentClass({
      onClose: () => Promise.reject(new Error('socket drain failed')),
    });
    const dispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: mockFs,
      ProxyAgent: FakeProxyAgent,
      env: {},
    });

    const first = dispatcher.getFetchDispatcher();
    assert.doesNotThrow(() => dispatcher.close());
    assert.equal(first.closed, 1);

    // Calling close again is a no-op; subsequent getFetchDispatcher allocates a fresh agent
    assert.doesNotThrow(() => dispatcher.close());
    assert.equal(first.closed, 1);

    const second = dispatcher.getFetchDispatcher();
    assert.notStrictEqual(second, first);
    assert.equal(instances.length, 2);

    // Synchronous throw from agent.close() is also swallowed safely
    const syncThrowDispatcher = createProxyDispatcher({
      configPath: '/tmp/proxy-config.json',
      fs: createMockFs(mockFs.stored),
      ProxyAgent: createFakeProxyAgentClass({
        onClose: () => {
          throw new Error('sync close failure');
        },
      }).FakeProxyAgent,
      env: {},
    });
    syncThrowDispatcher.getFetchDispatcher();
    assert.doesNotThrow(() => syncThrowDispatcher.close());
  });

  it('is wired into electron/main.js for config, applyProxy, and will-quit cleanup', () => {
    const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    assert.match(mainSource, /require\('\.\/proxyDispatcher'\)/);
    assert.match(mainSource, /createProxyDispatcher\(/);
    assert.match(mainSource, /buildProxyUrl\(config\)/);
    assert.match(mainSource, /app\.on\('will-quit'[\s\S]*?proxyDispatcher\.close\(\)/);
  });
});
