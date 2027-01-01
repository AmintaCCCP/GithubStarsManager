import { useEffect, useMemo, useReducer } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../store/useAppStore';
import {
  ensureLanguageTierLoaded,
  hasLanguageTierLoaded,
  i18n,
  isDeferredNamespace,
} from './index';
import type { I18nNamespace } from './index';
import { FALLBACK_LANGUAGE } from './languages';

export type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

/**
 * 组件级翻译函数：跟随 zustand 的 `language`（唯一事实源）。
 * 替代各组件内自定义的 `t(zh, en)` 局部函数；key 语义见 src/locales。
 */
export function useT(namespace?: I18nNamespace): TranslateFn {
  const language = useAppStore(useShallow((state) => state.language));
  const targetNamespace: I18nNamespace = namespace ?? 'common';
  // 语言包懒加载是异步的：store 切换语言时组件会立即重渲染，此时目标语言包
  // 可能尚未装载（临时回退英文）。按当前语言/回退语言过滤并递增
  // resourceVersion，纳入 useMemo 依赖以刷新 t 引用，避免下游 useMemo 缓存过期文案。
  const [resourceVersion, bumpResourceVersion] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const handleLanguageChanged = (lng?: string) => {
      if (!lng || lng === language || lng === FALLBACK_LANGUAGE) {
        bumpResourceVersion();
      }
    };
    // 不能按命名空间过滤：大量组件通过 `t('other:key')` 跨命名空间取词，而
    // deferred 档位（search/plugins/chat/…）与 core 分开异步装载（main.tsx 空闲预取、
    // App 视图副作用）。任何当前语言/回退语言的命名空间就绪都可能改变本组件的
    // 文案，否则会停留在原始 key 直到下一次无关重渲染。
    const handleResourceChange = (lng?: string) => {
      if (lng === language || lng === FALLBACK_LANGUAGE) {
        bumpResourceVersion();
      }
    };
    i18n.on('languageChanged', handleLanguageChanged);
    i18n.store.on('added', handleResourceChange);
    i18n.store.on('removed', handleResourceChange);
    return () => {
      i18n.off('languageChanged', handleLanguageChanged);
      i18n.store.off('added', handleResourceChange);
      i18n.store.off('removed', handleResourceChange);
    };
  }, [language, targetNamespace]);
  useEffect(() => {
    if (!isDeferredNamespace(namespace)) return;
    if (hasLanguageTierLoaded(language, 'deferred')) return;
    void ensureLanguageTierLoaded(language, 'deferred').catch(() => {
      // Retain fallback language if deferred locale fetch fails.
    });
  }, [language, namespace]);
  return useMemo(() => {
    void resourceVersion;
    const fixedT = i18n.getFixedT(language, targetNamespace);
    return (key: string, params?: Record<string, unknown>) => fixedT(key, params ?? {}) as string;
  }, [language, targetNamespace, resourceVersion]);
}

/**
 * 非组件环境（services、hooks 之外）按指定语言构造翻译函数。
 * 语言来源由调用方决定（通常是 store.getState().language 或局部语言变量）。
 */
export function makeT(language: string, namespace?: I18nNamespace): TranslateFn {
  return (key: string, params?: Record<string, unknown>) =>
    i18n.getFixedT(language, namespace ?? 'common')(key, params ?? {}) as string;
}

export type PairTranslateFn = (zh: string, en: string) => string;

/**
 * 过渡期兼容通道：数据驱动的双语标签对（如 labelZh/labelEn 字段、运行时拼装的
 * 消息）暂时无法 key 化，tPair 保持 zh/en 行为不变，非 zh 语言回退英文。
 * 后续把这些标签常量迁入字典后移除。
 */
export function useTPair(): PairTranslateFn {
  const language = useAppStore(useShallow((state) => state.language));
  return useMemo(() => (zh: string, en: string) => (language === 'zh' ? zh : en), [language]);
}

export function makeTPair(language: string): PairTranslateFn {
  return (zh: string, en: string) => (language === 'zh' ? zh : en);
}
