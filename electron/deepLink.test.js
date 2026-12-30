'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const {
  DEEP_LINK_SCHEME,
  MAX_ADD_REPO_PARAM_LENGTH,
  MAX_BATCH_STAR_CONTENT_LENGTH,
  MAX_SNIPPET_CONTENT_LENGTH,
  MAX_SNIPPET_TITLE_LENGTH,
  MAX_RAW_URL_LENGTH,
  RESERVED_GITHUB_ROOTS,
  parseGistUrlValue,
  detectClipboardLink,
  parseDeepLinkUrl,
  findDeepLinkInArgv,
  registerProtocolClient,
  createDeepLinkCoordinator,
} = require('./deepLink');

describe('parseDeepLinkUrl (add-repo)', () => {
  it('rejects non-strings, empty strings, oversized non-scheme URLs, and wrong protocols as invalid-url', () => {
    for (const bad of [null, undefined, 123, {}, [], '', '   ', 'not a url']) {
      assert.deepEqual(parseDeepLinkUrl(bad), { ok: false, errorCode: 'invalid-url' });
    }
    const oversizedHttp = `https://github.com/facebook/react?pad=${'a'.repeat(MAX_RAW_URL_LENGTH)}`;
    assert.deepEqual(parseDeepLinkUrl(oversizedHttp), { ok: false, errorCode: 'invalid-url' });
    assert.deepEqual(parseDeepLinkUrl('https://github.com/facebook/react'), {
      ok: false,
      errorCode: 'invalid-url',
    });
    assert.deepEqual(parseDeepLinkUrl('other-scheme://add-repo?repo=facebook/react'), {
      ok: false,
      errorCode: 'invalid-url',
    });
  });

  it('normalizes supported actions across host and triple-slash pathname formats', () => {
    for (const url of [
      'github-stars-manager://add-repo?repo=facebook/react',
      'GITHUB-STARS-MANAGER:///add-repo?repo=facebook/react',
      'github-stars-manager://add-repo/extra/path?repo=facebook/react',
      'github-stars-manager://ADD?repo=facebook/react',
      'github-stars-manager://add-repository?repo=facebook/react',
      'github-stars-manager://repo?repo=facebook/react',
      'github-stars-manager://star?repo=facebook/react',
    ]) {
      const parsed = parseDeepLinkUrl(url);
      assert.equal(parsed.ok, true, `expected ok for ${url}`);
      assert.equal(parsed.action, 'add-repo');
      assert.equal(parsed.repositoryFullName, 'facebook/react');
      assert.equal(parsed.repoUrl, 'https://github.com/facebook/react');
      assert.equal(parsed.star, false);
    }

    assert.deepEqual(parseDeepLinkUrl('github-stars-manager:///?repo=facebook/react'), {
      ok: false,
      errorCode: 'unsupported-action',
    });
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://delete-repo?repo=facebook/react'), {
      ok: false,
      errorCode: 'unsupported-action',
    });
  });

  it('reads repo from repo, url, or repository query params and rejects missing or oversized repo values', () => {
    assert.equal(
      parseDeepLinkUrl('github-stars-manager://add-repo?url=vercel/next.js').repositoryFullName,
      'vercel/next.js',
    );
    assert.equal(
      parseDeepLinkUrl('github-stars-manager://add-repo?repository=vuejs/core').repositoryFullName,
      'vuejs/core',
    );
    assert.equal(
      parseDeepLinkUrl('github-stars-manager://add-repo?repo=&url=sveltejs/svelte')
        .repositoryFullName,
      'sveltejs/svelte',
    );
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://add-repo'), {
      ok: false,
      errorCode: 'missing-repo',
    });
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://add-repo?repo=%20%20'), {
      ok: false,
      errorCode: 'missing-repo',
    });

    const hugeRepoParam = `https://github.com/facebook/react?q=${'a'.repeat(MAX_ADD_REPO_PARAM_LENGTH)}`;
    assert.deepEqual(
      parseDeepLinkUrl(`github-stars-manager://add-repo?repo=${encodeURIComponent(hugeRepoParam)}`),
      { ok: false, errorCode: 'invalid-repo' },
    );
  });

  it('normalizes valid GitHub URLs, schemeless URLs, and bare slugs', () => {
    const cases = [
      ['https://github.com/owner/repo', 'owner/repo'],
      ['https://github.com/owner/repo.git', 'owner/repo'],
      ['https://github.com/owner/repo/releases/tag/v1.0.0', 'owner/repo'],
      ['https://www.github.com/owner/repo', 'owner/repo'],
      ['http://github.com/owner/repo', 'owner/repo'],
      ['github.com/owner/repo', 'owner/repo'],
      ['www.github.com/owner/repo.git', 'owner/repo'],
      ['owner-1/my_repo.js', 'owner-1/my_repo.js'],
      ['owner/repo.git', 'owner/repo'],
    ];

    for (const [input, expected] of cases) {
      const url = `github-stars-manager://add-repo?repo=${encodeURIComponent(input)}`;
      const parsed = parseDeepLinkUrl(url);
      assert.equal(parsed.ok, true, `expected ${input} to be accepted`);
      assert.equal(parsed.repositoryFullName, expected);
      assert.equal(parsed.repoUrl, `https://github.com/${expected}`);
    }
  });

  it('rejects non-GitHub hosts, reserved GitHub roots, and invalid owner/repo names', () => {
    const invalidInputs = [
      'https://gitlab.com/a/b',
      'https://evil.com/a/b',
      'https://github.com.evil.com/a/b',
      'ftp://github.com/a/b',
      'https://user@github.com/a/b',
      'https://github.com:8443/a/b',
      'https://github.com/only-owner',
      'github.com/only-owner',
      'only-owner',
      'a/b/c',
      'https://github.com/-bad/repo',
      'https://github.com/bad--owner/repo',
      `https://github.com/${'a'.repeat(40)}/repo`,
      'https://github.com/owner/.git',
      'https://github.com/owner/..',
      'https://github.com/owner/.',
      `https://github.com/owner/${'a'.repeat(101)}`,
    ];

    for (const input of invalidInputs) {
      const url = `github-stars-manager://add-repo?repo=${encodeURIComponent(input)}`;
      assert.deepEqual(
        parseDeepLinkUrl(url),
        { ok: false, errorCode: 'invalid-repo' },
        `expected invalid-repo for ${input}`,
      );
    }

    for (const reserved of [
      'settings',
      'Explore',
      'TOPICS',
      'marketplace',
      'sitemap',
      'orgs',
      'customer-stories',
    ]) {
      assert.ok(RESERVED_GITHUB_ROOTS.has(reserved.toLowerCase()));
      const url = `github-stars-manager://add-repo?repo=${encodeURIComponent(`https://github.com/${reserved}/something`)}`;
      assert.deepEqual(parseDeepLinkUrl(url), { ok: false, errorCode: 'invalid-repo' });
    }
  });

  it('parses star parameter aliases and rejects invalid values', () => {
    for (const key of ['star', 'starred', 'addStar', 'autoStar']) {
      for (const truthy of ['true', 'TRUE', '1', 'yes', 'y', 'on', ' Yes ']) {
        const parsed = parseDeepLinkUrl(
          `github-stars-manager://add-repo?repo=a/b&${key}=${encodeURIComponent(truthy)}`,
        );
        assert.equal(parsed.ok, true);
        assert.equal(parsed.star, true);
      }
      for (const falsy of ['', 'false', 'FALSE', '0', 'no', 'n', 'off', ' Off ']) {
        const parsed = parseDeepLinkUrl(
          `github-stars-manager://add-repo?repo=a/b&${key}=${encodeURIComponent(falsy)}`,
        );
        assert.equal(parsed.ok, true);
        assert.equal(parsed.star, false);
      }
    }

    assert.equal(
      parseDeepLinkUrl('github-stars-manager://add-repo?repo=a/b&star=&starred=true').star,
      false,
    );

    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://add-repo?repo=a/b&star=maybe'), {
      ok: false,
      errorCode: 'invalid-star-param',
    });
  });
});

describe('parseDeepLinkUrl (batch-star)', () => {
  it('supports batch-star and all action/content aliases while preserving multi-line markdown', () => {
    const markdown =
      '\n# 推荐项目\n- https://github.com/facebook/react\n- https://github.com/vuejs/core\n';
    for (const action of [
      'batch-star',
      'import-text',
      'import-article',
      'article',
      'batch',
      'import',
      'BATCH-STAR',
    ]) {
      const url = `github-stars-manager://${action}?content=${encodeURIComponent(markdown)}`;
      const parsed = parseDeepLinkUrl(url);
      assert.deepEqual(parsed, {
        ok: true,
        action: 'batch-star',
        content: markdown,
      });
    }

    for (const key of ['content', 'text', 'body', 'markdown', 'article']) {
      const url = `github-stars-manager:///batch-star?${key}=${encodeURIComponent(markdown)}`;
      const parsed = parseDeepLinkUrl(url);
      assert.deepEqual(parsed, {
        ok: true,
        action: 'batch-star',
        content: markdown,
      });
    }

    for (const enc of [
      '',
      'plain',
      'text',
      'txt',
      'utf8',
      'UTF-8',
      'markdown',
      'MD',
      'html',
      'raw',
      'urlencoded',
    ]) {
      const url = `github-stars-manager://batch-star?content=${encodeURIComponent(markdown)}&encoding=${encodeURIComponent(enc)}`;
      assert.deepEqual(parseDeepLinkUrl(url), {
        ok: true,
        action: 'batch-star',
        content: markdown,
      });
    }
  });

  it('accepts long percent-encoded CJK markdown articles within the decoded limit', () => {
    const longBody = '中'.repeat(120_000) + '\nhttps://github.com/facebook/react';
    const url = `github-stars-manager://batch-star?content=${encodeURIComponent(longBody)}&encoding=plain`;
    assert.ok(Buffer.byteLength(longBody, 'utf8') < 512 * 1024);
    assert.ok(url.length > 1024 * 1024);
    const parsed = parseDeepLinkUrl(url);
    assert.deepEqual(parsed, {
      ok: true,
      action: 'batch-star',
      content: longBody,
    });
  });

  it('accepts long markdown articles larger than 512 KiB', () => {
    const longBody = `${'# 仓库推荐\n- https://github.com/facebook/react\n'.repeat(15000)}`;
    assert.ok(longBody.length > 512 * 1024);
    assert.ok(longBody.length < MAX_BATCH_STAR_CONTENT_LENGTH);
    const parsed = parseDeepLinkUrl(
      `github-stars-manager://batch-star?content=${encodeURIComponent(longBody)}&encoding=markdown`,
    );
    assert.deepEqual(parsed, {
      ok: true,
      action: 'batch-star',
      content: longBody,
    });
  });

  it('decodes UTF-8 base64 and base64url content accurately (including unencoded plus signs and trailing +)', () => {
    const markdown =
      '## 每日精选 🚀\nhttps://github.com/vercel/next.js\nhttps://github.com/tailwindlabs/tailwindcss\n';
    const b64 = Buffer.from(markdown, 'utf8').toString('base64');
    const b64Url = Buffer.from(markdown, 'utf8').toString('base64url');

    assert.deepEqual(
      parseDeepLinkUrl(
        `github-stars-manager://batch-star?content=${encodeURIComponent(b64)}&encoding=base64`,
      ),
      { ok: true, action: 'batch-star', content: markdown },
    );
    assert.deepEqual(
      parseDeepLinkUrl(`github-stars-manager://batch-star?content=${b64}&encoding=base64`),
      { ok: true, action: 'batch-star', content: markdown },
    );
    assert.deepEqual(
      parseDeepLinkUrl(
        `github-stars-manager://batch-star?content=${encodeURIComponent(b64Url)}&encoding=base64url`,
      ),
      { ok: true, action: 'batch-star', content: markdown },
    );

    // Trailing unescaped `+` (`abc举` -> `YWJj5Li+`) must not be stripped by trim()
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=YWJj5Li+&encoding=base64'),
      { ok: true, action: 'batch-star', content: 'abc举' },
    );
    // Leading/trailing %20 whitespace is trimmed, while internal %20 is rejected as invalid-content
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=%20YWJj5Li+%20&encoding=base64'),
      { ok: true, action: 'batch-star', content: 'abc举' },
    );
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=YWJj%205Li+&encoding=base64'),
      { ok: false, errorCode: 'invalid-content' },
    );

    // Lower-priority invalid alias must not reject a valid higher-priority alias
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=YWJj&text=%FF&encoding=base64'),
      { ok: true, action: 'batch-star', content: 'abc' },
    );
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?text=%FF&content=YWJj&encoding=base64'),
      { ok: true, action: 'batch-star', content: 'abc' },
    );
    // Selected invalid alias must still fail as invalid-content
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=%FF&text=YWJj&encoding=base64'),
      { ok: false, errorCode: 'invalid-content' },
    );
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=%20&text=%FF&encoding=base64'),
      { ok: false, errorCode: 'invalid-content' },
    );
  });

  it('rejects missing or whitespace-only content as missing-content', () => {
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://batch-star'), {
      ok: false,
      errorCode: 'missing-content',
    });
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://batch-star?content=%20%0A%09'), {
      ok: false,
      errorCode: 'missing-content',
    });

    const whitespaceB64 = Buffer.from('   \n\t  ', 'utf8').toString('base64');
    assert.deepEqual(
      parseDeepLinkUrl(
        `github-stars-manager://batch-star?content=${encodeURIComponent(whitespaceB64)}&encoding=base64`,
      ),
      { ok: false, errorCode: 'missing-content' },
    );
  });

  it('rejects invalid encoding or malformed base64/base64url as invalid-content', () => {
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=abc&encoding=hex'),
      { ok: false, errorCode: 'invalid-content' },
    );
    assert.deepEqual(
      parseDeepLinkUrl(
        'github-stars-manager://batch-star?content=not!valid!base64&encoding=base64',
      ),
      { ok: false, errorCode: 'invalid-content' },
    );
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=abcde&encoding=base64url'),
      { ok: false, errorCode: 'invalid-content' },
    );
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://batch-star?content=YQ=&encoding=base64'),
      { ok: false, errorCode: 'invalid-content' },
    );
  });

  it('rejects oversized decoded content or oversized raw deep-link URLs as content-too-large', () => {
    const oversizedPlain = 'a'.repeat(MAX_BATCH_STAR_CONTENT_LENGTH + 1);
    assert.deepEqual(
      parseDeepLinkUrl(`github-stars-manager://batch-star?content=${oversizedPlain}`),
      { ok: false, errorCode: 'content-too-large' },
    );

    const oversizedB64 = Buffer.from(oversizedPlain, 'utf8').toString('base64');
    assert.deepEqual(
      parseDeepLinkUrl(
        `github-stars-manager://batch-star?content=${encodeURIComponent(oversizedB64)}&encoding=base64`,
      ),
      { ok: false, errorCode: 'content-too-large' },
    );

    const oversizedRawUrl = `${DEEP_LINK_SCHEME}://batch-star?content=${'a'.repeat(MAX_RAW_URL_LENGTH)}`;
    assert.deepEqual(parseDeepLinkUrl(oversizedRawUrl), {
      ok: false,
      errorCode: 'content-too-large',
    });
  });
});

describe('findDeepLinkInArgv', () => {
  it('returns the first matching deep-link argument (case-insensitive) or null', () => {
    assert.equal(findDeepLinkInArgv(null), null);
    assert.equal(findDeepLinkInArgv(['--hidden', '/Applications/App']), null);
    assert.equal(
      findDeepLinkInArgv([
        'app.exe',
        '--flag',
        'GITHUB-STARS-MANAGER://add-repo?repo=facebook/react',
        'github-stars-manager://add-repo?repo=vuejs/core',
      ]),
      'GITHUB-STARS-MANAGER://add-repo?repo=facebook/react',
    );
  });
});

describe('registerProtocolClient', () => {
  it('registers with resolved script arg in defaultApp mode and bare scheme in packaged mode', () => {
    const calls = [];
    const mockApp = {
      setAsDefaultProtocolClient: (...args) => {
        calls.push(args);
        return true;
      },
    };

    assert.equal(
      registerProtocolClient({
        app: mockApp,
        processObj: { defaultApp: false, argv: ['app'], execPath: '/bin/app' },
        pathModule: path,
      }),
      true,
    );
    assert.deepEqual(calls[0], [DEEP_LINK_SCHEME]);

    assert.equal(
      registerProtocolClient({
        app: mockApp,
        processObj: {
          defaultApp: true,
          argv: ['electron', 'electron/main.js'],
          execPath: '/bin/electron',
        },
        pathModule: path,
      }),
      true,
    );
    assert.deepEqual(calls[1], [
      DEEP_LINK_SCHEME,
      '/bin/electron',
      [path.resolve('electron/main.js')],
    ]);
  });

  it('swallows errors when registration throws', () => {
    const throwingApp = {
      setAsDefaultProtocolClient: () => {
        throw new Error('registry locked');
      },
    };
    assert.equal(registerProtocolClient({ app: throwingApp }), false);
    assert.equal(registerProtocolClient({ app: null }), false);
  });
});

describe('createDeepLinkCoordinator', () => {
  it('queues events until consumePending(), then dispatches live and resets on markRendererNotReady()', () => {
    const dispatched = [];
    const woke = [];
    const ensured = [];
    const logs = [];

    const coordinator = createDeepLinkCoordinator({
      maxPending: 2,
      onDispatch: (evt) => dispatched.push(evt),
      onWakeWindow: (evt) => woke.push(evt),
      onEnsureWindow: (evt) => ensured.push(evt),
      onLog: (entry) => logs.push(entry),
    });

    // Dropped oldest when queue exceeds maxPending=2
    coordinator.handleRawUrl('github-stars-manager://add-repo?repo=a/one');
    coordinator.handleRawUrl('github-stars-manager://add-repo?repo=a/two&star=true');
    coordinator.handleRawUrl('github-stars-manager://add-repo?repo=a/three&star=invalid');

    assert.equal(dispatched.length, 0);
    assert.equal(woke.length, 1);
    assert.equal(woke[0].repositoryFullName, 'a/one');
    assert.equal(ensured.length, 2);
    assert.equal(coordinator.getPendingCount(), 2);

    const warnLogs = logs.filter((l) => l.level === 'warn');
    assert.equal(warnLogs.length, 1);
    assert.equal(warnLogs[0].data.errorCode, 'invalid-star-param');
    assert.ok(!String(warnLogs[0].data.preview).includes('star=invalid'));

    const pending = coordinator.consumePending();
    assert.equal(pending.length, 2);
    assert.equal(pending[0].repositoryFullName, 'a/two');
    assert.equal(pending[1].ok, false);
    assert.equal(pending[1].errorCode, 'invalid-star-param');
    assert.equal(coordinator.getPendingCount(), 0);
    assert.notEqual(pending[0].id, pending[1].id);
    assert.match(pending[0].id, /^dl-\d+-\d+$/);

    // Live dispatch while ready
    coordinator.handleRawUrl('github-stars-manager://add-repo?repo=facebook/react');
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].repositoryFullName, 'facebook/react');

    // Navigation resets readiness
    coordinator.markRendererNotReady();
    coordinator.handleRawUrl('github-stars-manager://add-repo?repo=vuejs/core');
    assert.equal(dispatched.length, 1);
    assert.equal(coordinator.consumePending().length, 1);
  });

  it('wakes window for batch-star and logs only contentLength without raw content', () => {
    const dispatched = [];
    const woke = [];
    const ensured = [];
    const logs = [];

    const coordinator = createDeepLinkCoordinator({
      onDispatch: (evt) => dispatched.push(evt),
      onWakeWindow: (evt) => woke.push(evt),
      onEnsureWindow: (evt) => ensured.push(evt),
      onLog: (entry) => logs.push(entry),
    });
    coordinator.consumePending();

    const secretArticle = 'SECRET_ARTICLE_LINE\nhttps://github.com/facebook/react';
    const event = coordinator.handleRawUrl(
      `github-stars-manager://batch-star?content=${encodeURIComponent(secretArticle)}`,
    );

    assert.equal(event.ok, true);
    assert.equal(event.action, 'batch-star');
    assert.equal(event.content, secretArticle);
    assert.equal(woke.length, 1);
    assert.equal(ensured.length, 0);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].content, secretArticle);

    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].data, {
      id: event.id,
      action: 'batch-star',
      contentLength: secretArticle.length,
    });
    assert.ok(!JSON.stringify(logs[0]).includes('SECRET_ARTICLE_LINE'));
  });

  it('redacts fragments, non-allowlisted paths, and userinfo in diagnostic logs for rejected URLs', () => {
    const logs = [];
    const coordinator = createDeepLinkCoordinator({
      onLog: (entry) => logs.push(entry),
    });

    coordinator.handleRawUrl('github-stars-manager://batch-star#content=PRIVATE_ARTICLE_FRAGMENT');
    coordinator.handleRawUrl('https://user:secret@example.com/private-path#SECRET_FRAG');
    coordinator.handleRawUrl('github-stars-manager://secret-action/private-token?foo=bar');

    assert.equal(logs.length, 3);
    assert.equal(logs[0].data.errorCode, 'missing-content');
    assert.ok(!JSON.stringify(logs[0]).includes('PRIVATE_ARTICLE_FRAGMENT'));
    assert.equal(logs[1].data.errorCode, 'invalid-url');
    assert.ok(!JSON.stringify(logs[1]).includes('secret'));
    assert.ok(!JSON.stringify(logs[1]).includes('private-path'));
    assert.ok(!JSON.stringify(logs[1]).includes('SECRET_FRAG'));
    assert.equal(logs[2].data.errorCode, 'unsupported-action');
    assert.ok(!JSON.stringify(logs[2]).includes('secret-action'));
    assert.ok(!JSON.stringify(logs[2]).includes('private-token'));
  });

  it('dispatches save-snippet, watch-release, and open-repo with proper window wake and redacted logs', () => {
    const dispatched = [];
    const woke = [];
    const ensured = [];
    const logs = [];
    const coordinator = createDeepLinkCoordinator({
      onDispatch: (evt) => dispatched.push(evt),
      onWakeWindow: (evt) => woke.push(evt),
      onEnsureWindow: (evt) => ensured.push(evt),
      onLog: (entry) => logs.push(entry),
    });
    coordinator.consumePending();

    const snippetEvt = coordinator.handleRawUrl(
      'github-stars-manager://save-snippet?title=SecretTitle&content=SECRET_SNIPPET_CODE&filename=demo.ts',
    );
    assert.equal(snippetEvt.ok, true);
    assert.equal(snippetEvt.action, 'save-snippet');
    assert.equal(snippetEvt.content, 'SECRET_SNIPPET_CODE');
    assert.equal(woke.length, 1);
    assert.ok(!JSON.stringify(logs[0]).includes('SECRET_SNIPPET_CODE'));
    assert.ok(!JSON.stringify(logs[0]).includes('SecretTitle'));

    const watchEvt = coordinator.handleRawUrl(
      'github-stars-manager://watch-release?repo=vercel/next.js',
    );
    assert.equal(watchEvt.ok, true);
    assert.equal(watchEvt.action, 'watch-release');
    assert.equal(watchEvt.repositoryFullName, 'vercel/next.js');
    assert.equal(ensured.length, 1);

    const openEvt = coordinator.handleRawUrl('github-stars-manager://open-repo?repo=vuejs/core');
    assert.equal(openEvt.ok, true);
    assert.equal(openEvt.action, 'open-repo');
    assert.equal(openEvt.repositoryFullName, 'vuejs/core');
    assert.equal(woke.length, 2);
    assert.equal(dispatched.length, 3);
  });
});

describe('parseDeepLinkUrl (save-snippet, watch-release, open-repo)', () => {
  it('parses save-snippet and its aliases with gist URL or inline code', () => {
    for (const action of ['save-snippet', 'snippet', 'gist', 'save-gist']) {
      const parsed = parseDeepLinkUrl(
        `github-stars-manager://${action}?url=${encodeURIComponent('https://gist.github.com/octocat/aa5a315d61ae9438b18d')}`,
      );
      assert.equal(parsed.ok, true, `expected ok for ${action}`);
      assert.equal(parsed.action, 'save-snippet');
      assert.equal(parsed.gistId, 'aa5a315d61ae9438b18d');
      assert.equal(parsed.gistUrl, 'https://gist.github.com/octocat/aa5a315d61ae9438b18d');
    }

    const codeSnippet = parseDeepLinkUrl(
      'github-stars-manager://save-snippet?title=My+Hook&filename=dir/useDemo.ts&content=export+const+x+%3D+1&public=true',
    );
    assert.equal(codeSnippet.ok, true);
    assert.equal(codeSnippet.action, 'save-snippet');
    assert.equal(codeSnippet.title, 'My Hook');
    assert.equal(codeSnippet.filename, 'dir_useDemo.ts');
    assert.equal(codeSnippet.content, 'export const x = 1');
    assert.equal(codeSnippet.isPublic, true);

    const b64 = Buffer.from('console.log("hi");', 'utf8').toString('base64');
    const b64Parsed = parseDeepLinkUrl(
      `github-stars-manager://snippet?encoding=base64&content=${b64}`,
    );
    assert.equal(b64Parsed.ok, true);
    assert.equal(b64Parsed.content, 'console.log("hi");');
  });

  it('rejects invalid or oversized save-snippet payloads', () => {
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://save-snippet'), {
      ok: false,
      errorCode: 'missing-content',
    });
    assert.deepEqual(
      parseDeepLinkUrl('github-stars-manager://save-snippet?url=https://evil.com/abc'),
      { ok: false, errorCode: 'invalid-content' },
    );
    assert.deepEqual(
      parseDeepLinkUrl(
        `github-stars-manager://save-snippet?content=${'a'.repeat(MAX_SNIPPET_CONTENT_LENGTH + 1)}`,
      ),
      { ok: false, errorCode: 'content-too-large' },
    );
    assert.deepEqual(
      parseDeepLinkUrl(
        `github-stars-manager://save-snippet?content=ok&title=${'t'.repeat(MAX_SNIPPET_TITLE_LENGTH + 1)}`,
      ),
      { ok: false, errorCode: 'content-too-large' },
    );
  });

  it('parses watch-release and open-repo actions and aliases', () => {
    for (const action of ['watch-release', 'release', 'subscribe-release']) {
      const parsed = parseDeepLinkUrl(
        `github-stars-manager://${action}?url=${encodeURIComponent('https://github.com/vercel/ai/releases/tag/v1.0.0')}`,
      );
      assert.equal(parsed.ok, true);
      assert.equal(parsed.action, 'watch-release');
      assert.equal(parsed.repositoryFullName, 'vercel/ai');
      assert.equal(parsed.repoUrl, 'https://github.com/vercel/ai');
    }

    for (const action of ['open-repo', 'open', 'view-repo']) {
      const parsed = parseDeepLinkUrl(`github-stars-manager://${action}?repo=facebook/react`);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.action, 'open-repo');
      assert.equal(parsed.repositoryFullName, 'facebook/react');
      assert.equal(parsed.repoUrl, 'https://github.com/facebook/react');
    }

    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://watch-release'), {
      ok: false,
      errorCode: 'missing-repo',
    });
    assert.deepEqual(parseDeepLinkUrl('github-stars-manager://open-repo?repo=invalid'), {
      ok: false,
      errorCode: 'invalid-repo',
    });
  });
});

describe('parseGistUrlValue & detectClipboardLink', () => {
  it('parses valid gist URLs and detects GitHub repo & gist links from clipboard text', () => {
    assert.deepEqual(parseGistUrlValue('https://gist.github.com/octocat/aa5a315d61ae9438b18d'), {
      owner: 'octocat',
      gistId: 'aa5a315d61ae9438b18d',
      gistUrl: 'https://gist.github.com/octocat/aa5a315d61ae9438b18d',
    });
    assert.deepEqual(parseGistUrlValue('gist.github.com/aa5a315d61ae9438b18d'), {
      owner: null,
      gistId: 'aa5a315d61ae9438b18d',
      gistUrl: 'https://gist.github.com/aa5a315d61ae9438b18d',
    });

    const repoHit = detectClipboardLink('  https://github.com/vercel/ai/releases/tag/v4.0.0  ');
    assert.deepEqual(repoHit, {
      kind: 'repo',
      repositoryFullName: 'vercel/ai',
      repoUrl: 'https://github.com/vercel/ai',
      normalizedUrl: 'https://github.com/vercel/ai',
      displayLabel: 'vercel/ai',
      isReleaseUrl: true,
    });

    const gistHit = detectClipboardLink('https://gist.github.com/octocat/aa5a315d61ae9438b18d');
    assert.deepEqual(gistHit, {
      kind: 'gist',
      gistId: 'aa5a315d61ae9438b18d',
      gistUrl: 'https://gist.github.com/octocat/aa5a315d61ae9438b18d',
      normalizedUrl: 'https://gist.github.com/octocat/aa5a315d61ae9438b18d',
      displayLabel: 'octocat/aa5a315d61ae9438b18d',
    });

    // Rejects bare slugs, multi-line text, non-GitHub URLs, and reserved roots
    assert.equal(detectClipboardLink('src/components'), null);
    assert.equal(detectClipboardLink('https://github.com/vercel/ai\nextra'), null);
    assert.equal(detectClipboardLink('https://gitlab.com/org/repo'), null);
    assert.equal(detectClipboardLink('https://github.com/settings/tokens'), null);
  });
});
