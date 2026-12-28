'use strict';

/**
 * Electron crash & unresponsive recovery coordinator, theme-aware window
 * background resolver, and localized recovery copy.
 *
 * Pure module with zero Electron runtime dependencies so every branch can be
 * verified directly with `node --test`.
 */

const { normalizeLanguage } = require('./trayMenuI18n');

const DARK_WINDOW_BG = '#10141a';
const LIGHT_WINDOW_BG = '#f8fafc';

const DEFAULT_CRASH_WINDOW_MS = 60_000;
const DEFAULT_MAX_AUTO_RELOADS = 1;
const DEFAULT_UNRESPONSIVE_DEBOUNCE_MS = 5_000;
const DEFAULT_CHILD_CRASH_WINDOW_MS = 120_000;
const DEFAULT_CHILD_CRASH_PROMPT_THRESHOLD = 2;

const CRITICAL_CHILD_TYPES = new Set(['GPU', 'Network Service', 'Utility']);

/**
 * Resolve initial / updated BrowserWindow background color from OS dark theme
 * state so cold start, reload, and recovery views never flash pure white.
 * @param {boolean} shouldUseDarkColors
 * @returns {string}
 */
function resolveWindowBackgroundColor(shouldUseDarkColors) {
  return shouldUseDarkColors ? DARK_WINDOW_BG : LIGHT_WINDOW_BG;
}

/**
 * Crash-loop guard: allows up to `maxAutoReloads` automatic reloads within
 * `windowMs` before switching to the built-in static recovery page.
 */
function createCrashRecoveryCoordinator(options = {}) {
  const windowMs =
    typeof options.windowMs === 'number' && options.windowMs > 0
      ? options.windowMs
      : DEFAULT_CRASH_WINDOW_MS;
  const maxAutoReloads =
    typeof options.maxAutoReloads === 'number' && options.maxAutoReloads >= 0
      ? options.maxAutoReloads
      : DEFAULT_MAX_AUTO_RELOADS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  /** @type {number[]} */
  let recentAutoReloads = [];

  function prune(currentMs) {
    recentAutoReloads = recentAutoReloads.filter((ts) => currentMs - ts < windowMs);
  }

  /**
   * Record a renderer crash and decide the recovery action.
   * @param {{ reason?: string, exitCode?: number }} details
   * @returns {{ action: 'ignore' | 'auto-reload' | 'show-recovery-page', reason: string, exitCode: number | null, recentCount: number }}
   */
  function recordRenderProcessGone(details = {}) {
    const reason =
      typeof details?.reason === 'string' && details.reason.trim()
        ? details.reason.trim()
        : 'unknown';
    const exitCode =
      typeof details?.exitCode === 'number' && Number.isFinite(details.exitCode)
        ? details.exitCode
        : null;

    if (reason === 'clean-exit') {
      return { action: 'ignore', reason, exitCode, recentCount: recentAutoReloads.length };
    }

    const currentMs = now();
    prune(currentMs);

    if (recentAutoReloads.length < maxAutoReloads) {
      recentAutoReloads.push(currentMs);
      return {
        action: 'auto-reload',
        reason,
        exitCode,
        recentCount: recentAutoReloads.length,
      };
    }

    return {
      action: 'show-recovery-page',
      reason,
      exitCode,
      recentCount: recentAutoReloads.length + 1,
    };
  }

  function reset() {
    recentAutoReloads = [];
  }

  return {
    recordRenderProcessGone,
    reset,
  };
}

/**
 * Debounced unresponsive-window controller. Avoids false positives on brief
 * synchronous stalls and cancels pending prompts as soon as `responsive` fires.
 */
function createUnresponsiveController(options = {}) {
  const debounceMs =
    typeof options.debounceMs === 'number' && options.debounceMs >= 0
      ? options.debounceMs
      : DEFAULT_UNRESPONSIVE_DEBOUNCE_MS;
  const scheduleTimer =
    typeof options.setTimeoutImpl === 'function' ? options.setTimeoutImpl : setTimeout;
  const clearTimer =
    typeof options.clearTimeoutImpl === 'function' ? options.clearTimeoutImpl : clearTimeout;
  const onTrigger = typeof options.onTrigger === 'function' ? options.onTrigger : () => {};

  let timer = null;
  let unresponsive = false;
  let promptActive = false;

  function markUnresponsive() {
    unresponsive = true;
    if (timer || promptActive) return;
    timer = scheduleTimer(() => {
      timer = null;
      if (!unresponsive || promptActive) return;
      promptActive = true;
      Promise.resolve()
        .then(() => onTrigger())
        .catch(() => {})
        .finally(() => {
          promptActive = false;
        });
    }, debounceMs);
  }

  function markResponsive() {
    unresponsive = false;
    if (timer) {
      clearTimer(timer);
      timer = null;
    }
  }

  function dispose() {
    markResponsive();
    promptActive = false;
  }

  function isUnresponsive() {
    return unresponsive;
  }

  return {
    markUnresponsive,
    markResponsive,
    dispose,
    isUnresponsive,
  };
}

/**
 * Tracks critical child-process exits (GPU / Network Service / Utility) to
 * decide when to surface a restart recommendation dialog.
 */
function createChildProcessTracker(options = {}) {
  const windowMs =
    typeof options.windowMs === 'number' && options.windowMs > 0
      ? options.windowMs
      : DEFAULT_CHILD_CRASH_WINDOW_MS;
  const threshold =
    typeof options.threshold === 'number' && options.threshold > 0
      ? options.threshold
      : DEFAULT_CHILD_CRASH_PROMPT_THRESHOLD;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();

  /** @type {Map<string, number[]>} */
  const historyByType = new Map();

  function recordChildProcessGone(details = {}) {
    const type = typeof details?.type === 'string' && details.type ? details.type : 'unknown';
    const reason =
      typeof details?.reason === 'string' && details.reason ? details.reason : 'unknown';
    const exitCode =
      typeof details?.exitCode === 'number' && Number.isFinite(details.exitCode)
        ? details.exitCode
        : null;

    if (reason === 'clean-exit' || !CRITICAL_CHILD_TYPES.has(type)) {
      return { shouldPromptRestart: false, count: 0, type, reason, exitCode };
    }

    const currentMs = now();
    const list = (historyByType.get(type) || []).filter((ts) => currentMs - ts < windowMs);
    list.push(currentMs);
    historyByType.set(type, list);

    return {
      shouldPromptRestart: list.length >= threshold,
      count: list.length,
      type,
      reason,
      exitCode,
    };
  }

  function reset() {
    historyByType.clear();
  }

  return {
    recordChildProcessGone,
    reset,
  };
}

const RECOVERY_TRANSLATIONS = Object.freeze({
  zh: Object.freeze({
    pageTitle: '页面意外中止，未能正常加载',
    pageDescription:
      '渲染进程异常退出或本地资源加载失败。您的本地星标仓库与设置数据未受影响，请尝试重新加载或导出日志排查。',
    reloadApp: '重新加载应用',
    reloadingApp: '正在重新加载…',
    restartApp: '重启应用',
    exportLogs: '导出诊断日志',
    exportingLogs: '正在导出…',
    exportSuccess: '诊断日志已导出',
    exportCanceled: '已取消导出',
    exportFailed: '导出诊断日志失败',
    labelType: '异常类型：',
    labelReason: '退出原因：',
    labelExitCode: '退出代码：',
    labelTimestamp: '发生时间：',
    privacyNote: '已自动记录脱敏诊断日志，导出时仅保存至您选择的本地目录。',
    typeRenderGone: '渲染进程异常退出',
    typeLoadFailed: '应用页面加载失败',
    typeEntryMissing: '应用入口文件缺失',
    unresponsiveTitle: '窗口暂时无响应',
    unresponsiveMessage: '应用界面持续未响应操作，您可以继续等待、重新加载页面或重启应用。',
    unresponsiveWait: '继续等待',
    unresponsiveReload: '重新加载',
    unresponsiveRestart: '重启应用',
    childCrashTitle: '桌面子进程异常退出',
    childCrashMessage: '系统组件（{type}）多次异常退出，可能影响页面渲染或网络连接，建议重启应用。',
    childCrashIgnore: '稍后再说',
    childCrashRestart: '重启应用',
    activeDownloadsQuitTitle: '仍有正在进行的下载任务',
    activeDownloadsQuitMessage:
      '当前有 {count} 个 Release 资产正在下载中。现在退出将中止下载并清理临时文件。',
    activeDownloadsKeepRunning: '保持后台下载',
    activeDownloadsAbortAndQuit: '中止下载并退出',
  }),
  'zh-TW': Object.freeze({
    pageTitle: '頁面意外中止，未能正常載入',
    pageDescription:
      '算繪程序異常結束或本機資源載入失敗。您的本機星標儲存庫與設定資料未受影響，請嘗試重新載入或匯出診斷記錄排查。',
    reloadApp: '重新載入應用',
    reloadingApp: '正在重新載入…',
    restartApp: '重新啟動應用',
    exportLogs: '匯出診斷記錄',
    exportingLogs: '正在匯出…',
    exportSuccess: '診斷記錄已匯出',
    exportCanceled: '已取消匯出',
    exportFailed: '匯出診斷記錄失敗',
    labelType: '異常類型：',
    labelReason: '結束原因：',
    labelExitCode: '結束代碼：',
    labelTimestamp: '發生時間：',
    privacyNote: '已自動記錄去識別化診斷記錄，匯出時僅儲存至您選擇的本機目錄。',
    typeRenderGone: '算繪程序異常結束',
    typeLoadFailed: '應用頁面載入失敗',
    typeEntryMissing: '應用入口檔案遺失',
    unresponsiveTitle: '視窗暫時沒有回應',
    unresponsiveMessage: '應用介面持續沒有回應，您可以繼續等待、重新載入頁面或重新啟動應用。',
    unresponsiveWait: '繼續等待',
    unresponsiveReload: '重新載入',
    unresponsiveRestart: '重新啟動應用',
    childCrashTitle: '桌面子程序異常結束',
    childCrashMessage: '系統元件（{type}）多次異常結束，可能影響畫面或連線，建議重新啟動應用。',
    childCrashIgnore: '稍後再說',
    childCrashRestart: '重新啟動應用',
    activeDownloadsQuitTitle: '仍有進行中的下載任務',
    activeDownloadsQuitMessage:
      '目前有 {count} 個 Release 資產正在下載中。現在退出將中止下載並清理暫存檔案。',
    activeDownloadsKeepRunning: '保持背景下載',
    activeDownloadsAbortAndQuit: '中止下載並退出',
  }),
  en: Object.freeze({
    pageTitle: 'The page stopped unexpectedly',
    pageDescription:
      'The renderer process exited unexpectedly or local assets failed to load. Your local starred repositories and settings are safe. Try reloading or exporting diagnostic logs.',
    reloadApp: 'Reload App',
    reloadingApp: 'Reloading…',
    restartApp: 'Restart App',
    exportLogs: 'Export Diagnostic Logs',
    exportingLogs: 'Exporting…',
    exportSuccess: 'Diagnostic logs exported',
    exportCanceled: 'Export canceled',
    exportFailed: 'Failed to export diagnostic logs',
    labelType: 'Incident Type:',
    labelReason: 'Exit Reason:',
    labelExitCode: 'Exit Code:',
    labelTimestamp: 'Timestamp:',
    privacyNote:
      'Sanitized diagnostic logs are recorded locally and only exported to the folder you choose.',
    typeRenderGone: 'Renderer process exited unexpectedly',
    typeLoadFailed: 'Application page failed to load',
    typeEntryMissing: 'Application entry file not found',
    unresponsiveTitle: 'Window is not responding',
    unresponsiveMessage:
      'The application interface has stopped responding. You can keep waiting, reload the page, or restart the app.',
    unresponsiveWait: 'Keep Waiting',
    unresponsiveReload: 'Reload',
    unresponsiveRestart: 'Restart App',
    childCrashTitle: 'Desktop helper process exited',
    childCrashMessage:
      'A desktop helper process ({type}) exited repeatedly, which may affect rendering or networking. Restarting the app is recommended.',
    childCrashIgnore: 'Later',
    childCrashRestart: 'Restart App',
    activeDownloadsQuitTitle: 'Downloads still in progress',
    activeDownloadsQuitMessage:
      '{count} Release asset download(s) are currently in progress. Quitting now will abort them and remove temporary files.',
    activeDownloadsKeepRunning: 'Keep Downloading in Background',
    activeDownloadsAbortAndQuit: 'Abort Downloads & Quit',
  }),
});

/**
 * Retrieve localized copy for crash recovery dialogs, recovery.html, and
 * active-download quit protection. Defaults to 'zh' and falls back to 'en'.
 * @param {unknown} language
 */
function getRecoveryLabels(language) {
  const normalized = normalizeLanguage(language);
  return RECOVERY_TRANSLATIONS[normalized] || RECOVERY_TRANSLATIONS.en;
}

module.exports = {
  DARK_WINDOW_BG,
  LIGHT_WINDOW_BG,
  DEFAULT_CRASH_WINDOW_MS,
  DEFAULT_MAX_AUTO_RELOADS,
  DEFAULT_UNRESPONSIVE_DEBOUNCE_MS,
  DEFAULT_CHILD_CRASH_WINDOW_MS,
  DEFAULT_CHILD_CRASH_PROMPT_THRESHOLD,
  resolveWindowBackgroundColor,
  createCrashRecoveryCoordinator,
  createUnresponsiveController,
  createChildProcessTracker,
  getRecoveryLabels,
};
