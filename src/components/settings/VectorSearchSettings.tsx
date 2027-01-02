import { TranslateFn } from '../../i18n/useT';
import { formatDate, formatNumber, parseValidDate } from '../../i18n/format';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { FormField } from '../ui/form-field';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Alert, AlertDescription } from '../ui/alert';
import { Switch } from '../ui/switch';
import { NumberInput } from '../ui/NumberInput';
import { LiveStatusRegion, useProgressMilestoneAnnouncement } from '../ui/live-status-region';
import { ProgressBar } from '../ui/progress-bar';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/tabs';
import React, { useState } from 'react';
import {
  Search,
  LoaderCircle,
  CircleCheckBig,
  CircleX,
  RefreshCw,
  Square,
  Zap,
  Database,
  Clock,
  SlidersHorizontal,
  ShieldCheck,
  HardDrive,
  Cloud,
  Cpu,
  Globe,
  Trash2,
  PauseCircle,
  AlertTriangle,
  Sparkles,
} from 'lucide-react';
import { OnnxModelRadioGroup } from './OnnxModelRadioGroup';
import {
  SettingsCard,
  SettingsDisclosure,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
  SettingsSubheading,
} from './SettingsPrimitives';
import { useSettingsDirtyGuard } from './SettingsDirtyContext';
import type { EmbeddingApiType, EmbeddingProviderType, VectorStorageBackend } from '../../types';
import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  EMBEDDING_API_TYPES,
  embeddingApiTypeLabelKey,
} from '../../constants/embeddingApiTypes';
import {
  BUILTIN_EMBEDDING_PRESETS,
  BUILTIN_RERANK_PRESETS,
  DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
  DEFAULT_BUILTIN_RERANK_MODEL_ID,
  MODEL_DOWNLOAD_MIRROR_PRESETS,
  getBuiltinEmbeddingPreset,
  resolveEmbeddingModelId,
  resolveEmbeddingProvider,
  resolveVectorIndexIdentity,
  resolveVectorStorageBackend,
} from '../../constants/builtinOnnxModels';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { SliderInput } from '../ui/SliderInput';
import { useDialog } from '../../hooks/useDialog';
import { useFormValidation } from '../../hooks/useFormValidation';
import { useVectorSearchActions } from '../../features/settings/hooks/useVectorSearchActions';
import { findConflictingVectorProfile } from '../../services/profileStorage';
import {
  getExcludePersonalNotesFromRemoteAI,
  setExcludePersonalNotesFromRemoteAI,
  subscribeAIPrivacySettings,
} from '../../services/aiPrivacySettings';
import { logger } from '../../services/logger';

const DEFAULT_EMBED_CONCURRENCY = 3;

function formatDiskBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface VectorSearchSettingsProps {
  t: TranslateFn;
}

export const VectorSearchSettings: React.FC<VectorSearchSettingsProps> = ({ t }) => {
  const {
    language,
    embeddingConfigs,
    activeEmbeddingConfig,
    vectorSearchConfig,
    vectorSearchStatus,
    vectorSearchStatusByIdentity,
    vectorIndexingState,
    addEmbeddingConfig,
    updateEmbeddingConfig,
    setActiveEmbeddingConfig,
    setVectorSearchConfig,
    setVectorSearchStatus,
  } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      embeddingConfigs: state.embeddingConfigs,
      activeEmbeddingConfig: state.activeEmbeddingConfig,
      vectorSearchConfig: state.vectorSearchConfig,
      vectorSearchStatus: state.vectorSearchStatus,
      vectorSearchStatusByIdentity: state.vectorSearchStatusByIdentity,
      vectorIndexingState: state.vectorIndexingState,
      addEmbeddingConfig: state.addEmbeddingConfig,
      updateEmbeddingConfig: state.updateEmbeddingConfig,
      setActiveEmbeddingConfig: state.setActiveEmbeddingConfig,
      setVectorSearchConfig: state.setVectorSearchConfig,
      setVectorSearchStatus: state.setVectorSearchStatus,
    })),
  );
  const { confirm, toast } = useDialog();
  const validation = useFormValidation<'workerUrl'>();
  const actions = useVectorSearchActions();
  const {
    testingEmbedding,
    embeddingTestResult,
    testingWorker,
    workerTestResult,
    syncingRemoteState = false,
    remoteSyncResult = null,
    incrementalTargetCount,
    testEmbedding,
    resetEmbeddingTest,
    testWorker,
    resetWorkerTest,
    syncRemoteIndexState,
    resetRemoteSyncResult,
    rebuildIndex,
    incrementalIndex,
    abortIndexing,
    localVectorStatus = null,
    loadingLocalStatus = false,
    clearingLocalIndex = false,
    onnxAvailable = false,
    onnxModels = [],
    onnxDownloadProgress = {},
    loadingOnnxModels = false,
    refreshLocalVectorStatus,
    clearLocalIndex,
    downloadOnnxModel,
    cancelOnnxDownload,
    deleteOnnxModel,
  } = actions;

  const activeConfig = embeddingConfigs.find((config) => config.id === activeEmbeddingConfig);
  const savedEnabled = Boolean(vectorSearchConfig.enabled);
  const savedStorageBackend: VectorStorageBackend = resolveVectorStorageBackend(vectorSearchConfig);
  const savedEmbeddingProvider: EmbeddingProviderType =
    resolveEmbeddingProvider(vectorSearchConfig);
  const savedBuiltinModelId =
    vectorSearchConfig.builtinModelId?.trim() || DEFAULT_BUILTIN_EMBEDDING_MODEL_ID;
  const savedRerankEnabled = Boolean(vectorSearchConfig.rerankEnabled);
  const savedRerankModelId =
    vectorSearchConfig.rerankModelId?.trim() || DEFAULT_BUILTIN_RERANK_MODEL_ID;
  const savedMirrorUrl = vectorSearchConfig.modelDownloadMirror || '';
  const savedApiType: EmbeddingApiType = activeConfig?.apiType || 'openai';
  const savedBaseUrl = activeConfig?.baseUrl || '';
  const savedApiKey = activeConfig?.apiKey || '';
  const savedModel = activeConfig?.model || '';
  const savedDimensions = activeConfig?.dimensions || DEFAULT_EMBEDDING_DIMENSIONS.openai;
  const savedWorkerUrl = vectorSearchConfig.workerUrl || '';
  const savedAuthToken = vectorSearchConfig.authToken || '';
  const savedIndexMode: 'description' | 'readme' = vectorSearchConfig.indexMode || 'readme';
  const savedReadmeMaxChars = vectorSearchConfig.readmeMaxChars || 6000;
  const savedBatchSize = vectorSearchConfig.batchSize ?? 32;
  const savedEmbedConcurrency = vectorSearchConfig.embedConcurrency ?? DEFAULT_EMBED_CONCURRENCY;
  const savedSearchThreshold = vectorSearchConfig.searchThreshold ?? 0.35;
  const savedSearchTopK = vectorSearchConfig.searchTopK ?? 30;
  const savedEnableHyDE = vectorSearchConfig.enableHyDE ?? true;
  const savedEnableReranking = vectorSearchConfig.enableReranking ?? true;

  const [formEnabled, setFormEnabled] = useState(savedEnabled);
  const [formStorageBackend, setFormStorageBackend] =
    useState<VectorStorageBackend>(savedStorageBackend);
  const [formEmbeddingProvider, setFormEmbeddingProvider] =
    useState<EmbeddingProviderType>(savedEmbeddingProvider);
  const [formBuiltinModelId, setFormBuiltinModelId] = useState(savedBuiltinModelId);
  const [formRerankEnabled, setFormRerankEnabled] = useState(savedRerankEnabled);
  const [formRerankModelId, setFormRerankModelId] = useState(savedRerankModelId);
  const [formMirrorUrl, setFormMirrorUrl] = useState(savedMirrorUrl);
  const [formApiType, setFormApiType] = useState<EmbeddingApiType>(savedApiType);
  const [formBaseUrl, setFormBaseUrl] = useState(savedBaseUrl);
  const [formApiKey, setFormApiKey] = useState(savedApiKey);
  const [formModel, setFormModel] = useState(savedModel);
  const [formDimensions, setFormDimensions] = useState(savedDimensions);
  const [formDimensionsInput, setFormDimensionsInput] = useState(String(savedDimensions));
  const dimensionsInputRef = React.useRef<HTMLInputElement>(null);
  const [formWorkerUrl, setFormWorkerUrl] = useState(savedWorkerUrl);
  const [formAuthToken, setFormAuthToken] = useState(savedAuthToken);
  const [formIndexMode, setFormIndexMode] = useState<'description' | 'readme'>(savedIndexMode);
  const [formReadmeMaxChars, setFormReadmeMaxChars] = useState(savedReadmeMaxChars);
  const [formReadmeMaxCharsInput, setFormReadmeMaxCharsInput] = useState(
    String(savedReadmeMaxChars),
  );
  const [formBatchSize, setFormBatchSize] = useState(savedBatchSize);
  const [formBatchSizeInput, setFormBatchSizeInput] = useState(String(savedBatchSize));
  const [formEmbedConcurrency, setFormEmbedConcurrency] = useState(savedEmbedConcurrency);
  const [formEmbedConcurrencyInput, setFormEmbedConcurrencyInput] = useState(
    String(savedEmbedConcurrency),
  );
  const [formSearchThreshold, setFormSearchThreshold] = useState(savedSearchThreshold);
  const [formSearchTopK, setFormSearchTopK] = useState(savedSearchTopK);
  const [formSearchTopKInput, setFormSearchTopKInput] = useState(String(savedSearchTopK));
  const [formEnableHyDE, setFormEnableHyDE] = useState(savedEnableHyDE);
  const [formEnableReranking, setFormEnableReranking] = useState(savedEnableReranking);
  const [excludePersonalNotes, setExcludePersonalNotes] = useState<boolean>(() =>
    getExcludePersonalNotesFromRemoteAI(),
  );
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [detectingDimensions, setDetectingDimensions] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [detectedInfo, setDetectedInfo] = useState<{ dimensions: number; model: string } | null>(
    null,
  );
  const [lastEmbeddingProbeSource, setLastEmbeddingProbeSource] = useState<
    'test' | 'detect' | null
  >(null);
  const [lastSuccessfulWorkerTest, setLastSuccessfulWorkerTest] = useState<{
    workerUrl: string;
    authToken: string;
    vectorCount: number;
    dimensions: number;
  } | null>(null);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const saveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = React.useRef(true);
  const probeEpochRef = React.useRef(0);
  const workerProbeEpochRef = React.useRef(0);
  const previousActiveEmbeddingConfigRef = React.useRef(activeEmbeddingConfig);
  const previousSavedWorkerRef = React.useRef(
    `${vectorSearchConfig.workerUrl || ''}\u0000${vectorSearchConfig.authToken || ''}`,
  );

  // Invalidate pending probes whenever a value that determines the embedding
  // response changes. Late responses must not apply to a different draft.
  const invalidateEmbeddingProbe = React.useCallback(() => {
    probeEpochRef.current += 1;
    setDetectingDimensions(false);
    setDetectError(null);
    setDetectedInfo(null);
    setLastEmbeddingProbeSource(null);
    resetEmbeddingTest();
  }, [resetEmbeddingTest]);

  const invalidateWorkerProbe = React.useCallback(() => {
    workerProbeEpochRef.current += 1;
    setLastSuccessfulWorkerTest(null);
    resetWorkerTest();
    resetRemoteSyncResult?.();
  }, [resetWorkerTest, resetRemoteSyncResult]);

  const clearSaveTimer = React.useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    setExcludePersonalNotes(getExcludePersonalNotesFromRemoteAI());
    return subscribeAIPrivacySettings((settings) => {
      setExcludePersonalNotes(settings.excludePersonalNotesFromRemoteAI);
    });
  }, []);

  React.useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearSaveTimer();
    };
  }, [clearSaveTimer]);

  React.useEffect(() => {
    if (previousActiveEmbeddingConfigRef.current !== activeEmbeddingConfig) {
      previousActiveEmbeddingConfigRef.current = activeEmbeddingConfig;
      invalidateEmbeddingProbe();
    }
    if (activeConfig) {
      const nextApiType: EmbeddingApiType = activeConfig.apiType || 'openai';
      const nextDimensions = activeConfig.dimensions || DEFAULT_EMBEDDING_DIMENSIONS.openai;
      setFormApiType(nextApiType);
      setFormBaseUrl(activeConfig.baseUrl || '');
      setFormApiKey(activeConfig.apiKey || '');
      setFormModel(activeConfig.model || '');
      setFormDimensions(nextDimensions);
      setFormDimensionsInput(String(nextDimensions));
    }
  }, [activeConfig, activeEmbeddingConfig, invalidateEmbeddingProbe]);

  React.useEffect(() => {
    const nextSavedWorkerKey = `${vectorSearchConfig.workerUrl || ''}\u0000${vectorSearchConfig.authToken || ''}`;
    if (previousSavedWorkerRef.current !== nextSavedWorkerKey) {
      previousSavedWorkerRef.current = nextSavedWorkerKey;
      invalidateWorkerProbe();
    }
    setFormEnabled(Boolean(vectorSearchConfig.enabled));
    setFormStorageBackend(resolveVectorStorageBackend(vectorSearchConfig));
    setFormEmbeddingProvider(resolveEmbeddingProvider(vectorSearchConfig));
    setFormBuiltinModelId(
      vectorSearchConfig.builtinModelId?.trim() || DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
    );
    setFormRerankEnabled(Boolean(vectorSearchConfig.rerankEnabled));
    setFormRerankModelId(
      vectorSearchConfig.rerankModelId?.trim() || DEFAULT_BUILTIN_RERANK_MODEL_ID,
    );
    setFormMirrorUrl(vectorSearchConfig.modelDownloadMirror || '');
    setFormWorkerUrl(vectorSearchConfig.workerUrl || '');
    setFormAuthToken(vectorSearchConfig.authToken || '');
    setFormIndexMode(vectorSearchConfig.indexMode || 'readme');
    const nextReadmeMaxChars = vectorSearchConfig.readmeMaxChars || 6000;
    setFormReadmeMaxChars(nextReadmeMaxChars);
    setFormReadmeMaxCharsInput(String(nextReadmeMaxChars));
    const nextBatchSize = vectorSearchConfig.batchSize ?? 32;
    setFormBatchSize(nextBatchSize);
    setFormBatchSizeInput(String(nextBatchSize));
    const nextEmbedConcurrency = vectorSearchConfig.embedConcurrency ?? DEFAULT_EMBED_CONCURRENCY;
    setFormEmbedConcurrency(nextEmbedConcurrency);
    setFormEmbedConcurrencyInput(String(nextEmbedConcurrency));
    setFormSearchThreshold(vectorSearchConfig.searchThreshold ?? 0.35);
    const nextSearchTopK = vectorSearchConfig.searchTopK ?? 30;
    setFormSearchTopK(nextSearchTopK);
    setFormSearchTopKInput(String(nextSearchTopK));
    setFormEnableHyDE(vectorSearchConfig.enableHyDE ?? true);
    setFormEnableReranking(vectorSearchConfig.enableReranking ?? true);
  }, [vectorSearchConfig, invalidateWorkerProbe]);

  const parseDraftInt = (raw: string, fallback: number, min: number, max?: number): number => {
    const trimmed = raw.trim();
    const numeric = Number(trimmed);
    if (trimmed === '' || !Number.isInteger(numeric)) return fallback;
    let clamped = Math.max(min, numeric);
    if (max !== undefined) clamped = Math.min(max, clamped);
    return clamped;
  };

  const isDirty =
    formEnabled !== savedEnabled ||
    formStorageBackend !== savedStorageBackend ||
    formEmbeddingProvider !== savedEmbeddingProvider ||
    formBuiltinModelId !== savedBuiltinModelId ||
    formRerankEnabled !== savedRerankEnabled ||
    formRerankModelId !== savedRerankModelId ||
    formMirrorUrl !== savedMirrorUrl ||
    formApiType !== savedApiType ||
    formBaseUrl !== savedBaseUrl ||
    formApiKey !== savedApiKey ||
    formModel !== savedModel ||
    formDimensions !== savedDimensions ||
    formDimensionsInput !== String(savedDimensions) ||
    formWorkerUrl !== savedWorkerUrl ||
    formAuthToken !== savedAuthToken ||
    formIndexMode !== savedIndexMode ||
    formReadmeMaxChars !== savedReadmeMaxChars ||
    formReadmeMaxCharsInput !== String(savedReadmeMaxChars) ||
    formBatchSize !== savedBatchSize ||
    formBatchSizeInput !== String(savedBatchSize) ||
    formEmbedConcurrency !== savedEmbedConcurrency ||
    formEmbedConcurrencyInput !== String(savedEmbedConcurrency) ||
    formSearchThreshold !== savedSearchThreshold ||
    formSearchTopK !== savedSearchTopK ||
    formSearchTopKInput !== String(savedSearchTopK) ||
    formEnableHyDE !== savedEnableHyDE ||
    formEnableReranking !== savedEnableReranking;

  const handleSaveAll = (): boolean => {
    if (formStorageBackend === 'cloudflare' && formWorkerUrl.trim()) {
      const conflict = findConflictingVectorProfile(formWorkerUrl);
      if (conflict) {
        validation.setFieldError(
          'workerUrl',
          t('vectorSearchSettings.worker-url-conflict', {
            account: conflict.login || conflict.id,
          }),
        );
        validation.focusField('workerUrl');
        return false;
      }
    }
    validation.clearAllErrors();

    const nextDimensions = parseDraftInt(
      formDimensionsInput,
      DEFAULT_EMBEDDING_DIMENSIONS[formApiType],
      1,
    );
    const nextReadmeMaxChars = parseDraftInt(formReadmeMaxCharsInput, 6000, 500, 20000);
    const nextBatchSize = parseDraftInt(formBatchSizeInput, 32, 1, 128);
    const nextEmbedConcurrency = parseDraftInt(
      formEmbedConcurrencyInput,
      DEFAULT_EMBED_CONCURRENCY,
      1,
      8,
    );
    const nextSearchTopK = parseDraftInt(formSearchTopKInput, 30, 5, 50);

    setFormDimensions(nextDimensions);
    setFormDimensionsInput(String(nextDimensions));
    setFormReadmeMaxChars(nextReadmeMaxChars);
    setFormReadmeMaxCharsInput(String(nextReadmeMaxChars));
    setFormBatchSize(nextBatchSize);
    setFormBatchSizeInput(String(nextBatchSize));
    setFormEmbedConcurrency(nextEmbedConcurrency);
    setFormEmbedConcurrencyInput(String(nextEmbedConcurrency));
    setFormSearchTopK(nextSearchTopK);
    setFormSearchTopKInput(String(nextSearchTopK));

    const configData = {
      name: `${formApiType} Embedding`,
      apiType: formApiType,
      baseUrl: formBaseUrl,
      apiKey: formApiKey,
      model: formModel,
      dimensions: nextDimensions,
    };
    let savedEmbeddingId = activeConfig?.id || activeEmbeddingConfig || '';
    if (activeConfig) {
      updateEmbeddingConfig(activeConfig.id, configData);
    } else if (
      formEmbeddingProvider === 'external-api' ||
      formBaseUrl.trim() ||
      formModel.trim() ||
      formApiKey.trim()
    ) {
      const id = `emb_${Date.now()}`;
      addEmbeddingConfig({ ...configData, id, isActive: true });
      setActiveEmbeddingConfig(id);
      savedEmbeddingId = id;
    }

    const nextVectorConfig = {
      ...vectorSearchConfig,
      enabled: formEnabled,
      storageBackend: formStorageBackend,
      embeddingProvider: formEmbeddingProvider,
      builtinModelId: formBuiltinModelId,
      rerankEnabled: formRerankEnabled,
      rerankModelId: formRerankModelId,
      modelDownloadMirror: formMirrorUrl.trim(),
      workerUrl: formWorkerUrl,
      authToken: formAuthToken,
      embeddingConfigId: savedEmbeddingId,
      indexMode: formIndexMode,
      readmeMaxChars: nextReadmeMaxChars,
      searchThreshold: formSearchThreshold,
      searchTopK: nextSearchTopK,
      enableHyDE: formEnableHyDE,
      enableReranking: formEnableReranking,
      batchSize: nextBatchSize,
      embedConcurrency: nextEmbedConcurrency,
    };
    setVectorSearchConfig(nextVectorConfig);

    const savedIdentity = resolveVectorIndexIdentity(vectorSearchConfig, activeConfig);
    const nextIdentity = resolveVectorIndexIdentity(nextVectorConfig, configData);
    const cachedIdentityStatus = vectorSearchStatusByIdentity?.[nextIdentity];
    const identityChanged = savedIdentity !== nextIdentity;

    if (formStorageBackend === 'local') {
      const previousLocalStatus =
        vectorSearchStatus?.backend === 'local' ? vectorSearchStatus : null;
      const localStatus =
        cachedIdentityStatus?.backend === 'local'
          ? cachedIdentityStatus
          : identityChanged
            ? null
            : (localVectorStatus ?? previousLocalStatus);
      const localLastSyncAt =
        localStatus && 'lastSyncAt' in localStatus ? localStatus.lastSyncAt : undefined;
      setVectorSearchStatus({
        connected: true,
        vectorCount: localStatus?.vectorCount ?? 0,
        dimensions: localStatus?.dimensions ?? 0,
        backend: 'local',
        engine: localStatus?.engine,
        storageBytes: localStatus?.storageBytes,
        dbPath: localStatus?.dbPath,
        modelId: localStatus?.modelId,
        ...(localLastSyncAt ? { lastSyncAt: localLastSyncAt } : {}),
      });
      void refreshLocalVectorStatus?.(resolveEmbeddingModelId(nextVectorConfig, configData));
    } else {
      const trimmedWorkerUrl = formWorkerUrl.trim();
      const trimmedAuthToken = formAuthToken.trim();
      const backendChanged = savedStorageBackend !== formStorageBackend;
      const workerConnectionChanged =
        trimmedWorkerUrl !== savedWorkerUrl.trim() || trimmedAuthToken !== savedAuthToken.trim();
      if (
        lastSuccessfulWorkerTest &&
        lastSuccessfulWorkerTest.workerUrl === trimmedWorkerUrl &&
        lastSuccessfulWorkerTest.authToken === trimmedAuthToken
      ) {
        const preservedLastSyncAt =
          cachedIdentityStatus?.lastSyncAt ??
          (!backendChanged &&
          !workerConnectionChanged &&
          vectorSearchStatus?.backend !== 'local' &&
          vectorSearchStatus?.lastSyncAt
            ? vectorSearchStatus.lastSyncAt
            : undefined);
        setVectorSearchStatus({
          connected: true,
          vectorCount: lastSuccessfulWorkerTest.vectorCount,
          dimensions: lastSuccessfulWorkerTest.dimensions,
          backend: 'cloudflare',
          engine: 'cloudflare',
          ...(preservedLastSyncAt ? { lastSyncAt: preservedLastSyncAt } : {}),
        });
      } else if (cachedIdentityStatus && cachedIdentityStatus.backend === 'cloudflare') {
        setVectorSearchStatus({
          ...cachedIdentityStatus,
          backend: 'cloudflare',
          engine: 'cloudflare',
        });
      } else if (
        backendChanged ||
        workerConnectionChanged ||
        vectorSearchStatus?.backend !== 'cloudflare'
      ) {
        setVectorSearchStatus({
          connected: false,
          vectorCount: 0,
          dimensions: 0,
          backend: 'cloudflare',
          engine: 'cloudflare',
        });
      } else if (vectorSearchStatus?.connected) {
        setVectorSearchStatus({
          ...vectorSearchStatus,
          backend: 'cloudflare',
          engine: 'cloudflare',
        });
      }
    }

    clearSaveTimer();
    setSettingsSaved(true);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (isMountedRef.current) {
        setSettingsSaved(false);
      }
    }, 2000);
    return true;
  };

  const handleDiscardChanges = () => {
    validation.clearAllErrors();
    clearSaveTimer();
    setSettingsSaved(false);
    invalidateEmbeddingProbe();
    invalidateWorkerProbe();
    setFormEnabled(savedEnabled);
    setFormStorageBackend(savedStorageBackend);
    setFormEmbeddingProvider(savedEmbeddingProvider);
    setFormBuiltinModelId(savedBuiltinModelId);
    setFormRerankEnabled(savedRerankEnabled);
    setFormRerankModelId(savedRerankModelId);
    setFormMirrorUrl(savedMirrorUrl);
    setFormApiType(savedApiType);
    setFormBaseUrl(savedBaseUrl);
    setFormApiKey(savedApiKey);
    setFormModel(savedModel);
    setFormDimensions(savedDimensions);
    setFormDimensionsInput(String(savedDimensions));
    setFormWorkerUrl(savedWorkerUrl);
    setFormAuthToken(savedAuthToken);
    setFormIndexMode(savedIndexMode);
    setFormReadmeMaxChars(savedReadmeMaxChars);
    setFormReadmeMaxCharsInput(String(savedReadmeMaxChars));
    setFormBatchSize(savedBatchSize);
    setFormBatchSizeInput(String(savedBatchSize));
    setFormEmbedConcurrency(savedEmbedConcurrency);
    setFormEmbedConcurrencyInput(String(savedEmbedConcurrency));
    setFormSearchThreshold(savedSearchThreshold);
    setFormSearchTopK(savedSearchTopK);
    setFormSearchTopKInput(String(savedSearchTopK));
    setFormEnableHyDE(savedEnableHyDE);
    setFormEnableReranking(savedEnableReranking);
  };

  useSettingsDirtyGuard({
    isDirty,
    onSave: handleSaveAll,
    onDiscard: handleDiscardChanges,
  });

  const activeBuiltinPreset = getBuiltinEmbeddingPreset(formBuiltinModelId);
  const activeModelDimensions =
    formEmbeddingProvider === 'builtin-onnx' ? activeBuiltinPreset.dimensions : formDimensions;
  const activeModelLabel =
    formEmbeddingProvider === 'builtin-onnx'
      ? activeBuiltinPreset.displayName
      : activeConfig?.model || formModel;

  const onnxModelById = new Map(onnxModels.map((item) => [item.id, item]));
  const selectedEmbeddingOnnxStatus = onnxModelById.get(formBuiltinModelId);
  const selectedRerankOnnxStatus = onnxModelById.get(formRerankModelId);

  const draft = () => ({
    storageBackend: formStorageBackend,
    embeddingProvider: formEmbeddingProvider,
    builtinModelId: formBuiltinModelId,
    apiType: formApiType,
    baseUrl: formBaseUrl,
    apiKey: formApiKey,
    model: formEmbeddingProvider === 'builtin-onnx' ? formBuiltinModelId : formModel,
    dimensions: activeModelDimensions,
    workerUrl: formWorkerUrl,
    authToken: formAuthToken,
    indexMode: formIndexMode,
    readmeMaxChars: formReadmeMaxChars,
    batchSize: formBatchSize,
    embedConcurrency: formEmbedConcurrency,
  });

  const {
    isIndexing,
    phase,
    phaseDone,
    phaseTotal,
    pausedForQuery,
    result: indexResult,
  } = vectorIndexingState;

  const draftWorkerConflict =
    formStorageBackend === 'cloudflare' && formWorkerUrl.trim()
      ? findConflictingVectorProfile(formWorkerUrl)
      : null;
  const savedWorkerConflict =
    savedStorageBackend === 'cloudflare' && savedWorkerUrl.trim()
      ? findConflictingVectorProfile(savedWorkerUrl)
      : null;
  const workerConflict = draftWorkerConflict || savedWorkerConflict;

  const canAutoDetect = Boolean(
    !detectingDimensions &&
    !testingEmbedding &&
    formBaseUrl.trim() &&
    formModel.trim() &&
    (formApiType === 'ollama' || formApiKey.trim()),
  );
  const canTestEmbedding = canAutoDetect;
  const canTestWorker = Boolean(
    !testingWorker && formWorkerUrl.trim() && formAuthToken.trim() && !draftWorkerConflict,
  );

  const handleTestEmbedding = () => {
    if (!canTestEmbedding) return;
    probeEpochRef.current += 1;
    setDetectingDimensions(false);
    setDetectedInfo(null);
    setLastEmbeddingProbeSource('test');
    setDetectError(null);
    return testEmbedding({
      apiType: formApiType,
      baseUrl: formBaseUrl,
      apiKey: formApiKey,
      model: formModel,
      dimensions: formDimensions,
    });
  };

  const handleAutoDetect = async () => {
    if (!canAutoDetect) return;
    const epoch = ++probeEpochRef.current;
    setDetectingDimensions(true);
    setDetectError(null);
    setDetectedInfo(null);
    setLastEmbeddingProbeSource('detect');
    try {
      const result = await testEmbedding({
        apiType: formApiType,
        baseUrl: formBaseUrl,
        apiKey: formApiKey,
        model: formModel,
        dimensions: formDimensions,
      });
      if (!isMountedRef.current || epoch !== probeEpochRef.current) return;
      if (result.success && result.dimensions > 0) {
        setFormDimensions(result.dimensions);
        setFormDimensionsInput(String(result.dimensions));
        setDetectedInfo({ dimensions: result.dimensions, model: formModel.trim() });
        dimensionsInputRef.current?.focus();
        dimensionsInputRef.current?.select();
      } else {
        setDetectError(result.error || t('vectorSearchSettings.connection-failed'));
      }
    } finally {
      if (isMountedRef.current && epoch === probeEpochRef.current) {
        setDetectingDimensions(false);
      }
    }
  };

  const handleTestWorker = async () => {
    if (!canTestWorker) return;
    const epoch = ++workerProbeEpochRef.current;
    const targetWorkerUrl = formWorkerUrl.trim();
    const targetAuthToken = formAuthToken.trim();
    const result = await testWorker({ workerUrl: formWorkerUrl, authToken: formAuthToken });
    if (!isMountedRef.current || epoch !== workerProbeEpochRef.current) return;
    if (result.success) {
      setLastSuccessfulWorkerTest({
        workerUrl: targetWorkerUrl,
        authToken: targetAuthToken,
        vectorCount: result.vectorCount,
        dimensions: result.dimensions,
      });
    } else {
      setLastSuccessfulWorkerTest(null);
    }
  };

  const handleClearLocalIndex = async (scope: 'current-model' | 'all-local') => {
    if (!clearLocalIndex) return;
    const isCurrentModel = scope === 'current-model';
    const confirmed = await confirm(
      isCurrentModel
        ? t('vectorSearchSettings.clear-current-model-index')
        : t('vectorSearchSettings.clear-local-index'),
      isCurrentModel
        ? t('vectorSearchSettings.clear-current-model-index-confirm', {
            model: activeModelLabel || draftModelId,
          })
        : t('vectorSearchSettings.clear-local-index-confirm'),
      { type: 'danger' },
    );
    if (!confirmed) return;
    try {
      await clearLocalIndex({
        scope,
        modelId: draftModelId,
        identity: draftIdentity,
      });
      toast(
        isCurrentModel
          ? t('vectorSearchSettings.current-model-index-cleared')
          : t('vectorSearchSettings.local-index-cleared'),
        'info',
      );
    } catch (error) {
      logger.error('VectorSearchSettings', 'Failed to clear local vector index', error);
      toast(t('vectorSearchSettings.clear-local-index-failed'), 'error');
    }
  };

  const handleDownloadOnnxModel = async (modelId: string) => {
    if (!downloadOnnxModel) return;
    setBusyModelId(modelId);
    try {
      const res = await downloadOnnxModel(modelId, formMirrorUrl.trim() || undefined);
      if (!res.ok && !res.cancelled) {
        toast(res.error || t('vectorSearchSettings.model-download-failed'), 'error');
      } else if (res.ok) {
        toast(t('vectorSearchSettings.model-download-complete'), 'info');
      }
    } finally {
      if (isMountedRef.current) {
        setBusyModelId((prev) => (prev === modelId ? null : prev));
      }
    }
  };

  const handleDeleteOnnxModel = async (modelId: string) => {
    if (!deleteOnnxModel) return;
    const confirmed = await confirm(
      t('vectorSearchSettings.delete-model'),
      t('vectorSearchSettings.delete-model-confirm'),
      { type: 'danger' },
    );
    if (!confirmed) return;
    setBusyModelId(modelId);
    try {
      const res = await deleteOnnxModel(modelId);
      if (res.ok) {
        toast(t('vectorSearchSettings.model-deleted'), 'info');
      } else if (res.error) {
        toast(res.error, 'error');
      }
    } finally {
      if (isMountedRef.current) {
        setBusyModelId((prev) => (prev === modelId ? null : prev));
      }
    }
  };

  const handleRebuildIndex = () => rebuildIndex(draft());
  const handleIncrementalIndex = () => incrementalIndex(draft());
  const handleSyncRemoteIndexState = () => syncRemoteIndexState?.(draft());
  const handleAbortIndexing = () => abortIndexing();

  const isSavedEmbeddingComplete =
    savedEmbeddingProvider === 'builtin-onnx'
      ? onnxAvailable && Boolean(selectedEmbeddingOnnxStatus?.downloaded)
      : Boolean(
          activeConfig &&
          savedBaseUrl.trim() &&
          savedModel.trim() &&
          (savedApiType === 'ollama' || savedApiKey.trim()),
        );
  const isSavedStorageComplete =
    savedStorageBackend === 'local'
      ? true
      : Boolean(savedWorkerUrl.trim() && savedAuthToken.trim() && !savedWorkerConflict);

  const isSavedConfigComplete = isSavedEmbeddingComplete && isSavedStorageComplete;
  const canIndex = isSavedConfigComplete && !isDirty && !draftWorkerConflict;

  const indexingPrerequisites: Array<{ key: string; label: string; isConflict?: boolean }> = [];
  if (!canIndex) {
    if (formEmbeddingProvider === 'builtin-onnx') {
      if (!onnxAvailable) {
        indexingPrerequisites.push({
          key: 'onnx-desktop-required',
          label: t('vectorSearchSettings.prereq-onnx-desktop-required'),
        });
      } else if (!selectedEmbeddingOnnxStatus?.downloaded) {
        indexingPrerequisites.push({
          key: 'onnx-model-missing',
          label: t('vectorSearchSettings.prereq-download-builtin-model', {
            model: activeBuiltinPreset.displayName,
          }),
        });
      }
    } else {
      if (!formBaseUrl.trim()) {
        indexingPrerequisites.push({
          key: 'api-url',
          label: t('vectorSearchSettings.prereq-missing-api-url'),
        });
      }
      if (!formModel.trim()) {
        indexingPrerequisites.push({
          key: 'model-name',
          label: t('vectorSearchSettings.prereq-missing-model-name'),
        });
      }
      if (formApiType !== 'ollama' && !formApiKey.trim()) {
        indexingPrerequisites.push({
          key: 'api-key',
          label: t('vectorSearchSettings.prereq-missing-api-key'),
        });
      }
    }

    if (formStorageBackend === 'cloudflare') {
      if (!formWorkerUrl.trim()) {
        indexingPrerequisites.push({
          key: 'worker-url',
          label: t('vectorSearchSettings.prereq-missing-worker-url'),
        });
      }
      if (!formAuthToken.trim()) {
        indexingPrerequisites.push({
          key: 'auth-token',
          label: t('vectorSearchSettings.prereq-missing-auth-token'),
        });
      }
      if (workerConflict) {
        indexingPrerequisites.push({
          key: 'worker-conflict',
          label: t('vectorSearchSettings.prereq-conflicting-worker-url', {
            account: workerConflict.login || workerConflict.id,
          }),
          isConflict: true,
        });
      }
    }

    if (isDirty) {
      indexingPrerequisites.push({
        key: 'unsaved',
        label: t('vectorSearchSettings.prereq-unsaved-changes'),
      });
    }
  }

  const draftConfig = {
    ...vectorSearchConfig,
    enabled: formEnabled,
    storageBackend: formStorageBackend,
    embeddingProvider: formEmbeddingProvider,
    builtinModelId: formBuiltinModelId,
    rerankEnabled: formRerankEnabled,
    rerankModelId: formRerankModelId,
    modelDownloadMirror: formMirrorUrl.trim(),
    workerUrl: formWorkerUrl,
    authToken: formAuthToken,
  };
  const draftEmbeddingConfig = {
    apiType: formApiType,
    baseUrl: formBaseUrl,
    model: formModel,
    dimensions: activeModelDimensions,
  };
  const savedIdentity = resolveVectorIndexIdentity(vectorSearchConfig, activeConfig);
  const draftIdentity = resolveVectorIndexIdentity(draftConfig, draftEmbeddingConfig);
  const draftModelId = resolveEmbeddingModelId(draftConfig, draftEmbeddingConfig);
  const isDraftIdentityChanged = draftIdentity !== savedIdentity;

  React.useEffect(() => {
    if (formStorageBackend === 'local') {
      void refreshLocalVectorStatus?.(draftModelId);
    }
  }, [formStorageBackend, draftModelId, refreshLocalVectorStatus]);

  const cachedDraftStatus = (() => {
    const candidate = vectorSearchStatusByIdentity?.[draftIdentity];
    if (!candidate) return null;
    return candidate.backend === formStorageBackend ? candidate : null;
  })();

  const localStatusMatchesDraft = Boolean(
    localVectorStatus &&
    (localVectorStatus.modelId === draftModelId ||
      (!isDraftIdentityChanged && !localVectorStatus.modelId)),
  );

  const draftDisplayStatus = (() => {
    if (formStorageBackend === 'cloudflare') {
      const trimmedWorkerUrl = formWorkerUrl.trim();
      const trimmedAuthToken = formAuthToken.trim();
      if (
        lastSuccessfulWorkerTest &&
        lastSuccessfulWorkerTest.workerUrl === trimmedWorkerUrl &&
        lastSuccessfulWorkerTest.authToken === trimmedAuthToken
      ) {
        const preservedLastSyncAt =
          cachedDraftStatus?.lastSyncAt ??
          (!isDraftIdentityChanged && vectorSearchStatus?.backend === 'cloudflare'
            ? vectorSearchStatus.lastSyncAt
            : undefined);
        return {
          connected: true,
          vectorCount: lastSuccessfulWorkerTest.vectorCount,
          dimensions: lastSuccessfulWorkerTest.dimensions,
          backend: 'cloudflare' as const,
          engine: 'cloudflare' as const,
          ...(preservedLastSyncAt ? { lastSyncAt: preservedLastSyncAt } : {}),
        };
      }
      if (cachedDraftStatus) {
        return cachedDraftStatus;
      }
      if (!isDraftIdentityChanged && vectorSearchStatus?.backend === 'cloudflare') {
        return vectorSearchStatus;
      }
      return {
        connected: false,
        vectorCount: 0,
        dimensions: 0,
        backend: 'cloudflare' as const,
        engine: 'cloudflare' as const,
      };
    }

    const preservedLocalLastSyncAt =
      cachedDraftStatus?.lastSyncAt ??
      (!isDraftIdentityChanged && vectorSearchStatus?.backend === 'local'
        ? vectorSearchStatus.lastSyncAt
        : undefined);
    if (localStatusMatchesDraft && localVectorStatus) {
      return {
        connected: true,
        vectorCount: localVectorStatus.vectorCount,
        dimensions: localVectorStatus.dimensions,
        backend: 'local' as const,
        engine: localVectorStatus.engine,
        storageBytes: localVectorStatus.storageBytes,
        dbPath: localVectorStatus.dbPath,
        modelId: localVectorStatus.modelId,
        ...(preservedLocalLastSyncAt ? { lastSyncAt: preservedLocalLastSyncAt } : {}),
      };
    }
    if (cachedDraftStatus) {
      return cachedDraftStatus;
    }
    if (!isDraftIdentityChanged && vectorSearchStatus?.backend === 'local') {
      return vectorSearchStatus;
    }
    return {
      connected: true,
      vectorCount: 0,
      dimensions: 0,
      backend: 'local' as const,
      engine: localVectorStatus?.engine,
      storageBytes: localVectorStatus?.storageBytes,
      dbPath: localVectorStatus?.dbPath,
    };
  })();

  const vectorLastSyncDate = parseValidDate(draftDisplayStatus.lastSyncAt);
  const activeIndexedCount = draftDisplayStatus.vectorCount ?? 0;
  const activeIndexedDimensions = draftDisplayStatus.dimensions ?? 0;
  const localTotalVectorCount = localVectorStatus?.totalVectorCount ?? activeIndexedCount;
  const localModelBreakdown = localVectorStatus?.modelBreakdown ?? [];
  const hasDimensionMismatch =
    activeIndexedCount > 0 &&
    activeIndexedDimensions > 0 &&
    activeModelDimensions > 0 &&
    activeIndexedDimensions !== activeModelDimensions;

  const formatBreakdownModelLabel = (modelId: string): string => {
    if (!modelId) return t('vectorSearchSettings.legacy-untagged-model');
    if (modelId.startsWith('builtin:')) {
      const presetId = modelId.slice('builtin:'.length);
      const preset = BUILTIN_EMBEDDING_PRESETS.find((item) => item.id === presetId);
      if (preset) return preset.displayName;
      return presetId;
    }
    return modelId;
  };

  const isPresetMirror = MODEL_DOWNLOAD_MIRROR_PRESETS.some(
    (preset) => preset.url === formMirrorUrl,
  );
  const selectedMirrorMode = isPresetMirror ? formMirrorUrl : '__custom__';

  const indexingPhaseLabel =
    phase === 'readme'
      ? t('vectorSearchSettings.fetching-readme')
      : phase === 'embedding'
        ? t('vectorSearchSettings.generating-embeddings')
        : phase === 'uploading'
          ? t('vectorSearchSettings.uploading-vectors')
          : t('vectorSearchSettings.preparing');
  const indexingProgressPercent = phaseTotal > 0 ? Math.round((phaseDone / phaseTotal) * 100) : 0;
  const indexingProgressAnnouncement = useProgressMilestoneAnnouncement({
    active: isIndexing && phaseTotal > 0,
    current: phaseDone,
    total: phaseTotal,
    phase: indexingPhaseLabel,
    formatMessage: ({ current, total, percent, phase: activePhase }) =>
      `${activePhase || t('vectorSearchSettings.preparing')} ${current}/${total} (${percent}%)`,
  });

  const renderMirrorSelector = (customInputId: string, headingId: string) => (
    <div className="space-y-2">
      <SettingsSubheading id={headingId} className="block">
        {t('vectorSearchSettings.model-download-mirror')}
      </SettingsSubheading>
      <p className="text-label-sm text-secondary">
        {t('vectorSearchSettings.model-download-mirror-desc')}
      </p>
      <div role="group" aria-labelledby={headingId} className="flex flex-wrap gap-1.5">
        {MODEL_DOWNLOAD_MIRROR_PRESETS.map((preset) => {
          const isSelected = selectedMirrorMode === preset.url;
          return (
            <Button
              key={preset.id}
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={isSelected}
              onClick={() => setFormMirrorUrl(preset.url)}
              className={
                isSelected
                  ? 'border-primary/50 bg-fill-selected text-accent-text hover:bg-fill-selected'
                  : undefined
              }
            >
              {t(`vectorSearchSettings.${preset.labelKey}`)}
            </Button>
          );
        })}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={selectedMirrorMode === '__custom__'}
          onClick={() => {
            if (isPresetMirror) setFormMirrorUrl('https://');
          }}
          className={
            selectedMirrorMode === '__custom__'
              ? 'border-primary/50 bg-fill-selected text-accent-text hover:bg-fill-selected'
              : undefined
          }
        >
          {t('vectorSearchSettings.mirror-custom')}
        </Button>
      </div>
      {selectedMirrorMode === '__custom__' && (
        <div className="space-y-1">
          <label
            htmlFor={customInputId}
            className="block text-label-sm font-medium text-foreground"
          >
            {t('vectorSearchSettings.mirror-custom-url-label')}
          </label>
          <Input
            id={customInputId}
            type="text"
            value={formMirrorUrl}
            onChange={(e) => setFormMirrorUrl(e.target.value)}
            placeholder="https://hf-mirror.com"
          />
        </div>
      )}
    </div>
  );

  return (
    <SettingsPageStack>
      {/* 1. Enable Vector Search */}
      <SettingsSection
        title={t('vectorSearchSettings.vector-semantic-search')}
        description={t('vectorSearchSettings.semantic-search-overview-desc')}
      >
        <SettingsCard>
          <SettingsRow
            icon={<Search />}
            title={t('vectorSearchSettings.enable-vector-search')}
            description={t('vectorSearchSettings.when-enabled-ai-search-will-use-vector-retrieval')}
          >
            <Switch
              checked={formEnabled}
              onCheckedChange={setFormEnabled}
              aria-label={t('vectorSearchSettings.enable-vector-search')}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      {/* 2. Index Management — MUST remain immediately below Enable Vector Search */}
      <SettingsSection title={t('vectorSearchSettings.index-management')}>
        <SettingsCard>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-label-sm text-secondary">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {formStorageBackend === 'local' ? (
                  <HardDrive className="mr-1 size-3" aria-hidden="true" />
                ) : (
                  <Cloud className="mr-1 size-3" aria-hidden="true" />
                )}
                {formStorageBackend === 'local'
                  ? t('vectorSearchSettings.storage-backend-local')
                  : t('vectorSearchSettings.storage-backend-cloudflare')}
              </Badge>
              <Badge variant="outline">
                {formEmbeddingProvider === 'builtin-onnx' ? (
                  <Cpu className="mr-1 size-3" aria-hidden="true" />
                ) : (
                  <Globe className="mr-1 size-3" aria-hidden="true" />
                )}
                {formEmbeddingProvider === 'builtin-onnx'
                  ? t('vectorSearchSettings.provider-builtin-onnx')
                  : t('vectorSearchSettings.provider-external-api')}
              </Badge>
              {isDraftIdentityChanged && (
                <Badge
                  variant="secondary"
                  className="border-warning/40 bg-warning/15 text-warning"
                  data-testid="index-management-draft-badge"
                >
                  {t('vectorSearchSettings.unsaved-draft-badge')}
                </Badge>
              )}
              {isIndexing && pausedForQuery && (
                <Badge variant="secondary" className="border-warning/40 bg-warning/15 text-warning">
                  <PauseCircle className="mr-1 size-3" aria-hidden="true" />
                  {t('vectorSearchSettings.paused-for-foreground-search')}
                </Badge>
              )}
            </div>
            <span className="tabular-nums text-tertiary">
              {t('vectorSearchSettings.indexed-vectors-short', {
                count: formatNumber(activeIndexedCount, language),
              })}
            </span>
          </div>

          <SettingsDivider />

          <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={handleRebuildIndex}
              disabled={isIndexing || syncingRemoteState || !canIndex}
            >
              {isIndexing ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-4" aria-hidden="true" />
              )}
              <span>{t('vectorSearchSettings.rebuild-vector-index')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={handleIncrementalIndex}
              disabled={
                isIndexing || syncingRemoteState || !canIndex || incrementalTargetCount === 0
              }
            >
              {isIndexing ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="size-4" aria-hidden="true" />
              )}
              <span>{t('vectorSearchSettings.incremental-index')}</span>
              {incrementalTargetCount > 0 && (
                <Badge variant="secondary" className="ml-0.5 tabular-nums">
                  {incrementalTargetCount}
                </Badge>
              )}
            </Button>
            {isIndexing && (
              <Button type="button" variant="danger-solid" size="md" onClick={handleAbortIndexing}>
                <Square className="size-4" aria-hidden="true" />
                <span>{t('vectorSearchSettings.abort')}</span>
              </Button>
            )}
            {formStorageBackend === 'cloudflare' && (
              <Button
                type="button"
                variant="outline"
                size="md"
                className="ml-auto shrink-0"
                onClick={() => void handleSyncRemoteIndexState()}
                disabled={isIndexing || syncingRemoteState || !canIndex}
                aria-busy={syncingRemoteState}
                title={t('vectorSearchSettings.sync-remote-index-state-desc')}
              >
                {syncingRemoteState ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Cloud className="size-4" aria-hidden="true" />
                )}
                <span>
                  {syncingRemoteState
                    ? t('vectorSearchSettings.syncing-remote-index-state')
                    : t('vectorSearchSettings.sync-remote-index-state')}
                </span>
              </Button>
            )}
          </div>

          {hasDimensionMismatch && (
            <>
              <SettingsDivider />
              <div className="px-3.5 py-3">
                <SettingsNotice tone="warning" className="flex items-start gap-2">
                  <AlertTriangle
                    className="mt-0.5 size-4 shrink-0 text-warning"
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5">
                    <p className="font-medium text-foreground">
                      {t('vectorSearchSettings.dimension-mismatch-title')}
                    </p>
                    <p className="text-label-sm text-secondary">
                      {t('vectorSearchSettings.dimension-mismatch-desc', {
                        indexedDimensions: activeIndexedDimensions,
                        modelDimensions: activeModelDimensions,
                      })}
                    </p>
                  </div>
                </SettingsNotice>
              </div>
            </>
          )}

          {!isIndexing && !canIndex && indexingPrerequisites.length > 0 && (
            <>
              <SettingsDivider />
              <div className="px-3.5 py-3">
                <SettingsNotice tone="neutral" className="flex-col gap-2">
                  <p className="text-label font-medium text-foreground">
                    {t('vectorSearchSettings.complete-setup-to-enable-indexing')}
                  </p>
                  <ul
                    className="mt-2 space-y-1.5"
                    aria-label={t('vectorSearchSettings.complete-setup-to-enable-indexing')}
                  >
                    {indexingPrerequisites.map((item) => (
                      <li key={item.key} className="flex items-center gap-2 text-label-sm">
                        {item.isConflict ? (
                          <CircleX
                            className="size-3.5 shrink-0 text-destructive"
                            aria-hidden="true"
                          />
                        ) : (
                          <span
                            className="flex size-3.5 shrink-0 items-center justify-center"
                            aria-hidden="true"
                          >
                            <span
                              className={`size-1.5 rounded-full ${
                                item.key === 'unsaved' ? 'bg-warning' : 'bg-current text-tertiary'
                              }`}
                            />
                          </span>
                        )}
                        <span className={item.isConflict ? 'text-destructive' : 'text-secondary'}>
                          {item.label}
                        </span>
                      </li>
                    ))}
                  </ul>
                </SettingsNotice>
              </div>
            </>
          )}

          {isIndexing && phaseTotal > 0 && (
            <>
              <SettingsDivider />
              <div className="space-y-2 px-3.5 py-3">
                <div className="flex justify-between text-label-sm text-secondary">
                  <span>
                    {pausedForQuery
                      ? t('vectorSearchSettings.paused-for-foreground-search')
                      : indexingPhaseLabel}
                  </span>
                  <span className="tabular-nums text-tertiary">
                    {phaseDone}/{phaseTotal} ({indexingProgressPercent}%)
                  </span>
                </div>
                <ProgressBar
                  value={phaseDone}
                  max={phaseTotal}
                  mode="scale"
                  ariaLabel={indexingPhaseLabel}
                  ariaValueText={`${indexingPhaseLabel} ${phaseDone}/${phaseTotal} (${indexingProgressPercent}%)`}
                />
              </div>
            </>
          )}
        </SettingsCard>

        <LiveStatusRegion message={indexingProgressAnnouncement} />

        {remoteSyncResult && formStorageBackend === 'cloudflare' && (
          <Alert
            variant={
              remoteSyncResult.status === 'error'
                ? 'destructive'
                : remoteSyncResult.status === 'worker-outdated' ||
                    remoteSyncResult.status === 'dimension-mismatch'
                  ? 'warning'
                  : 'default'
            }
          >
            <AlertDescription>
              {remoteSyncResult.status === 'recovered'
                ? t('vectorSearchSettings.remote-sync-recovered', {
                    count: remoteSyncResult.recoveredCount,
                    total: remoteSyncResult.remoteVectorCount,
                  })
                : remoteSyncResult.status === 'already-synced'
                  ? t('vectorSearchSettings.remote-sync-already-synced', {
                      total: remoteSyncResult.remoteVectorCount,
                    })
                  : remoteSyncResult.status === 'remote-empty'
                    ? t('vectorSearchSettings.remote-sync-remote-empty')
                    : remoteSyncResult.status === 'worker-outdated'
                      ? t('vectorSearchSettings.remote-sync-worker-outdated', {
                          count: remoteSyncResult.remoteVectorCount,
                        })
                      : remoteSyncResult.status === 'dimension-mismatch'
                        ? t('vectorSearchSettings.remote-sync-dimension-mismatch', {
                            remoteDimensions: remoteSyncResult.remoteDimensions,
                            modelDimensions: remoteSyncResult.expectedDimensions,
                          })
                        : t('vectorSearchSettings.remote-sync-failed', {
                            error: remoteSyncResult.error || '',
                          })}
            </AlertDescription>
          </Alert>
        )}

        {indexResult && (
          <Alert
            variant={
              indexResult.errors > 0
                ? indexResult.indexed === 0
                  ? 'destructive'
                  : 'warning'
                : 'default'
            }
          >
            <AlertDescription>
              {t('vectorSearchSettings.indexing-complete')}: {indexResult.indexed}{' '}
              {t('vectorSearchSettings.indexed')}, {indexResult.skipped}{' '}
              {t('vectorSearchSettings.skipped')}, {indexResult.errors}{' '}
              {t('vectorSearchSettings.errors')}
              {indexResult.error && <div className="mt-1 text-label-sm">{indexResult.error}</div>}
            </AlertDescription>
          </Alert>
        )}
      </SettingsSection>

      {/* 3. Embedding Model Configuration (Strict Conditional Visibility) */}
      <SettingsSection
        title={t('vectorSearchSettings.embedding-model-configuration')}
        description={t('vectorSearchSettings.embedding-provider-overview-desc')}
      >
        <SettingsCard className="space-y-4 p-3.5">
          <div>
            <SettingsSubheading id="embedding-provider-label" className="mb-2 block">
              {t('vectorSearchSettings.embedding-provider')}
            </SettingsSubheading>
            <div
              role="group"
              aria-labelledby="embedding-provider-label"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              <button
                type="button"
                onClick={() => setFormEmbeddingProvider('builtin-onnx')}
                aria-pressed={formEmbeddingProvider === 'builtin-onnx'}
                className={`flex flex-col items-start rounded-md p-3 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
                  formEmbeddingProvider === 'builtin-onnx'
                    ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                    : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover'
                }`}
              >
                <span className="flex items-center gap-1.5 text-label font-medium text-foreground">
                  <Cpu className="size-4" aria-hidden="true" />
                  {t('vectorSearchSettings.provider-builtin-onnx')}
                  <Badge variant="secondary">{t('vectorSearchSettings.recommended')}</Badge>
                </span>
                <span className="mt-1 block text-label-sm text-secondary">
                  {t('vectorSearchSettings.provider-builtin-onnx-desc')}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setFormEmbeddingProvider('external-api')}
                aria-pressed={formEmbeddingProvider === 'external-api'}
                className={`flex flex-col items-start rounded-md p-3 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
                  formEmbeddingProvider === 'external-api'
                    ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                    : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover'
                }`}
              >
                <span className="flex items-center gap-1.5 text-label font-medium text-foreground">
                  <Globe className="size-4" aria-hidden="true" />
                  {t('vectorSearchSettings.provider-external-api')}
                </span>
                <span className="mt-1 block text-label-sm text-secondary">
                  {t('vectorSearchSettings.provider-external-api-desc')}
                </span>
              </button>
            </div>
          </div>

          {formEmbeddingProvider === 'builtin-onnx' ? (
            <div className="space-y-4">
              {!onnxAvailable && (
                <SettingsNotice tone="warning">
                  {t('vectorSearchSettings.onnx-desktop-only-notice')}
                </SettingsNotice>
              )}

              {renderMirrorSelector('onnx-custom-mirror-url', 'onnx-download-mirror-label')}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <SettingsSubheading id="builtin-embedding-models-label">
                    {t('vectorSearchSettings.builtin-embedding-models')}
                  </SettingsSubheading>
                  {loadingOnnxModels && (
                    <LoaderCircle
                      className="size-3.5 animate-spin text-tertiary"
                      aria-hidden="true"
                    />
                  )}
                </div>
                <OnnxModelRadioGroup
                  presets={BUILTIN_EMBEDDING_PRESETS}
                  selectedModelId={formBuiltinModelId}
                  onSelect={setFormBuiltinModelId}
                  radioGroupName="builtin-embedding-model"
                  ariaLabelledBy="builtin-embedding-models-label"
                  onnxModels={onnxModels}
                  onnxDownloadProgress={onnxDownloadProgress}
                  busyModelId={busyModelId}
                  onnxAvailable={onnxAvailable}
                  onDownload={(modelId) => void handleDownloadOnnxModel(modelId)}
                  onCancelDownload={(modelId) => void cancelOnnxDownload?.(modelId)}
                  onDelete={(modelId) => void handleDeleteOnnxModel(modelId)}
                  formatDiskBytes={formatDiskBytes}
                  t={t}
                />
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <SettingsSubheading id="embedding-model-source-label" className="mb-2 block">
                  {t('vectorSearchSettings.model-source')}
                </SettingsSubheading>
                <div
                  role="group"
                  aria-labelledby="embedding-model-source-label"
                  className="flex flex-wrap gap-1.5"
                >
                  {EMBEDDING_API_TYPES.map((apiType) => {
                    const isSelected = formApiType === apiType;
                    return (
                      <Button
                        key={apiType}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          const dimensions = DEFAULT_EMBEDDING_DIMENSIONS[apiType];
                          setFormApiType(apiType);
                          setFormDimensions(dimensions);
                          setFormDimensionsInput(String(dimensions));
                          invalidateEmbeddingProbe();
                        }}
                        aria-pressed={isSelected}
                        className={
                          isSelected
                            ? 'border-primary/50 bg-fill-selected text-accent-text hover:bg-fill-selected'
                            : undefined
                        }
                      >
                        {t(embeddingApiTypeLabelKey(apiType))}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  htmlFor="embedding-api-url"
                  className="mb-1.5 block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.api-url')}
                </label>
                <Input
                  id="embedding-api-url"
                  type="text"
                  value={formBaseUrl}
                  onChange={(e) => {
                    setFormBaseUrl(e.target.value);
                    invalidateEmbeddingProbe();
                  }}
                  placeholder={
                    formApiType === 'openai'
                      ? 'https://api.openai.com'
                      : formApiType === 'siliconflow'
                        ? 'https://api.siliconflow.cn'
                        : formApiType === 'gemini'
                          ? 'https://generativelanguage.googleapis.com'
                          : formApiType === 'cohere'
                            ? 'https://api.cohere.com'
                            : formApiType === 'ollama'
                              ? 'http://localhost:11434'
                              : 'https://api.example.com/v1/embeddings'
                  }
                />
              </div>

              <div>
                <label
                  htmlFor="embedding-api-key"
                  className="mb-1.5 block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.api-key')}
                </label>
                <PasswordInput
                  id="embedding-api-key"
                  autoComplete="new-password"
                  value={formApiKey}
                  onChange={(e) => {
                    setFormApiKey(e.target.value);
                    invalidateEmbeddingProbe();
                  }}
                  placeholder={
                    formApiType === 'ollama' ? t('vectorSearchSettings.optional') : 'sk-xxx'
                  }
                  showLabel={t('vectorSearchSettings.show-api-key')}
                  hideLabel={t('vectorSearchSettings.hide-api-key')}
                />
                {formApiType === 'ollama' && (
                  <p className="mt-1.5 text-label-sm text-secondary">
                    {t('vectorSearchSettings.ollama-local-models-can-leave-this-empty')}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="embedding-model"
                  className="mb-1.5 block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.model-name')}
                </label>
                <Input
                  id="embedding-model"
                  type="text"
                  value={formModel}
                  onChange={(e) => {
                    setFormModel(e.target.value);
                    invalidateEmbeddingProbe();
                  }}
                  placeholder={
                    formApiType === 'openai'
                      ? 'text-embedding-3-small'
                      : formApiType === 'siliconflow'
                        ? 'BAAI/bge-large-zh-v1.5'
                        : formApiType === 'ollama'
                          ? 'nomic-embed-text'
                          : 'model-name'
                  }
                />
              </div>

              <div>
                <label
                  htmlFor="embedding-dimensions"
                  className="mb-1.5 block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.vector-dimensions')}
                </label>
                <div className="flex gap-2">
                  <NumberInput
                    id="embedding-dimensions"
                    ref={dimensionsInputRef}
                    min={1}
                    draftValue={formDimensionsInput}
                    onDraftChange={(raw) => {
                      setFormDimensionsInput(raw);
                      invalidateEmbeddingProbe();
                    }}
                    onDraftCommit={(parsed) => {
                      const dimensions =
                        parsed !== null && parsed > 0
                          ? parsed
                          : DEFAULT_EMBEDDING_DIMENSIONS[formApiType];
                      setFormDimensions(dimensions);
                      setFormDimensionsInput(String(dimensions));
                    }}
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    onClick={handleAutoDetect}
                    disabled={!canAutoDetect}
                  >
                    {detectingDimensions ? (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    ) : detectedInfo ? (
                      <CircleCheckBig className="size-3.5 text-status-green" aria-hidden="true" />
                    ) : null}
                    <span>{t('vectorSearchSettings.auto-detect')}</span>
                  </Button>
                </div>
                {detectedInfo && (
                  <p className="mt-1.5 text-label-sm text-secondary">
                    {t('vectorSearchSettings.detected-dimensions-hint', {
                      dimensions: detectedInfo.dimensions,
                      model: detectedInfo.model,
                    })}
                  </p>
                )}
                {detectError && (
                  <Alert variant="destructive" className="mt-2.5">
                    <CircleX className="size-4" aria-hidden="true" />
                    <AlertDescription>
                      {t('vectorSearchSettings.connection-failed-detail', { error: detectError })}
                    </AlertDescription>
                  </Alert>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={handleTestEmbedding}
                  disabled={!canTestEmbedding}
                >
                  {testingEmbedding && lastEmbeddingProbeSource === 'test' ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Zap className="size-4" />
                  )}
                  <span>{t('vectorSearchSettings.test-embedding-connection')}</span>
                </Button>
              </div>

              {lastEmbeddingProbeSource === 'test' && embeddingTestResult && (
                <Alert variant={embeddingTestResult.success ? 'default' : 'destructive'}>
                  {embeddingTestResult.success ? (
                    <CircleCheckBig className="size-4" aria-hidden="true" />
                  ) : (
                    <CircleX className="size-4" aria-hidden="true" />
                  )}
                  <AlertDescription>
                    {embeddingTestResult.success
                      ? t('vectorSearchSettings.connection-successful-dimensions', {
                          dimensions: embeddingTestResult.dimensions,
                        })
                      : t('vectorSearchSettings.connection-failed-detail', {
                          error: embeddingTestResult.error,
                        })}
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 4. Vector Storage Backend (Strict Conditional Visibility) */}
      <SettingsSection
        title={t('vectorSearchSettings.storage-backend-section')}
        description={t('vectorSearchSettings.storage-backend-overview-desc')}
      >
        <SettingsCard className="space-y-4 p-3.5">
          <div>
            <SettingsSubheading id="storage-backend-label" className="mb-2 block">
              {t('vectorSearchSettings.storage-backend-select')}
            </SettingsSubheading>
            <div
              role="group"
              aria-labelledby="storage-backend-label"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              <button
                type="button"
                onClick={() => setFormStorageBackend('local')}
                aria-pressed={formStorageBackend === 'local'}
                className={`flex flex-col items-start rounded-md p-3 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
                  formStorageBackend === 'local'
                    ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                    : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover'
                }`}
              >
                <span className="flex items-center gap-1.5 text-label font-medium text-foreground">
                  <HardDrive className="size-4" aria-hidden="true" />
                  {t('vectorSearchSettings.storage-backend-local')}
                  <Badge variant="secondary">{t('vectorSearchSettings.recommended')}</Badge>
                </span>
                <span className="mt-1 block text-label-sm text-secondary">
                  {t('vectorSearchSettings.storage-backend-local-desc')}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setFormStorageBackend('cloudflare')}
                aria-pressed={formStorageBackend === 'cloudflare'}
                className={`flex flex-col items-start rounded-md p-3 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
                  formStorageBackend === 'cloudflare'
                    ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                    : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover'
                }`}
              >
                <span className="flex items-center gap-1.5 text-label font-medium text-foreground">
                  <Cloud className="size-4" aria-hidden="true" />
                  {t('vectorSearchSettings.storage-backend-cloudflare')}
                </span>
                <span className="mt-1 block text-label-sm text-secondary">
                  {t('vectorSearchSettings.storage-backend-cloudflare-desc')}
                </span>
              </button>
            </div>
          </div>

          {formStorageBackend === 'local' ? (
            <div className="space-y-3 rounded-md bg-sunken/60 p-3.5 shadow-elev-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="size-4 text-accent-text" aria-hidden="true" />
                  <span className="text-label font-medium text-foreground">
                    {t('vectorSearchSettings.local-storage-details')}
                  </span>
                  <Badge variant="outline">
                    {localVectorStatus?.engine === 'sqlite' ? 'SQLite' : 'IndexedDB'}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={loadingLocalStatus}
                    onClick={() => void refreshLocalVectorStatus?.(draftModelId)}
                  >
                    <RefreshCw
                      className={`size-3.5 ${loadingLocalStatus ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{t('vectorSearchSettings.refresh-local-status')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={clearingLocalIndex || isIndexing || activeIndexedCount === 0}
                    onClick={() => void handleClearLocalIndex('current-model')}
                  >
                    {clearingLocalIndex ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{t('vectorSearchSettings.clear-current-model-index')}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={clearingLocalIndex || isIndexing || localTotalVectorCount === 0}
                    onClick={() => void handleClearLocalIndex('all-local')}
                  >
                    {clearingLocalIndex ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{t('vectorSearchSettings.clear-local-index')}</span>
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-label-sm text-secondary sm:grid-cols-4">
                <div>
                  <span className="text-tertiary">
                    {t('vectorSearchSettings.current-model-vectors')}:
                  </span>{' '}
                  <span className="font-medium text-foreground tabular-nums">
                    {formatNumber(activeIndexedCount, language)}
                  </span>
                </div>
                <div>
                  <span className="text-tertiary">
                    {t('vectorSearchSettings.total-local-vectors')}:
                  </span>{' '}
                  <span className="font-medium text-foreground tabular-nums">
                    {formatNumber(localTotalVectorCount, language)}
                  </span>
                </div>
                <div>
                  <span className="text-tertiary">
                    {t('vectorSearchSettings.vector-dimensions-2')}:
                  </span>{' '}
                  <span className="font-medium text-foreground tabular-nums">
                    {formatNumber(activeIndexedDimensions, language)}
                  </span>
                </div>
                <div>
                  <span className="text-tertiary">
                    {t('vectorSearchSettings.local-storage-size')}:
                  </span>{' '}
                  <span className="font-medium text-foreground tabular-nums">
                    {formatDiskBytes(
                      draftDisplayStatus.storageBytes ?? localVectorStatus?.storageBytes,
                    )}
                  </span>
                </div>
              </div>

              {localModelBreakdown.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-label-sm text-tertiary">
                    {t('vectorSearchSettings.stored-models-breakdown')}:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {localModelBreakdown.map((item) => {
                      const isCurrent = item.modelId === draftModelId;
                      return (
                        <Badge
                          key={item.modelId || '__legacy__'}
                          variant={isCurrent ? 'secondary' : 'outline'}
                          className="tabular-nums"
                        >
                          {formatBreakdownModelLabel(item.modelId)} ·{' '}
                          {formatNumber(item.vectorCount, language)}
                          {item.dimensions > 0 ? ` (${item.dimensions}d)` : ''}
                        </Badge>
                      );
                    })}
                  </div>
                </div>
              )}

              {(draftDisplayStatus.dbPath || localVectorStatus?.dbPath) && (
                <div className="text-label-sm text-secondary">
                  <span className="text-tertiary">
                    {t('vectorSearchSettings.local-storage-path')}:
                  </span>{' '}
                  <code className="break-all font-mono text-mono-ui text-foreground">
                    {draftDisplayStatus.dbPath || localVectorStatus?.dbPath}
                  </code>
                </div>
              )}

              <p className="text-label-sm text-secondary">
                {t('vectorSearchSettings.backend-isolation-note')}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <FormField
                id="vectorize-worker-url"
                label={t('vectorSearchSettings.worker-url')}
                error={validation.errors.workerUrl}
              >
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    ref={validation.registerField('workerUrl')}
                    type="text"
                    value={formWorkerUrl}
                    onChange={(e) => {
                      setFormWorkerUrl(e.target.value);
                      validation.clearError('workerUrl');
                      invalidateWorkerProbe();
                    }}
                    placeholder="https://github-stars-vectorize.your-name.workers.dev"
                  />
                )}
              </FormField>

              <div>
                <label
                  htmlFor="vectorize-auth-token"
                  className="mb-1.5 block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.auth-token')}
                </label>
                <PasswordInput
                  id="vectorize-auth-token"
                  autoComplete="new-password"
                  value={formAuthToken}
                  onChange={(e) => {
                    setFormAuthToken(e.target.value);
                    invalidateWorkerProbe();
                  }}
                  placeholder={t('vectorSearchSettings.worker-authentication-token')}
                  showLabel={t('vectorSearchSettings.show-auth-token')}
                  hideLabel={t('vectorSearchSettings.hide-auth-token')}
                />
              </div>

              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={handleTestWorker}
                  disabled={!canTestWorker}
                >
                  {testingWorker ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Zap className="size-4" />
                  )}
                  <span>{t('vectorSearchSettings.test-worker-connection')}</span>
                </Button>
              </div>

              {workerTestResult && (
                <Alert variant={workerTestResult.success ? 'default' : 'destructive'}>
                  {workerTestResult.success ? (
                    <CircleCheckBig className="size-4" aria-hidden="true" />
                  ) : (
                    <CircleX className="size-4" aria-hidden="true" />
                  )}
                  <AlertDescription>
                    {workerTestResult.success
                      ? t('vectorSearchSettings.connection-successful-vectors', {
                          vectorCount: workerTestResult.vectorCount,
                          dimensions: workerTestResult.dimensions,
                        })
                      : t('vectorSearchSettings.connection-failed-detail', {
                          error: workerTestResult.error,
                        })}
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 5. Status */}
      <SettingsSection title={t('vectorSearchSettings.status')}>
        <SettingsCard>
          {isDraftIdentityChanged && (
            <>
              <div
                className="flex flex-wrap items-center gap-2 px-3.5 py-2 text-label-sm text-secondary"
                data-testid="status-card-draft-banner"
              >
                <Badge variant="secondary" className="border-warning/40 bg-warning/15 text-warning">
                  {t('vectorSearchSettings.unsaved-draft-badge')}
                </Badge>
                <span>{t('vectorSearchSettings.unsaved-draft-preview-hint')}</span>
              </div>
              <SettingsDivider />
            </>
          )}
          <SettingsRow
            icon={
              draftDisplayStatus.connected ? (
                <CircleCheckBig className="text-status-green" />
              ) : (
                <CircleX className="text-tertiary" />
              )
            }
            title={
              formStorageBackend === 'local'
                ? t('vectorSearchSettings.local-store-ready')
                : draftDisplayStatus.connected
                  ? t('vectorSearchSettings.worker-connected')
                  : t('vectorSearchSettings.worker-not-connected')
            }
          />
          {activeModelLabel && (
            <>
              <SettingsDivider />
              <SettingsRow
                icon={
                  formEmbeddingProvider !== 'builtin-onnx' ||
                  (onnxAvailable && Boolean(selectedEmbeddingOnnxStatus?.downloaded)) ? (
                    <CircleCheckBig className="text-status-green" />
                  ) : (
                    <AlertTriangle className="text-warning" />
                  )
                }
                title={t('vectorSearchSettings.embedding-model')}
              >
                <span className="font-mono text-mono-ui text-secondary">{activeModelLabel}</span>
              </SettingsRow>
            </>
          )}
          <SettingsDivider />
          <SettingsRow icon={<Database />} title={t('vectorSearchSettings.indexed-vectors')}>
            <span className="text-label font-medium text-foreground tabular-nums">
              {formatNumber(activeIndexedCount, language)}
            </span>
          </SettingsRow>
          {activeIndexedDimensions > 0 && (
            <>
              <SettingsDivider />
              <SettingsRow
                icon={<SlidersHorizontal />}
                title={t('vectorSearchSettings.vector-dimensions-2')}
              >
                <span className="text-label font-medium text-foreground tabular-nums">
                  {formatNumber(activeIndexedDimensions, language)}
                </span>
              </SettingsRow>
            </>
          )}
          {vectorLastSyncDate && (
            <>
              <SettingsDivider />
              <SettingsRow icon={<Clock />} title={t('vectorSearchSettings.last-sync')}>
                <span className="text-label-sm text-secondary tabular-nums">
                  {formatDate(vectorLastSyncDate, language, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </span>
              </SettingsRow>
            </>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 6. Index Content */}
      <SettingsSection
        title={t('vectorSearchSettings.index-content')}
        titleId="embedding-index-content-label"
      >
        <SettingsCard className="space-y-4 p-3.5">
          <div
            role="group"
            aria-labelledby="embedding-index-content-label"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            <button
              type="button"
              onClick={() => setFormIndexMode('description')}
              aria-pressed={formIndexMode === 'description'}
              className={`flex flex-col items-start rounded-md p-3 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
                formIndexMode === 'description'
                  ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                  : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover'
              }`}
            >
              <span className="block text-label font-medium text-foreground">
                {t('vectorSearchSettings.description')}
              </span>
              <span className="mt-0.5 block text-label-sm text-secondary">
                {t('vectorSearchSettings.fast-lower-precision')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setFormIndexMode('readme')}
              aria-pressed={formIndexMode === 'readme'}
              className={`flex flex-col items-start rounded-md p-3 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
                formIndexMode === 'readme'
                  ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                  : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover'
              }`}
            >
              <span className="block text-label font-medium text-foreground">
                {t('vectorSearchSettings.readme-content')}
              </span>
              <span className="mt-0.5 block text-label-sm text-secondary">
                {t('vectorSearchSettings.high-precision-slower')}
              </span>
            </button>
          </div>

          {formIndexMode === 'readme' && (
            <div className="space-y-1.5">
              <label
                htmlFor="readme-max-characters"
                className="block text-label font-medium text-foreground"
              >
                {t('vectorSearchSettings.readme-max-characters')}
              </label>
              <NumberInput
                id="readme-max-characters"
                min={500}
                max={20000}
                step={1000}
                draftValue={formReadmeMaxCharsInput}
                onDraftChange={setFormReadmeMaxCharsInput}
                onDraftCommit={(parsed) => {
                  const maxChars = parsed !== null ? parsed : 6000;
                  setFormReadmeMaxChars(maxChars);
                  setFormReadmeMaxCharsInput(String(maxChars));
                }}
                className="w-full"
              />
              <p className="text-label-sm text-secondary">
                {t('vectorSearchSettings.recommended-4000-8000-longer-higher-precision-bu')}
              </p>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      {/* 7. Search Parameters */}
      <SettingsSection title={t('vectorSearchSettings.search-parameters')}>
        <SettingsCard>
          <div className="space-y-4 p-3.5">
            <div className="space-y-1.5">
              <label htmlFor="search-topk" className="block text-label font-medium text-foreground">
                {t('vectorSearchSettings.results-count-top-k')}
              </label>
              <NumberInput
                id="search-topk"
                min={5}
                max={50}
                draftValue={formSearchTopKInput}
                onDraftChange={setFormSearchTopKInput}
                onDraftCommit={(parsed) => {
                  const topK = parsed !== null ? parsed : 30;
                  setFormSearchTopK(topK);
                  setFormSearchTopKInput(String(topK));
                }}
                className="w-full"
              />
              <p className="text-label-sm text-secondary">
                {t('vectorSearchSettings.max-results-from-vector-search-more-wider-recall')}
              </p>
            </div>
          </div>

          <SettingsDivider />
          <SettingsRow
            title={t('vectorSearchSettings.hyde-query-preprocessing')}
            description={t('vectorSearchSettings.ai-generates-ideal-repo-description-before-searc')}
          >
            <Switch
              checked={formEnableHyDE}
              onCheckedChange={setFormEnableHyDE}
              aria-label={t('vectorSearchSettings.hyde-query-preprocessing')}
            />
          </SettingsRow>
          <SettingsDivider />
          <SettingsRow
            icon={<ShieldCheck aria-hidden="true" />}
            title={
              <label htmlFor="vector-privacy-exclude-personal-notes" className="cursor-pointer">
                {t('ai:privacy.exclude-personal-notes-title')}
              </label>
            }
            description={t('ai:privacy.exclude-personal-notes-desc')}
          >
            <Switch
              id="vector-privacy-exclude-personal-notes"
              aria-label={t('ai:privacy.exclude-personal-notes-title')}
              checked={excludePersonalNotes}
              onCheckedChange={(checked) => {
                setExcludePersonalNotesFromRemoteAI(checked);
                setExcludePersonalNotes(checked);
              }}
            />
          </SettingsRow>
          {excludePersonalNotes && activeIndexedCount > 0 && (
            <div className="px-3.5 pb-3 text-label-sm text-secondary">
              {t('ai:privacy.exclude-personal-notes-rebuild-hint')}
            </div>
          )}
        </SettingsCard>

        {/* Independent Result Reranking Card */}
        <SettingsCard>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
            <SettingsSubheading id="result-reranking-heading">
              {t('vectorSearchSettings.result-reranking-section')}
            </SettingsSubheading>
            <span className="text-label-sm text-tertiary">
              {t('vectorSearchSettings.result-reranking-independent-hint')}
            </span>
          </div>
          <SettingsDivider />

          <SettingsRow
            icon={<Sparkles />}
            title={
              <span className="flex flex-wrap items-center gap-1.5">
                <span>{t('vectorSearchSettings.enable-local-onnx-rerank')}</span>
                {formRerankEnabled &&
                  (onnxAvailable && selectedRerankOnnxStatus?.downloaded ? (
                    <Badge variant="secondary" className="text-status-green">
                      <CircleCheckBig className="mr-1 size-3" aria-hidden="true" />
                      {t('vectorSearchSettings.rerank-status-ready')}
                    </Badge>
                  ) : onnxAvailable ? (
                    <Badge variant="outline" className="text-warning">
                      {t('vectorSearchSettings.model-not-downloaded')}
                    </Badge>
                  ) : null)}
              </span>
            }
            description={t('vectorSearchSettings.enable-local-onnx-rerank-desc')}
          >
            <Switch
              checked={formRerankEnabled}
              onCheckedChange={setFormRerankEnabled}
              aria-label={t('vectorSearchSettings.enable-local-onnx-rerank')}
            />
          </SettingsRow>

          {formRerankEnabled && (
            <div className="space-y-3 px-3.5 pb-3.5">
              {!onnxAvailable && (
                <SettingsNotice tone="warning">
                  {t('vectorSearchSettings.onnx-desktop-only-notice')}
                </SettingsNotice>
              )}
              <SettingsNotice tone="neutral">
                {t('vectorSearchSettings.rerank-no-rebuild-hint')}
              </SettingsNotice>
              {formEmbeddingProvider === 'external-api' &&
                renderMirrorSelector('onnx-custom-mirror-url', 'onnx-rerank-download-mirror-label')}
              <OnnxModelRadioGroup
                presets={BUILTIN_RERANK_PRESETS}
                selectedModelId={formRerankModelId}
                onSelect={setFormRerankModelId}
                radioGroupName="builtin-rerank-model"
                ariaLabel={t('vectorSearchSettings.builtin-rerank-models')}
                onnxModels={onnxModels}
                onnxDownloadProgress={onnxDownloadProgress}
                busyModelId={busyModelId}
                onnxAvailable={onnxAvailable}
                onDownload={(modelId) => void handleDownloadOnnxModel(modelId)}
                onCancelDownload={(modelId) => void cancelOnnxDownload?.(modelId)}
                onDelete={(modelId) => void handleDeleteOnnxModel(modelId)}
                formatDiskBytes={formatDiskBytes}
                t={t}
              />
              {onnxAvailable && !selectedRerankOnnxStatus?.downloaded && (
                <SettingsNotice tone="warning">
                  {t('vectorSearchSettings.rerank-model-not-downloaded-hint')}
                </SettingsNotice>
              )}
            </div>
          )}

          <SettingsDivider />

          <SettingsRow
            title={t('vectorSearchSettings.llm-semantic-reranking')}
            description={t('vectorSearchSettings.llm-reranks-vector-results-by-semantic-relevance')}
          >
            <Switch
              checked={formEnableReranking}
              onCheckedChange={setFormEnableReranking}
              aria-label={t('vectorSearchSettings.llm-semantic-reranking')}
            />
          </SettingsRow>

          {formRerankEnabled && formEnableReranking && (
            <div className="px-3.5 pb-3">
              <SettingsNotice tone="neutral">
                {t('vectorSearchSettings.rerank-two-stage-hint')}
              </SettingsNotice>
            </div>
          )}
        </SettingsCard>

        <SettingsDisclosure title={t('vectorSearchSettings.advanced-indexing-and-search')}>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="text-label font-medium text-foreground">
                {t('vectorSearchSettings.similarity-threshold')}
              </div>
              <SliderInput
                value={formSearchThreshold}
                onChange={setFormSearchThreshold}
                min={0.1}
                max={0.8}
                step={0.05}
                label={t('vectorSearchSettings.similarity-threshold')}
                formatValue={(value) => value.toFixed(2)}
                showMarks={false}
              />
              <p className="text-label-sm text-secondary">
                {t('vectorSearchSettings.higher-stricter-fewer-but-more-precise-results-l')}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="embedding-batch-size"
                  className="block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.embedding-batch-size')}
                </label>
                <NumberInput
                  id="embedding-batch-size"
                  min={1}
                  max={128}
                  draftValue={formBatchSizeInput}
                  onDraftChange={setFormBatchSizeInput}
                  onDraftCommit={(parsed) => {
                    const batchSize = parsed !== null && parsed > 0 ? Math.min(parsed, 128) : 32;
                    setFormBatchSize(batchSize);
                    setFormBatchSizeInput(String(batchSize));
                  }}
                  className="w-full"
                />
                <p className="text-label-sm text-secondary">
                  {t('vectorSearchSettings.embedding-batch-size-hint')}
                </p>
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="embedding-concurrency"
                  className="block text-label font-medium text-foreground"
                >
                  {t('vectorSearchSettings.embedding-concurrency')}
                </label>
                <NumberInput
                  id="embedding-concurrency"
                  min={1}
                  max={8}
                  draftValue={formEmbedConcurrencyInput}
                  onDraftChange={setFormEmbedConcurrencyInput}
                  onDraftCommit={(parsed) => {
                    const concurrency =
                      parsed !== null && parsed > 0
                        ? Math.min(parsed, 8)
                        : DEFAULT_EMBED_CONCURRENCY;
                    setFormEmbedConcurrency(concurrency);
                    setFormEmbedConcurrencyInput(String(concurrency));
                  }}
                  className="w-full"
                />
                <p className="text-label-sm text-secondary">
                  {t('vectorSearchSettings.embedding-concurrency-hint')}
                </p>
              </div>
            </div>

            {formStorageBackend === 'cloudflare' && (
              <SettingsNotice tone="neutral">
                {t('vectorSearchSettings.must-match-vectorize-index-dimensions')}
              </SettingsNotice>
            )}
          </div>
        </SettingsDisclosure>
      </SettingsSection>

      {/* 8 & 9. Cloudflare-only Deploy Guide & Delete Index */}
      {formStorageBackend === 'cloudflare' && (
        <>
          <SettingsSection title={t('vectorSearchSettings.deploy-guide')}>
            <SettingsDisclosure title={t('vectorSearchSettings.deploy-guide')}>
              <div className="space-y-4 text-label-sm text-secondary">
                <Tabs defaultValue="one-click" className="w-full">
                  <TabsList className="mb-3 grid w-full grid-cols-2">
                    <TabsTrigger value="one-click">
                      {t('vectorSearchSettings.deploy-tab-one-click')}
                    </TabsTrigger>
                    <TabsTrigger value="manual">
                      {t('vectorSearchSettings.deploy-tab-manual')}
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="one-click" className="space-y-3">
                    <div className="space-y-3 rounded-md bg-sunken p-3.5 shadow-elev-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-label font-medium text-foreground">
                          {t('vectorSearchSettings.one-click-deployment-recommended')}
                        </span>
                        <Button
                          type="button"
                          onClick={async () => {
                            const cmd = 'npm run deploy:vector';
                            try {
                              await navigator.clipboard.writeText(cmd);
                              toast(t('vectorSearchSettings.copied'), 'info');
                            } catch (error) {
                              console.warn('Failed to copy deploy command:', error);
                              toast(
                                t('services:vectorSearchSettings.failed-to-copy-deploy-command'),
                                'error',
                              );
                            }
                          }}
                          size="sm"
                          variant="outline"
                        >
                          {t('vectorSearchSettings.copy-one-click-deploy-cmd')}
                        </Button>
                      </div>
                      <p className="leading-[18px] text-secondary">
                        {t('vectorSearchSettings.one-click-deploy-desc')}
                      </p>
                      <div className="select-all rounded-sm bg-paper px-3 py-2 font-mono text-mono-ui text-foreground shadow-elev-0">
                        npm run deploy:vector {/* i18n-allow-literal */}
                      </div>
                      <div className="space-y-1 border-t border-subtle pt-2.5 text-label-sm text-secondary">
                        <p className="font-medium text-foreground">
                          {t('vectorSearchSettings.one-click-platforms-tip')}
                        </p>
                        <p>• {t('vectorSearchSettings.platform-mac-linux')}</p>
                        <p>• {t('vectorSearchSettings.platform-windows')}</p>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="manual" className="space-y-3">
                    <div className="rounded-md bg-sunken p-3.5 shadow-elev-0">
                      <p className="mb-2 text-label font-medium text-foreground">
                        {t('vectorSearchSettings.initial-deployment')}
                      </p>
                      <ol className="list-inside list-decimal space-y-1.5">
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            npm install -g wrangler
                          </code>
                          {t('vectorSearchSettings.then')}
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            wrangler login
                          </code>
                        </li>
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            {`npx wrangler vectorize create github-stars --dimensions=${activeModelDimensions} --metric=cosine`}{' '}
                            {/* i18n-allow-literal */}
                          </code>
                        </li>
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            cd cloudflare-worker && npm install
                          </code>
                        </li>
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            wrangler secret put AUTH_TOKEN
                          </code>{' '}
                          {/* i18n-allow-literal */}
                        </li>
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            npm run deploy
                          </code>{' '}
                          {/* i18n-allow-literal */}
                        </li>
                      </ol>
                    </div>

                    <div className="rounded-md bg-sunken p-3.5 shadow-elev-0">
                      <p className="mb-2 text-label font-medium text-foreground">
                        {t('vectorSearchSettings.redeploy-after-code-changes')}
                      </p>
                      <ol className="list-inside list-decimal space-y-1.5">
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            cd cloudflare-worker
                          </code>
                        </li>
                        <li>
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            npm run deploy
                          </code>{' '}
                          {/* i18n-allow-literal */}
                          {t('vectorSearchSettings.if-dependencies-changed-run')}
                          <code className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-mono-ui text-foreground">
                            npm install
                          </code>
                          {t('vectorSearchSettings.text')}
                        </li>
                      </ol>
                      <p className="mt-2 text-label-sm text-secondary">
                        {t('vectorSearchSettings.note-redeployment-does-not-require-recreating-th')}
                      </p>
                    </div>
                  </TabsContent>
                </Tabs>

                <SettingsNotice tone="warning">
                  <p className="font-medium text-foreground">
                    {t('vectorSearchSettings.must-rebuild-index-after-changing-embedding-mode')}
                  </p>
                  <p className="mt-0.5 text-secondary">
                    {t('vectorSearchSettings.different-models-produce-vectors-with-different')}
                  </p>
                </SettingsNotice>

                <p className="text-label-sm text-secondary">
                  {t('vectorSearchSettings.for-detailed-instructions-see')}{' '}
                  <a
                    href="https://github.com/AmintaCCCP/GithubStarsManager/blob/main/cloudflare-worker/README.md"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent-text underline-offset-4 hover:underline"
                  >
                    cloudflare-worker/README.md
                  </a>
                </p>
              </div>
            </SettingsDisclosure>
          </SettingsSection>

          <SettingsSection
            title={t('vectorSearchSettings.delete-index')}
            description={t('vectorSearchSettings.if-you-changed-the-embedding-model-different-dim')}
          >
            <SettingsCard className="space-y-3 p-3.5">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={async () => {
                    const cmd = 'npx wrangler vectorize delete github-stars';
                    try {
                      await navigator.clipboard.writeText(cmd);
                      toast(t('vectorSearchSettings.copied'), 'info');
                    } catch (error) {
                      console.warn('Failed to copy delete command:', error);
                      toast(t('vectorSearchSettings.failed-to-copy-delete-command'), 'error');
                    }
                  }}
                >
                  {t('vectorSearchSettings.copy-delete-command')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={async () => {
                    const cmd = `npx wrangler vectorize create github-stars --dimensions=${activeModelDimensions} --metric=cosine`;
                    try {
                      await navigator.clipboard.writeText(cmd);
                      toast(t('vectorSearchSettings.copied'), 'info');
                    } catch (error) {
                      console.warn('Failed to copy create command:', error);
                      toast(t('vectorSearchSettings.failed-to-copy-create-command'), 'error');
                    }
                  }}
                >
                  {t('vectorSearchSettings.copy-create-command')}
                </Button>
              </div>
              <p className="text-label-sm text-secondary">
                {t('vectorSearchSettings.run-these-commands-in-the-cloudflare-worker-dire')}
              </p>
            </SettingsCard>
          </SettingsSection>
        </>
      )}

      {/* Sticky Save Bar */}
      <div
        role="region"
        aria-label={t('vectorSearchSettings.save-changes')}
        className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-subtle bg-raised/95 px-4 py-3 shadow-elev-2 backdrop-blur-md"
      >
        <div className="flex items-center gap-2 text-label">
          {isDirty ? (
            <>
              <span className="size-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
              <span className="font-medium text-warning">
                {t('vectorSearchSettings.unsaved-changes')}
              </span>
            </>
          ) : settingsSaved ? (
            <>
              <CircleCheckBig className="size-4 shrink-0 text-status-green" aria-hidden="true" />
              <span className="font-medium text-status-green">
                {t('vectorSearchSettings.saved')}
              </span>
            </>
          ) : (
            <span className="text-secondary">{t('vectorSearchSettings.all-changes-saved')}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="md"
            onClick={handleDiscardChanges}
            disabled={!isDirty}
          >
            {t('vectorSearchSettings.discard-changes')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={handleSaveAll}
            disabled={!isDirty}
          >
            {t('vectorSearchSettings.save-changes')}
          </Button>
        </div>
      </div>
    </SettingsPageStack>
  );
};
