import { describe, expect, it } from 'vitest';
import {
  convertTemplateToRaycastSnippet,
  convertTemplateToVSCodeSnippet,
  extractTemplateVariables,
  MAX_TEMPLATE_CONTENT_LENGTH,
  renderTemplate,
} from './gistTemplate';

describe('gistTemplate', () => {
  it('extracts unique variables in first-appearance order with defaults', () => {
    const content =
      'psql -h {{host:127.0.0.1}} -p {{port:5432}} -U {{user}} -d {{db_name:stars}} # {{host:ignored}}';
    expect(extractTemplateVariables(content)).toEqual([
      { name: 'host', defaultValue: '127.0.0.1' },
      { name: 'port', defaultValue: '5432' },
      { name: 'user', defaultValue: '' },
      { name: 'db_name', defaultValue: 'stars' },
    ]);
  });

  it('ignores escaped placeholders during extraction and unescapes them during rendering', () => {
    const content = 'literal=\\{{keep_me}} actual={{env:prod}} escapedDefault=\\{{foo:bar}}';
    expect(extractTemplateVariables(content)).toEqual([{ name: 'env', defaultValue: 'prod' }]);
    expect(renderTemplate(content, { env: 'staging' })).toBe(
      'literal={{keep_me}} actual=staging escapedDefault={{foo:bar}}',
    );
  });

  it('ignores invalid variable names, dot-path expressions, JSON braces, and names exceeding 64 chars', () => {
    const longName = 'a'.repeat(65);
    const maxLenName = 'a'.repeat(64);
    const content = `{ "nested": { "k": "v" } } {{has space}} {{user.name}} {{.ID}} {{123}} {{-bad}} {{${longName}}} {{${maxLenName}}} {{valid_var-1:yes}}`;
    expect(extractTemplateVariables(content)).toEqual([
      { name: maxLenName, defaultValue: '' },
      { name: 'valid_var-1', defaultValue: 'yes' },
    ]);
    expect(renderTemplate('{{user.name}} {{.ID}} {{valid_var-1:yes}}', {})).toBe(
      '{{user.name}} {{.ID}} yes',
    );
  });

  it('preserves unfilled placeholders without defaults while allowing explicit empty overrides for defaulted ones', () => {
    const content = 'Header: {{title:Default}}\nKey: {{api_key}}\nBody:\n{{body}}';
    expect(renderTemplate(content, { title: '', api_key: '', body: 'line1\nline2' })).toBe(
      'Header: \nKey: {{api_key}}\nBody:\nline1\nline2',
    );
    expect(renderTemplate(content, {})).toBe('Header: Default\nKey: {{api_key}}\nBody:\n{{body}}');
  });

  it('substitutes replacement-pattern characters literally and supports prototype-colliding names', () => {
    const values = Object.fromEntries([
      ['value', "$& $' $$ $1"],
      ['__proto__', 'custom'],
    ]);
    expect(renderTemplate('{{value}} / {{__proto__:fallback}}', values)).toBe(
      "$& $' $$ $1 / custom",
    );
    expect(extractTemplateVariables('{{__proto__:fallback}}')).toEqual([
      { name: '__proto__', defaultValue: 'fallback' },
    ]);
  });

  it('skips parsing for content exceeding MAX_TEMPLATE_CONTENT_LENGTH', () => {
    const huge = `{{host:localhost}}` + 'x'.repeat(MAX_TEMPLATE_CONTENT_LENGTH);
    expect(extractTemplateVariables(huge)).toEqual([]);
    expect(renderTemplate(huge, { host: '10.0.0.1' })).toBe(huge);
    expect(convertTemplateToVSCodeSnippet(huge)).toBe(huge);
    expect(convertTemplateToRaycastSnippet(huge)).toBe(huge);
  });

  it('converts template placeholders to VS Code snippet tabstops with escaping and reuse', () => {
    const content =
      'echo "$HOME" && curl https://{{host:localhost}}:{{port}}/{{host}} \\{{literal}} {ok}';
    expect(convertTemplateToVSCodeSnippet(content)).toBe(
      'echo "\\$HOME" && curl https://${1:localhost}:${2:port}/${1} {{literal}} {ok\\}',
    );
  });

  it('escapes backslashes and dollars inside VS Code default values', () => {
    const content = 'val={{expr:$foo\\bar}}';
    expect(convertTemplateToVSCodeSnippet(content)).toBe('val=${1:\\$foo\\\\bar}');
  });

  it('converts template placeholders to Raycast argument syntax and preserves escaped braces', () => {
    const content = 'psql -h {{host:127.0.0.1}} -U {{user}} --raw \\{{keep}}';
    expect(convertTemplateToRaycastSnippet(content)).toBe(
      'psql -h {argument name="host"} -U {argument name="user"} --raw {{keep}}',
    );
  });
});
