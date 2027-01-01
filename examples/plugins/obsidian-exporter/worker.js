'use strict';

const GSM_AUTO_START = '<!-- GSM:AUTO-START -->';
const GSM_AUTO_END = '<!-- GSM:AUTO-END -->';
const ESCAPED_GSM_AUTO_START = '&lt;!-- GSM:AUTO-START --&gt;';
const ESCAPED_GSM_AUTO_END = '&lt;!-- GSM:AUTO-END --&gt;';

let context;

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function escapeAutoMarkers(value) {
  const input = String(value ?? '');
  if (!input.includes('GSM:AUTO-')) return input;
  return input
    .replaceAll(GSM_AUTO_START, ESCAPED_GSM_AUTO_START)
    .replaceAll(GSM_AUTO_END, ESCAPED_GSM_AUTO_END);
}

function encodeMarkdownLinkPath(relativePath) {
  return String(relativePath)
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .join('/');
}

function sanitizeSegment(raw, fallback) {
  let withoutControls = '';
  const input = String(raw || '');
  for (let i = 0; i < input.length; i += 1) {
    withoutControls += input.charCodeAt(i) <= 0x1f ? '-' : input[i];
  }
  const cleaned = withoutControls
    .trim()
    .replace(/[\\/:*?"<>|#^[\]]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '');
  if (cleaned.length === 0) return fallback;
  const bounded = cleaned.slice(0, 80);
  return WINDOWS_RESERVED_NAME_RE.test(bounded) ? `${bounded.slice(0, 79)}_` : bounded;
}

function yamlEscape(value) {
  const normalized = String(value || '')
    .replace(/\r?\n/g, ' ')
    .trim();
  if (normalized === '') return '""';
  if (/[:#[\]{},&*!|>'"%@`?-]/.test(normalized) || /^\s|\s$/.test(normalized)) {
    return JSON.stringify(normalized);
  }
  return normalized;
}

function toRepoSlug(repo) {
  const fullName =
    repo.full_name || `${(repo.owner && repo.owner.login) || 'repo'}/${repo.name || repo.id}`;
  return sanitizeSegment(fullName.replace(/\//g, '--'), `repo-${repo.id}`);
}

function collectTags(repo) {
  const rawTags = [
    ...(Array.isArray(repo.topics) ? repo.topics : []),
    ...(Array.isArray(repo.custom_tags) ? repo.custom_tags : []),
    ...(Array.isArray(repo.ai_tags) ? repo.ai_tags : []),
  ];
  const seen = new Set();
  const result = [];
  for (const tag of rawTags) {
    if (typeof tag !== 'string') continue;
    const trimmed = tag.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function buildRepositoryNote(repo, { useWikilinks = true } = {}) {
  const tags = collectTags(repo).map(escapeAutoMarkers);
  const category = escapeAutoMarkers(
    typeof repo.custom_category === 'string' ? repo.custom_category.trim() : '',
  );
  const summary = escapeAutoMarkers(
    typeof repo.ai_summary === 'string' ? repo.ai_summary.trim() : '',
  );
  const personalNotes = escapeAutoMarkers(
    (typeof repo.custom_notes === 'string' && repo.custom_notes.trim()) ||
      (typeof repo.custom_description === 'string' && repo.custom_description.trim()) ||
      '',
  );
  const description = escapeAutoMarkers(
    typeof repo.description === 'string' ? repo.description.trim() : '',
  );
  const repoName = escapeAutoMarkers(String(repo.name || ''));
  const fullName = escapeAutoMarkers(String(repo.full_name || ''));
  const url = escapeAutoMarkers(String(repo.html_url || ''));
  const language = escapeAutoMarkers(String(repo.language || ''));

  const frontmatterLines = [
    '---',
    `id: ${repo.id}`,
    `name: ${yamlEscape(repoName)}`,
    `full_name: ${yamlEscape(fullName)}`,
    `url: ${yamlEscape(url)}`,
    `language: ${yamlEscape(language)}`,
    `stars: ${Number(repo.stargazers_count || 0)}`,
    `forks: ${Number(repo.forks_count || 0)}`,
    `category: ${yamlEscape(category)}`,
    `archived: ${repo.archived === true ? 'true' : 'false'}`,
    'status: starred',
    'gsm_managed: true',
  ];

  if (typeof repo.starred_at === 'string' && repo.starred_at.trim()) {
    frontmatterLines.push(`starred_at: ${yamlEscape(escapeAutoMarkers(repo.starred_at))}`);
  }
  if (typeof repo.pushed_at === 'string' && repo.pushed_at.trim()) {
    frontmatterLines.push(`pushed_at: ${yamlEscape(escapeAutoMarkers(repo.pushed_at))}`);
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

  const title = fullName || repoName || `repo-${repo.id}`;
  const bodyLines = [
    GSM_AUTO_START,
    `# ${title}`,
    '',
    `- **GitHub**: [${title}](${url})`,
    `- **Stars**: ${Number(repo.stargazers_count || 0)}`,
  ];

  if (language) {
    bodyLines.push(`- **Language**: ${language}`);
  }
  if (category) {
    const formattedCategory = useWikilinks
      ? `[[${sanitizeSegment(category, 'Uncategorized')}]]`
      : category;
    bodyLines.push(`- **Category**: ${formattedCategory}`);
  }
  if (tags.length > 0) {
    const formattedTags = useWikilinks
      ? tags.map((tag) => `[[${sanitizeSegment(tag, 'tag')}]]`).join(' ')
      : tags.map((tag) => `#${tag.replace(/\s+/g, '-')}`).join(' ');
    bodyLines.push(`- **Tags**: ${formattedTags}`);
  }

  if (description) {
    bodyLines.push('', '## Description', '', description);
  }
  if (summary) {
    bodyLines.push('', '## AI Summary', '', summary);
  }
  if (personalNotes) {
    bodyLines.push('', '## Personal Notes', '', personalNotes);
  }

  bodyLines.push('', GSM_AUTO_END, '');

  return `${frontmatterLines.join('\n')}\n\n${bodyLines.join('\n')}`;
}

function buildObsidianVaultBundle(
  repositories,
  { groupByCategory = false, useWikilinks = true } = {},
) {
  const files = [];
  const grouped = new Map();
  const usedSlugs = new Set();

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

    const category =
      typeof repo.custom_category === 'string' && repo.custom_category.trim()
        ? repo.custom_category.trim()
        : '';
    const folder = groupByCategory
      ? `Repositories/${sanitizeSegment(category || 'Uncategorized', 'Uncategorized')}`
      : 'Repositories';
    const relativePath = `${folder}/${slug}.md`;

    files.push({
      relativePath,
      content: buildRepositoryNote(repo, { useWikilinks }),
    });

    const groupKey = category || repo.language || 'Uncategorized';
    const list = grouped.get(groupKey) || [];
    list.push({ repo, relativePath });
    grouped.set(groupKey, list);
  }

  const indexLines = [
    '---',
    'title: GitHub Stars Obsidian Vault',
    `total_repositories: ${repositories.length}`,
    'gsm_managed: true',
    '---',
    '',
    GSM_AUTO_START,
    '# GitHub Stars Obsidian Vault',
    '',
    `Total repositories: **${repositories.length}**`,
    '',
  ];

  const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b));
  for (const [groupName, items] of sortedGroups) {
    indexLines.push(`## ${escapeAutoMarkers(groupName)} (${items.length})`, '');
    for (const { repo, relativePath } of items) {
      const wikilinkTarget = relativePath.replace(/\.md$/i, '');
      const snippet = escapeAutoMarkers(
        String(repo.ai_summary || repo.description || '')
          .replace(/\r?\n/g, ' ')
          .trim(),
      );
      const suffix = snippet ? ` — ${snippet.slice(0, 120)}` : '';
      const linkLabel = escapeAutoMarkers(repo.full_name || repo.name || '');
      const linkText = useWikilinks
        ? `[[${wikilinkTarget}|${linkLabel}]]`
        : `[${linkLabel}](${encodeMarkdownLinkPath(relativePath)})`;
      indexLines.push(`- ${linkText}${suffix}`);
    }
    indexLines.push('');
  }

  indexLines.push(GSM_AUTO_END, '');
  files.unshift({
    relativePath: 'index.md',
    content: indexLines.join('\n'),
  });

  const digestContent = files
    .map((file) => `<!-- FILE: ${file.relativePath} -->\n${file.content}`)
    .join('\n---\n\n');

  return { files, content: digestContent };
}

module.exports = {
  async activate(pluginContext) {
    context = pluginContext;
    await context.log.info('Obsidian exporter activated');
  },

  async deactivate() {
    await context?.log.info('Obsidian exporter deactivated');
  },

  runAction({ repositories }) {
    const content = repositories.map((repo) => buildRepositoryNote(repo)).join('\n---\n\n');
    return {
      type: 'text',
      content,
      suggestedAction: 'copy',
    };
  },

  runExporter({ exporterId, repositories, options }) {
    const groupByCategory =
      typeof options?.groupByCategory === 'boolean'
        ? options.groupByCategory
        : exporterId === 'obsidian-by-category';
    const useWikilinks = typeof options?.useWikilinks === 'boolean' ? options.useWikilinks : true;
    const { files, content } = buildObsidianVaultBundle(repositories, {
      groupByCategory,
      useWikilinks,
    });
    return {
      content,
      files,
      fileName: groupByCategory ? 'obsidian-stars-by-category.md' : 'obsidian-stars.md',
    };
  },
};
