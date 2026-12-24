#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');

const PACKAGE_MANIFEST_FILES = ['package.json', 'server/package.json'];

const LOCKFILE_MANIFEST_FILES = ['package-lock.json', 'server/package-lock.json'];

const USAGE = 'Usage: node scripts/check-release-version.cjs [--root <dir>] vX.Y.Z';

function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  let releaseTag = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) {
        return { error: `Missing value for --root.\n${USAGE}` };
      }
      root = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) {
        return { error: `Missing value for --root.\n${USAGE}` };
      }
      root = path.resolve(value);
    } else if (arg.startsWith('-')) {
      return { error: `Unknown option: ${arg}\n${USAGE}` };
    } else if (releaseTag === null) {
      releaseTag = arg;
    } else {
      return { error: `Unexpected extra argument: ${arg}\n${USAGE}` };
    }
  }

  if (!releaseTag) {
    return { error: USAGE };
  }

  return { root, releaseTag };
}

function readJsonFile(rootDir, relativePath) {
  const fullPath = path.join(rootDir, relativePath);
  let raw;
  try {
    raw = fs.readFileSync(fullPath, 'utf8');
  } catch (err) {
    return { error: `${relativePath}: unable to read file (${err.code || err.message})` };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { error: `${relativePath}: invalid JSON (${err.message})` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: `${relativePath}: expected top-level JSON object` };
  }

  return { data: parsed };
}

function formatActual(value) {
  if (value === undefined) {
    return '<missing>';
  }
  return JSON.stringify(value);
}

function checkReleaseVersion(releaseTag, options = {}) {
  const rootDir = options.root ? path.resolve(options.root) : DEFAULT_ROOT;

  if (typeof releaseTag !== 'string' || !/^v\S+$/.test(releaseTag)) {
    return {
      ok: false,
      exitCode: 2,
      errors: [
        `Invalid release tag ${JSON.stringify(releaseTag)}. Tag must start with "v" and include a non-empty version.`,
      ],
      mismatches: [],
    };
  }

  const expectedVersion = releaseTag.slice(1);
  const errors = [];
  const mismatches = [];

  for (const relativePath of PACKAGE_MANIFEST_FILES) {
    const result = readJsonFile(rootDir, relativePath);
    if (result.error) {
      errors.push(result.error);
      continue;
    }

    const actual = result.data.version;
    if (actual !== expectedVersion) {
      mismatches.push(
        `${relativePath}: field "version" is ${formatActual(actual)}, expected ${JSON.stringify(expectedVersion)}`,
      );
    }
  }

  for (const relativePath of LOCKFILE_MANIFEST_FILES) {
    const result = readJsonFile(rootDir, relativePath);
    if (result.error) {
      errors.push(result.error);
      continue;
    }

    const actualTop = result.data.version;
    if (actualTop !== expectedVersion) {
      mismatches.push(
        `${relativePath}: field "version" is ${formatActual(actualTop)}, expected ${JSON.stringify(expectedVersion)}`,
      );
    }

    const packages = result.data.packages;
    if (!packages || typeof packages !== 'object' || Array.isArray(packages)) {
      mismatches.push(
        `${relativePath}: missing "packages" object (expected packages[""].version to be ${JSON.stringify(expectedVersion)})`,
      );
      continue;
    }

    const rootPkg = packages[''];
    if (!rootPkg || typeof rootPkg !== 'object' || Array.isArray(rootPkg)) {
      mismatches.push(
        `${relativePath}: missing packages[""] entry (expected packages[""].version to be ${JSON.stringify(expectedVersion)})`,
      );
      continue;
    }

    const actualRootPkgVersion = rootPkg.version;
    if (actualRootPkgVersion !== expectedVersion) {
      mismatches.push(
        `${relativePath}: field packages[""].version is ${formatActual(actualRootPkgVersion)}, expected ${JSON.stringify(expectedVersion)}`,
      );
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      exitCode: 2,
      expectedVersion,
      errors,
      mismatches,
    };
  }

  if (mismatches.length > 0) {
    return {
      ok: false,
      exitCode: 1,
      expectedVersion,
      errors,
      mismatches,
    };
  }

  return {
    ok: true,
    exitCode: 0,
    expectedVersion,
    errors: [],
    mismatches: [],
  };
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(parsed.error);
    return 2;
  }

  const result = checkReleaseVersion(parsed.releaseTag, { root: parsed.root });

  if (result.errors.length > 0) {
    for (const err of result.errors) {
      console.error(`Error: ${err}`);
    }
  }

  if (result.mismatches.length > 0) {
    console.error(`Release tag ${parsed.releaseTag} does not match release version files:`);
    for (const mismatch of result.mismatches) {
      console.error(`  - ${mismatch}`);
    }
  }

  if (result.ok) {
    console.log(
      `Release tag ${parsed.releaseTag} matches package.json, server/package.json, package-lock.json, and server/package-lock.json (${result.expectedVersion}).`,
    );
  }

  return result.exitCode;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  PACKAGE_MANIFEST_FILES,
  LOCKFILE_MANIFEST_FILES,
  parseArgs,
  checkReleaseVersion,
  main,
};
