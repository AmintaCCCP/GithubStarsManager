import { useCallback, useMemo } from 'react';
import { useAppStore } from '../store/useAppStore';
import type { Repository } from '../types';
import {
  getCachedReleasePlatformIndex,
  resolveRepositoryPlatformsFromIndex,
} from '../utils/repoPlatformDetection';

const EMPTY_RELEASES: never[] = [];
const EMPTY_PLATFORMS: string[] = [];
const PLATFORM_KEY_SEPARATOR = '\u0000';

/**
 * 仓库展示用平台列表：优先采用 release 资产 + 仓库元数据的确定性识别，
 * 无确定性信号时回退 ai_platforms。详见 utils/repoPlatformDetection.ts。
 * 通过模块级 WeakMap 索引与稳定字符串签名订阅 Store，避免其它仓库的
 * release 变更或已读状态更新触发当前卡片重渲染。
 */
export function useRepositoryPlatforms(repository: Repository): string[] {
  const { id, topics, description, language, ai_platforms } = repository;
  // 返回稳定字符串签名，避免 releases 数组引用变化但本仓库平台未变时触发卡片重渲染
  const platformsKey = useAppStore(
    useCallback(
      (state) => {
        const index = getCachedReleasePlatformIndex(state.releases ?? EMPTY_RELEASES);
        return resolveRepositoryPlatformsFromIndex(
          { id, topics, description, language, ai_platforms },
          index,
        ).join(PLATFORM_KEY_SEPARATOR);
      },
      [id, topics, description, language, ai_platforms],
    ),
  );
  return useMemo(
    () => (platformsKey ? platformsKey.split(PLATFORM_KEY_SEPARATOR) : EMPTY_PLATFORMS),
    [platformsKey],
  );
}
