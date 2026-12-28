'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DARK_WINDOW_BG,
  LIGHT_WINDOW_BG,
  resolveWindowBackgroundColor,
  createCrashRecoveryCoordinator,
  createUnresponsiveController,
  createChildProcessTracker,
  getRecoveryLabels,
} = require('./crashRecovery');

test('resolveWindowBackgroundColor adapts to dark and light OS themes', () => {
  assert.equal(resolveWindowBackgroundColor(true), DARK_WINDOW_BG);
  assert.equal(resolveWindowBackgroundColor(false), LIGHT_WINDOW_BG);
  assert.notEqual(DARK_WINDOW_BG.toLowerCase(), '#ffffff');
});

test('createCrashRecoveryCoordinator auto-reloads once in window then switches to recovery page', () => {
  let currentMs = 1_000_000;
  const coordinator = createCrashRecoveryCoordinator({
    windowMs: 60_000,
    maxAutoReloads: 1,
    now: () => currentMs,
  });

  const clean = coordinator.recordRenderProcessGone({ reason: 'clean-exit', exitCode: 0 });
  assert.equal(clean.action, 'ignore');

  const first = coordinator.recordRenderProcessGone({ reason: 'crashed', exitCode: 139 });
  assert.equal(first.action, 'auto-reload');
  assert.equal(first.reason, 'crashed');
  assert.equal(first.exitCode, 139);

  currentMs += 10_000;
  const second = coordinator.recordRenderProcessGone({ reason: 'oom', exitCode: -1 });
  assert.equal(second.action, 'show-recovery-page');
  assert.equal(second.reason, 'oom');

  // After rolling window expires, auto-reload is allowed again
  currentMs += 65_000;
  const third = coordinator.recordRenderProcessGone({ reason: 'crashed', exitCode: 11 });
  assert.equal(third.action, 'auto-reload');
});

test('createUnresponsiveController debounces and cancels when responsive fires early', async () => {
  let triggered = 0;
  const controller = createUnresponsiveController({
    debounceMs: 30,
    onTrigger: () => {
      triggered += 1;
    },
  });

  controller.markUnresponsive();
  assert.equal(controller.isUnresponsive(), true);
  controller.markResponsive();
  assert.equal(controller.isUnresponsive(), false);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(triggered, 0);

  controller.markUnresponsive();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(triggered, 1);
  controller.dispose();
});

test('createChildProcessTracker prompts restart only on repeated critical child exits', () => {
  let currentMs = 10_000;
  const tracker = createChildProcessTracker({
    windowMs: 120_000,
    threshold: 2,
    now: () => currentMs,
  });

  const nonCritical = tracker.recordChildProcessGone({ type: 'Pepper Plugin', reason: 'crashed' });
  assert.equal(nonCritical.shouldPromptRestart, false);

  const firstGpu = tracker.recordChildProcessGone({ type: 'GPU', reason: 'crashed', exitCode: 1 });
  assert.equal(firstGpu.shouldPromptRestart, false);
  assert.equal(firstGpu.count, 1);

  currentMs += 5_000;
  const secondGpu = tracker.recordChildProcessGone({ type: 'GPU', reason: 'crashed', exitCode: 1 });
  assert.equal(secondGpu.shouldPromptRestart, true);
  assert.equal(secondGpu.count, 2);
});

test('getRecoveryLabels defaults to zh and falls back to en for unsupported locales', () => {
  const zh = getRecoveryLabels('zh');
  assert.ok(zh.pageTitle.includes('页面'));
  const zhTw = getRecoveryLabels('zh-TW');
  assert.ok(zhTw.pageTitle.includes('頁面'));
  const en = getRecoveryLabels('en');
  assert.ok(en.pageTitle.includes('stopped'));
  const fallback = getRecoveryLabels('fr-FR');
  assert.equal(fallback.pageTitle, en.pageTitle);
});
