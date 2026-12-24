/* Zero-dependency unit tests for Git auth helpers in publish.mjs.
 * Run: node test-publish.mjs */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildGitAuthEnv, buildRemoteUrl } from './publish.mjs';

let failures = 0;
const check = (name, actual, expected) => {
  if (actual !== expected) {
    failures += 1;
    console.error(
      `FAIL ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  } else {
    console.log(`ok   ${name}`);
  }
};

const checkThrows = (name, fn) => {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  check(name, threw, true);
};

// 1. Clean remote URL without embedded credentials
const remoteUrl = buildRemoteUrl('owner/repo');
check('buildRemoteUrl returns clean HTTPS URL', remoteUrl, 'https://github.com/owner/repo.git');
check('buildRemoteUrl has no @ credential separator', remoteUrl.includes('@'), false);

// 2. Basic auth header encoding and GIT_TERMINAL_PROMPT
const sampleToken = 'sample-token-value';
const authEnv = buildGitAuthEnv(sampleToken, { PATH: '/usr/bin' });
const expectedBasic = Buffer.from(`x-access-token:${sampleToken}`, 'utf8').toString('base64');
check('GIT_TERMINAL_PROMPT disabled', authEnv.GIT_TERMINAL_PROMPT, '0');
check('GIT_CONFIG_COUNT initialized to 1', authEnv.GIT_CONFIG_COUNT, '1');
check(
  'GIT_CONFIG_KEY_0 targets github extraheader',
  authEnv.GIT_CONFIG_KEY_0,
  'http.https://github.com/.extraheader',
);
check(
  'GIT_CONFIG_VALUE_0 encodes x-access-token basic header',
  authEnv.GIT_CONFIG_VALUE_0,
  `AUTHORIZATION: basic ${expectedBasic}`,
);
check('existing env vars preserved', authEnv.PATH, '/usr/bin');

// 3. Shell metacharacters in token are safely Base64-encoded without shell parsing
const metaToken = 'tok$"quotes\'and;pipe|&$(id)';
const metaEnv = buildGitAuthEnv(metaToken, {});
const decodedMeta = Buffer.from(
  metaEnv.GIT_CONFIG_VALUE_0.replace('AUTHORIZATION: basic ', ''),
  'base64',
).toString('utf8');
check(
  'shell metacharacters preserved verbatim in Base64 payload',
  decodedMeta,
  `x-access-token:${metaToken}`,
);

// 4. Appending to existing GIT_CONFIG_COUNT without clobbering earlier entries
const appendedEnv = buildGitAuthEnv(sampleToken, {
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'safe.directory',
  GIT_CONFIG_VALUE_0: '*',
  GIT_CONFIG_KEY_1: 'core.autocrlf',
  GIT_CONFIG_VALUE_1: 'false',
});
check('existing GIT_CONFIG_COUNT incremented', appendedEnv.GIT_CONFIG_COUNT, '3');
check('existing GIT_CONFIG_KEY_0 untouched', appendedEnv.GIT_CONFIG_KEY_0, 'safe.directory');
check('existing GIT_CONFIG_KEY_1 untouched', appendedEnv.GIT_CONFIG_KEY_1, 'core.autocrlf');
check(
  'new header appended at index 2',
  appendedEnv.GIT_CONFIG_KEY_2,
  'http.https://github.com/.extraheader',
);
check(
  'new header value appended at index 2',
  appendedEnv.GIT_CONFIG_VALUE_2,
  `AUTHORIZATION: basic ${expectedBasic}`,
);

// 5. Invalid GIT_CONFIG_COUNT falls back to 0
const fallbackEnv = buildGitAuthEnv(sampleToken, { GIT_CONFIG_COUNT: 'not-a-number' });
check('invalid GIT_CONFIG_COUNT falls back to 1', fallbackEnv.GIT_CONFIG_COUNT, '1');
check(
  'fallback writes key at index 0',
  fallbackEnv.GIT_CONFIG_KEY_0,
  'http.https://github.com/.extraheader',
);

// 6. Reject empty tokens and CR/LF header injection
checkThrows('empty token rejected', () => buildGitAuthEnv('', {}));
checkThrows('LF in token rejected', () => buildGitAuthEnv('tok\nX-Injected: 1', {}));
checkThrows('CR in token rejected', () => buildGitAuthEnv('tok\rX-Injected: 1', {}));

// 7. Temporary git repository check: .git/config holds no plaintext token and
//    extraheader is only visible when auth env is injected.
const repoDir = mkdtempSync(path.join(tmpdir(), 'ui-preview-publish-test-'));
try {
  execFileSync('git', ['init', '-q', repoDir], { encoding: 'utf8' });
  execFileSync('git', ['-C', repoDir, 'remote', 'add', 'origin', buildRemoteUrl('owner/repo')], {
    encoding: 'utf8',
  });

  const gitConfig = readFileSync(path.join(repoDir, '.git', 'config'), 'utf8');
  check(
    '.git/config contains clean remote URL',
    gitConfig.includes('https://github.com/owner/repo.git'),
    true,
  );
  check('.git/config contains no plaintext token', gitConfig.includes(sampleToken), false);
  check('.git/config contains no credential.helper', gitConfig.includes('credential'), false);

  let unauthFound = true;
  try {
    execFileSync(
      'git',
      ['-C', repoDir, 'config', '--get', 'http.https://github.com/.extraheader'],
      {
        encoding: 'utf8',
        env: { ...process.env, GIT_CONFIG_COUNT: '0' },
      },
    );
  } catch {
    unauthFound = false;
  }
  check('extraheader absent without auth env', unauthFound, false);

  const resolvedHeader = execFileSync(
    'git',
    ['-C', repoDir, 'config', '--get', 'http.https://github.com/.extraheader'],
    {
      encoding: 'utf8',
      env: buildGitAuthEnv(sampleToken, { ...process.env, GIT_CONFIG_COUNT: '0' }),
    },
  ).trim();
  check(
    'extraheader resolves via git config when auth env injected',
    resolvedHeader,
    `AUTHORIZATION: basic ${expectedBasic}`,
  );
} finally {
  rmSync(repoDir, { recursive: true, force: true });
}

process.exit(failures ? 1 : 0);
