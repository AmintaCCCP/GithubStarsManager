'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { MAX_MANIFEST_BYTES, validateManifest } = require('./manifestSchema');
const { createPluginRuntime } = require('./pluginRuntime');
const {
  validateRunActionRequest,
  validateRunProcessorRequest,
  validateRunExporterRequest,
  validateRunReleaseProcessorRequest,
} = require('./pluginProtocol');
const { createPluginStateStore } = require('./pluginState');
const { createPluginStorage, removePluginStorage } = require('./pluginStorage');
const { LOCAL_WORKSPACE_PLUGIN_ID, createLocalWorkspacePlugin } = require('./localWorkspacePlugin');
const { createPluginLogger, removePluginLogs, sanitizeText } = require('./pluginLogger');
const { createCapabilityRouter } = require('./capabilityRouter');
const { createPluginCatalog } = require('./pluginCatalog');
const { PAGE_SCHEME, pageUrl, readPageResource } = require('./pluginPage');
const { validatePageCapabilityRequest } = require('./pluginPageBridge');
const { searchUrl, searchSearxng } = require('./webSearch');

const MAX_PLUGIN_PACKAGE_FILES = 2000;
const MAX_PLUGIN_PACKAGE_BYTES = 50 * 1024 * 1024;
const INITIALIZE_ACTIVATION_CONCURRENCY = 4;

function invalid(directoryName, code, message) {
  return { directoryName, code, message };
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative !== '' &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== '..' &&
    !path.isAbsolute(relative)
  );
}

function validateEntryRelativePath(pluginDirectory, relativeEntry) {
  if (typeof relativeEntry !== 'string' || path.isAbsolute(relativeEntry)) {
    return {
      error: {
        code: 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY',
        message: 'Plugin entry must be a relative path',
      },
    };
  }
  const candidate = path.resolve(pluginDirectory, relativeEntry);
  if (!isInside(pluginDirectory, candidate)) {
    return {
      error: {
        code: 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY',
        message: 'Plugin entry resolves outside its plugin directory',
      },
    };
  }
  return { candidate };
}

function mapEntryStatError(relativeEntry, error) {
  if (error && error.code === 'ENOENT') {
    return {
      code: 'PLUGIN_ENTRY_NOT_FOUND',
      message: `Plugin entry '${relativeEntry}' does not exist`,
    };
  }
  return {
    code: 'PLUGIN_ENTRY_UNREADABLE',
    message: `Plugin entry '${relativeEntry}' cannot be inspected`,
  };
}

function validateEntryStat(relativeEntry, stat) {
  if (!stat.isFile()) {
    return {
      code: 'PLUGIN_ENTRY_NOT_FILE',
      message: `Plugin entry '${relativeEntry}' is not a file`,
    };
  }
  return null;
}

function validateEntryRealPaths(realPluginDirectory, realCandidate) {
  if (!isInside(realPluginDirectory, realCandidate)) {
    return {
      code: 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY',
      message: 'Plugin entry symlink resolves outside its plugin directory',
    };
  }
  return null;
}

function entryUnresolvableError(relativeEntry) {
  return {
    code: 'PLUGIN_ENTRY_UNREADABLE',
    message: `Plugin entry '${relativeEntry}' cannot be resolved`,
  };
}

function mapManifestReadError(directoryName, error) {
  const code = error && error.code === 'ENOENT' ? 'MANIFEST_NOT_FOUND' : 'MANIFEST_UNREADABLE';
  return invalid(directoryName, code, 'Plugin manifest cannot be read');
}

function collectManifestEntryPaths(manifest) {
  const entryPaths = [];
  if (manifest.main) entryPaths.push(manifest.main);
  for (const page of manifest.contributes.pages || []) {
    if (page.entry) entryPaths.push(page.entry);
  }
  return entryPaths;
}

function parseAndValidateManifest(directoryName, manifestText, ids) {
  let parsed;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    return {
      error: invalid(directoryName, 'MANIFEST_JSON_INVALID', 'Plugin manifest is not valid JSON'),
    };
  }

  const validation = validateManifest(parsed);
  if (!validation.success) {
    return { error: invalid(directoryName, validation.code, validation.message) };
  }
  const manifest = validation.data;

  if (ids && ids.has(manifest.id)) {
    return {
      error: invalid(
        directoryName,
        'PLUGIN_ID_DUPLICATE',
        `Plugin id '${manifest.id}' is already provided by '${ids.get(manifest.id)}'`,
      ),
    };
  }

  return { manifest, entryPaths: collectManifestEntryPaths(manifest) };
}

function validateEntry(pluginDirectory, relativeEntry, cachedRealPluginDirectory) {
  const pathCheck = validateEntryRelativePath(pluginDirectory, relativeEntry);
  if (pathCheck.error) return pathCheck.error;

  let stat;
  try {
    stat = fs.statSync(pathCheck.candidate);
  } catch (error) {
    return mapEntryStatError(relativeEntry, error);
  }
  const statError = validateEntryStat(relativeEntry, stat);
  if (statError) return statError;

  try {
    const realPluginDirectory = cachedRealPluginDirectory || fs.realpathSync(pluginDirectory);
    const realCandidate = fs.realpathSync(pathCheck.candidate);
    return validateEntryRealPaths(realPluginDirectory, realCandidate);
  } catch {
    return entryUnresolvableError(relativeEntry);
  }
}

async function validateEntryAsync(pluginDirectory, relativeEntry, cachedRealPluginDirectory) {
  const pathCheck = validateEntryRelativePath(pluginDirectory, relativeEntry);
  if (pathCheck.error) return pathCheck.error;

  let stat;
  try {
    stat = await fs.promises.stat(pathCheck.candidate);
  } catch (error) {
    return mapEntryStatError(relativeEntry, error);
  }
  const statError = validateEntryStat(relativeEntry, stat);
  if (statError) return statError;

  try {
    const realPluginDirectory =
      cachedRealPluginDirectory || (await fs.promises.realpath(pluginDirectory));
    const realCandidate = await fs.promises.realpath(pathCheck.candidate);
    return validateEntryRealPaths(realPluginDirectory, realCandidate);
  } catch {
    return entryUnresolvableError(relativeEntry);
  }
}

function safeError(error, fallbackCode = 'PLUGIN_OPERATION_FAILED') {
  return {
    code: typeof error?.code === 'string' ? error.code : fallbackCode,
    message: sanitizeText(error instanceof Error ? error.message : 'Plugin operation failed'),
  };
}

function samePermissions(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  // Compare unique sets so duplicated or extra entries cannot satisfy the confirmation check.
  const expected = new Set(left);
  if (expected.size !== left.length) return false;
  const provided = new Set(right);
  if (provided.size !== right.length) return false;
  return right.every((permission) => expected.has(permission));
}

async function inspectPluginSourceAsync(sourceDirectory) {
  const resolvedSource = path.resolve(sourceDirectory);
  let manifest;
  try {
    const manifestPath = path.join(resolvedSource, 'manifest.json');
    if ((await fs.promises.stat(manifestPath)).size > MAX_MANIFEST_BYTES) {
      throw Object.assign(new Error('Plugin manifest exceeds the size limit'), {
        code: 'MANIFEST_TOO_LARGE',
      });
    }
    manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
  } catch (error) {
    const code =
      error?.code === 'MANIFEST_TOO_LARGE'
        ? error.code
        : error instanceof SyntaxError
          ? 'MANIFEST_JSON_INVALID'
          : 'MANIFEST_UNREADABLE';
    throw Object.assign(
      new Error(code === 'MANIFEST_TOO_LARGE' ? error.message : 'Plugin manifest cannot be read'),
      { code },
    );
  }
  const validation = validateManifest(manifest);
  if (!validation.success)
    throw Object.assign(new Error(validation.message), { code: validation.code });
  manifest = validation.data;
  const entries = collectManifestEntryPaths(manifest);
  for (const relativeEntry of entries) {
    const error = await validateEntryAsync(resolvedSource, relativeEntry);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
  }
  return { resolvedSource, manifest };
}

async function pathExists(targetPath) {
  try {
    await fs.promises.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function copyPluginPackage(sourceDirectory, targetDirectory) {
  let fileCount = 0;
  let totalBytes = 0;

  async function copyDirectory(source, target) {
    await fs.promises.mkdir(target, { recursive: true });
    const entries = await fs.promises.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
      const sourcePath = path.join(source, entry.name);
      const targetPath = path.join(target, entry.name);
      if (entry.isSymbolicLink()) {
        throw Object.assign(new Error('Plugin packages cannot contain symbolic links'), {
          code: 'PLUGIN_PACKAGE_SYMLINK',
        });
      }
      if (entry.isDirectory()) {
        await copyDirectory(sourcePath, targetPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = await fs.promises.lstat(sourcePath);
      if (stat.isSymbolicLink()) {
        throw Object.assign(new Error('Plugin packages cannot contain symbolic links'), {
          code: 'PLUGIN_PACKAGE_SYMLINK',
        });
      }
      fileCount += 1;
      totalBytes += stat.size;
      if (fileCount > MAX_PLUGIN_PACKAGE_FILES || totalBytes > MAX_PLUGIN_PACKAGE_BYTES) {
        throw Object.assign(new Error('Plugin package exceeds the installation limits'), {
          code: 'PLUGIN_PACKAGE_TOO_LARGE',
        });
      }
      await fs.promises.copyFile(sourcePath, targetPath, fs.constants.COPYFILE_EXCL);
    }
  }

  await copyDirectory(sourceDirectory, targetDirectory);
}

function createPluginManager({
  pluginsRoot,
  statePath,
  runtimeFactory = createPluginRuntime,
  storageFactory = createPluginStorage,
  loggerFactory = createPluginLogger,
  runtimeTimeoutMs,
  dataRoot,
  logsRoot,
  catalog = createPluginCatalog(),
  webSearch = searchSearxng,
  hostOperations = null,
  logMirror = null,
}) {
  if (typeof pluginsRoot !== 'string' || pluginsRoot.trim() === '') {
    throw new TypeError('pluginsRoot must be a non-empty string');
  }
  const resolvedRoot = path.resolve(pluginsRoot);
  const stateStore = createPluginStateStore(
    statePath || path.join(path.dirname(resolvedRoot), 'plugins-state.json'),
  );
  const resolvedDataRoot = path.resolve(
    dataRoot || path.join(path.dirname(resolvedRoot), 'plugin-data'),
  );
  const resolvedLogsRoot = path.resolve(
    logsRoot || path.join(path.dirname(resolvedRoot), 'plugin-logs'),
  );
  let state = stateStore.load();
  const runtimes = new Map();
  const storages = new Map();
  const loggers = new Map();
  const activations = new Map();
  const lifecycleQueues = new Map();
  let localWorkspacePluginInstance = null;
  function getLocalWorkspacePlugin() {
    if (!localWorkspacePluginInstance) {
      const storage = storageFactory({
        dataRoot: resolvedDataRoot,
        pluginId: LOCAL_WORKSPACE_PLUGIN_ID,
      });
      localWorkspacePluginInstance = createLocalWorkspacePlugin({ storage });
    }
    return localWorkspacePluginInstance;
  }
  let initPromise = null;
  let scanCache = null;
  let scanInFlight = null;
  let scanGeneration = 0;
  let pageRootCache = new Map();

  function invalidateScanCache() {
    scanGeneration += 1;
    scanCache = null;
    scanInFlight = null;
    pageRootCache = new Map();
  }

  function resolvePageRoot(cacheKey, pageRoot) {
    const cache = pageRootCache;
    let pending = cache.get(cacheKey);
    if (!pending) {
      pending = fs.promises.realpath(pageRoot).catch((error) => {
        if (cache.get(cacheKey) === pending) cache.delete(cacheKey);
        throw error;
      });
      cache.set(cacheKey, pending);
    }
    return pending;
  }

  function getPluginStorage(pluginId) {
    let storage = storages.get(pluginId);
    if (!storage) {
      storage = storageFactory({ dataRoot: resolvedDataRoot, pluginId });
      storages.set(pluginId, storage);
    }
    return storage;
  }

  async function flushAndEvictStorage(pluginId) {
    const storage = storages.get(pluginId);
    if (!storage) return;
    storages.delete(pluginId);
    try {
      await storage.flush?.();
    } catch {
      // Best-effort flush during teardown so disable/uninstall/shutdown never abort cleanup.
    }
  }

  function getPluginLogger(pluginId) {
    let logger = loggers.get(pluginId);
    if (!logger) {
      logger = createMirroredPluginLogger(pluginId);
      loggers.set(pluginId, logger);
    }
    return logger;
  }

  async function flushAndEvictLogger(pluginId) {
    const logger = loggers.get(pluginId);
    if (!logger) return;
    loggers.delete(pluginId);
    try {
      await logger.flush?.();
    } catch {
      // Best-effort flush during teardown so disable/uninstall/shutdown never abort cleanup.
    }
  }

  function saveState() {
    stateStore.save(state);
  }

  function stateFor(pluginId) {
    return state.plugins[pluginId] || { enabled: false, grantedPermissions: [] };
  }

  function runLifecycle(pluginId, operation) {
    const previous = lifecycleQueues.get(pluginId) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const tracked = next.finally(() => {
      if (lifecycleQueues.get(pluginId) === tracked) lifecycleQueues.delete(pluginId);
    });
    lifecycleQueues.set(pluginId, tracked);
    return tracked;
  }

  function recordError(pluginId, error) {
    const current = stateFor(pluginId);
    state.plugins[pluginId] = {
      ...current,
      enabled: false,
      lastError: { ...safeError(error), at: new Date().toISOString() },
    };
    saveState();
  }

  async function failRuntime(pluginId, error) {
    runtimes.get(pluginId)?.terminate();
    runtimes.delete(pluginId);
    await flushAndEvictStorage(pluginId);
    await flushAndEvictLogger(pluginId);
    recordError(pluginId, error);
  }

  async function installFromDirectoryUnlocked(inspected) {
    const targetDirectory = path.join(resolvedRoot, inspected.manifest.id);
    if (await pathExists(targetDirectory)) {
      return {
        success: false,
        error: { code: 'PLUGIN_ALREADY_INSTALLED', message: 'Plugin is already installed' },
      };
    }
    await fs.promises.mkdir(resolvedRoot, { recursive: true });
    const temporaryDirectory = path.join(
      resolvedRoot,
      `.installing-${inspected.manifest.id}-${process.pid}-${randomUUID()}`,
    );
    try {
      await copyPluginPackage(inspected.resolvedSource, temporaryDirectory);
      const copied = await inspectPluginSourceAsync(temporaryDirectory);
      if (copied.manifest.id !== inspected.manifest.id) {
        throw Object.assign(new Error('Plugin manifest changed during installation'), {
          code: 'PLUGIN_INSTALL_CHANGED',
        });
      }
      await fs.promises.rename(temporaryDirectory, targetDirectory);
      invalidateScanCache();
      return { success: true, pluginId: inspected.manifest.id };
    } catch (error) {
      try {
        await fs.promises.rm(temporaryDirectory, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup */
      }
      return { success: false, error: safeError(error, 'PLUGIN_INSTALL_FAILED') };
    }
  }

  async function disableUnlocked(pluginId) {
    const plugin = await findPluginAsync(pluginId);
    if (!plugin) {
      return {
        success: false,
        error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin was not found' },
      };
    }
    const pendingActivation = activations.get(pluginId);
    if (pendingActivation) {
      // Wait for the in-flight activation, otherwise its Worker would stay alive after this disable.
      try {
        await pendingActivation;
      } catch {
        // The activation caller reports its own failure; disable still has to clean up.
      }
    }
    const runtime = runtimes.get(pluginId);
    try {
      if (runtime) await runtime.deactivate();
    } catch {
      runtime.terminate();
    } finally {
      runtimes.delete(pluginId);
    }
    state.plugins[pluginId] = {
      enabled: false,
      grantedPermissions: [...stateFor(pluginId).grantedPermissions],
    };
    saveState();
    await flushAndEvictStorage(pluginId);
    await flushAndEvictLogger(pluginId);
    return { success: true };
  }

  async function findPluginAsync(pluginId) {
    const scanResult = scanCache || (await scanAsync());
    return scanResult.plugins.find((plugin) => plugin.manifest.id === pluginId) || null;
  }

  /**
   * Plugin file logger with an optional diagnostics mirror: every capability
   * `log` call keeps going to the plugin's own JSONL file and is additionally
   * mirrored into the main diagnostics journal so the export bundle and the
   * panel see plugin activity without reading plugin files. Mirror failures
   * are swallowed — the file log is the source of truth.
   */
  function createMirroredPluginLogger(pluginId) {
    const fileLogger = loggerFactory({ logsRoot: resolvedLogsRoot, pluginId });
    if (typeof logMirror !== 'function') return fileLogger;
    return {
      ...fileLogger,
      log(level, message, metadata) {
        fileLogger.log(level, message, metadata);
        try {
          logMirror({
            level:
              level === 'warning'
                ? 'warn'
                : ['debug', 'info', 'warn', 'error'].includes(level)
                  ? level
                  : 'info',
            module: `plugins.${pluginId}`,
            message,
            data: metadata,
          });
        } catch {
          /* mirror is best-effort */
        }
      },
    };
  }

  async function authorizePageRequest(request) {
    let validated;
    try {
      validated = validatePageCapabilityRequest(request);
    } catch (error) {
      return { success: false, error: safeError(error) };
    }
    const plugin = await findPluginAsync(validated.pluginId);
    if (!plugin?.manifest.contributes.pages?.some((page) => page.id === validated.pageId)) {
      return {
        success: false,
        error: { code: 'PLUGIN_PAGE_NOT_FOUND', message: 'Plugin page was not found' },
      };
    }
    if (
      !stateFor(validated.pluginId).enabled ||
      (plugin.manifest.main && !runtimes.has(validated.pluginId))
    ) {
      return {
        success: false,
        error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
      };
    }
    try {
      const router = createCapabilityRouter({
        storage: getPluginStorage(validated.pluginId),
        logger: getPluginLogger(validated.pluginId),
        catalog,
        // 仅页面请求获得系统输出操作；Worker 侧 router 不注入，见 capabilityRouter。
        hostOperations,
      });
      const value = await router.handle(plugin.manifest.permissions, validated);
      return { success: true, value };
    } catch (error) {
      return { success: false, error: safeError(error) };
    }
  }

  function activatePlugin(plugin) {
    if (!plugin.manifest.main) return Promise.resolve();
    const pluginId = plugin.manifest.id;
    const inFlight = activations.get(pluginId);
    if (inFlight) return inFlight;
    if (runtimes.has(pluginId)) return Promise.resolve();

    const activation = (async () => {
      const entryPath = path.join(resolvedRoot, plugin.directoryName, plugin.manifest.main);
      const permissions = plugin.manifest.permissions;
      const capabilityRouter = createCapabilityRouter({
        storage: getPluginStorage(pluginId),
        logger: getPluginLogger(pluginId),
        catalog,
      });
      const runtime = runtimeFactory({
        entryPath,
        pluginId,
        permissions,
        capabilityHandler: (request) => capabilityRouter.handle(permissions, request),
        ...(runtimeTimeoutMs === undefined ? {} : { timeoutMs: runtimeTimeoutMs }),
      });
      runtimes.set(pluginId, runtime);
      try {
        await runtime.activate();
      } catch (error) {
        runtimes.delete(pluginId);
        runtime.terminate();
        await flushAndEvictLogger(pluginId);
        throw error;
      }
    })();

    const tracked = activation.finally(() => {
      if (activations.get(pluginId) === tracked) activations.delete(pluginId);
    });
    activations.set(pluginId, tracked);
    return tracked;
  }

  function scanFresh() {
    if (!fs.existsSync(resolvedRoot)) return { plugins: [], invalidPlugins: [] };

    let rootRealPath;
    let entries;
    try {
      rootRealPath = fs.realpathSync(resolvedRoot);
      entries = fs.readdirSync(resolvedRoot, { withFileTypes: true });
    } catch {
      return {
        plugins: [],
        invalidPlugins: [invalid('.', 'PLUGIN_ROOT_UNREADABLE', 'Plugin root cannot be read')],
      };
    }

    const plugins = [];
    const invalidPlugins = [];
    const ids = new Map();
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const directoryName = entry.name;
      const pluginDirectory = path.join(resolvedRoot, directoryName);

      let pluginDirectoryRealPath;
      try {
        pluginDirectoryRealPath = fs.realpathSync(pluginDirectory);
      } catch {
        invalidPlugins.push(
          invalid(
            directoryName,
            'PLUGIN_DIRECTORY_UNREADABLE',
            'Plugin directory cannot be resolved',
          ),
        );
        continue;
      }
      if (!isInside(rootRealPath, pluginDirectoryRealPath)) {
        invalidPlugins.push(
          invalid(
            directoryName,
            'PLUGIN_DIRECTORY_OUTSIDE_ROOT',
            'Plugin directory symlink resolves outside the plugin root',
          ),
        );
        continue;
      }

      const manifestPath = path.join(pluginDirectory, 'manifest.json');
      let manifestText;
      try {
        if (fs.statSync(manifestPath).size > MAX_MANIFEST_BYTES) {
          invalidPlugins.push(
            invalid(directoryName, 'MANIFEST_TOO_LARGE', 'Plugin manifest exceeds the size limit'),
          );
          continue;
        }
        manifestText = fs.readFileSync(manifestPath, 'utf8');
      } catch (error) {
        invalidPlugins.push(mapManifestReadError(directoryName, error));
        continue;
      }

      const parsedManifest = parseAndValidateManifest(directoryName, manifestText, ids);
      if (parsedManifest.error) {
        invalidPlugins.push(parsedManifest.error);
        continue;
      }
      const { manifest, entryPaths } = parsedManifest;

      let entryError = null;
      for (const entryPath of entryPaths) {
        entryError = validateEntry(pluginDirectory, entryPath, pluginDirectoryRealPath);
        if (entryError) break;
      }
      if (entryError) {
        invalidPlugins.push(invalid(directoryName, entryError.code, entryError.message));
        continue;
      }

      ids.set(manifest.id, directoryName);
      plugins.push({ directoryName, manifest });
    }

    return { plugins, invalidPlugins };
  }

  function scan() {
    scanGeneration += 1;
    scanInFlight = null;
    pageRootCache = new Map();
    scanCache = scanFresh();
    return scanCache;
  }

  async function scanFreshAsync() {
    let rootRealPath;
    let entries;
    try {
      rootRealPath = await fs.promises.realpath(resolvedRoot);
      entries = await fs.promises.readdir(resolvedRoot, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return { plugins: [], invalidPlugins: [] };
      return {
        plugins: [],
        invalidPlugins: [invalid('.', 'PLUGIN_ROOT_UNREADABLE', 'Plugin root cannot be read')],
      };
    }

    const plugins = [];
    const invalidPlugins = [];
    const ids = new Map();
    entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const directoryName = entry.name;
      const pluginDirectory = path.join(resolvedRoot, directoryName);

      let pluginDirectoryRealPath;
      try {
        pluginDirectoryRealPath = await fs.promises.realpath(pluginDirectory);
      } catch {
        invalidPlugins.push(
          invalid(
            directoryName,
            'PLUGIN_DIRECTORY_UNREADABLE',
            'Plugin directory cannot be resolved',
          ),
        );
        continue;
      }
      if (!isInside(rootRealPath, pluginDirectoryRealPath)) {
        invalidPlugins.push(
          invalid(
            directoryName,
            'PLUGIN_DIRECTORY_OUTSIDE_ROOT',
            'Plugin directory symlink resolves outside the plugin root',
          ),
        );
        continue;
      }

      const manifestPath = path.join(pluginDirectory, 'manifest.json');
      let manifestText;
      try {
        if ((await fs.promises.stat(manifestPath)).size > MAX_MANIFEST_BYTES) {
          invalidPlugins.push(
            invalid(directoryName, 'MANIFEST_TOO_LARGE', 'Plugin manifest exceeds the size limit'),
          );
          continue;
        }
        manifestText = await fs.promises.readFile(manifestPath, 'utf8');
      } catch (error) {
        invalidPlugins.push(mapManifestReadError(directoryName, error));
        continue;
      }

      const parsedManifest = parseAndValidateManifest(directoryName, manifestText, ids);
      if (parsedManifest.error) {
        invalidPlugins.push(parsedManifest.error);
        continue;
      }
      const { manifest, entryPaths } = parsedManifest;

      let entryError = null;
      for (const entryPath of entryPaths) {
        entryError = await validateEntryAsync(pluginDirectory, entryPath, pluginDirectoryRealPath);
        if (entryError) break;
      }
      if (entryError) {
        invalidPlugins.push(invalid(directoryName, entryError.code, entryError.message));
        continue;
      }

      ids.set(manifest.id, directoryName);
      plugins.push({ directoryName, manifest });
    }

    return { plugins, invalidPlugins };
  }

  function scanAsync() {
    if (scanInFlight) return scanInFlight;
    const generation = scanGeneration;
    const pending = scanFreshAsync()
      .then((result) => {
        if (scanGeneration === generation) {
          pageRootCache = new Map();
          scanCache = result;
        }
        return result;
      })
      .finally(() => {
        if (scanInFlight === pending) scanInFlight = null;
      });
    scanInFlight = pending;
    return pending;
  }

  return {
    scan,
    scanAsync,
    updateSnapshot(snapshot) {
      try {
        return { success: true, counts: catalog.update(snapshot) };
      } catch (error) {
        return { success: false, error: safeError(error, 'PLUGIN_SNAPSHOT_INVALID') };
      }
    },
    patchSnapshot(delta) {
      try {
        const result = catalog.patch(delta);
        if (result.needsFullSync) {
          return {
            success: false,
            needsFullSync: true,
            error: {
              code: 'PLUGIN_SNAPSHOT_NOT_INITIALIZED',
              message: 'Plugin data snapshot baseline is not initialized',
            },
          };
        }
        return { success: true, counts: result.counts };
      } catch (error) {
        return { success: false, error: safeError(error, 'PLUGIN_SNAPSHOT_INVALID') };
      }
    },
    initialize() {
      if (initPromise) return initPromise;
      initPromise = (async () => {
        const { plugins } = await scanAsync();
        const toActivate = [];
        for (const plugin of plugins) {
          const pluginState = stateFor(plugin.manifest.id);
          if (!pluginState.enabled) continue;
          if (!samePermissions(plugin.manifest.permissions, pluginState.grantedPermissions)) {
            recordError(plugin.manifest.id, {
              code: 'PLUGIN_PERMISSIONS_CHANGED',
              message: 'Plugin permissions changed and must be confirmed again',
            });
            continue;
          }
          toActivate.push(plugin);
        }

        if (toActivate.length === 0) return;

        let nextIndex = 0;
        const workerCount = Math.min(INITIALIZE_ACTIVATION_CONCURRENCY, toActivate.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (nextIndex < toActivate.length) {
            const plugin = toActivate[nextIndex];
            nextIndex += 1;
            if (!stateFor(plugin.manifest.id).enabled) continue;
            try {
              await activatePlugin(plugin);
            } catch (error) {
              recordError(plugin.manifest.id, error);
            }
          }
        });
        await Promise.allSettled(workers);
      })().catch((error) => {
        initPromise = null;
        throw error;
      });
      return initPromise;
    },
    async list({ refresh = true } = {}) {
      await this.initialize();
      const result = refresh || !scanCache ? await scanAsync() : scanCache;
      return {
        ...result,
        plugins: result.plugins.map((plugin) => {
          const pluginState = stateFor(plugin.manifest.id);
          return {
            ...plugin,
            enabled: pluginState.enabled,
            status: pluginState.lastError
              ? 'error'
              : pluginState.enabled
                ? plugin.manifest.main && !runtimes.has(plugin.manifest.id)
                  ? 'error'
                  : 'active'
                : 'disabled',
            grantedPermissions: [...pluginState.grantedPermissions],
            ...(pluginState.lastError ? { lastError: { ...pluginState.lastError } } : {}),
          };
        }),
      };
    },
    async installFromDirectory(sourceDirectory) {
      if (typeof sourceDirectory !== 'string' || sourceDirectory.trim() === '') {
        return {
          success: false,
          error: {
            code: 'PLUGIN_INSTALL_SOURCE_INVALID',
            message: 'Plugin source directory is invalid',
          },
        };
      }
      let inspected;
      try {
        inspected = await inspectPluginSourceAsync(sourceDirectory);
      } catch (error) {
        return { success: false, error: safeError(error, 'PLUGIN_INSTALL_SOURCE_INVALID') };
      }
      return runLifecycle(inspected.manifest.id, () => installFromDirectoryUnlocked(inspected));
    },
    /**
     * 用新版本原子替换已安装插件（更新场景，插件市场使用）。
     *
     * 先把旧目录整体挪进备份，装好新版后再删备份；安装失败则把旧目录原样
     * 挪回来并恢复启用状态，不会出现"更新失败插件也没了"的中间态。新版权限
     * 与原授权一致且原来处于启用状态时，替换后直接恢复启用；权限有变化时
     * 保持停用，等用户走既有的权限确认流程重新启用。插件数据（存储/日志）
     * 全程不动。
     */
    async replaceFromDirectory(sourceDirectory) {
      if (typeof sourceDirectory !== 'string' || sourceDirectory.trim() === '') {
        return {
          success: false,
          error: {
            code: 'PLUGIN_INSTALL_SOURCE_INVALID',
            message: 'Plugin source directory is invalid',
          },
        };
      }
      let inspected;
      try {
        inspected = await inspectPluginSourceAsync(sourceDirectory);
      } catch (error) {
        return { success: false, error: safeError(error, 'PLUGIN_INSTALL_SOURCE_INVALID') };
      }
      const pluginId = inspected.manifest.id;
      return runLifecycle(pluginId, async () => {
        const existing = await findPluginAsync(pluginId);
        if (!existing) return await installFromDirectoryUnlocked(inspected);

        const previousState = stateFor(pluginId);
        const wasEnabled = previousState.enabled === true;
        const previousDirectory = path.join(resolvedRoot, existing.directoryName);
        const backupDirectory = path.join(
          resolvedRoot,
          `.replacing-${pluginId}-${process.pid}-${randomUUID()}`,
        );
        try {
          // 已在 runLifecycle 队列内：直接停掉 Worker，不能再走 disable（会重入同一队列死锁）。
          const runtime = runtimes.get(pluginId);
          try {
            if (runtime) await runtime.deactivate();
          } catch {
            runtime?.terminate();
          } finally {
            runtimes.delete(pluginId);
          }
          await flushAndEvictStorage(pluginId);
          await flushAndEvictLogger(pluginId);
          await fs.promises.rename(previousDirectory, backupDirectory);
          invalidateScanCache();
          const installed = await installFromDirectoryUnlocked(inspected);

          if (!installed.success) {
            // 回滚：清掉可能存在的半成品目录，把旧版本原样挪回来并恢复状态。
            try {
              await fs.promises.rm(path.join(resolvedRoot, pluginId), {
                recursive: true,
                force: true,
              });
            } catch {
              /* best-effort cleanup */
            }
            await fs.promises.rename(backupDirectory, previousDirectory);
            invalidateScanCache();
            state.plugins[pluginId] = { ...previousState };
            saveState();
            // 原来处于启用状态：恢复启用不只是恢复状态位，还要把 Worker 拉起来，
            // 否则状态显示已启用而 runtimes 里没有运行时，插件全程不可用。
            if (wasEnabled) {
              try {
                const restoredPlugin = await findPluginAsync(pluginId);
                if (restoredPlugin) await activatePlugin(restoredPlugin);
              } catch (error) {
                // 旧版本原地激活也失败：按既有语义记录错误并保持停用。
                recordError(pluginId, error);
              }
            }
            return installed;
          }
          try {
            await fs.promises.rm(backupDirectory, { recursive: true, force: true });
          } catch {
            /* best-effort cleanup */
          }
          invalidateScanCache();
          const permissionsUnchanged = samePermissions(
            inspected.manifest.permissions,
            previousState.grantedPermissions,
          );
          if (wasEnabled && permissionsUnchanged) {
            try {
              const installedPlugin = await findPluginAsync(pluginId);
              if (installedPlugin) await activatePlugin(installedPlugin);
              state.plugins[pluginId] = {
                enabled: true,
                grantedPermissions: [...previousState.grantedPermissions],
              };
              saveState();
              return { success: true, pluginId, permissionsChanged: false, keptEnabled: true };
            } catch (error) {
              // 新版本已就位但激活失败：按既有语义记录错误并保持停用，并向调用方
              // 如实报告失败——绝不能报"成功且保持启用"。插件数据不动，plugins
              // 列表里的 error 状态来自 recordError。
              recordError(pluginId, error);
              return { success: false, error: safeError(error) };
            }
          }
          // 停用场景保留与新权限一致的旧授权（enable 要求授权与当前 manifest 完全一致）；
          // 权限变化才清空。permissionsChanged 只对原来启用的插件有意义。
          // keptEnabled=false 让界面不会把停在"停用"的插件说成"保持启用"。
          state.plugins[pluginId] = {
            enabled: false,
            grantedPermissions: permissionsUnchanged ? [...previousState.grantedPermissions] : [],
          };
          saveState();
          return {
            success: true,
            pluginId,
            permissionsChanged: wasEnabled && !permissionsUnchanged,
            keptEnabled: false,
          };
        } catch (error) {
          // installFromDirectory 若在 rename/commit 前抛错（如 mkdir 失败），
          // 内部分支不会执行：这里兜底把备份目录挪回原位；原先启用中的插件还要把
          // 运行时拉回来，否则状态位启用但实际没有 Worker。
          try {
            if ((await pathExists(backupDirectory)) && !(await pathExists(previousDirectory))) {
              await fs.promises.rename(backupDirectory, previousDirectory);
              invalidateScanCache();
              state.plugins[pluginId] = { ...previousState };
              saveState();
              if (wasEnabled) {
                try {
                  const restoredPlugin = await findPluginAsync(pluginId);
                  if (restoredPlugin) await activatePlugin(restoredPlugin);
                } catch (activateError) {
                  recordError(pluginId, activateError);
                }
              }
            }
          } catch {
            /* 恢复失败时仍报告原始异常 */
          }
          return { success: false, error: safeError(error, 'PLUGIN_REPLACE_FAILED') };
        }
      });
    },
    async enable(pluginId, grantedPermissions) {
      return runLifecycle(pluginId, async () => {
        const plugin = await findPluginAsync(pluginId);
        if (!plugin) {
          return {
            success: false,
            error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin was not found' },
          };
        }
        if (!samePermissions(plugin.manifest.permissions, grantedPermissions)) {
          return {
            success: false,
            error: {
              code: 'PLUGIN_PERMISSION_CONFIRMATION_REQUIRED',
              message: 'All requested plugin permissions must be confirmed',
            },
          };
        }
        if (stateFor(pluginId).enabled && (!plugin.manifest.main || runtimes.has(pluginId)))
          return { success: true };
        try {
          await activatePlugin(plugin);
          state.plugins[pluginId] = {
            enabled: true,
            grantedPermissions: [...grantedPermissions],
          };
          saveState();
          return { success: true };
        } catch (error) {
          recordError(pluginId, error);
          return { success: false, error: safeError(error) };
        }
      });
    },
    async disable(pluginId) {
      return runLifecycle(pluginId, () => disableUnlocked(pluginId));
    },
    async getPage(pluginId, pageId) {
      const plugin = await findPluginAsync(pluginId);
      const page = plugin?.manifest.contributes.pages?.find((item) => item.id === pageId);
      if (!plugin || !page) {
        return {
          success: false,
          error: { code: 'PLUGIN_PAGE_NOT_FOUND', message: 'Plugin page was not found' },
        };
      }
      if (!stateFor(pluginId).enabled || (plugin.manifest.main && !runtimes.has(pluginId))) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
        };
      }
      return { success: true, url: pageUrl(pluginId, pageId) };
    },
    async readPageResource(urlValue) {
      let url;
      try {
        url = new URL(urlValue);
      } catch {
        return null;
      }
      if (url.protocol !== `${PAGE_SCHEME}:` || url.search || url.hash) return null;
      const pluginId = url.hostname;
      const plugin = await findPluginAsync(pluginId);
      if (
        !plugin ||
        !stateFor(pluginId).enabled ||
        (plugin.manifest.main && !runtimes.has(pluginId))
      )
        return null;
      const segments = url.pathname.split('/').filter(Boolean);
      if (segments.length < 2) return null;
      let pageId;
      try {
        pageId = decodeURIComponent(segments[0]);
      } catch {
        return null;
      }
      const page = plugin.manifest.contributes.pages?.find((item) => item.id === pageId);
      if (!page) return null;
      const pluginDirectory = path.join(resolvedRoot, plugin.directoryName);
      const pageRoot = path.resolve(pluginDirectory, path.dirname(page.entry));
      let realPageRoot;
      try {
        realPageRoot = await resolvePageRoot(`${pluginId}\0${page.id}`, pageRoot);
      } catch {
        return null;
      }
      return readPageResource(urlValue, pluginDirectory, plugin.manifest, { realPageRoot });
    },
    async requestPageCapability(request) {
      return authorizePageRequest(request);
    },
    getSearchEndpoint() {
      return { endpoint: state.searchEndpoint };
    },
    configureWebSearch(endpoint) {
      if (endpoint !== null) {
        try {
          searchUrl(endpoint);
        } catch (error) {
          return { success: false, error: safeError(error) };
        }
      }
      state.searchEndpoint = endpoint;
      saveState();
      return { success: true };
    },
    async searchWeb(request) {
      const authorization = await authorizePageRequest({ ...request, method: 'web.search' });
      if (!authorization.success) return authorization;
      if (!state.searchEndpoint) {
        return {
          success: false,
          error: {
            code: 'PLUGIN_SEARCH_NOT_CONFIGURED',
            message: 'Web search service is not configured',
          },
        };
      }
      try {
        return { success: true, value: await webSearch(state.searchEndpoint, request.args) };
      } catch (error) {
        return { success: false, error: safeError(error) };
      }
    },
    async uninstall(pluginId, removePluginData) {
      if (removePluginData !== undefined && typeof removePluginData !== 'boolean') {
        return {
          success: false,
          error: {
            code: 'PLUGIN_UNINSTALL_OPTIONS_INVALID',
            message: 'Plugin uninstall options are invalid',
          },
        };
      }
      return runLifecycle(pluginId, async () => {
        const plugin = await findPluginAsync(pluginId);
        if (!plugin) {
          return {
            success: false,
            error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin was not found' },
          };
        }
        const disabled = await disableUnlocked(pluginId);
        if (!disabled.success) return disabled;

        const pluginDirectory = path.join(resolvedRoot, plugin.directoryName);
        try {
          const rootRealPath = await fs.promises.realpath(resolvedRoot);
          const pluginRealPath = await fs.promises.realpath(pluginDirectory);
          if (!isInside(rootRealPath, pluginRealPath)) {
            return {
              success: false,
              error: {
                code: 'PLUGIN_DIRECTORY_OUTSIDE_ROOT',
                message: 'Plugin directory is outside the plugin root',
              },
            };
          }
          await fs.promises.rm(pluginDirectory, { recursive: true, force: false });
          delete state.plugins[pluginId];
          saveState();
          invalidateScanCache();
        } catch (error) {
          return { success: false, error: safeError(error, 'PLUGIN_UNINSTALL_FAILED') };
        }
        // The installed directory is already gone, so a data-removal failure is reported instead of
        // being thrown: the caller can tell the user that files are still on disk.
        let dataRemoved = false;
        if (removePluginData) {
          try {
            await flushAndEvictStorage(pluginId);
            await flushAndEvictLogger(pluginId);
            const storageRemoved = removePluginStorage({ dataRoot: resolvedDataRoot, pluginId });
            const logsRemoved = removePluginLogs({ logsRoot: resolvedLogsRoot, pluginId });
            dataRemoved = storageRemoved && logsRemoved;
          } catch {
            dataRemoved = false;
          }
        }
        return { success: true, dataRemoved };
      });
    },
    async runAction(request) {
      if (request && request.pluginId === LOCAL_WORKSPACE_PLUGIN_ID) {
        return getLocalWorkspacePlugin().runAction(request);
      }
      let validated;
      try {
        validated = validateRunActionRequest(request);
      } catch (error) {
        return { success: false, error: safeError(error) };
      }
      const plugin = await findPluginAsync(validated.pluginId);
      if (!plugin) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin was not found' },
        };
      }
      const action = (plugin.manifest.contributes.repositoryActions || []).find(
        (contribution) => contribution.id === validated.actionId,
      );
      if (!action) {
        return {
          success: false,
          error: { code: 'PLUGIN_ACTION_NOT_FOUND', message: 'Plugin action was not found' },
        };
      }
      if (!stateFor(validated.pluginId).enabled || !runtimes.has(validated.pluginId)) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
        };
      }
      try {
        const result = await runtimes.get(validated.pluginId).runAction({
          actionId: validated.actionId,
          repositories: validated.repositories,
        });
        if (
          result.type === 'open-external' &&
          !plugin.manifest.permissions.includes('external:open')
        ) {
          return {
            success: false,
            error: {
              code: 'PLUGIN_PERMISSION_DENIED',
              message: "Permission 'external:open' is required",
            },
          };
        }
        if (
          result.type === 'text' &&
          result.suggestedAction === 'copy' &&
          !plugin.manifest.permissions.includes('clipboard:write')
        ) {
          return {
            success: false,
            error: {
              code: 'PLUGIN_PERMISSION_DENIED',
              message: "Permission 'clipboard:write' is required",
            },
          };
        }
        return { success: true, result };
      } catch (error) {
        await failRuntime(validated.pluginId, error);
        return { success: false, error: safeError(error) };
      }
    },
    async runProcessor(request) {
      let validated;
      try {
        validated = validateRunProcessorRequest(request);
      } catch (error) {
        return { success: false, error: safeError(error) };
      }
      const plugin = await findPluginAsync(validated.pluginId);
      const contribution = plugin?.manifest.contributes.repositoryProcessors?.find(
        (processor) => processor.id === validated.processorId,
      );
      if (!plugin || !contribution) {
        return {
          success: false,
          error: { code: 'PLUGIN_PROCESSOR_NOT_FOUND', message: 'Plugin processor was not found' },
        };
      }
      if (!stateFor(validated.pluginId).enabled || !runtimes.has(validated.pluginId)) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
        };
      }
      try {
        return {
          success: true,
          result: await runtimes.get(validated.pluginId).runProcessor({
            processorId: validated.processorId,
            repositories: validated.repositories,
          }),
        };
      } catch (error) {
        await failRuntime(validated.pluginId, error);
        return { success: false, error: safeError(error) };
      }
    },
    async runReleaseProcessor(request) {
      let validated;
      try {
        validated = validateRunReleaseProcessorRequest(request);
      } catch (error) {
        return { success: false, error: safeError(error) };
      }
      const plugin = await findPluginAsync(validated.pluginId);
      const contribution = plugin?.manifest.contributes.releaseProcessors?.find(
        (processor) => processor.id === validated.processorId,
      );
      if (!plugin || !contribution) {
        return {
          success: false,
          error: {
            code: 'PLUGIN_RELEASE_PROCESSOR_NOT_FOUND',
            message: 'Plugin release processor was not found',
          },
        };
      }
      if (!stateFor(validated.pluginId).enabled || !runtimes.has(validated.pluginId)) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
        };
      }
      // Update the Host snapshot before the plugin can query it, but keep a rejected snapshot from
      // being recorded as a plugin runtime failure.
      try {
        catalog.upsert(request.repository, request.release);
      } catch (error) {
        return { success: false, error: safeError(error, 'PLUGIN_RELEASE_SNAPSHOT_INVALID') };
      }
      try {
        return {
          success: true,
          result: await runtimes.get(validated.pluginId).runReleaseProcessor({
            processorId: validated.processorId,
            release: validated.release,
            ...(validated.repository ? { repository: validated.repository } : {}),
            hostEnvironment: { os: process.platform, arch: process.arch },
          }),
        };
      } catch (error) {
        await failRuntime(validated.pluginId, error);
        return { success: false, error: safeError(error) };
      }
    },
    async getDownloadAsset(pluginId, releaseId, assetId) {
      const plugin = await findPluginAsync(pluginId);
      if (!plugin)
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_FOUND', message: 'Plugin was not found' },
        };
      if (!stateFor(pluginId).enabled || !runtimes.has(pluginId)) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
        };
      }
      if (!plugin.manifest.permissions.includes('downloads:create')) {
        return {
          success: false,
          error: {
            code: 'PLUGIN_PERMISSION_DENIED',
            message: "Permission 'downloads:create' is required",
          },
        };
      }
      let resolved;
      try {
        resolved = catalog.getDownloadAsset(releaseId, assetId);
      } catch (error) {
        return { success: false, error: safeError(error) };
      }
      if (!resolved) {
        return {
          success: false,
          error: {
            code: 'PLUGIN_ASSET_NOT_FOUND',
            message: 'Release asset was not found in the Host snapshot',
          },
        };
      }
      return { success: true, value: resolved };
    },
    async runExporter(request) {
      let validated;
      try {
        validated = validateRunExporterRequest(request);
      } catch (error) {
        return { success: false, error: safeError(error) };
      }
      const plugin = await findPluginAsync(validated.pluginId);
      const contribution = plugin?.manifest.contributes.exporters?.find(
        (exporter) => exporter.id === validated.exporterId,
      );
      if (!plugin || !contribution) {
        return {
          success: false,
          error: { code: 'PLUGIN_EXPORTER_NOT_FOUND', message: 'Plugin exporter was not found' },
        };
      }
      const pluginState = stateFor(validated.pluginId);
      if (!pluginState.enabled || !runtimes.has(validated.pluginId)) {
        return {
          success: false,
          error: { code: 'PLUGIN_NOT_ACTIVE', message: 'Plugin is not active' },
        };
      }
      const includePersonalFields =
        plugin.manifest.permissions.includes('repositories:personal-read') &&
        pluginState.grantedPermissions.includes('repositories:personal-read');
      if (includePersonalFields) {
        try {
          validated = validateRunExporterRequest(request, { includePersonalFields: true });
        } catch (error) {
          return { success: false, error: safeError(error) };
        }
      }
      try {
        const result = await runtimes.get(validated.pluginId).runExporter({
          exporterId: validated.exporterId,
          repositories: validated.repositories,
          ...(validated.options ? { options: validated.options } : {}),
        });
        const defaultName = `${validated.pluginId}-${validated.exporterId}${contribution.fileExtension}`;
        const fileName = result.fileName
          ?.toLowerCase()
          .endsWith(contribution.fileExtension.toLowerCase())
          ? result.fileName
          : `${result.fileName || defaultName}${result.fileName ? contribution.fileExtension : ''}`;
        return {
          success: true,
          result: {
            content: result.content,
            ...(Array.isArray(result.files) ? { files: result.files } : {}),
            fileName,
            mimeType: contribution.mimeType,
          },
        };
      } catch (error) {
        await failRuntime(validated.pluginId, error);
        return { success: false, error: safeError(error) };
      }
    },
    async shutdown() {
      for (const runtime of runtimes.values()) runtime.terminate();
      runtimes.clear();
      const pendingStorages = Array.from(storages.values());
      storages.clear();
      const pendingLoggers = Array.from(loggers.values());
      loggers.clear();
      await Promise.allSettled([
        ...pendingStorages.map((storage) => storage.flush?.()),
        ...pendingLoggers.map((logger) => logger.flush?.()),
      ]);
    },
  };
}

module.exports = { createPluginManager };
