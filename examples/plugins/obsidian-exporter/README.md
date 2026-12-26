# Obsidian Exporter

An optional GitHub Stars Manager V1 plugin that exports starred repositories as Obsidian-compatible Markdown notes.

## Features

- **YAML Frontmatter**: Includes `id`, `name`, `full_name`, `url`, `language`, `stars`, `forks`, `category`, `archived`, `starred_at`, and deduplicated `tags` (combining GitHub topics, custom tags, and AI tags).
- **Obsidian Wikilinks & Index**: Generates an `index.md` hub note linking to each repository note via `[[Repositories/...|owner/repo]]` syntax and category links.
- **Auto-managed Section Markers**: Wraps generated content in `<!-- GSM:AUTO-START -->` and `<!-- GSM:AUTO-END -->` so you can append your own manual notes below.
- **Repository Actions**: Copy a single repository card or bulk-selected repositories directly as Obsidian Markdown notes.
- **Exporters**:
  - `obsidian-markdown`: Flat Obsidian Markdown notes + index bundle (`obsidian-stars.md`).
  - `obsidian-by-category`: Category-grouped Obsidian Markdown notes + index bundle (`obsidian-stars-by-category.md`).

## Permissions

- `repositories:read`: Read public repository metadata (name, description, stars, topics, language).
- `repositories:personal-read`: Include your personal categories, custom tags, AI summaries, and personal notes.
- `clipboard:write`: Copy generated Obsidian notes to the clipboard via repository actions.
