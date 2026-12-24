const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const composeFile = path.resolve(__dirname, '..', 'docker-compose.fullstack.yml');
const compose = fs.readFileSync(composeFile, 'utf8');

test('fullstack compose forwards CSP_UPGRADE_INSECURE_REQUESTS with a safe default', () => {
  assert.match(
    compose,
    /^ {2}app:\r?\n(?:(?!^ {2}\S)[\s\S])*?^ {4}environment:\r?\n(?:(?!^ {4}\S)[\s\S])*?^ {6}CSP_UPGRADE_INSECURE_REQUESTS:\s*\$\{CSP_UPGRADE_INSECURE_REQUESTS:-true\}\r?$/m,
    'the fullstack service must pass the variable through and default it to true',
  );
});
