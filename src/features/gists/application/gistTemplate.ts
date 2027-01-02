export interface GistTemplateVariable {
  name: string;
  defaultValue: string;
}

/**
 * Guardrail against running regex scans on very large files.
 * Files larger than 512 KiB skip template placeholder parsing.
 */
export const MAX_TEMPLATE_CONTENT_LENGTH = 512 * 1024;

/**
 * Matches optional backslash escape followed by `{{name}}` or `{{name:default}}`.
 * - Variable name charset: starts with letter or underscore, followed by letters, digits, underscore, or hyphen (length 1..64)
 * - Default value: any character except `}` or newline (keeps multi-line blocks safe)
 */
const TEMPLATE_PLACEHOLDER_RE = /(\\)?\{\{([A-Za-z_][A-Za-z0-9_-]{0,63})(?::([^\r\n}]*))?\}\}/g;

/**
 * Extracts unique template variables in first-appearance order.
 * Escaped placeholders (`\{{var}}`) are ignored.
 */
export function extractTemplateVariables(content: string): GistTemplateVariable[] {
  if (!content || content.length > MAX_TEMPLATE_CONTENT_LENGTH) {
    return [];
  }

  const seen = new Set<string>();
  const variables: GistTemplateVariable[] = [];
  TEMPLATE_PLACEHOLDER_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TEMPLATE_PLACEHOLDER_RE.exec(content)) !== null) {
    const [, escapeSlash, name, rawDefault] = match;
    if (escapeSlash) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    variables.push({
      name,
      defaultValue: rawDefault ?? '',
    });
  }

  return variables;
}

/**
 * Renders template content by substituting `{{var}}` and `{{var:default}}`
 * with user-provided values (falling back to the placeholder default).
 * Unfilled placeholders without a default preserve their original `{{var}}` token.
 * Escaped `\{{var}}` sequences are unescaped to literal `{{var}}` without substitution.
 */
export function renderTemplate(content: string, values: Record<string, string>): string {
  if (!content || content.length > MAX_TEMPLATE_CONTENT_LENGTH) {
    return content;
  }

  TEMPLATE_PLACEHOLDER_RE.lastIndex = 0;
  return content.replace(
    TEMPLATE_PLACEHOLDER_RE,
    (fullMatch, escapeSlash: string | undefined, name: string, rawDefault: string | undefined) => {
      if (escapeSlash) {
        return fullMatch.slice(1);
      }
      if (Object.hasOwn(values, name)) {
        const value = values[name];
        if (value !== '' || rawDefault !== undefined) {
          return value;
        }
        return fullMatch;
      }
      if (rawDefault !== undefined) {
        return rawDefault;
      }
      return fullMatch;
    },
  );
}

/**
 * Escapes literal backslash, dollar sign, and closing brace for VS Code / Cursor
 * TextMate snippet syntax.
 */
function escapeVSCodeSnippetText(text: string): string {
  return text.replace(/[\\$}]/g, (ch) => `\\${ch}`);
}

/**
 * Converts a Gist template string with `{{var}}` and `{{var:default}}` placeholders
 * into VS Code / Cursor `.code-snippets` body syntax:
 * - Maps variables in first-appearance order to `${1:var}` or `${1:default}`
 * - Reuses the same tabstop index for repeated variable names
 * - Escapes literal `\`, `$`, and `}` in surrounding text and default values
 * - Preserves escaped `\{{var}}` as literal `{{var}}`
 * - Skips regex processing when content exceeds `MAX_TEMPLATE_CONTENT_LENGTH`
 */
export function convertTemplateToVSCodeSnippet(content: string): string {
  if (!content || content.length > MAX_TEMPLATE_CONTENT_LENGTH) {
    return content;
  }

  const indexByName = new Map<string, number>();
  let nextIndex = 1;
  let result = '';
  let lastIndex = 0;

  TEMPLATE_PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TEMPLATE_PLACEHOLDER_RE.exec(content)) !== null) {
    const [fullMatch, escapeSlash, name, rawDefault] = match;
    if (match.index > lastIndex) {
      result += escapeVSCodeSnippetText(content.slice(lastIndex, match.index));
    }

    if (escapeSlash) {
      result += fullMatch.slice(1);
    } else {
      let tabIndex = indexByName.get(name);
      if (tabIndex === undefined) {
        tabIndex = nextIndex;
        nextIndex += 1;
        indexByName.set(name, tabIndex);
        const placeholderText =
          rawDefault !== undefined
            ? escapeVSCodeSnippetText(rawDefault)
            : escapeVSCodeSnippetText(name);
        result += `\${${tabIndex}:${placeholderText}}`;
      } else {
        result += `\${${tabIndex}}`;
      }
    }

    lastIndex = match.index + fullMatch.length;
  }

  if (lastIndex < content.length) {
    result += escapeVSCodeSnippetText(content.slice(lastIndex));
  }

  return result;
}

/**
 * Converts a Gist template string with `{{var}}` and `{{var:default}}` placeholders
 * into Raycast Snippets `{argument name="var"}` syntax.
 * Escaped `\{{var}}` sequences are unescaped to literal `{{var}}`.
 * Skips regex processing when content exceeds `MAX_TEMPLATE_CONTENT_LENGTH`.
 */
export function convertTemplateToRaycastSnippet(content: string): string {
  if (!content || content.length > MAX_TEMPLATE_CONTENT_LENGTH) {
    return content;
  }

  TEMPLATE_PLACEHOLDER_RE.lastIndex = 0;
  return content.replace(
    TEMPLATE_PLACEHOLDER_RE,
    (fullMatch, escapeSlash: string | undefined, name: string) => {
      if (escapeSlash) {
        return fullMatch.slice(1);
      }
      return `{argument name="${name}"}`;
    },
  );
}
