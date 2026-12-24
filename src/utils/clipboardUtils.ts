import { makeT } from '../i18n/useT';
import { getCurrentAppLanguage } from '../i18n';
import type { AppLanguage } from '../i18n/languages';

/**
 * 剪贴板工具函数
 * 提供兼容性检查和降级方案
 */

export interface ClipboardSupport {
  writeText: boolean;
  readText: boolean;
  isSecureContext: boolean;
}

/**
 * 检查剪贴板 API 支持情况
 */
export const checkClipboardSupport = (): ClipboardSupport => {
  const isSecureContext = typeof window !== 'undefined' && window.isSecureContext;
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;

  return {
    writeText: isSecureContext && !!clipboard && typeof clipboard.writeText === 'function',
    readText: isSecureContext && !!clipboard && typeof clipboard.readText === 'function',
    isSecureContext,
  };
};

/**
 * 获取剪贴板不支持时的错误信息
 */
export const getClipboardErrorMessage = (
  operation: 'read' | 'write',
  language: AppLanguage = getCurrentAppLanguage(),
): string => {
  const t = makeT(language, 'app');
  const support = checkClipboardSupport();

  if (!support.isSecureContext) {
    return t('clipboardUtils.clipboard-requires-https-protocol');
  }

  if (operation === 'write' && !support.writeText) {
    return t('clipboardUtils.your-browser-does-not-support-clipboard-write-pl');
  }

  if (operation === 'read' && !support.readText) {
    return t('clipboardUtils.your-browser-does-not-support-clipboard-read-ple');
  }

  return t('clipboardUtils.clipboard-operation-failed-please-check-browser');
};

/**
 * 安全的剪贴板写入函数
 * 带有兼容性检查和降级方案
 */
export const safeWriteText = async (
  text: string,
): Promise<{ success: boolean; error?: string }> => {
  const support = checkClipboardSupport();

  if (!support.writeText) {
    // 尝试使用降级方案（execCommand）
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.left = '-999999px';
      textarea.style.top = '-999999px';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();

      const success = document.execCommand('copy');
      document.body.removeChild(textarea);

      if (success) {
        return { success: true };
      }
    } catch {
      // 降级方案失败，返回错误
    }

    return {
      success: false,
      error: getClipboardErrorMessage('write'),
    };
  }

  try {
    await navigator.clipboard.writeText(text);
    return { success: true };
  } catch {
    return {
      success: false,
      error: getClipboardErrorMessage('write'),
    };
  }
};
