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
} from 'lucide-react';
import {
  SettingsCard,
  SettingsDisclosure,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from './SettingsPrimitives';
import { useSettingsDirtyGuard } from './SettingsDirtyContext';
import type { EmbeddingApiType } from '../../types';
import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  EMBEDDING_API_TYPES,
  embeddingApiTypeLabelKey,
} from '../../constants/embeddingApiTypes';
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

const DEFAULT_EMBED_CONCURRENCY = 3;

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
      vectorIndexingState: state.vectorIndexingState,
      addEmbeddingConfig: state.addEmbeddingConfig,
      updateEmbeddingConfig: state.updateEmbeddingConfig,
      setActiveEmbeddingConfig: state.setActiveEmbeddingConfig,
      setVectorSearchConfig: state.setVectorSearchConfig,
      setVectorSearchStatus: state.setVectorSearchStatus,
    })),
  );
  const { toast } = useDialog();
  const validation = useFormValidation<'workerUrl'>();
  const {
    testingEmbedding,
    embeddingTestResult,
    testingWorker,
    workerTestResult,
    incrementalTargetCount,
    testEmbedding,
    resetEmbeddingTest,
    testWorker,
    resetWorkerTest,
    rebuildIndex,
    incrementalIndex,
    abortIndexing,
  } = useVectorSearchActions();

  const activeConfig = embeddingConfigs.find((config) => config.id === activeEmbeddingConfig);
  const vectorLastSyncDate = parseValidDate(vectorSearchStatus?.lastSyncAt);
  const savedEnabled = Boolean(vectorSearchConfig.enabled);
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
  }, [resetWorkerTest]);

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
  }, [
    vectorSearchConfig.enabled,
    vectorSearchConfig.workerUrl,
    vectorSearchConfig.authToken,
    vectorSearchConfig.indexMode,
    vectorSearchConfig.readmeMaxChars,
    vectorSearchConfig.batchSize,
    vectorSearchConfig.embedConcurrency,
    vectorSearchConfig.searchThreshold,
    vectorSearchConfig.searchTopK,
    vectorSearchConfig.enableHyDE,
    vectorSearchConfig.enableReranking,
    invalidateWorkerProbe,
  ]);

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
    if (formWorkerUrl.trim()) {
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
    } else {
      const id = `emb_${Date.now()}`;
      addEmbeddingConfig({ ...configData, id, isActive: true });
      setActiveEmbeddingConfig(id);
      savedEmbeddingId = id;
    }

    setVectorSearchConfig({
      enabled: formEnabled,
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
    });

    const trimmedWorkerUrl = formWorkerUrl.trim();
    const trimmedAuthToken = formAuthToken.trim();
    const workerConnectionChanged =
      trimmedWorkerUrl !== savedWorkerUrl.trim() || trimmedAuthToken !== savedAuthToken.trim();
    if (
      lastSuccessfulWorkerTest &&
      lastSuccessfulWorkerTest.workerUrl === trimmedWorkerUrl &&
      lastSuccessfulWorkerTest.authToken === trimmedAuthToken
    ) {
      setVectorSearchStatus({
        connected: true,
        vectorCount: lastSuccessfulWorkerTest.vectorCount,
        dimensions: lastSuccessfulWorkerTest.dimensions,
        ...(!workerConnectionChanged && vectorSearchStatus?.lastSyncAt
          ? { lastSyncAt: vectorSearchStatus.lastSyncAt }
          : {}),
      });
    } else if (workerConnectionChanged && vectorSearchStatus?.connected) {
      setVectorSearchStatus({
        ...vectorSearchStatus,
        connected: false,
      });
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

  const draft = () => ({
    apiType: formApiType,
    baseUrl: formBaseUrl,
    apiKey: formApiKey,
    model: formModel,
    dimensions: formDimensions,
    workerUrl: formWorkerUrl,
    authToken: formAuthToken,
    indexMode: formIndexMode,
    readmeMaxChars: formReadmeMaxChars,
    batchSize: formBatchSize,
    embedConcurrency: formEmbedConcurrency,
  });
  const { isIndexing, phase, phaseDone, phaseTotal, result: indexResult } = vectorIndexingState;
  const draftWorkerConflict = formWorkerUrl.trim()
    ? findConflictingVectorProfile(formWorkerUrl)
    : null;
  const savedWorkerConflict = savedWorkerUrl.trim()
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
    return testEmbedding(draft());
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
  const handleRebuildIndex = () => rebuildIndex(draft());
  const handleIncrementalIndex = () => incrementalIndex(draft());
  const handleAbortIndexing = () => abortIndexing();
  const isSavedConfigComplete = Boolean(
    activeConfig &&
    savedBaseUrl.trim() &&
    savedModel.trim() &&
    (savedApiType === 'ollama' || savedApiKey.trim()) &&
    savedWorkerUrl.trim() &&
    savedAuthToken.trim() &&
    !savedWorkerConflict,
  );
  const canIndex = isSavedConfigComplete && !isDirty && !draftWorkerConflict;
  const indexingPrerequisites: Array<{ key: string; label: string; isConflict?: boolean }> = [];
  if (!canIndex) {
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
    if (isDirty) {
      indexingPrerequisites.push({
        key: 'unsaved',
        label: t('vectorSearchSettings.prereq-unsaved-changes'),
      });
    }
  }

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

  return (
    <SettingsPageStack>
      <SettingsSection
        title={t('vectorSearchSettings.vector-semantic-search')}
        description={t('vectorSearchSettings.semantic-search-powered-by-cloudflare-vectorize')}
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

      <SettingsSection title={t('vectorSearchSettings.index-management')}>
        <SettingsCard>
          <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={handleRebuildIndex}
              disabled={isIndexing || !canIndex}
            >
              {isIndexing ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              <span>{t('vectorSearchSettings.rebuild-vector-index')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={handleIncrementalIndex}
              disabled={isIndexing || !canIndex || incrementalTargetCount === 0}
            >
              {isIndexing ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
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
                <Square className="size-4" />
                <span>{t('vectorSearchSettings.abort')}</span>
              </Button>
            )}
          </div>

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
                  <span>{indexingPhaseLabel}</span>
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

      <SettingsSection title={t('vectorSearchSettings.embedding-model-configuration')}>
        <SettingsCard className="space-y-4 p-3.5">
          <div>
            <h4
              id="embedding-model-source-label"
              className="mb-2 block text-label font-medium text-foreground"
            >
              {t('vectorSearchSettings.model-source')}
            </h4>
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
              placeholder={formApiType === 'ollama' ? t('vectorSearchSettings.optional') : 'sk-xxx'}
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
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('vectorSearchSettings.cloudflare-vectorize-connection')}>
        <SettingsCard className="space-y-4 p-3.5">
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
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('vectorSearchSettings.status')}>
        <SettingsCard>
          <SettingsRow
            icon={
              vectorSearchStatus?.connected ? (
                <CircleCheckBig className="text-status-green" />
              ) : (
                <CircleX className="text-tertiary" />
              )
            }
            title={
              vectorSearchStatus?.connected
                ? t('vectorSearchSettings.worker-connected')
                : t('vectorSearchSettings.worker-not-connected')
            }
          />
          {activeConfig && (
            <>
              <SettingsDivider />
              <SettingsRow
                icon={<CircleCheckBig className="text-status-green" />}
                title={t('vectorSearchSettings.embedding-model')}
              >
                <span className="font-mono text-mono-ui text-secondary">{activeConfig.model}</span>
              </SettingsRow>
            </>
          )}
          {vectorSearchStatus?.vectorCount !== undefined && (
            <>
              <SettingsDivider />
              <SettingsRow icon={<Database />} title={t('vectorSearchSettings.indexed-vectors')}>
                <span className="text-label font-medium text-foreground tabular-nums">
                  {formatNumber(vectorSearchStatus.vectorCount, language)}
                </span>
              </SettingsRow>
            </>
          )}
          {vectorSearchStatus?.dimensions !== undefined && (
            <>
              <SettingsDivider />
              <SettingsRow
                icon={<SlidersHorizontal />}
                title={t('vectorSearchSettings.vector-dimensions-2')}
              >
                <span className="text-label font-medium text-foreground tabular-nums">
                  {formatNumber(vectorSearchStatus.dimensions, language)}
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
            title={t('vectorSearchSettings.llm-semantic-reranking')}
            description={t('vectorSearchSettings.llm-reranks-vector-results-by-semantic-relevance')}
          >
            <Switch
              checked={formEnableReranking}
              onCheckedChange={setFormEnableReranking}
              aria-label={t('vectorSearchSettings.llm-semantic-reranking')}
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
          {excludePersonalNotes && (vectorSearchStatus?.vectorCount ?? 0) > 0 && (
            <div className="px-3.5 pb-3 text-label-sm text-secondary">
              {t('ai:privacy.exclude-personal-notes-rebuild-hint')}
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

            <SettingsNotice tone="neutral">
              {t('vectorSearchSettings.must-match-vectorize-index-dimensions')}
            </SettingsNotice>
          </div>
        </SettingsDisclosure>
      </SettingsSection>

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
                        {`npx wrangler vectorize create github-stars --dimensions=${formDimensions} --metric=cosine`}{' '}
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
                const cmd = `npx wrangler vectorize create github-stars --dimensions=${formDimensions} --metric=cosine`;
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
