const { contextBridge, ipcRenderer } = require('electron');

const DEV_SERVER_ORIGIN = 'http://localhost:5173';

function isTrustedPreloadLocation(loc) {
  if (!loc || typeof loc !== 'object') return false;
  if (process.env.NODE_ENV === 'development') {
    return (
      (loc.protocol === 'http:' || loc.protocol === 'https:') && loc.origin === DEV_SERVER_ORIGIN
    );
  }
  if (loc.protocol !== 'file:' || loc.hostname) return false;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(String(loc.pathname || ''));
  } catch {
    return false;
  }
  const normalizedPath = decodedPath.replace(/\\/g, '/');
  return process.platform === 'win32'
    ? normalizedPath.toLowerCase().endsWith('/dist/index.html')
    : normalizedPath.endsWith('/dist/index.html');
}

function isTrustedRecoveryLocation(loc) {
  if (!loc || typeof loc !== 'object') return false;
  if (loc.protocol !== 'file:' || loc.hostname) return false;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(String(loc.pathname || ''));
  } catch {
    return false;
  }
  const normalizedPath = decodedPath.replace(/\\/g, '/');
  return process.platform === 'win32'
    ? normalizedPath.toLowerCase().endsWith('/electron/recovery.html')
    : normalizedPath.endsWith('/electron/recovery.html');
}

if (process.isMainFrame && isTrustedRecoveryLocation(window.location)) {
  contextBridge.exposeInMainWorld('electronAPI', {
    recovery: {
      getContext: () => ipcRenderer.invoke('recovery:getContext'),
      reloadApp: () => ipcRenderer.invoke('recovery:reloadApp'),
      restartApp: () => ipcRenderer.invoke('recovery:restartApp'),
      exportDiagnostics: () => ipcRenderer.invoke('recovery:exportDiagnostics'),
    },
  });
} else if (process.isMainFrame && isTrustedPreloadLocation(window.location))
  contextBridge.exposeInMainWorld('electronAPI', {
    setProxy: (config) => ipcRenderer.invoke('set-proxy', config),
    testProxy: (config) => ipcRenderer.invoke('test-proxy', config),
    xFetchTimeline: (handle) => ipcRenderer.invoke('x-fetch-timeline', handle),
    xFetchGraphQL: (url, auth) => ipcRenderer.invoke('x-fetch-graphql', url, auth),
    xAuth: {
      save: (auth, profileId) => ipcRenderer.invoke('x-auth:save', auth, profileId),
      get: (profileId) => ipcRenderer.invoke('x-auth:get', profileId),
      clear: (profileId) => ipcRenderer.invoke('x-auth:clear', profileId),
    },
    telegramFetchChannel: (channel, before) =>
      ipcRenderer.invoke('telegram-fetch-channel', channel, before),
    // WebDAV：主进程代发 DAV 请求，绕开渲染进程的 CORS 限制
    webdavRequest: (params) => ipcRenderer.invoke('webdav-request', params),
    desktop: {
      getPrefs: () => ipcRenderer.invoke('desktop:getPrefs'),
      setAutoLaunch: (enabled) => ipcRenderer.invoke('desktop:setAutoLaunch', enabled),
      setCloseToTray: (enabled) => ipcRenderer.invoke('desktop:setCloseToTray', enabled),
      setMinimizeToTray: (enabled) => ipcRenderer.invoke('desktop:setMinimizeToTray', enabled),
      setLanguage: (language) => ipcRenderer.invoke('desktop:setLanguage', language),
      setGlobalQuickSearch: (payload) =>
        ipcRenderer.invoke('desktop:setGlobalQuickSearch', payload),
      getGlobalQuickSearchStatus: () => ipcRenderer.invoke('desktop:getGlobalQuickSearchStatus'),
      setClipboardFocusDetect: (enabled) =>
        ipcRenderer.invoke('desktop:setClipboardFocusDetect', enabled),
      onClipboardLinkDetected: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('desktop:clipboardLinkDetected', handler);
        return () => ipcRenderer.removeListener('desktop:clipboardLinkDetected', handler);
      },
      onOpenCommandPalette: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('desktop:openCommandPalette', handler);
        return () => ipcRenderer.removeListener('desktop:openCommandPalette', handler);
      },
      readLocaleBundle: (language, tier) =>
        ipcRenderer.invoke('desktop:readLocaleBundle', language, tier),
      show: () => ipcRenderer.invoke('desktop:show'),
    },
    deepLink: {
      consumePending: () => ipcRenderer.invoke('deep-link:consumePending'),
      onOpen: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('deep-link:open', handler);
        return () => ipcRenderer.removeListener('deep-link:open', handler);
      },
      notifyResult: (payload) => ipcRenderer.invoke('deep-link:notifyResult', payload),
    },
    releaseMonitor: {
      updateConfig: (payload) => ipcRenderer.invoke('releaseMonitor:updateConfig', payload),
      runNow: () => ipcRenderer.invoke('releaseMonitor:runNow'),
      testWebhook: (channel) => ipcRenderer.invoke('releaseMonitor:testWebhook', channel),
      resendWebhook: (channel, payload) =>
        ipcRenderer.invoke('releaseMonitor:resendWebhook', { channel, payload }),
      onNewReleases: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('releaseMonitor:onNewReleases', handler);
        return () => ipcRenderer.removeListener('releaseMonitor:onNewReleases', handler);
      },
    },
    watchInbox: {
      notify: (payload) => ipcRenderer.invoke('watchInbox:notify', payload),
      onOpenThread: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('watchInbox:openThread', handler);
        return () => ipcRenderer.removeListener('watchInbox:openThread', handler);
      },
    },
    forkMonitor: {
      syncConfig: (payload) => ipcRenderer.invoke('forkMonitor:syncConfig', payload),
      getStatus: () => ipcRenderer.invoke('forkMonitor:getStatus'),
      runNow: () => ipcRenderer.invoke('forkMonitor:runNow'),
      clearAuth: () => ipcRenderer.invoke('forkMonitor:clearAuth'),
      onResult: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('forkMonitor:onResult', handler);
        return () => ipcRenderer.removeListener('forkMonitor:onResult', handler);
      },
      onFocusForks: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = () => listener();
        ipcRenderer.on('fork-monitor:focus-forks', handler);
        return () => ipcRenderer.removeListener('fork-monitor:focus-forks', handler);
      },
    },
    downloads: {
      start: (request) => ipcRenderer.invoke('downloads:start', request),
      cancel: (taskId) => ipcRenderer.invoke('downloads:cancel', taskId),
      retry: (taskId, options) => ipcRenderer.invoke('downloads:retry', taskId, options),
      updateChecksum: (taskId, payload) =>
        ipcRenderer.invoke('downloads:updateChecksum', taskId, payload),
      list: () => ipcRenderer.invoke('downloads:list'),
      clearCompleted: () => ipcRenderer.invoke('downloads:clearCompleted'),
      revealInFolder: (taskId) => ipcRenderer.invoke('downloads:revealInFolder', taskId),
      getDownloadDir: () => ipcRenderer.invoke('downloads:getDownloadDir'),
      selectDownloadDir: () => ipcRenderer.invoke('downloads:selectDownloadDir'),
      resetDownloadDir: () => ipcRenderer.invoke('downloads:resetDownloadDir'),
      fetchChecksumManifest: (request) =>
        ipcRenderer.invoke('downloads:fetchChecksumManifest', request),
      onUpdated: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('downloads:updated', handler);
        return () => ipcRenderer.removeListener('downloads:updated', handler);
      },
    },
    // 诊断日志桥：批量追加（invoke）与卸载前冲刷（send 单向，不 await）
    diagnostics: {
      append: (payload) => ipcRenderer.invoke('diagnostics:append', payload),
      flush: (payload) => ipcRenderer.send('diagnostics:flush', payload),
      read: (options) => ipcRenderer.invoke('diagnostics:read', options),
      clear: (options) => ipcRenderer.invoke('diagnostics:clear', options),
      exportBundle: (payload) => ipcRenderer.invoke('diagnostics:exportBundle', payload),
    },
    mcp: {
      setConfig: (config) => ipcRenderer.invoke('mcp:setConfig', config),
      pushSnapshot: (snapshot) => ipcRenderer.invoke('mcp:pushSnapshot', snapshot),
      patchSnapshot: (patch) => ipcRenderer.invoke('mcp:patchSnapshot', patch),
      start: () => ipcRenderer.invoke('mcp:start'),
      stop: () => ipcRenderer.invoke('mcp:stop'),
      detectClients: () => ipcRenderer.invoke('mcp:detectClients'),
      previewClientConfig: (clientId) => ipcRenderer.invoke('mcp:previewClientConfig', clientId),
      applyClientConfig: (clientId) => ipcRenderer.invoke('mcp:applyClientConfig', clientId),
      testBridgeConnection: () => ipcRenderer.invoke('mcp:testBridgeConnection'),
      openClientConfigDir: (dirPath) => ipcRenderer.invoke('mcp:openClientConfigDir', dirPath),
    },
    localApps: {
      scan: () => ipcRenderer.invoke('localApps:scan'),
      probeVersion: (target) => ipcRenderer.invoke('localApps:probeVersion', target),
      selectPath: (mode) => ipcRenderer.invoke('localApps:selectPath', mode),
      applyUpdate: (request) => ipcRenderer.invoke('localApps:applyUpdate', request),
      rollback: (request) => ipcRenderer.invoke('localApps:rollback', request),
      listBackups: (repoFullName) => ipcRenderer.invoke('localApps:listBackups', repoFullName),
      listAllBackups: () => ipcRenderer.invoke('localApps:listAllBackups'),
      runHook: (request) => ipcRenderer.invoke('localApps:runHook', request),
    },
    skills: {
      scanLocal: (options) => ipcRenderer.invoke('skills:scanLocal', options),
      getTargets: () => ipcRenderer.invoke('skills:getTargets'),
      installOrUpdate: (request) => ipcRenderer.invoke('skills:installOrUpdate', request),
      rollback: (snapshotId) => ipcRenderer.invoke('skills:rollback', snapshotId),
      listBackups: () => ipcRenderer.invoke('skills:listBackups'),
      openDir: (dirPath) => ipcRenderer.invoke('skills:openDir', dirPath),
      readSkillTree: (skillDir) => ipcRenderer.invoke('skills:readTree', skillDir),
      readSkillFile: (skillDir, relativePath) =>
        ipcRenderer.invoke('skills:readFile', skillDir, relativePath),
      setSkillEnabled: (targets, enabled) =>
        ipcRenderer.invoke('skills:setEnabled', targets, enabled),
      deleteSkill: (targets) => ipcRenderer.invoke('skills:delete', targets),
      setAgentInjection: (request) => ipcRenderer.invoke('skills:setAgentInjection', request),
    },
    plugins: {
      list: () => ipcRenderer.invoke('plugins:list'),
      installFromDirectory: () => ipcRenderer.invoke('plugins:installFromDirectory'),
      enable: (pluginId, grantedPermissions) =>
        ipcRenderer.invoke('plugins:enable', pluginId, grantedPermissions),
      disable: (pluginId) => ipcRenderer.invoke('plugins:disable', pluginId),
      uninstall: (pluginId, removePluginData) =>
        ipcRenderer.invoke('plugins:uninstall', pluginId, removePluginData),
      runAction: (request) => ipcRenderer.invoke('plugins:runAction', request),
      runProcessor: (request) => ipcRenderer.invoke('plugins:runProcessor', request),
      pushSnapshot: (snapshot) => ipcRenderer.invoke('plugins:pushSnapshot', snapshot),
      patchSnapshot: (patch) => ipcRenderer.invoke('plugins:patchSnapshot', patch),
      runReleaseProcessor: (request) => ipcRenderer.invoke('plugins:runReleaseProcessor', request),
      downloadReleaseAsset: (request) =>
        ipcRenderer.invoke('plugins:downloadReleaseAsset', request),
      runExporter: (request) => ipcRenderer.invoke('plugins:runExporter', request),
      saveExporterBundle: (request) => ipcRenderer.invoke('plugins:saveExporterBundle', request),
      getRememberedExportDirectory: (exporterKey) =>
        ipcRenderer.invoke('plugins:getRememberedExportDirectory', exporterKey),
      selectExportDirectory: (exporterKey) =>
        ipcRenderer.invoke('plugins:selectExportDirectory', exporterKey),
      openExportDirectory: (targetDir) =>
        ipcRenderer.invoke('plugins:openExportDirectory', targetDir),
      getPage: (pluginId, pageId) => ipcRenderer.invoke('plugins:getPage', pluginId, pageId),
      requestPageCapability: (request) =>
        ipcRenderer.invoke('plugins:requestPageCapability', request),
      getSearchEndpoint: () => ipcRenderer.invoke('plugins:getSearchEndpoint'),
      configureWebSearch: (endpoint) => ipcRenderer.invoke('plugins:configureWebSearch', endpoint),
      searchWeb: (request) => ipcRenderer.invoke('plugins:searchWeb', request),
      // 社区插件注册表（开发守则 §17）：只读校验过的注册表，不含安装动作
      registry: {
        load: () => ipcRenderer.invoke('plugins:loadRegistry'),
      },
      // 插件市场（自助插件源）：源管理 + 目录遍历 + 从源安装/更新
      marketplace: {
        getState: () => ipcRenderer.invoke('plugins:marketplace:getState'),
        addSource: (input) => ipcRenderer.invoke('plugins:marketplace:addSource', input),
        updateSource: (input) => ipcRenderer.invoke('plugins:marketplace:updateSource', input),
        removeSource: (input) => ipcRenderer.invoke('plugins:marketplace:removeSource', input),
        refresh: (options) => ipcRenderer.invoke('plugins:marketplace:refresh', options),
        install: (request) => ipcRenderer.invoke('plugins:marketplace:install', request),
      },
    },
    vectorStore: {
      upsert: (payload) => ipcRenderer.invoke('vectorStore:upsert', payload),
      query: (payload) => ipcRenderer.invoke('vectorStore:query', payload),
      delete: (payload) => ipcRenderer.invoke('vectorStore:delete', payload),
      cleanup: (payload) => ipcRenderer.invoke('vectorStore:cleanup', payload),
      getStatus: (payload) => ipcRenderer.invoke('vectorStore:getStatus', payload),
      clear: (payload) => ipcRenderer.invoke('vectorStore:clear', payload),
      dropProfile: (payload) => ipcRenderer.invoke('vectorStore:dropProfile', payload),
    },
    onnxModels: {
      list: () => ipcRenderer.invoke('onnxModels:list'),
      download: (payload) => ipcRenderer.invoke('onnxModels:download', payload),
      cancelDownload: (payload) => ipcRenderer.invoke('onnxModels:cancelDownload', payload),
      delete: (payload) => ipcRenderer.invoke('onnxModels:delete', payload),
      embed: (payload) => ipcRenderer.invoke('onnxModels:embed', payload),
      rerank: (payload) => ipcRenderer.invoke('onnxModels:rerank', payload),
      cancelInference: (payload) => ipcRenderer.invoke('onnxModels:cancelInference', payload),
      onDownloadProgress: (listener) => {
        if (typeof listener !== 'function') return () => {};
        const handler = (_event, payload) => listener(payload);
        ipcRenderer.on('onnxModels:downloadProgress', handler);
        return () => ipcRenderer.removeListener('onnxModels:downloadProgress', handler);
      },
    },
  });
