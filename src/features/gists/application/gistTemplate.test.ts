import { describe, expect, it } from 'vitest';
import {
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

  it('ignores invalid variable names, JSON braces, and names exceeding 64 chars', () => {
    const longName = 'a'.repeat(65);
    const content = `{ "nested": { "k": "v" } } {{has space}} {{${longName}}} {{valid.var-1_ok:yes}}`;
    expect(extractTemplateVariables(content)).toEqual([
      { name: 'valid.var-1_ok', defaultValue: 'yes' },
    ]);
  });

  it('substitutes user values including empty strings and multiline text', () => {
    const content = 'Header: {{title:Default}}\nBody:\n{{body}}';
    expect(renderTemplate(content, { title: '', body: 'line1\nline2' })).toBe(
      'Header: \nBody:\nline1\nline2',
    );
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
  });
});
