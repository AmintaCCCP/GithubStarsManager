import type { Repository } from '../types';
import type { PluginExporterFile, PluginExporterResult } from './types';

export const BUILTIN_KNOWLEDGE_BASE_PLUGIN_ID = 'gsm.builtin.knowledge-base-exporter';
export const BUILTIN_KNOWLEDGE_BASE_EXPORTER_ID = 'obsidian-markdown-knowledge-base';
export const BUILTIN_KNOWLEDGE_BASE_PERMISSIONS = [
  'repositories:read',
  'repositories:personal-read',
] as const;

export const GSM_AUTO_START = '<!-- GSM:AUTO-START -->';
export const GSM_AUTO_END = '<!-- GSM:AUTO-END -->';

export type KnowledgeBaseOrganizationMode = 'flat' | 'by-category' | 'by-language';

export interface KnowledgeBaseExportOptions {
  organization?: KnowledgeBaseOrganizationMode;
  includeReadmes?: boolean;
  readmeMap?: Record<number, string>;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 80) : fallback;
}

function yamlEscape(value: string): string {
  const normalized = value.replace(/\r?\n/g, ' ').trim();
  if (normalized === '') return '""';
  if (/[:#[\]{},&*!|>'"%@`?-]/.test(normalized) || /^\s|\s$/.test(normalized)) {
    return JSON.stringify(normalized);
  }
  return normalized;
}

function toRepoSlug(repo: Repository): string {
  const fullName = repo.full_name || `${repo.owner?.login || 'repo'}/${repo.name || repo.id}`;
  return sanitizeSegment(fullName.replace(/\//g, '--'), `repo-${repo.id}`);
}

function resolveRepoFolder(repo: Repository, organization: KnowledgeBaseOrganizationMode): string {
  if (organization === 'by-category') {
    const category = repo.custom_category || 'Uncategorized';
    return `Repositories/${sanitizeSegment(category, 'Uncategorized')}`;
  }
  if (organization === 'by-language') {
    const language = repo.language || 'Unknown';
    return `Repositories/${sanitizeSegment(language, 'Unknown')}`;
  }
  return 'Repositories';
}

function buildRepositoryMarkdown(
  repo: Repository,
  options: { readmeRelativePath?: string },
): string {
  const tags = Array.from(
    new Set([...(repo.topics ?? []), ...(repo.custom_tags ?? [])].filter(Boolean)),
  );
  const category = repo.custom_category || '';
  const summary = repo.ai_summary || '';
  const notes = repo.custom_description || '';
  const description = repo.description || '';
  const frontmatterLines = [
    '---',
    `id: ${repo.id}`,
    `name: ${yamlEscape(repo.name || '')}`,
    `full_name: ${yamlEscape(repo.full_name || '')}`,
    `url: ${yamlEscape(repo.html_url || '')}`,
    `language: ${yamlEscape(repo.language || '')}`,
    `stars: ${Number(repo.stargazers_count || 0)}`,
    `category: ${yamlEscape(category)}`,
    `archived: ${repo.archived ? 'true' : 'false'}`,
    `gsm_managed: true`,
  ];

  if (repo.starred_at) {
    frontmatterLines.push(`starred_at: ${yamlEscape(repo.starred_at)}`);
  }
  if (tags.length > 0) {
    frontmatterLines.push('tags:');
    for (const tag of tags) {
      frontmatterLines.push(`  - ${yamlEscape(tag)}`);
    }
  } else {
    frontmatterLines.push('tags: []');
  }
  frontmatterLines.push('---');

  const bodyLines: string[] = [
    GSM_AUTO_START,
    `# ${repo.full_name || repo.name}`,
    '',
    `- **GitHub**: [${repo.full_name || repo.name}](${repo.html_url})`,
    `- **Stars**: ${Number(repo.stargazers_count || 0)}`,
  ];

  if (repo.language) {
    bodyLines.push(`- **Language**: ${repo.language}`);
  }
  if (category) {
    bodyLines.push(`- **Category**: ${category}`);
  }
  if (tags.length > 0) {
    bodyLines.push(`- **Tags**: ${tags.map((tag) => `\`${tag}\``).join(', ')}`);
  }
  if (options.readmeRelativePath) {
    bodyLines.push(`- **Offline README**: [[${options.readmeRelativePath.replace(/\.md$/i, '')}]]`);
  }

  if (description) {
    bodyLines.push('', '## Description', '', description);
  }
  if (summary) {
    bodyLines.push('', '## AI Summary', '', summary);
  }
  if (notes) {
    bodyLines.push('', '## Personal Notes', '', notes);
  }

  bodyLines.push('', GSM_AUTO_END, '');

  return `${frontmatterLines.join('\n')}\n\n${bodyLines.join('\n')}`;
}

export function generateKnowledgeBaseFiles(
  repositories: Repository[],
  options: KnowledgeBaseExportOptions = {},
): PluginExporterFile[] {
  const organization = options.organization ?? 'by-category';
  const includeReadmes = options.includeReadmes === true;
  const readmeMap = options.readmeMap ?? {};

  const files: PluginExporterFile[] = [];
  const grouped = new Map<string, Array<{ repo: Repository; relativePath: string }>>();
  const usedSlugs = new Set<string>();

  for (const repo of repositories) {
    const baseSlug = toRepoSlug(repo);
    let slug = baseSlug;
    if (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${repo.id}`;
      let suffix = 2;
      while (usedSlugs.has(slug)) {
        slug = `${baseSlug}-${repo.id}-${suffix}`;
        suffix += 1;
      }
    }
    usedSlugs.add(slug);
    const folder = resolveRepoFolder(repo, organization);
    const relativePath = `${folder}/${slug}.md`;
    let readmeRelativePath: string | undefined;

    if (includeReadmes) {
      const readme = readmeMap[repo.id];
      if (typeof readme === 'string' && readme.trim().length > 0) {
        readmeRelativePath = `_readmes/${slug}.md`;
        files.push({
          relativePath: readmeRelativePath,
          content: `${GSM_AUTO_START}\n# ${repo.full_name || repo.name} — README\n\n${readme.trim()}\n\n${GSM_AUTO_END}\n`,
        });
      }
    }

    files.push({
      relativePath,
      content: buildRepositoryMarkdown(repo, { readmeRelativePath }),
    });

    const groupKey = repo.custom_category || repo.language || 'Uncategorized';
    const list = grouped.get(groupKey) ?? [];
    list.push({ repo, relativePath });
    grouped.set(groupKey, list);
  }

  const indexLines: string[] = [
    '---',
    'title: GitHub Stars Knowledge Base',
    `total_repositories: ${repositories.length}`,
    'gsm_managed: true',
    '---',
    '',
    GSM_AUTO_START,
    '# GitHub Stars Knowledge Base',
    '',
    `Total repositories: **${repositories.length}**`,
    '',
  ];

  const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
  for (const [groupName, items] of sortedGroups) {
    indexLines.push(`## ${groupName} (${items.length})`, '');
    for (const { repo, relativePath } of items) {
      const wikilinkTarget = relativePath.replace(/\.md$/i, '');
      const summarySnippet = (repo.ai_summary || repo.description || '')
        .replace(/\r?\n/g, ' ')
        .trim();
      const suffix = summarySnippet ? ` — ${summarySnippet.slice(0, 120)}` : '';
      indexLines.push(`- [[${wikilinkTarget}|${repo.full_name || repo.name}]]${suffix}`);
    }
    indexLines.push('');
  }

  indexLines.push(GSM_AUTO_END, '');
  files.unshift({
    relativePath: 'index.md',
    content: indexLines.join('\n'),
  });

  return files;
}

export function runBuiltinKnowledgeBaseExporter(
  repositories: Repository[],
  options: KnowledgeBaseExportOptions = {},
): PluginExporterResult {
  const files = generateKnowledgeBaseFiles(repositories, options);
  const digestParts = files
    .filter((file) => !file.relativePath.startsWith('_readmes/'))
    .map((file) => `<!-- FILE: ${file.relativePath} -->\n${file.content}`);

  return {
    content: digestParts.join('\n---\n\n'),
    fileName: 'github-stars-knowledge-base.md',
    mimeType: 'text/markdown;charset=utf-8',
    files,
  };
}

// Standard IEEE 802.3 CRC32 table for uncompressed (STORE) ZIP archives.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure-JS uncompressed (STORE) ZIP archive builder for portable multi-file Vault export.
 * Works identically in Web and Electron renderers without external dependencies.
 */
export function buildZipArchive(files: PluginExporterFile[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const normalizedPath = file.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const nameBytes = encoder.encode(normalizedPath);
    const dataBytes = encoder.encode(file.content);
    const checksum = crc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true); // Local file header signature
    localView.setUint16(4, 20, true); // Version needed to extract
    localView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    localView.setUint16(8, 0, true); // Compression method: STORE
    localView.setUint16(10, 0, true); // Mod time
    localView.setUint16(12, 0, true); // Mod date
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true); // Extra length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true); // Central directory signature
    centralView.setUint16(4, 20, true); // Version made by
    centralView.setUint16(6, 20, true); // Version needed
    centralView.setUint16(8, 0x0800, true); // UTF-8 flag
    centralView.setUint16(10, 0, true); // STORE
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true); // Extra length
    centralView.setUint16(32, 0, true); // Comment length
    centralView.setUint16(34, 0, true); // Disk number
    centralView.setUint16(36, 0, true); // Internal attrs
    centralView.setUint32(38, 0, true); // External attrs
    centralView.setUint32(42, offset, true); // Local header offset
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const endRecord = new Uint8Array(22);
  const endView = new DataView(endRecord.buffer);
  endView.setUint32(0, 0x06054b50, true); // End of central directory signature
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  endView.setUint16(20, 0, true);

  const totalSize = offset + centralSize + endRecord.length;
  const output = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  output.set(endRecord, cursor);
  return output;
}
