'use strict';

const MAX_REPOSITORIES_PER_ACTION = 1000;
const MAX_REPOSITORIES_PER_EXPORT = 20000;
const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_EXPORTER_FILES = 25000;
const MAX_EXPORTER_BUNDLE_BYTES = 100 * 1024 * 1024;
const PLUGIN_ID_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/;
const ACTION_ID_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const MAX_RELEASE_ASSETS = 500;
const WINDOWS_RESERVED_SEGMENT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function protocolError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isJsonSerializable(value) {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}

function validateRunActionRequest(input) {
  return validateRepositoryRequest(input, 'actionId');
}

function sanitizeExporterOptions(rawOptions) {
  if (rawOptions === undefined) return undefined;
  if (!isRecord(rawOptions)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin exporter options must be an object');
  }
  const entries = Object.entries(rawOptions);
  if (entries.length > 32) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin exporter options has too many fields');
  }
  const sanitized = {};
  for (const [key, value] of entries) {
    if (typeof key !== 'string' || key.length === 0 || key.length > 64) {
      throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin exporter option key is invalid');
    }
    if (typeof value === 'boolean' || typeof value === 'number') {
      sanitized[key] = value;
    } else if (typeof value === 'string' && value.length <= 256) {
      sanitized[key] = value;
    } else {
      throw protocolError(
        'PLUGIN_REQUEST_INVALID',
        `Plugin exporter option '${key}' must be a boolean, number, or short string`,
      );
    }
  }
  return sanitized;
}

function validateRepositoryRequest(input, contributionField, options = {}) {
  if (!isRecord(input)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin action request must be an object');
  }
  const allowedKeys = options.allowOptions
    ? ['pluginId', contributionField, 'repositories', 'options']
    : ['pluginId', contributionField, 'repositories'];
  const unknown = Object.keys(input).find((key) => !allowedKeys.includes(key));
  if (unknown) {
    throw protocolError('PLUGIN_REQUEST_INVALID', `Unknown plugin action field '${unknown}'`);
  }
  if (typeof input.pluginId !== 'string' || !PLUGIN_ID_RE.test(input.pluginId)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin id is invalid');
  }
  if (
    typeof input[contributionField] !== 'string' ||
    !ACTION_ID_RE.test(input[contributionField])
  ) {
    throw protocolError('PLUGIN_REQUEST_INVALID', `Plugin ${contributionField} is invalid`);
  }
  const maxRepositories = options.maxRepositories ?? MAX_REPOSITORIES_PER_ACTION;
  const overflowErrorCode = options.overflowErrorCode ?? 'PLUGIN_REQUEST_INVALID';
  if (!Array.isArray(input.repositories)) {
    throw protocolError(
      'PLUGIN_REQUEST_INVALID',
      `Plugin action repositories must be an array with at most ${maxRepositories} items`,
    );
  }
  if (input.repositories.length > maxRepositories) {
    throw protocolError(
      overflowErrorCode,
      `Plugin action repositories must be an array with at most ${maxRepositories} items`,
    );
  }

  const repositories = input.repositories.map((repo) => sanitizeRepository(repo, options));
  const sanitizedOptions = options.allowOptions
    ? sanitizeExporterOptions(input.options)
    : undefined;

  return {
    pluginId: input.pluginId,
    [contributionField]: input[contributionField],
    repositories,
    ...(sanitizedOptions !== undefined ? { options: sanitizedOptions } : {}),
  };
}

function sanitizeRepository(repository, options = {}) {
  if (!isRecord(repository) || !Number.isSafeInteger(repository.id)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin repository id must be a safe integer');
  }
  for (const field of ['name', 'full_name', 'html_url', 'created_at', 'updated_at', 'pushed_at']) {
    if (typeof repository[field] !== 'string') {
      throw protocolError(
        'PLUGIN_REQUEST_INVALID',
        `Plugin repository field '${field}' must be a string`,
      );
    }
  }
  if (!isRecord(repository.owner) || typeof repository.owner.login !== 'string') {
    throw protocolError(
      'PLUGIN_REQUEST_INVALID',
      "Plugin repository field 'owner.login' must be a string",
    );
  }

  return {
    id: repository.id,
    name: repository.name,
    full_name: repository.full_name,
    description: typeof repository.description === 'string' ? repository.description : null,
    html_url: repository.html_url,
    stargazers_count: Number.isFinite(repository.stargazers_count)
      ? repository.stargazers_count
      : 0,
    forks_count: Number.isFinite(repository.forks_count) ? repository.forks_count : 0,
    language: typeof repository.language === 'string' ? repository.language : null,
    created_at: repository.created_at,
    updated_at: repository.updated_at,
    pushed_at: repository.pushed_at,
    owner: { login: repository.owner.login },
    topics: Array.isArray(repository.topics)
      ? repository.topics.filter((topic) => typeof topic === 'string').slice(0, 100)
      : [],
    license: typeof repository.license === 'string' ? repository.license : null,
    // Repository Health 客观事实（见 docs/plans/2026-09-17-product-roadmap.md §4）。
    // 全部来自公开仓库元数据，属于既有 `repositories:read` 权限范围，不新增能力；
    // 未知一律为 null，插件据此可以区分「未归档」与「本地没有这个事实」。
    archived: typeof repository.archived === 'boolean' ? repository.archived : null,
    disabled: typeof repository.disabled === 'boolean' ? repository.disabled : null,
    fork: typeof repository.fork === 'boolean' ? repository.fork : null,
    is_template: typeof repository.is_template === 'boolean' ? repository.is_template : null,
    open_issues_count: Number.isFinite(repository.open_issues_count)
      ? repository.open_issues_count
      : null,
    default_branch:
      typeof repository.default_branch === 'string' ? repository.default_branch : null,
    has_fetched_releases: repository.has_fetched_releases === true,
    ...(options?.includePersonalFields === true
      ? {
          custom_notes:
            typeof repository.custom_notes === 'string' ? repository.custom_notes : null,
          custom_alias:
            typeof repository.custom_alias === 'string' ? repository.custom_alias : null,
          custom_description:
            typeof repository.custom_description === 'string'
              ? repository.custom_description
              : null,
          custom_tags: Array.isArray(repository.custom_tags)
            ? repository.custom_tags.filter((tag) => typeof tag === 'string').slice(0, 100)
            : [],
          custom_category:
            typeof repository.custom_category === 'string' ? repository.custom_category : null,
          ai_summary: typeof repository.ai_summary === 'string' ? repository.ai_summary : null,
          ai_tags: Array.isArray(repository.ai_tags)
            ? repository.ai_tags.filter((tag) => typeof tag === 'string').slice(0, 100)
            : [],
          starred_at: typeof repository.starred_at === 'string' ? repository.starred_at : null,
        }
      : {}),
  };
}

function sanitizeRelease(input) {
  if (!isRecord(input) || !Number.isSafeInteger(input.id)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin release id must be a safe integer');
  }
  for (const field of ['tag_name', 'published_at', 'html_url']) {
    if (typeof input[field] !== 'string') {
      throw protocolError(
        'PLUGIN_REQUEST_INVALID',
        `Plugin release field '${field}' must be a string`,
      );
    }
  }
  if (!isRecord(input.repository) || !Number.isSafeInteger(input.repository.id)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin release repository is invalid');
  }
  for (const field of ['full_name', 'name']) {
    if (typeof input.repository[field] !== 'string') {
      throw protocolError(
        'PLUGIN_REQUEST_INVALID',
        `Plugin release repository field '${field}' must be a string`,
      );
    }
  }
  if (!Array.isArray(input.assets) || input.assets.length > MAX_RELEASE_ASSETS) {
    throw protocolError(
      'PLUGIN_REQUEST_INVALID',
      `Plugin release assets must contain at most ${MAX_RELEASE_ASSETS} items`,
    );
  }
  const assets = input.assets.map((asset) => {
    if (!isRecord(asset) || !Number.isSafeInteger(asset.id)) {
      throw protocolError(
        'PLUGIN_REQUEST_INVALID',
        'Plugin release asset id must be a safe integer',
      );
    }
    for (const field of ['name', 'content_type', 'created_at', 'updated_at']) {
      if (typeof asset[field] !== 'string') {
        throw protocolError(
          'PLUGIN_REQUEST_INVALID',
          `Plugin release asset field '${field}' must be a string`,
        );
      }
    }
    return {
      id: asset.id,
      name: asset.name,
      size: Number.isFinite(asset.size) && asset.size >= 0 ? asset.size : 0,
      download_count:
        Number.isFinite(asset.download_count) && asset.download_count >= 0
          ? asset.download_count
          : 0,
      content_type: asset.content_type,
      created_at: asset.created_at,
      updated_at: asset.updated_at,
    };
  });
  return {
    id: input.id,
    tag_name: input.tag_name,
    name: typeof input.name === 'string' ? input.name : null,
    body: typeof input.body === 'string' ? input.body.slice(0, 256 * 1024) : null,
    published_at: input.published_at,
    html_url: input.html_url,
    prerelease: input.prerelease === true,
    repository: {
      id: input.repository.id,
      full_name: input.repository.full_name,
      name: input.repository.name,
    },
    assets,
  };
}

function validateRunReleaseProcessorRequest(input) {
  if (!isRecord(input)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Release processor request must be an object');
  }
  const unknown = Object.keys(input).find(
    (key) => !['pluginId', 'processorId', 'release', 'repository'].includes(key),
  );
  if (unknown)
    throw protocolError('PLUGIN_REQUEST_INVALID', `Unknown release processor field '${unknown}'`);
  if (typeof input.pluginId !== 'string' || !PLUGIN_ID_RE.test(input.pluginId)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin id is invalid');
  }
  if (typeof input.processorId !== 'string' || !ACTION_ID_RE.test(input.processorId)) {
    throw protocolError('PLUGIN_REQUEST_INVALID', 'Plugin processorId is invalid');
  }
  const release = sanitizeRelease(input.release);
  let repository;
  if (input.repository !== undefined) {
    repository = validateRepositoryRequest(
      {
        pluginId: input.pluginId,
        actionId: input.processorId,
        repositories: [input.repository],
      },
      'actionId',
    ).repositories[0];
    if (repository.id !== release.repository.id) {
      throw protocolError(
        'PLUGIN_REQUEST_INVALID',
        'Release does not belong to the supplied repository',
      );
    }
  }
  return {
    pluginId: input.pluginId,
    processorId: input.processorId,
    release,
    ...(repository ? { repository } : {}),
  };
}

function validatePluginReleaseProcessorResult(input, allowedAssetIds) {
  if (!isRecord(input))
    throw protocolError('PLUGIN_RESULT_INVALID', 'Release processor result must be an object');
  const unknown = Object.keys(input).find(
    (key) => !['recommendedAssetId', 'confidence', 'reason'].includes(key),
  );
  if (unknown)
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      `Unknown release processor result field '${unknown}'`,
    );
  if (
    !Number.isSafeInteger(input.recommendedAssetId) ||
    !new Set(allowedAssetIds).has(input.recommendedAssetId)
  ) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Recommended asset does not belong to the requested release',
    );
  }
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Release recommendation confidence must be between 0 and 1',
    );
  }
  if (
    typeof input.reason !== 'string' ||
    input.reason.trim() === '' ||
    input.reason.length > 2000
  ) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Release recommendation reason must be a non-empty string',
    );
  }
  return {
    recommendedAssetId: input.recommendedAssetId,
    confidence: input.confidence,
    reason: input.reason,
  };
}

function validateRunProcessorRequest(input) {
  return validateRepositoryRequest(input, 'processorId');
}

function validateRunExporterRequest(input, options = {}) {
  return validateRepositoryRequest(input, 'exporterId', {
    ...options,
    allowOptions: true,
    maxRepositories: options.maxRepositories ?? MAX_REPOSITORIES_PER_EXPORT,
    overflowErrorCode: options.overflowErrorCode ?? 'PLUGIN_EXPORT_TOO_MANY_REPOSITORIES',
  });
}

function validatePluginActionResult(input) {
  if (!isRecord(input) || typeof input.type !== 'string' || !isJsonSerializable(input)) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Plugin action result must be a JSON-serializable object',
    );
  }
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_RESULT_BYTES) {
    throw protocolError('PLUGIN_RESULT_TOO_LARGE', 'Plugin action result exceeds the size limit');
  }

  if (input.type === 'text') {
    if (typeof input.content !== 'string') {
      throw protocolError('PLUGIN_RESULT_INVALID', "Text result field 'content' must be a string");
    }
    if (input.suggestedAction !== undefined && !['copy', 'save'].includes(input.suggestedAction)) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        "Text result field 'suggestedAction' is invalid",
      );
    }
    return {
      type: 'text',
      content: input.content,
      ...(input.suggestedAction ? { suggestedAction: input.suggestedAction } : {}),
    };
  }

  if (input.type === 'open-external') {
    let url;
    try {
      url = new URL(input.url);
    } catch {
      throw protocolError('PLUGIN_RESULT_INVALID', 'External URL is invalid');
    }
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        'External URL must use HTTPS without credentials',
      );
    }
    return { type: 'open-external', url: url.toString() };
  }

  if (input.type === 'notice') {
    if (!['info', 'warning', 'error'].includes(input.level) || typeof input.message !== 'string') {
      throw protocolError('PLUGIN_RESULT_INVALID', 'Plugin notice result is invalid');
    }
    return { type: 'notice', level: input.level, message: input.message };
  }

  throw protocolError('PLUGIN_RESULT_INVALID', `Unsupported plugin result type '${input.type}'`);
}

function validatePluginProcessorResult(input, allowedRepositoryIds) {
  if (
    !isRecord(input) ||
    !Array.isArray(input.repositories) ||
    input.repositories.length > MAX_REPOSITORIES_PER_ACTION
  ) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Processor result must contain a repositories array',
    );
  }
  const allowed = new Set(allowedRepositoryIds);
  const repositories = input.repositories.map((repository) => {
    if (
      !isRecord(repository) ||
      !Number.isSafeInteger(repository.id) ||
      !allowed.has(repository.id)
    ) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        'Processor result contains an unknown repository id',
      );
    }
    const result = { id: repository.id };
    if ('summary' in repository) {
      if (typeof repository.summary !== 'string')
        throw protocolError('PLUGIN_RESULT_INVALID', 'Processor summary must be a string');
      result.summary = repository.summary;
    }
    if ('category' in repository) {
      if (typeof repository.category !== 'string')
        throw protocolError('PLUGIN_RESULT_INVALID', 'Processor category must be a string');
      result.category = repository.category;
    }
    if ('tags' in repository) {
      if (
        !Array.isArray(repository.tags) ||
        repository.tags.some((tag) => typeof tag !== 'string')
      ) {
        throw protocolError('PLUGIN_RESULT_INVALID', 'Processor tags must be an array of strings');
      }
      result.tags = repository.tags.slice(0, 100);
    }
    return result;
  });
  if (Buffer.byteLength(JSON.stringify(repositories), 'utf8') > MAX_RESULT_BYTES) {
    throw protocolError('PLUGIN_RESULT_TOO_LARGE', 'Processor result exceeds the size limit');
  }
  return { repositories };
}

function validateExporterRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Exporter file relativePath must be a non-empty string',
    );
  }
  if (
    relativePath.startsWith('/') ||
    relativePath.startsWith('\\') ||
    /^[a-zA-Z]:/.test(relativePath) ||
    relativePath.includes('\\')
  ) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Exporter file relativePath must be a relative POSIX path',
    );
  }
  // eslint-disable-next-line no-control-regex -- intentionally block ASCII control characters in exporter paths
  if (/[\x00-\x1f<>:"|?*]/.test(relativePath)) {
    throw protocolError(
      'PLUGIN_RESULT_INVALID',
      'Exporter file relativePath contains illegal characters',
    );
  }
  const segments = relativePath.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        'Exporter file relativePath must not contain empty or traversal segments',
      );
    }
    if (/[. ]$/.test(segment)) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        'Exporter file relativePath segments must not end with a dot or space',
      );
    }
    if (WINDOWS_RESERVED_SEGMENT_RE.test(segment)) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        `Exporter file relativePath contains a reserved Windows device name '${segment}'`,
      );
    }
  }
  return segments.join('/');
}

/**
 * Normalize an exporter relative path into a collision key that mirrors
 * case-insensitive and Unicode-normalizing desktop filesystems (Windows/macOS).
 */
function normalizeExporterPathKey(relativePath) {
  return String(relativePath)
    .split('/')
    .map((segment) => segment.normalize('NFC').toLowerCase())
    .join('/');
}

/**
 * Validate a multi-file exporter bundle and detect duplicate or file/directory
 * path conflicts before any caller touches disk.
 * @param {unknown} files
 * @param {{ emptyCode?: string, emptyMessage?: string }} [options]
 * @returns {Array<{ relativePath: string, content: string }>}
 */
function validateExporterFiles(files, options = {}) {
  if (!Array.isArray(files) || files.length === 0) {
    throw protocolError(
      options.emptyCode ?? 'PLUGIN_RESULT_INVALID',
      options.emptyMessage ?? 'Exporter files must not be empty',
    );
  }
  if (files.length > MAX_EXPORTER_FILES) {
    throw protocolError(
      'PLUGIN_RESULT_TOO_LARGE',
      `Exporter files exceed the maximum count (${MAX_EXPORTER_FILES})`,
    );
  }

  const seen = new Map();
  const directoryPaths = new Map();
  let totalBytes = 0;
  const validated = files.map((item) => {
    if (!isRecord(item) || typeof item.content !== 'string') {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        'Each exporter file must include relativePath and string content',
      );
    }
    const relativePath = validateExporterRelativePath(item.relativePath);
    const normalizedKey = normalizeExporterPathKey(relativePath);
    if (seen.has(normalizedKey)) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        `Duplicate exporter relativePath '${relativePath}'`,
      );
    }
    seen.set(normalizedKey, relativePath);
    const segments = relativePath.split('/');
    for (let index = 1; index < segments.length; index += 1) {
      const directoryPath = segments.slice(0, index).join('/');
      directoryPaths.set(normalizeExporterPathKey(directoryPath), directoryPath);
    }
    totalBytes += Buffer.byteLength(item.content, 'utf8');
    if (totalBytes > MAX_EXPORTER_BUNDLE_BYTES) {
      throw protocolError(
        'PLUGIN_RESULT_TOO_LARGE',
        'Exporter multi-file bundle exceeds the size limit',
      );
    }
    return { relativePath, content: item.content };
  });

  for (const [normalizedKey, relativePath] of seen) {
    if (directoryPaths.has(normalizedKey)) {
      throw protocolError(
        'PLUGIN_RESULT_INVALID',
        `Exporter path '${relativePath}' conflicts with a directory of the same name`,
      );
    }
  }

  return validated;
}

function validatePluginExporterResult(input) {
  if (!isRecord(input)) {
    throw protocolError('PLUGIN_RESULT_INVALID', 'Exporter result must be an object');
  }
  if (
    input.fileName !== undefined &&
    (typeof input.fileName !== 'string' ||
      input.fileName.length === 0 ||
      input.fileName !== input.fileName.replace(/[\\/]/g, ''))
  ) {
    throw protocolError('PLUGIN_RESULT_INVALID', 'Exporter fileName must not contain a path');
  }

  if (Array.isArray(input.files)) {
    const files = validateExporterFiles(input.files);
    const content =
      typeof input.content === 'string'
        ? input.content
        : files.map((file) => `<!-- file: ${file.relativePath} -->\n${file.content}`).join('\n\n');
    if (Buffer.byteLength(content, 'utf8') > MAX_EXPORTER_BUNDLE_BYTES) {
      throw protocolError('PLUGIN_RESULT_TOO_LARGE', 'Exporter result exceeds the size limit');
    }
    return {
      content,
      files,
      ...(input.fileName ? { fileName: input.fileName } : {}),
    };
  }

  if (typeof input.content !== 'string') {
    throw protocolError('PLUGIN_RESULT_INVALID', 'Exporter result content must be a string');
  }
  if (Buffer.byteLength(input.content, 'utf8') > 5 * MAX_RESULT_BYTES) {
    throw protocolError('PLUGIN_RESULT_TOO_LARGE', 'Exporter result exceeds the size limit');
  }
  return {
    content: input.content,
    ...(input.fileName ? { fileName: input.fileName } : {}),
  };
}

module.exports = {
  MAX_REPOSITORIES_PER_ACTION,
  MAX_REPOSITORIES_PER_EXPORT,
  MAX_RELEASE_ASSETS,
  MAX_RESULT_BYTES,
  MAX_EXPORTER_FILES,
  MAX_EXPORTER_BUNDLE_BYTES,
  protocolError,
  normalizeExporterPathKey,
  validateExporterRelativePath,
  validateExporterFiles,
  validateRunActionRequest,
  validateRunProcessorRequest,
  validateRunExporterRequest,
  validateRunReleaseProcessorRequest,
  validatePluginActionResult,
  validatePluginProcessorResult,
  validatePluginExporterResult,
  validatePluginReleaseProcessorResult,
  sanitizeRepository,
  sanitizeRelease,
};
