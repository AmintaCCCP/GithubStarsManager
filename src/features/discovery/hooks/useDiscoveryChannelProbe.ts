import { useCallback, useRef, useState } from 'react';

export interface DiscoveryChannelProbeOutcome {
  ok: boolean;
  itemCount?: number;
  repoCount?: number;
  error?: string;
}

type DiscoveryProbeState =
  { ok: true; itemCount: number; repoCount: number } | { ok: false; error: string };

export interface UseDiscoveryChannelProbeOptions {
  runProbe: (target: string) => Promise<DiscoveryChannelProbeOutcome>;
  formatSuccess: (itemCount: number, repoCount: number) => string;
  formatFailure: (error: string) => string;
}

export interface UseDiscoveryChannelProbeReturn {
  probe: (target: string) => Promise<void>;
  isProbing: boolean;
  message: string | null;
  probeOk: boolean | null;
}

/**
 * 发现页社交频道"测试连接"的共享状态机 hook：
 * 统一管理 isProbing、结构化探测结果与本地化文案映射，避免各频道重复实现。
 */
export const useDiscoveryChannelProbe = ({
  runProbe,
  formatSuccess,
  formatFailure,
}: UseDiscoveryChannelProbeOptions): UseDiscoveryChannelProbeReturn => {
  const [isProbing, setIsProbing] = useState(false);
  const [probeState, setProbeState] = useState<DiscoveryProbeState | null>(null);
  const runProbeRef = useRef(runProbe);
  runProbeRef.current = runProbe;

  const probe = useCallback(async (target: string) => {
    setIsProbing(true);
    setProbeState(null);
    try {
      const result = await runProbeRef.current(target);
      setProbeState(
        result.ok
          ? {
              ok: true,
              itemCount: result.itemCount ?? 0,
              repoCount: result.repoCount ?? 0,
            }
          : {
              ok: false,
              error: result.error ?? '未知错误',
            },
      );
    } catch (error) {
      setProbeState({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsProbing(false);
    }
  }, []);

  const message =
    probeState === null
      ? null
      : probeState.ok
        ? formatSuccess(probeState.itemCount, probeState.repoCount)
        : formatFailure(probeState.error);
  const probeOk = probeState?.ok ?? null;

  return { probe, isProbing, message, probeOk };
};
