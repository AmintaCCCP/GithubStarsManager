# AGENTS.md

Repository guidelines and local CI quality gates for contributors and coding agents working on **GitHub Stars Manager**.

- **Runtime requirement:** **Node.js 26 LTS** (`>=26 <27`, enforced in `package.json` and `server/package.json`).
- **Linux dependency install tip:** Local ONNX inference uses CPU only (`electron/onnxWorker.mjs`). On Linux, set `ONNXRUNTIME_NODE_INSTALL=skip` (matching all Linux CI workflows, `.github/actions/build-desktop-app/action.yml`, `Dockerfile`, and `Dockerfile.fullstack`) when running `npm ci` / `npm install` to skip `onnxruntime-node`'s ~245 MB CUDA NuGet postinstall download while retaining its bundled CPU binaries: `ONNXRUNTIME_NODE_INSTALL=skip npm ci --no-audit --no-fund`.
- **Architecture & CI docs:** [System Architecture](docs/architecture.md) · [CI/CD & Testing Guide](docs/ci-and-testing.md)

## Pre-Commit Hook Behavior

This repository uses **Husky** (`.husky/pre-commit`) and **lint-staged** (configured in root `package.json`).

- Running `npm install` automatically installs the Git hooks via the `"prepare": "husky"` script (safe no-op when `.git` is absent, such as in Docker builds).
- On every `git commit`, `.husky/pre-commit` runs `npx lint-staged`:
  - Staged `*.{ts,tsx,js,jsx,mjs,cjs}` files run `prettier --write` followed by `eslint --no-warn-ignored --max-warnings=0`.
  - Staged `*.{json,css,html,md,yml,yaml}` files run `prettier --write`.
- Commits with ESLint errors, ESLint warnings, or architectural boundary violations are rejected before reaching remote CI.

## Local CI Quality Gates

Run these checks locally before pushing a branch. They mirror `.github/workflows/ci.yml`.

### Root Quality Gates (`quality` job)

```bash
# Formatting (strict — CI fails on any unformatted tracked file)
npm run format:check
# Auto-format all supported files:
npm run format

# Frontend layering boundaries (docs/adr/0001-frontend-layering.md)
npm run check:boundaries

# Contributor release-file guard (blocks version / versions/version-info.xml edits on PRs)
npm run check:pr-release-files -- --base origin/main

# Community plugin registry validation
npm run check:plugin-registry

# i18n completeness and hardcoded-copy gate (pass --base on PR branches)
npm run check:i18n -- --base origin/main

# ESLint (zero warnings allowed, includes custom boundary & i18n rules)
npm run lint

# TypeScript typecheck
npm run typecheck
```

### Tests (`tests` & `node_tests` jobs)

```bash
# Full test suite (Vitest + Node test suites)
npm run test:run

# Fast CI-gate script unit tests only
npm run test:ci-gates

# Top-level Electron unit tests (auto-discovers electron/*.test.js, incl. releaseDownloader.test.js)
npm run test:electron:unit

# All Node.js test suites (Electron, scripts, UI preview — runs in dedicated `Node tests` CI job)
npm run test:node

# Sharded Vitest run (matches CI 5-shard balanced matrix)
node scripts/run-vitest-shard.cjs 1/5
node scripts/run-vitest-shard.cjs 2/5
node scripts/run-vitest-shard.cjs 3/5
node scripts/run-vitest-shard.cjs 4/5
node scripts/run-vitest-shard.cjs 5/5
```

### Production Build (`build` job)

```bash
npm run build
```

### Dependency Audit (`quality` job)

```bash
npm run audit:deps
(cd server && npm audit --audit-level=high)
(cd cloudflare-worker && npm audit --audit-level=high)
(cd scripts/ui-preview && npm audit --audit-level=high)
```

### Subproject Checks (conditional `subprojects` job)

**Backend Server (`server/`):**

```bash
cd server
npm ci --no-audit --no-fund
npx tsc -p tsconfig.typecheck.json --noEmit
npm test
npm run build
```

**Cloudflare Worker (`cloudflare-worker/`):**

```bash
cd cloudflare-worker
npm ci --no-audit --no-fund
npx tsc --noEmit
```

### Workflow Linting (`quality` job)

When editing `.github/workflows/*.yml`, validate with `actionlint` (with `shellcheck` on `PATH`):

```bash
actionlint -ignore 'unexpected key "queue" for "concurrency" section'
```

## Key Guardrails

- **Do not weaken rules**: Never remove or disable ESLint rules in `eslint.config.js` or bypass boundary checks with inline `eslint-disable`.
- **Do not bump versions in PRs**: Leave `version` fields in `package.json`, `server/package.json`, lockfiles, and `versions/version-info.xml` unchanged.
- **Line endings**: `.bat` and `.cmd` files use CRLF per `.gitattributes` and are excluded from Prettier.
- **Git blame**: Bulk formatting commits are listed in `.git-blame-ignore-revs`.
