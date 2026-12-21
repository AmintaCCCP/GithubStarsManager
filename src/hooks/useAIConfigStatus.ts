import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../store/useAppStore';
import { getAIConfigStatus, type AIConfigStatus } from '../utils/configGuards';

/**
 * Shared reactive status for whether an active, usable AI provider is
 * configured. Components and AI action hooks use this to render proactive
 * setup indicators and inline setup prompts instead of letting clicks fall
 * through to error toasts.
 */
export function useAIConfigStatus(): AIConfigStatus {
  const { aiConfigs, activeAIConfig } = useAppStore(
    useShallow((state) => ({
      aiConfigs: state?.aiConfigs,
      activeAIConfig: state?.activeAIConfig,
    })),
  );

  return useMemo(
    () => getAIConfigStatus(aiConfigs, activeAIConfig),
    [aiConfigs, activeAIConfig],
  );
}
