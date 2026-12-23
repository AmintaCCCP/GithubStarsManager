import { describe, it, expect } from 'vitest';
import rehypeSanitize from 'rehype-sanitize';
import { githubMarkdownSchema } from './sanitizeSchema';

function sanitizeAnchorHref(href: string): string | undefined {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'a',
        properties: { href },
        children: [{ type: 'text', value: 'link' }],
      },
    ],
  };
  const transform = rehypeSanitize(githubMarkdownSchema as Parameters<typeof rehypeSanitize>[0]);
  const sanitized = transform(tree as never) as {
    children?: Array<{ properties?: { href?: string } }>;
  };
  return sanitized.children?.[0]?.properties?.href;
}

describe('githubMarkdownSchema', () => {
  it('restricts href protocols to http, https, and mailto', () => {
    expect(githubMarkdownSchema.protocols?.href).toEqual(['http', 'https', 'mailto']);
  });

  it('strips irc, ircs, xmpp, file, smb, and javascript href attributes', () => {
    for (const badHref of [
      'irc://irc.libera.chat/room',
      'ircs://irc.libera.chat/room',
      'xmpp:user@example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'smb://192.168.1.1/share',
    ]) {
      expect(sanitizeAnchorHref(badHref)).toBeUndefined();
    }
  });

  it('preserves https, http://localhost, LAN http, and mailto href attributes', () => {
    for (const goodHref of [
      'https://github.com/AmintaCCCP/GithubStarsManager',
      'http://localhost:3000/dashboard',
      'http://127.0.0.1:8080/api',
      'http://192.168.1.10:5244/dav',
      'mailto:user@example.com',
    ]) {
      expect(sanitizeAnchorHref(goodHref)).toBe(goodHref);
    }
  });
});
