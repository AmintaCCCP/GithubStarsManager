import { TranslateFn } from '../../i18n/useT';
import { resolvePromptTemplateLang } from '../../i18n/aiLanguage';
import { i18n } from '../../i18n';
import { Textarea } from '../ui/textarea';
import { Input } from '../ui/input';
import { PasswordInput } from '../ui/password-input';
import { FormField } from '../ui/form-field';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Switch } from '../ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import {
  Bot,
  Trash2,
  Save,
  X,
  Plug,
  RefreshCw,
  MessageSquare,
  Eye,
  EyeOff,
  CircleAlert,
  Languages,
  Database,
  ShieldCheck,
} from 'lucide-react';
import {
  AIConfig,
  AIApiType,
  AIReasoningEffort,
  MiMoPlan,
  TranslationEngine,
  AI_CACHE_RETENTION_OPTIONS,
  snapAICacheRetentionDays,
} from '../../types';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useAIConfigActions } from '../../features/settings/hooks/useAIConfigActions';
import { useAICacheManagement } from '../../features/settings/hooks/useAICacheManagement';
import { buildFinalApiUrl } from '../../utils/apiUrlBuilder';
import { SliderInput } from '../ui/SliderInput';
import { NumberInput, type DraftCommitMeta } from '../ui/NumberInput';
import { useDialog } from '../../hooks/useDialog';
import { useFormValidation } from '../../hooks/useFormValidation';
import { isToolCallCapableApiType } from '../../constants/aiCapabilities';
import { Modal } from '../Modal';
import type { RepositoryChatSettings, RepositoryChatTaskDepth } from '../../types/repositoryChat';
import {
  getExcludePersonalNotesFromRemoteAI,
  setExcludePersonalNotesFromRemoteAI,
  subscribeAIPrivacySettings,
} from '../../services/aiPrivacySettings';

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
import { SettingsConfigList, useModalOpenerFocus } from './SettingsConfigList';

interface AIConfigPanelProps {
  t: TranslateFn;
}

type AIFormState = {
  name: string;
  apiType: AIApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  customPrompt: string;
  useCustomPrompt: boolean;
  concurrency: number;
  reasoningEffort: '' | AIReasoningEffort;
  mimoPlan: MiMoPlan;
  supportsToolCalls: boolean;
};

type AIValidationField = 'name' | 'baseUrl' | 'apiKey' | 'model';
const AI_SAVE_FIELD_ORDER: readonly AIValidationField[] = ['name', 'baseUrl', 'apiKey', 'model'];
const AI_TEST_FIELD_ORDER: readonly AIValidationField[] = ['baseUrl', 'apiKey', 'model'];

/** 能力判定唯一来源为 aiService，避免 UI 勾选项与运行时判定漂移。 */
const isToolCallCapable = (apiType: AIApiType): boolean => isToolCallCapableApiType(apiType);

const MIMO_PLAN_ENDPOINTS: Record<MiMoPlan, string> = {
  api: 'https://api.xiaomimimo.com/v1',
  'token-plan': 'https://token-plan-cn.xiaomimimo.com/v1',
};

const DEFAULT_API_ENDPOINTS: Record<AIApiType, string> = {
  openai: 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  claude: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com',
  mimo: MIMO_PLAN_ENDPOINTS.api,
  'openai-compatible': '',
};

const createDefaultFormState = (): AIFormState => ({
  name: '',
  apiType: 'openai',
  baseUrl: DEFAULT_API_ENDPOINTS.openai,
  apiKey: '',
  model: '',
  customPrompt: '',
  useCustomPrompt: false,
  concurrency: 1,
  reasoningEffort: '',
  mimoPlan: 'api',
  supportsToolCalls: false,
});

const AI_CACHE_RETENTION_LABEL_KEYS: Record<(typeof AI_CACHE_RETENTION_OPTIONS)[number], string> = {
  7: 'aIConfigPanel.cache-retention-7-days',
  30: 'aIConfigPanel.cache-retention-30-days',
  90: 'aIConfigPanel.cache-retention-90-days',
  180: 'aIConfigPanel.cache-retention-180-days',
  365: 'aIConfigPanel.cache-retention-365-days',
  0: 'aIConfigPanel.cache-retention-never',
};

function getEndpointPlaceholder(apiType: AIApiType, mimoPlan: MiMoPlan): string {
  switch (apiType) {
    case 'openai':
    case 'openai-responses':
      return 'https://api.openai.com/v1';
    case 'claude':
      return 'https://api.anthropic.com/v1';
    case 'deepseek':
      return 'https://api.deepseek.com';
    case 'mimo':
      return MIMO_PLAN_ENDPOINTS[mimoPlan];
    case 'openai-compatible':
      return 'https://integrate.api.nvidia.com/v1/chat/completions';
    default:
      return 'https://generativelanguage.googleapis.com/v1beta';
  }
}

function getEndpointHelpText(apiType: AIApiType, t: TranslateFn): string {
  switch (apiType) {
    case 'openai-compatible':
      return t('aIConfigPanel.enter-the-full-api-endpoint-url-including-the-co');
    case 'gemini':
      return t('aIConfigPanel.only-include-the-version-prefix-v1beta-the-path');
    case 'deepseek':
      return t('aIConfigPanel.only-include-the-domain-e-g-https-api-deepseek-c');
    case 'mimo':
      return t('aIConfigPanel.only-include-up-to-v1-e-g-https-api-xiaomimimo-c');
    default:
      return t('aIConfigPanel.only-include-the-version-prefix-e-g-v1-or-v1beta');
  }
}

type ChatNumericField =
  | 'retainSessionDays'
  | 'maxToolCalls'
  | 'maxTurns'
  | 'maxNoProgressRounds'
  | 'maxReadFiles'
  | 'maxCodeReads'
  | 'maxDurationSeconds';

const buildChatNumericDrafts = (
  settings: RepositoryChatSettings,
): Record<ChatNumericField, string> => ({
  retainSessionDays: String(settings.retainSessionDays),
  maxToolCalls: String(settings.agentBudget.maxToolCalls),
  maxTurns: String(settings.agentBudget.maxTurns),
  maxNoProgressRounds: String(settings.agentBudget.maxNoProgressRounds),
  maxReadFiles: String(settings.agentBudget.maxReadFiles),
  maxCodeReads: String(settings.agentBudget.maxCodeReads),
  maxDurationSeconds: String(Math.round(settings.agentBudget.maxDurationMs / 1000)),
});

const clampInteger = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.trunc(value)));

export const AIConfigPanel: React.FC<AIConfigPanelProps> = ({ t }) => {
  const {
    aiConfigs,
    activeAIConfig,
    language,
    translationEngine,
    autoTranslateRepoDescription,
    repositoryChatSettings,
    setTranslationEngine,
    setAutoTranslateRepoDescription,
    setRepositoryChatSettings,
    addAIConfig,
    updateAIConfig,
    deleteAIConfig,
    setActiveAIConfig,
  } = useAppStore(
    useShallow((state) => ({
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      translationEngine: state.translationEngine,
      autoTranslateRepoDescription: state.autoTranslateRepoDescription,
      repositoryChatSettings: state.repositoryChatSettings,
      setTranslationEngine: state.setTranslationEngine,
      setAutoTranslateRepoDescription: state.setAutoTranslateRepoDescription,
      setRepositoryChatSettings: state.setRepositoryChatSettings,
      addAIConfig: state.addAIConfig,
      updateAIConfig: state.updateAIConfig,
      deleteAIConfig: state.deleteAIConfig,
      setActiveAIConfig: state.setActiveAIConfig,
    })),
  );

  const { toast, confirm } = useDialog();
  const tChat = i18n.getFixedT(language, 'chat');
  const [excludePersonalNotes, setExcludePersonalNotes] = useState<boolean>(() =>
    getExcludePersonalNotesFromRemoteAI(),
  );
  const [chatNumericDrafts, setChatNumericDrafts] = useState<Record<ChatNumericField, string>>(() =>
    buildChatNumericDrafts(repositoryChatSettings),
  );
  const [focusedChatNumericField, setFocusedChatNumericField] = useState<ChatNumericField | null>(
    null,
  );
  const [chatNumericFeedback, setChatNumericFeedback] = useState<
    Partial<Record<ChatNumericField, string>>
  >({});
  const {
    retainSessionDays,
    agentBudget: {
      maxToolCalls,
      maxTurns,
      maxNoProgressRounds,
      maxReadFiles,
      maxCodeReads,
      maxDurationMs,
    },
  } = repositoryChatSettings;
  useEffect(() => {
    setChatNumericDrafts({
      retainSessionDays: String(retainSessionDays),
      maxToolCalls: String(maxToolCalls),
      maxTurns: String(maxTurns),
      maxNoProgressRounds: String(maxNoProgressRounds),
      maxReadFiles: String(maxReadFiles),
      maxCodeReads: String(maxCodeReads),
      maxDurationSeconds: String(Math.round(maxDurationMs / 1000)),
    });
  }, [
    retainSessionDays,
    maxToolCalls,
    maxTurns,
    maxNoProgressRounds,
    maxReadFiles,
    maxCodeReads,
    maxDurationMs,
  ]);
  const updateChatNumericDraft = useCallback((field: ChatNumericField, raw: string) => {
    setChatNumericDrafts((prev) => ({ ...prev, [field]: raw }));
    setChatNumericFeedback((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);
  const cancelChatNumericField = useCallback(
    (field: ChatNumericField) => {
      setFocusedChatNumericField((current) => (current === field ? null : current));
      const fallback = buildChatNumericDrafts(repositoryChatSettings)[field];
      setChatNumericDrafts((prev) => ({ ...prev, [field]: fallback }));
      setChatNumericFeedback((prev) => {
        if (!prev[field]) return prev;
        const next = { ...prev };
        delete next[field];
        return next;
      });
    },
    [repositoryChatSettings],
  );
  const effectiveMaxCodeReadsCap = Math.min(12, maxReadFiles);
  const commitChatNumericField = useCallback(
    (field: ChatNumericField, parsed: number | null, meta?: DraftCommitMeta) => {
      setFocusedChatNumericField((current) => (current === field ? null : current));
      const budget = repositoryChatSettings.agentBudget;
      const clearFieldFeedback = () => {
        setChatNumericFeedback((prev) => {
          if (!prev[field]) return prev;
          const next = { ...prev };
          delete next[field];
          return next;
        });
      };
      const fieldMetaMap: Record<ChatNumericField, { label: string; min: number; max: number }> = {
        retainSessionDays: {
          label: t('aIConfigPanel.retain-local-conversations-days'),
          min: 1,
          max: 365,
        },
        maxToolCalls: {
          label: t('aIConfigPanel.maximum-tool-calls-per-turn'),
          min: 1,
          max: 48,
        },
        maxTurns: {
          label: t('aIConfigPanel.maximum-evidence-rounds'),
          min: 1,
          max: 8,
        },
        maxNoProgressRounds: {
          label: t('aIConfigPanel.maximum-consecutive-no-progress-rounds'),
          min: 1,
          max: 4,
        },
        maxReadFiles: {
          label: t('aIConfigPanel.maximum-files-read'),
          min: 1,
          max: 16,
        },
        maxCodeReads: {
          label: t('aIConfigPanel.maximum-code-files-read'),
          min: 0,
          max: Math.min(12, budget.maxReadFiles),
        },
        maxDurationSeconds: {
          label: t('aIConfigPanel.maximum-execution-time-seconds'),
          min: 15,
          max: 300,
        },
      };
      const fieldMeta = fieldMetaMap[field];
      if (parsed === null) {
        const fallback = buildChatNumericDrafts(repositoryChatSettings)[field];
        setChatNumericDrafts((prev) => ({ ...prev, [field]: fallback }));
        setChatNumericFeedback((prev) => ({
          ...prev,
          [field]: t('ai:repositoryChatBudget.feedback-invalid', {
            label: fieldMeta.label,
            min: fieldMeta.min,
            max: fieldMeta.max,
            value: fallback,
          }),
        }));
        return;
      }
      const setClampedFeedbackIfNeeded = (next: number, min: number, max: number) => {
        if (meta?.status === 'clamped' || next !== parsed) {
          setChatNumericFeedback((prev) => ({
            ...prev,
            [field]: t('ai:repositoryChatBudget.feedback-clamped', {
              label: fieldMeta.label,
              value: next,
              min,
              max,
            }),
          }));
        } else {
          clearFieldFeedback();
        }
      };
      switch (field) {
        case 'retainSessionDays': {
          const next = clampInteger(parsed, 1, 365);
          setChatNumericDrafts((prev) => ({ ...prev, retainSessionDays: String(next) }));
          setClampedFeedbackIfNeeded(next, 1, 365);
          if (next !== repositoryChatSettings.retainSessionDays) {
            setRepositoryChatSettings({ retainSessionDays: next });
          }
          break;
        }
        case 'maxToolCalls': {
          const next = clampInteger(parsed, 1, 48);
          setChatNumericDrafts((prev) => ({ ...prev, maxToolCalls: String(next) }));
          setClampedFeedbackIfNeeded(next, 1, 48);
          if (next !== budget.maxToolCalls || next !== repositoryChatSettings.maxToolsPerTurn) {
            setRepositoryChatSettings({
              maxToolsPerTurn: next,
              agentBudget: { ...budget, maxToolCalls: next },
            });
          }
          break;
        }
        case 'maxTurns': {
          const next = clampInteger(parsed, 1, 8);
          setChatNumericDrafts((prev) => ({ ...prev, maxTurns: String(next) }));
          setClampedFeedbackIfNeeded(next, 1, 8);
          if (next !== budget.maxTurns) {
            setRepositoryChatSettings({
              agentBudget: { ...budget, maxTurns: next },
            });
          }
          break;
        }
        case 'maxNoProgressRounds': {
          const next = clampInteger(parsed, 1, 4);
          setChatNumericDrafts((prev) => ({ ...prev, maxNoProgressRounds: String(next) }));
          setClampedFeedbackIfNeeded(next, 1, 4);
          if (next !== budget.maxNoProgressRounds) {
            setRepositoryChatSettings({
              agentBudget: { ...budget, maxNoProgressRounds: next },
            });
          }
          break;
        }
        case 'maxReadFiles': {
          const next = clampInteger(parsed, 1, 16);
          const nextCodeReads = Math.min(budget.maxCodeReads, next);
          setChatNumericDrafts((prev) => ({
            ...prev,
            maxReadFiles: String(next),
            maxCodeReads: String(nextCodeReads),
          }));
          setClampedFeedbackIfNeeded(next, 1, 16);
          if (next !== budget.maxReadFiles || nextCodeReads !== budget.maxCodeReads) {
            setRepositoryChatSettings({
              agentBudget: {
                ...budget,
                maxReadFiles: next,
                maxCodeReads: nextCodeReads,
              },
            });
          }
          break;
        }
        case 'maxCodeReads': {
          const maxCap = Math.min(12, budget.maxReadFiles);
          const next = clampInteger(parsed, 0, maxCap);
          setChatNumericDrafts((prev) => ({ ...prev, maxCodeReads: String(next) }));
          setClampedFeedbackIfNeeded(next, 0, maxCap);
          if (next !== budget.maxCodeReads) {
            setRepositoryChatSettings({
              agentBudget: { ...budget, maxCodeReads: next },
            });
          }
          break;
        }
        case 'maxDurationSeconds': {
          const nextSeconds = clampInteger(parsed, 15, 300);
          const nextMs = nextSeconds * 1000;
          setChatNumericDrafts((prev) => ({ ...prev, maxDurationSeconds: String(nextSeconds) }));
          setClampedFeedbackIfNeeded(nextSeconds, 15, 300);
          if (nextMs !== budget.maxDurationMs) {
            setRepositoryChatSettings({
              agentBudget: { ...budget, maxDurationMs: nextMs },
            });
          }
          break;
        }
      }
    },
    [repositoryChatSettings, setRepositoryChatSettings, t],
  );
  useEffect(() => {
    setExcludePersonalNotes(getExcludePersonalNotesFromRemoteAI());
    return subscribeAIPrivacySettings((settings) => {
      setExcludePersonalNotes(settings.excludePersonalNotesFromRemoteAI);
    });
  }, []);
  const { testingId, testingForm, testConfig, testDraft } = useAIConfigActions();
  const {
    aiCacheSettings,
    releaseSummaryCount,
    discoveryAnalysisCount,
    isClearingReleaseSummary,
    isClearingDiscoveryAnalysis,
    setReleaseSummaryPolicy,
    setDiscoveryAnalysisPolicy,
    clearReleaseSummaryCache,
    clearDiscoveryAnalysisCache,
  } = useAICacheManagement();

  const cacheBlocks = [
    {
      key: 'releaseSummary',
      checkboxId: 'release-summary-cache-enabled',
      retentionLabelId: 'release-summary-cache-retention-label',
      title: t('aIConfigPanel.release-summary-cache'),
      description: t('aIConfigPanel.release-summary-cache-desc'),
      policy: aiCacheSettings.releaseSummary,
      count: releaseSummaryCount,
      isClearing: isClearingReleaseSummary,
      onPolicyChange: setReleaseSummaryPolicy,
      confirmTitle: t('aIConfigPanel.clear-release-summary-cache-title'),
      confirmDesc: t('aIConfigPanel.clear-release-summary-cache-desc'),
      clearedMessage: t('aIConfigPanel.release-summary-cache-cleared'),
      onClear: clearReleaseSummaryCache,
    },
    {
      key: 'discoveryAnalysis',
      checkboxId: 'discovery-analysis-cache-enabled',
      retentionLabelId: 'discovery-analysis-cache-retention-label',
      title: t('aIConfigPanel.discovery-analysis-cache'),
      description: t('aIConfigPanel.discovery-analysis-cache-desc'),
      policy: aiCacheSettings.discoveryAnalysis,
      count: discoveryAnalysisCount,
      isClearing: isClearingDiscoveryAnalysis,
      onPolicyChange: setDiscoveryAnalysisPolicy,
      confirmTitle: t('aIConfigPanel.clear-discovery-analysis-cache-title'),
      confirmDesc: t('aIConfigPanel.clear-discovery-analysis-cache-desc'),
      clearedMessage: t('aIConfigPanel.discovery-analysis-cache-cleared'),
      onClear: clearDiscoveryAnalysisCache,
    },
  ];

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showCustomPrompt, setShowCustomPrompt] = useState(false);
  const [showDefaultPrompt, setShowDefaultPrompt] = useState(false);
  const [notification, setNotification] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const notificationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (notificationTimerRef.current) {
        clearTimeout(notificationTimerRef.current);
      }
    };
  }, []);

  const showNotification = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    if (notificationTimerRef.current) {
      clearTimeout(notificationTimerRef.current);
    }
    setNotification({ type, message });
    notificationTimerRef.current = setTimeout(() => setNotification(null), 3000);
  }, []);

  const [form, setForm] = useState<AIFormState>(createDefaultFormState);
  const [initialForm, setInitialForm] = useState<AIFormState>(createDefaultFormState);
  const validation = useFormValidation<AIValidationField>();
  const { clearError: clearFieldError } = validation;

  // Auto-fill baseUrl when API type changes
  const prevApiTypeRef = useRef<AIApiType>('openai');
  useEffect(() => {
    if (form.apiType !== prevApiTypeRef.current) {
      const nextDefault = DEFAULT_API_ENDPOINTS[form.apiType];
      const prevDefault = DEFAULT_API_ENDPOINTS[prevApiTypeRef.current];
      if (nextDefault) {
        if (form.baseUrl === '' || form.baseUrl === prevDefault) {
          setForm((prev) => ({ ...prev, baseUrl: nextDefault }));
          clearFieldError('baseUrl');
        }
      } else if (form.baseUrl === prevDefault) {
        // Clear baseUrl when switching to a type with no default (e.g., openai-compatible)
        setForm((prev) => ({ ...prev, baseUrl: '' }));
      }
      prevApiTypeRef.current = form.apiType;
    }
  }, [clearFieldError, form.apiType, form.baseUrl]);

  // Auto-fill baseUrl when MiMo plan changes
  const prevMimoPlanRef = useRef<MiMoPlan>('api');
  useEffect(() => {
    if (form.apiType === 'mimo' && form.mimoPlan !== prevMimoPlanRef.current) {
      const prevEndpoint = MIMO_PLAN_ENDPOINTS[prevMimoPlanRef.current];
      if (form.baseUrl === '' || form.baseUrl === prevEndpoint) {
        setForm((prev) => ({ ...prev, baseUrl: MIMO_PLAN_ENDPOINTS[form.mimoPlan] }));
        clearFieldError('baseUrl');
      }
      prevMimoPlanRef.current = form.mimoPlan;
    }
  }, [clearFieldError, form.apiType, form.baseUrl, form.mimoPlan]);

  const resetForm = () => {
    const defaults = createDefaultFormState();
    setForm(defaults);
    setInitialForm(defaults);
    validation.clearAllErrors();
    setShowForm(false);
    setEditingId(null);
    setShowCustomPrompt(false);
    setShowDefaultPrompt(false);
    prevApiTypeRef.current = 'openai';
    prevMimoPlanRef.current = 'api';
  };

  const { recordOpener, markClosing, handleCloseAutoFocus } = useModalOpenerFocus(
    showForm,
    resetForm,
  );

  const handleSave = () => {
    const fieldErrors: Partial<Record<AIValidationField, string>> = {};
    if (!form.name.trim()) fieldErrors.name = t('aIConfigPanel.enter-configuration-name');
    if (!form.baseUrl.trim()) fieldErrors.baseUrl = t('aIConfigPanel.enter-api-endpoint');
    if (!form.apiKey.trim()) fieldErrors.apiKey = t('aIConfigPanel.enter-api-key-required');
    if (!form.model.trim()) fieldErrors.model = t('aIConfigPanel.enter-model-name');

    if (Object.keys(fieldErrors).length > 0) {
      validation.setFieldErrors(fieldErrors, { fieldOrder: AI_SAVE_FIELD_ORDER });
      return;
    }

    if (editingId) {
      const existingConfig = aiConfigs.find((c) => c.id === editingId);
      if (existingConfig) {
        const updates: Partial<AIConfig> = {
          name: form.name,
          apiType: form.apiType,
          baseUrl: form.baseUrl.replace(/\/$/, ''),
          apiKey: form.apiKey,
          model: form.model,
          customPrompt: form.customPrompt || undefined,
          useCustomPrompt: form.useCustomPrompt,
          concurrency: form.concurrency,
          reasoningEffort: form.reasoningEffort || undefined,
          mimoPlan: form.apiType === 'mimo' ? form.mimoPlan : undefined,
          supportsToolCalls:
            form.supportsToolCalls && isToolCallCapable(form.apiType) ? true : undefined,
          isActive: existingConfig.isActive,
        };
        updateAIConfig(editingId, updates);
      }
    } else {
      const config: AIConfig = {
        id: Date.now().toString(),
        name: form.name,
        apiType: form.apiType,
        baseUrl: form.baseUrl.replace(/\/$/, ''),
        apiKey: form.apiKey,
        model: form.model,
        isActive: false,
        customPrompt: form.customPrompt || undefined,
        useCustomPrompt: form.useCustomPrompt,
        concurrency: form.concurrency,
        reasoningEffort: form.reasoningEffort || undefined,
        mimoPlan: form.apiType === 'mimo' ? form.mimoPlan : undefined,
        supportsToolCalls:
          form.supportsToolCalls && isToolCallCapable(form.apiType) ? true : undefined,
      };
      addAIConfig(config);
      if (!activeAIConfig) setActiveAIConfig(config.id);
      markClosing(false);
      resetForm();
      return;
    }

    markClosing(false);
    resetForm();
  };

  const handleClose = () => {
    markClosing(true);
    setShowForm(false);
  };

  const handleAdd = (opener: HTMLElement) => {
    recordOpener(opener);
    resetForm();
    setShowForm(true);
  };

  const handleEdit = (config: AIConfig, opener: HTMLElement) => {
    recordOpener(opener);
    // Sync ref to prevent auto-fill effect from overwriting loaded config
    prevApiTypeRef.current = config.apiType || 'openai';
    prevMimoPlanRef.current = config.mimoPlan || 'api';
    const loadedForm: AIFormState = {
      name: config.name,
      apiType: config.apiType || 'openai',
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      model: config.model,
      customPrompt: config.customPrompt || '',
      useCustomPrompt: config.useCustomPrompt || false,
      concurrency: config.concurrency || 1,
      reasoningEffort: config.reasoningEffort || '',
      mimoPlan: config.mimoPlan || 'api',
      supportsToolCalls: config.supportsToolCalls || false,
    };
    setForm(loadedForm);
    setInitialForm(loadedForm);
    validation.clearAllErrors();
    setEditingId(config.id);
    setShowForm(true);
    setShowCustomPrompt(config.useCustomPrompt || false);
  };

  const hasUnsavedChanges = useMemo(() => {
    if (!showForm) return false;
    return (
      form.name !== initialForm.name ||
      form.apiType !== initialForm.apiType ||
      form.baseUrl !== initialForm.baseUrl ||
      form.apiKey !== initialForm.apiKey ||
      form.model !== initialForm.model ||
      form.customPrompt !== initialForm.customPrompt ||
      form.useCustomPrompt !== initialForm.useCustomPrompt ||
      form.concurrency !== initialForm.concurrency ||
      form.reasoningEffort !== initialForm.reasoningEffort ||
      form.mimoPlan !== initialForm.mimoPlan ||
      form.supportsToolCalls !== initialForm.supportsToolCalls
    );
  }, [showForm, form, initialForm]);

  const handleTest = (config: AIConfig) => testConfig(config);

  const handleTestForm = async () => {
    const fieldErrors: Partial<Record<AIValidationField, string>> = {};
    if (!form.baseUrl.trim()) fieldErrors.baseUrl = t('aIConfigPanel.enter-api-endpoint');
    if (!form.apiKey.trim()) fieldErrors.apiKey = t('aIConfigPanel.enter-api-key-required');
    if (!form.model.trim()) fieldErrors.model = t('aIConfigPanel.enter-model-name');

    if (Object.keys(fieldErrors).length > 0) {
      validation.setFieldErrors(fieldErrors, { fieldOrder: AI_TEST_FIELD_ORDER });
      return;
    }
    await testDraft({
      id: '' as string,
      name: form.name || 'Test',
      apiType: form.apiType,
      baseUrl: form.baseUrl.replace(/\/$/, ''),
      apiKey: form.apiKey,
      model: form.model,
      isActive: false,
      customPrompt: form.customPrompt || undefined,
      useCustomPrompt: form.useCustomPrompt,
      concurrency: form.concurrency,
      reasoningEffort: form.reasoningEffort || undefined,
    });
  };

  const defaultPrompt = useMemo(() => {
    if (resolvePromptTemplateLang(language) === 'zh') {
      return `请分析以下GitHub仓库信息，并只输出合法JSON对象。不要输出思考过程、Markdown、代码块标记、解释或任何额外文本。

要求：
- summary：中文概述，说明仓库的主要功能和用途，不超过50字。
  禁止出现“我们被要求”“只输出JSON”“根据仓库信息”“summary/tags/platforms”等提示词复述。
- tags：3-5个中文应用类型标签，请优先从提供的分类中选择。
{CATEGORIES_INFO}
- platforms：只能从 ["mac","windows","linux","ios","android","docker","web","cli"] 中选择；无法判断则为 []。

输出格式：
{
  "summary": "中文概述",
  "tags": ["标签1", "标签2", "标签3"],
  "platforms": ["web", "cli"]
}

平台线索：
Dockerfile/docker-compose=docker；CLI/命令行/终端=cli；浏览器/前端/API=web；iOS/Swift/Xcode=ios；Android/Kotlin/Gradle=android；macOS/Homebrew=mac；Windows/.exe/MSI=windows；Linux/systemd/apt=linux。

仓库信息：
{REPO_INFO}`;
    } else if (language === 'en') {
      return `Please analyze the following GitHub repository information and only output a valid JSON object. Do not output thinking process, Markdown, code block markers, explanations, or any extra text.

Requirements:
- summary: A concise English overview explaining the main functionality and purpose, no more than 50 words.
  Do not include prompt restatements such as "asked to", "only output JSON", "based on repository information", or "summary/tags/platforms".
- tags: 3-5 English application type tags, please prioritize from the provided categories.
{CATEGORIES_INFO}
- platforms: Must only choose from ["mac","windows","linux","ios","android","docker","web","cli"]; use [] if unable to determine.

Output format:
{
  "summary": "English overview",
  "tags": ["tag1", "tag2", "tag3"],
  "platforms": ["web", "cli"]
}

Platform hints:
Dockerfile/docker-compose=docker; CLI/command-line/terminal=cli; browser/frontend/API=web; iOS/Swift/Xcode=ios; Android/Kotlin/Gradle=android; macOS/Homebrew=mac; Windows/.exe/MSI=windows; Linux/systemd/apt=linux.

Repository information:
{REPO_INFO}`;
    }

    return `Please analyze the following GitHub repository information and only output a valid JSON object. Do not output thinking process, Markdown, code block markers, explanations, or any extra text.

Requirements:
- summary: A concise overview explaining the main functionality and purpose, no more than 50 words.
  Do not include prompt restatements such as "asked to", "only output JSON", "based on repository information", or "summary/tags/platforms".
- tags: 3-5 application type tags, please prioritize from the provided categories.
{CATEGORIES_INFO}
- platforms: Must only choose from ["mac","windows","linux","ios","android","docker","web","cli"]; use [] if unable to determine.

Output format:
{
  "summary": "overview",
  "tags": ["tag1", "tag2", "tag3"],
  "platforms": ["web", "cli"]
}

Platform hints:
Dockerfile/docker-compose=docker; CLI/command-line/terminal=cli; browser/frontend/API=web; iOS/Swift/Xcode=ios; Android/Kotlin/Gradle=android; macOS/Homebrew=mac; Windows/.exe/MSI=windows; Linux/systemd/apt=linux.

Repository information:
{REPO_INFO}`;
  }, [language]);

  const isCustomPromptModified = useMemo(() => {
    return form.customPrompt.trim() !== '' && form.customPrompt !== defaultPrompt;
  }, [form.customPrompt, defaultPrompt]);

  const isCustomPromptSameAsDefault = useMemo(() => {
    return form.customPrompt === defaultPrompt;
  }, [form.customPrompt, defaultPrompt]);

  const handleUseCustomPromptChange = useCallback(
    (checked: boolean) => {
      setForm((prev) => {
        const newCustomPrompt =
          checked && prev.customPrompt.trim() === '' ? defaultPrompt : prev.customPrompt;
        return {
          ...prev,
          useCustomPrompt: checked,
          customPrompt: newCustomPrompt,
        };
      });

      if (checked) {
        setShowCustomPrompt(true);
        setShowDefaultPrompt(false);
        if (form.customPrompt.trim() === '') {
          showNotification('info', t('aIConfigPanel.default-prompt-auto-filled-you-can-modify-it'));
        }
      } else {
        setShowCustomPrompt(false);
      }
    },
    [defaultPrompt, form.customPrompt, showNotification, t],
  );

  const handleToggleDefaultPrompt = useCallback(() => {
    if (showCustomPrompt) {
      showNotification('info', t('aIConfigPanel.please-close-the-custom-prompt-editor-first'));
      return;
    }
    setShowDefaultPrompt((prev) => !prev);
  }, [showCustomPrompt, showNotification, t]);

  const handleRestoreDefaultPrompt = useCallback(async () => {
    if (isCustomPromptSameAsDefault) {
      showNotification('info', t('aIConfigPanel.current-prompt-is-already-the-default'));
      return;
    }

    if (isCustomPromptModified) {
      const confirmed = await confirm(
        t('aIConfigPanel.restore-default-prompt'),
        t('aIConfigPanel.this-will-overwrite-your-current-changes'),
        { type: 'warning' },
      );
      if (!confirmed) return;
    }

    setForm((prev) => ({ ...prev, customPrompt: defaultPrompt }));
    showNotification('success', t('aIConfigPanel.default-prompt-restored'));
  }, [
    defaultPrompt,
    isCustomPromptModified,
    isCustomPromptSameAsDefault,
    showNotification,
    t,
    confirm,
  ]);

  return (
    <SettingsPageStack>
      <Modal
        isOpen={showForm}
        onClose={handleClose}
        hasUnsavedChanges={hasUnsavedChanges}
        closeDisabled={testingForm}
        onCloseAutoFocus={handleCloseAutoFocus}
        title={
          editingId
            ? t('aIConfigPanel.edit-ai-configuration')
            : t('aIConfigPanel.add-ai-configuration')
        }
        maxWidth="max-w-3xl"
        scrollable
        footer={({ requestClose }) => (
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={requestClose}
              disabled={testingForm}
            >
              <X className="size-4" />
              <span>{t('aIConfigPanel.cancel')}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={handleTestForm}
              disabled={testingForm}
            >
              {testingForm ? (
                <RefreshCw className="size-4 animate-spin" />
              ) : (
                <Plug className="size-4" />
              )}
              <span>{t('aIConfigPanel.test-connection')}</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={handleSave}
              disabled={testingForm}
            >
              <Save className="size-4" />
              <span>{t('aIConfigPanel.save')}</span>
            </Button>
          </div>
        )}
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <FormField
            id="ai-config-name"
            label={t('aIConfigPanel.configuration-name')}
            required
            error={validation.errors.name}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('name')}
                type="text"
                value={form.name}
                onChange={(e) => {
                  validation.clearError('name');
                  setForm((prev) => ({ ...prev, name: e.target.value }));
                }}
                placeholder={t('aIConfigPanel.e-g-openai-gpt-4')}
              />
            )}
          </FormField>

          <FormField labelId="ai-api-type-label" label={t('aIConfigPanel.api-format')} required>
            <Select
              value={form.apiType}
              onValueChange={(value) =>
                setForm((prev) => ({ ...prev, apiType: value as AIApiType }))
              }
            >
              <SelectTrigger aria-labelledby="ai-api-type-label" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai">OpenAI (Chat Completions)</SelectItem>
                <SelectItem value="openai-responses">OpenAI (Responses)</SelectItem>
                <SelectItem value="claude">Claude</SelectItem>
                <SelectItem value="gemini">Gemini</SelectItem>
                <SelectItem value="deepseek">DeepSeek</SelectItem>
                <SelectItem value="mimo">Xiaomi MiMo</SelectItem>
                <SelectItem value="openai-compatible">
                  OpenAI Compatible (Custom Endpoint)
                </SelectItem>
              </SelectContent>
            </Select>
          </FormField>

          {form.apiType === 'mimo' && (
            <FormField
              labelId="ai-mimo-plan-label"
              label={t('aIConfigPanel.mimo-channel')}
              required
              hint={
                form.mimoPlan === 'api'
                  ? t('aIConfigPanel.api-key-starts-with-sk-endpoint-api-xiaomimimo-c')
                  : t('aIConfigPanel.api-key-starts-with-tp-endpoint-token-plan-cn-xi')
              }
            >
              <Select
                value={form.mimoPlan}
                onValueChange={(value) =>
                  setForm((prev) => ({ ...prev, mimoPlan: value as MiMoPlan }))
                }
              >
                <SelectTrigger aria-labelledby="ai-mimo-plan-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="api">{t('aIConfigPanel.api-pay-as-you-go')}</SelectItem>
                  <SelectItem value="token-plan">
                    {t('aIConfigPanel.token-plan-subscription')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </FormField>
          )}

          <div>
            <FormField
              id="ai-base-url"
              label={t('aIConfigPanel.api-endpoint')}
              required
              hint={getEndpointHelpText(form.apiType, t)}
              error={validation.errors.baseUrl}
            >
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  ref={validation.registerField('baseUrl')}
                  type="url"
                  value={form.baseUrl}
                  onChange={(e) => {
                    validation.clearError('baseUrl');
                    setForm((prev) => ({ ...prev, baseUrl: e.target.value }));
                  }}
                  placeholder={getEndpointPlaceholder(form.apiType, form.mimoPlan)}
                />
              )}
            </FormField>
            {form.baseUrl && (
              <p className="mt-1 text-label-sm text-tertiary">
                {t('aIConfigPanel.final-request-url')}
                <span className="font-mono break-all text-secondary">
                  {buildFinalApiUrl(form.baseUrl, form.apiType)}
                </span>
              </p>
            )}
          </div>

          <FormField
            id="ai-api-key"
            label={t('aIConfigPanel.api-key')}
            required
            error={validation.errors.apiKey}
          >
            {(fieldProps) => (
              <PasswordInput
                {...fieldProps}
                ref={validation.registerField('apiKey')}
                autoComplete="new-password"
                value={form.apiKey}
                onChange={(e) => {
                  validation.clearError('apiKey');
                  setForm((prev) => ({ ...prev, apiKey: e.target.value }));
                }}
                placeholder={t('aIConfigPanel.enter-api-key')}
              />
            )}
          </FormField>

          <FormField
            id="ai-model-name"
            label={t('aIConfigPanel.model-name')}
            required
            error={validation.errors.model}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('model')}
                type="text"
                value={form.model}
                onChange={(e) => {
                  validation.clearError('model');
                  setForm((prev) => ({ ...prev, model: e.target.value }));
                }}
                placeholder="gpt-4"
              />
            )}
          </FormField>

          <div>
            <label
              id="ai-concurrency-label"
              className="mb-1.5 block text-label font-medium text-foreground"
            >
              {t('aIConfigPanel.concurrency')}
            </label>
            <SliderInput
              value={form.concurrency}
              label={t('aIConfigPanel.concurrency')}
              onChange={(v) => setForm((prev) => ({ ...prev, concurrency: v }))}
              min={1}
              max={10}
              showMarks={false}
            />
            <p className="mt-1.5 text-label-sm text-secondary">
              {t('aIConfigPanel.number-of-repositories-to-analyze-simultaneously')}
            </p>
          </div>

          <div>
            <label
              id="ai-reasoning-effort-label"
              className="mb-1.5 block text-label font-medium text-foreground"
            >
              {t('aIConfigPanel.reasoning-effort')}
            </label>
            <Select
              value={form.reasoningEffort || 'default'}
              onValueChange={(value) =>
                setForm((prev) => ({
                  ...prev,
                  reasoningEffort: value === 'default' ? '' : (value as AIReasoningEffort),
                }))
              }
            >
              <SelectTrigger aria-labelledby="ai-reasoning-effort-label" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t('aIConfigPanel.default-do-not-send')}</SelectItem>
                <SelectItem value="none">{t('aIConfigPanel.none-no-reasoning')}</SelectItem>
                <SelectItem value="low">{t('aIConfigPanel.low-quick-response')}</SelectItem>
                <SelectItem value="medium">{t('aIConfigPanel.medium-balanced')}</SelectItem>
                <SelectItem value="high">{t('aIConfigPanel.high-deep-reasoning')}</SelectItem>
                <SelectItem value="xhigh">{t('aIConfigPanel.xhigh-deepest-reasoning')}</SelectItem>
              </SelectContent>
            </Select>
            <p className="mt-1.5 text-label-sm text-secondary">
              {t('aIConfigPanel.only-applies-to-openai-compatible-apis-leave-emp')}
            </p>
          </div>

          {isToolCallCapable(form.apiType) && (
            <div className="md:col-span-2">
              <label
                htmlFor="ai-config-supports-tool-calls"
                className="flex cursor-pointer items-start gap-2.5 text-label text-foreground"
              >
                <Checkbox
                  id="ai-config-supports-tool-calls"
                  checked={form.supportsToolCalls}
                  onCheckedChange={(checked) =>
                    setForm((prev) => ({ ...prev, supportsToolCalls: checked === true }))
                  }
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">
                    {t('aIConfigPanel.supports-tool-calling-function-calling')}
                  </span>
                  <span className="mt-0.5 block text-label-sm text-secondary">
                    {t('aIConfigPanel.lets-repository-chat-use-the-experimental-tool-l')}
                  </span>
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="mt-5 space-y-3 border-t border-subtle pt-4">
          {notification && (
            <SettingsNotice
              role={notification.type === 'error' ? 'alert' : 'status'}
              tone={
                notification.type === 'success'
                  ? 'success'
                  : notification.type === 'error'
                    ? 'destructive'
                    : 'neutral'
              }
              icon={notification.type === 'error' ? <CircleAlert /> : undefined}
            >
              {notification.message}
            </SettingsNotice>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="ai-use-custom-prompt"
                  aria-labelledby="ai-use-custom-prompt-label"
                  checked={form.useCustomPrompt}
                  onCheckedChange={(checked) => handleUseCustomPromptChange(checked === true)}
                />
                <span
                  id="ai-use-custom-prompt-label"
                  className="cursor-pointer text-label font-medium text-foreground"
                  onClick={() => handleUseCustomPromptChange(!form.useCustomPrompt)}
                >
                  {t('aIConfigPanel.use-custom-prompt')}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleToggleDefaultPrompt}
                disabled={showCustomPrompt}
                className="text-secondary"
              >
                {showDefaultPrompt ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                <span>
                  {showDefaultPrompt
                    ? t('aIConfigPanel.hide-default-prompt')
                    : t('aIConfigPanel.view-default-prompt')}
                </span>
              </Button>
            </div>
            {form.useCustomPrompt && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleRestoreDefaultPrompt}
                className="text-secondary"
              >
                {t('aIConfigPanel.restore-default-prompt-2')}
              </Button>
            )}
          </div>

          {showDefaultPrompt && !showCustomPrompt && (
            <div>
              <label className="mb-1.5 block text-label-sm font-medium text-tertiary">
                {t('aIConfigPanel.default-prompt-read-only')}
              </label>
              <pre className="max-h-64 w-full overflow-auto whitespace-pre-wrap rounded-md bg-sunken px-3 py-2.5 font-mono text-mono-ui text-secondary shadow-elev-0">
                {defaultPrompt}
              </pre>
            </div>
          )}

          {showCustomPrompt && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="ai-custom-prompt"
                  className="block text-label-sm font-medium text-secondary"
                >
                  {t('aIConfigPanel.custom-prompt')}
                  {isCustomPromptModified && (
                    <span className="ml-1.5 text-tertiary">({t('aIConfigPanel.modified')})</span>
                  )}
                  {isCustomPromptSameAsDefault && (
                    <span className="ml-1.5 text-tertiary">({t('aIConfigPanel.default')})</span>
                  )}
                </label>
                <span className="text-label-sm text-tertiary tabular-nums">
                  {form.customPrompt.length} {t('aIConfigPanel.characters')}
                </span>
              </div>
              <Textarea
                id="ai-custom-prompt"
                value={form.customPrompt}
                onChange={(e) => setForm((prev) => ({ ...prev, customPrompt: e.target.value }))}
                rows={10}
                className="font-mono text-mono-ui"
                placeholder={t('aIConfigPanel.enter-custom-prompt-here')}
              />
            </div>
          )}
        </div>
      </Modal>

      <SettingsConfigList
        title={t('aIConfigPanel.active-ai-configuration')}
        titleId="active-ai-config-heading"
        items={aiConfigs}
        activeId={activeAIConfig}
        onSelect={setActiveAIConfig}
        radioIdPrefix="active-ai"
        getItemAriaLabel={(config) => config.name || t('aIConfigPanel.ai-configuration')}
        renderItemContent={(config) => (
          <>
            <SettingsSubheading className="flex flex-wrap items-center gap-2">
              <span className="truncate">{config.name}</span>
              {config.useCustomPrompt && (
                <span className="inline-flex items-center gap-1 rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption text-secondary">
                  <MessageSquare className="size-3" />
                  {t('aIConfigPanel.custom-prompt')}
                </span>
              )}
            </SettingsSubheading>
            <p className="mt-px truncate text-label-sm text-secondary">
              {(config.apiType || 'openai').toUpperCase()} • {config.baseUrl} • {config.model} •{' '}
              {t('aIConfigPanel.concurrency')}: {config.concurrency || 1}
              {config.reasoningEffort ? ` • reasoning: ${config.reasoningEffort}` : ''}
            </p>
            {(config.apiKeyStatus === 'decrypt_failed' || config.apiKeyStatus === 'empty') && (
              <p className="mt-1 text-label-sm text-warning">
                {t('aIConfigPanel.the-stored-api-key-could-not-be-decrypted-or-is')}
              </p>
            )}
          </>
        )}
        testingId={testingId}
        showCancel={showForm}
        labels={{
          add: t('aIConfigPanel.add-ai-config'),
          cancel: t('aIConfigPanel.cancel'),
          test: t('aIConfigPanel.test-connection'),
          edit: t('aIConfigPanel.edit'),
          delete: t('aIConfigPanel.delete'),
        }}
        emptyState={{
          icon: <Bot className="size-10 text-tertiary stroke-[1.5]" aria-hidden="true" />,
          title: t('aIConfigPanel.no-ai-services-configured-yet'),
          description: t('aIConfigPanel.click-the-button-above-to-add-ai-configuration'),
        }}
        onAdd={handleAdd}
        onCancel={() => {
          markClosing(false);
          resetForm();
        }}
        onTest={handleTest}
        onEdit={handleEdit}
        onDelete={async (config) => {
          const confirmed = await confirm(
            t('aIConfigPanel.delete-ai-configuration'),
            t('aIConfigPanel.this-action-cannot-be-undone'),
            { type: 'danger', confirmText: t('aIConfigPanel.delete') },
          );
          if (confirmed) {
            if (config.id) {
              if (repositoryChatSettings.chatConfigId === config.id)
                setRepositoryChatSettings({ chatConfigId: null });
              deleteAIConfig(config.id);
            } else {
              toast(t('aIConfigPanel.delete-failed-invalid-config-id'), 'error');
            }
          }
        }}
      />

      <SettingsSection
        title={t('aIConfigPanel.repository-chat')}
        titleId="repository-chat-settings-heading"
        description={t('aIConfigPanel.reads-pinned-source-on-demand-and-keeps-local-co')}
      >
        <SettingsCard>
          <SettingsRow
            icon={<MessageSquare />}
            title={
              <label htmlFor="repository-chat-enabled" className="cursor-pointer">
                {t('aIConfigPanel.enable-repository-chat')}
              </label>
            }
          >
            <Switch
              id="repository-chat-enabled"
              aria-label={t('aIConfigPanel.enable-repository-chat')}
              checked={repositoryChatSettings.enabled}
              onCheckedChange={(checked) => setRepositoryChatSettings({ enabled: checked })}
            />
          </SettingsRow>
          <SettingsDivider />
          <div className="grid gap-4 px-3.5 py-3.5 md:grid-cols-2">
            <div>
              <label
                id="repository-chat-model-label"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.chat-model')}
              </label>
              <Select
                value={repositoryChatSettings.chatConfigId ?? '__active__'}
                onValueChange={(value) =>
                  setRepositoryChatSettings({ chatConfigId: value === '__active__' ? null : value })
                }
              >
                <SelectTrigger aria-labelledby="repository-chat-model-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__active__">
                    {t('aIConfigPanel.use-active-ai-configuration')}
                  </SelectItem>
                  {aiConfigs.map((config) => (
                    <SelectItem key={config.id} value={config.id}>
                      {config.name} · {config.model}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-label-sm text-secondary">
                {t('aIConfigPanel.only-the-configuration-id-is-saved-no-api-key-ba')}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('retainSessionDays')}
              onBlur={() =>
                setFocusedChatNumericField((current) =>
                  current === 'retainSessionDays' ? null : current,
                )
              }
            >
              <label
                htmlFor="repository-chat-retention-days"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.retain-local-conversations-days')}
              </label>
              <NumberInput
                id="repository-chat-retention-days"
                min={1}
                max={365}
                draftValue={chatNumericDrafts.retainSessionDays}
                onDraftChange={(raw) => updateChatNumericDraft('retainSessionDays', raw)}
                onDraftCommit={(parsed, meta) =>
                  commitChatNumericField('retainSessionDays', parsed, meta)
                }
                onDraftCancel={() => cancelChatNumericField('retainSessionDays')}
                aria-describedby="repository-chat-retention-days-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-retention-days-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.retainSessionDays
                    ? 'text-warning'
                    : focusedChatNumericField === 'retainSessionDays'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.retainSessionDays
                  ? chatNumericFeedback.retainSessionDays
                  : focusedChatNumericField === 'retainSessionDays'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-days', { min: 1, max: 365 })}`
                    : `${t('ai:repositoryChatBudget.range-days', { min: 1, max: 365 })} · ${t('aIConfigPanel.deleting-an-individual-conversation-always-takes')}`}
              </p>
            </div>
            <div>
              <label
                id="repository-chat-task-depth-label"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {tChat('repositoryChatSheet.task-depth')}
              </label>
              <Select
                value={repositoryChatSettings.taskDepth}
                onValueChange={(value) =>
                  setRepositoryChatSettings({ taskDepth: value as RepositoryChatTaskDepth })
                }
              >
                <SelectTrigger
                  aria-labelledby="repository-chat-task-depth-label"
                  className="w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="quick">{tChat('repositoryChatSheet.depth-quick')}</SelectItem>
                  <SelectItem value="default">
                    {tChat('repositoryChatSheet.depth-default')}
                  </SelectItem>
                  <SelectItem value="deep">{tChat('repositoryChatSheet.depth-deep')}</SelectItem>
                  <SelectItem value="unlimited">
                    {tChat('repositoryChatSheet.depth-unlimited')}
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-label-sm text-secondary">
                {tChat('repositoryChatSheet.task-depth-controls-retrieval-rounds-and-read-sc')}
              </p>
            </div>
          </div>
          <SettingsDivider />
          <SettingsRow
            icon={<ShieldCheck aria-hidden="true" />}
            title={
              <label htmlFor="ai-privacy-exclude-personal-notes" className="cursor-pointer">
                {t('ai:privacy.exclude-personal-notes-title')}
              </label>
            }
            description={t('ai:privacy.exclude-personal-notes-desc')}
          >
            <Switch
              id="ai-privacy-exclude-personal-notes"
              aria-label={t('ai:privacy.exclude-personal-notes-title')}
              checked={excludePersonalNotes}
              onCheckedChange={(checked) => {
                setExcludePersonalNotesFromRemoteAI(checked);
                setExcludePersonalNotes(checked);
              }}
            />
          </SettingsRow>
        </SettingsCard>
        <SettingsDisclosure
          title={t('aIConfigPanel.advanced-settings')}
          description={t('aIConfigPanel.used-by-the-chat-window-when-task-depth-is-defau')}
        >
          <div className="grid gap-4 md:grid-cols-2">
            <label
              htmlFor="repository-chat-web-tools"
              className="flex cursor-pointer items-start justify-between gap-3 text-label text-foreground"
            >
              <span>
                <span className="font-medium">
                  {t('aIConfigPanel.external-web-search-and-fetch')}
                </span>
                <span className="mt-0.5 block text-label-sm text-secondary">
                  {t('aIConfigPanel.disabled-by-default-the-current-version-does-not')}
                </span>
              </span>
              <Switch
                id="repository-chat-web-tools"
                checked={repositoryChatSettings.enableWebTools}
                onCheckedChange={(checked) =>
                  setRepositoryChatSettings({ enableWebTools: checked })
                }
                className="mt-0.5"
              />
            </label>
            <label
              htmlFor="repository-chat-agent-loop"
              className="flex cursor-pointer items-start justify-between gap-3 text-label text-foreground"
            >
              <span>
                <span className="font-medium">
                  {t('aIConfigPanel.tool-loop-mode-experimental')}
                </span>
                <span className="mt-0.5 block text-label-sm text-secondary">
                  {t('aIConfigPanel.evidence-gathering-is-driven-by-native-function')}
                </span>
              </span>
              <Switch
                id="repository-chat-agent-loop"
                checked={repositoryChatSettings.enableAgentToolLoop}
                onCheckedChange={(checked) =>
                  setRepositoryChatSettings({ enableAgentToolLoop: checked })
                }
                className="mt-0.5"
              />
            </label>
            <label
              htmlFor="repository-chat-fast-path"
              className="flex cursor-pointer items-start justify-between gap-3 text-label text-foreground"
            >
              <span>
                <span className="font-medium">{t('aIConfigPanel.readme-fast-path')}</span>
                <span className="mt-0.5 block text-label-sm text-secondary">
                  {t('aIConfigPanel.for-simple-usage-overview-or-deployment-questions-ans')}
                </span>
              </span>
              <Switch
                id="repository-chat-fast-path"
                checked={repositoryChatSettings.fastPath}
                onCheckedChange={(checked) => setRepositoryChatSettings({ fastPath: checked })}
                className="mt-0.5"
              />
            </label>
            <div>
              <label
                id="repository-chat-streaming-label"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.streaming-answers')}
              </label>
              <Select
                value={repositoryChatSettings.streamingMode}
                onValueChange={(value) =>
                  setRepositoryChatSettings({ streamingMode: value === 'off' ? 'off' : 'auto' })
                }
              >
                <SelectTrigger aria-labelledby="repository-chat-streaming-label" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    {t('aIConfigPanel.auto-falls-back-to-full-response-when-unsupporte')}
                  </SelectItem>
                  <SelectItem value="off">{t('aIConfigPanel.off')}</SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1.5 text-label-sm text-secondary">
                {t('aIConfigPanel.applies-to-the-final-answer-only-retrieval-still')}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('maxToolCalls')}
              onBlur={() =>
                setFocusedChatNumericField((current) =>
                  current === 'maxToolCalls' ? null : current,
                )
              }
            >
              <label
                htmlFor="repository-chat-tool-limit"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.maximum-tool-calls-per-turn')}
              </label>
              <NumberInput
                id="repository-chat-tool-limit"
                min={1}
                max={48}
                draftValue={chatNumericDrafts.maxToolCalls}
                onDraftChange={(raw) => updateChatNumericDraft('maxToolCalls', raw)}
                onDraftCommit={(parsed, meta) =>
                  commitChatNumericField('maxToolCalls', parsed, meta)
                }
                onDraftCancel={() => cancelChatNumericField('maxToolCalls')}
                aria-describedby="repository-chat-tool-limit-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-tool-limit-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.maxToolCalls
                    ? 'text-warning'
                    : focusedChatNumericField === 'maxToolCalls'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.maxToolCalls
                  ? chatNumericFeedback.maxToolCalls
                  : focusedChatNumericField === 'maxToolCalls'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-plain', { min: 1, max: 48 })}`
                    : `${t('ai:repositoryChatBudget.range-plain', { min: 1, max: 48 })} · ${t('aIConfigPanel.limits-all-read-only-tool-calls-to-prevent-unbou')}`}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('maxTurns')}
              onBlur={() =>
                setFocusedChatNumericField((current) => (current === 'maxTurns' ? null : current))
              }
            >
              <label
                htmlFor="repository-chat-turn-limit"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.maximum-evidence-rounds')}
              </label>
              <NumberInput
                id="repository-chat-turn-limit"
                min={1}
                max={8}
                draftValue={chatNumericDrafts.maxTurns}
                onDraftChange={(raw) => updateChatNumericDraft('maxTurns', raw)}
                onDraftCommit={(parsed, meta) => commitChatNumericField('maxTurns', parsed, meta)}
                onDraftCancel={() => cancelChatNumericField('maxTurns')}
                aria-describedby="repository-chat-turn-limit-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-turn-limit-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.maxTurns
                    ? 'text-warning'
                    : focusedChatNumericField === 'maxTurns'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.maxTurns
                  ? chatNumericFeedback.maxTurns
                  : focusedChatNumericField === 'maxTurns'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-plain', { min: 1, max: 8 })}`
                    : t('ai:repositoryChatBudget.range-plain', { min: 1, max: 8 })}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('maxNoProgressRounds')}
              onBlur={() =>
                setFocusedChatNumericField((current) =>
                  current === 'maxNoProgressRounds' ? null : current,
                )
              }
            >
              <label
                htmlFor="repository-chat-no-progress-limit"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.maximum-consecutive-no-progress-rounds')}
              </label>
              <NumberInput
                id="repository-chat-no-progress-limit"
                min={1}
                max={4}
                draftValue={chatNumericDrafts.maxNoProgressRounds}
                onDraftChange={(raw) => updateChatNumericDraft('maxNoProgressRounds', raw)}
                onDraftCommit={(parsed, meta) =>
                  commitChatNumericField('maxNoProgressRounds', parsed, meta)
                }
                onDraftCancel={() => cancelChatNumericField('maxNoProgressRounds')}
                aria-describedby="repository-chat-no-progress-limit-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-no-progress-limit-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.maxNoProgressRounds
                    ? 'text-warning'
                    : focusedChatNumericField === 'maxNoProgressRounds'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.maxNoProgressRounds
                  ? chatNumericFeedback.maxNoProgressRounds
                  : focusedChatNumericField === 'maxNoProgressRounds'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-plain', { min: 1, max: 4 })}`
                    : `${t('ai:repositoryChatBudget.range-plain', { min: 1, max: 4 })} · ${t('aIConfigPanel.stops-repeated-retrieval-after-consecutive-round')}`}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('maxReadFiles')}
              onBlur={() =>
                setFocusedChatNumericField((current) =>
                  current === 'maxReadFiles' ? null : current,
                )
              }
            >
              <label
                htmlFor="repository-chat-read-limit"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.maximum-files-read')}
              </label>
              <NumberInput
                id="repository-chat-read-limit"
                min={1}
                max={16}
                draftValue={chatNumericDrafts.maxReadFiles}
                onDraftChange={(raw) => updateChatNumericDraft('maxReadFiles', raw)}
                onDraftCommit={(parsed, meta) =>
                  commitChatNumericField('maxReadFiles', parsed, meta)
                }
                onDraftCancel={() => cancelChatNumericField('maxReadFiles')}
                aria-describedby="repository-chat-read-limit-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-read-limit-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.maxReadFiles
                    ? 'text-warning'
                    : focusedChatNumericField === 'maxReadFiles'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.maxReadFiles
                  ? chatNumericFeedback.maxReadFiles
                  : focusedChatNumericField === 'maxReadFiles'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-plain', { min: 1, max: 16 })}`
                    : t('ai:repositoryChatBudget.range-plain', { min: 1, max: 16 })}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('maxCodeReads')}
              onBlur={() =>
                setFocusedChatNumericField((current) =>
                  current === 'maxCodeReads' ? null : current,
                )
              }
            >
              <label
                htmlFor="repository-chat-code-read-limit"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.maximum-code-files-read')}
              </label>
              <NumberInput
                id="repository-chat-code-read-limit"
                min={0}
                max={effectiveMaxCodeReadsCap}
                draftValue={chatNumericDrafts.maxCodeReads}
                onDraftChange={(raw) => updateChatNumericDraft('maxCodeReads', raw)}
                onDraftCommit={(parsed, meta) =>
                  commitChatNumericField('maxCodeReads', parsed, meta)
                }
                onDraftCancel={() => cancelChatNumericField('maxCodeReads')}
                aria-describedby="repository-chat-code-read-limit-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-code-read-limit-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.maxCodeReads
                    ? 'text-warning'
                    : focusedChatNumericField === 'maxCodeReads'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.maxCodeReads
                  ? chatNumericFeedback.maxCodeReads
                  : focusedChatNumericField === 'maxCodeReads'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-code-reads', { min: 0, max: 12, currentMax: effectiveMaxCodeReadsCap })}`
                    : `${t('ai:repositoryChatBudget.range-code-reads', { min: 0, max: 12, currentMax: effectiveMaxCodeReadsCap })} · ${t('aIConfigPanel.code-is-read-only-when-documentation-evidence-is')}`}
              </p>
            </div>
            <div
              onFocus={() => setFocusedChatNumericField('maxDurationSeconds')}
              onBlur={() =>
                setFocusedChatNumericField((current) =>
                  current === 'maxDurationSeconds' ? null : current,
                )
              }
            >
              <label
                htmlFor="repository-chat-duration-limit"
                className="mb-1.5 block text-label font-medium text-foreground"
              >
                {t('aIConfigPanel.maximum-execution-time-seconds')}
              </label>
              <NumberInput
                id="repository-chat-duration-limit"
                min={15}
                max={300}
                draftValue={chatNumericDrafts.maxDurationSeconds}
                onDraftChange={(raw) => updateChatNumericDraft('maxDurationSeconds', raw)}
                onDraftCommit={(parsed, meta) =>
                  commitChatNumericField('maxDurationSeconds', parsed, meta)
                }
                onDraftCancel={() => cancelChatNumericField('maxDurationSeconds')}
                aria-describedby="repository-chat-duration-limit-hint"
                className="tabular-nums"
              />
              <p
                id="repository-chat-duration-limit-hint"
                aria-live="polite"
                className={`mt-1.5 text-label-sm ${
                  chatNumericFeedback.maxDurationSeconds
                    ? 'text-warning'
                    : focusedChatNumericField === 'maxDurationSeconds'
                      ? 'text-primary'
                      : 'text-secondary'
                }`}
              >
                {chatNumericFeedback.maxDurationSeconds
                  ? chatNumericFeedback.maxDurationSeconds
                  : focusedChatNumericField === 'maxDurationSeconds'
                    ? `${t('ai:repositoryChatBudget.commit-hint')} · ${t('ai:repositoryChatBudget.range-seconds', { min: 15, max: 300 })}`
                    : t('ai:repositoryChatBudget.range-seconds', { min: 15, max: 300 })}
              </p>
            </div>
          </div>
        </SettingsDisclosure>
      </SettingsSection>

      <SettingsSection title={t('aIConfigPanel.translation-engine')}>
        <SettingsCard>
          <div className="px-3.5 py-3">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  id="translation-engine-label"
                  className="mb-1.5 flex items-center gap-2 text-label font-medium text-foreground"
                >
                  <Languages className="size-4 text-tertiary" aria-hidden="true" />
                  <span>{t('aIConfigPanel.engine-used-for-readme-document-translation')}</span>
                </label>
                <Select
                  value={translationEngine}
                  onValueChange={(value) => setTranslationEngine(value as TranslationEngine)}
                >
                  <SelectTrigger aria-labelledby="translation-engine-label" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="microsoft">
                      {t('aIConfigPanel.microsoft-translate-free')}
                    </SelectItem>
                    <SelectItem value="google">
                      {t('aIConfigPanel.google-translate-free')}
                    </SelectItem>
                    <SelectItem value="ai">
                      {t('aIConfigPanel.ai-translation-uses-the-active-ai-configuration')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <p className="self-end pb-1 text-label-sm text-secondary">
                {translationEngine === 'ai'
                  ? t('aIConfigPanel.ai-translation-usually-has-higher-quality-but-is')
                  : translationEngine === 'google'
                    ? t('aIConfigPanel.free-google-endpoint-no-configuration-needed-may')
                    : t('aIConfigPanel.free-microsoft-edge-endpoint-no-configuration-ne')}
              </p>
            </div>
          </div>
          <SettingsDivider />
          <SettingsRow
            title={
              <label htmlFor="auto-translate-repo-descriptions" className="cursor-pointer">
                {t('aIConfigPanel.auto-translate-repo-descriptions')}
              </label>
            }
            description={t('aIConfigPanel.when-enabled-card-repository-description')}
          >
            <Switch
              id="auto-translate-repo-descriptions"
              checked={autoTranslateRepoDescription}
              onCheckedChange={setAutoTranslateRepoDescription}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t('aIConfigPanel.ai-cache')}
        titleId="ai-cache-settings-heading"
        description={t('aIConfigPanel.ai-cache-description')}
      >
        <SettingsCard aria-labelledby="ai-cache-settings-heading">
          {cacheBlocks.map((block, index) => (
            <React.Fragment key={block.key}>
              {index > 0 && <SettingsDivider />}
              <SettingsRow
                icon={<Database aria-hidden="true" />}
                title={
                  <label htmlFor={block.checkboxId} className="cursor-pointer">
                    {block.title}
                  </label>
                }
                description={block.description}
              >
                <Switch
                  id={block.checkboxId}
                  aria-label={block.title}
                  checked={block.policy.enabled}
                  onCheckedChange={(checked) => {
                    void block.onPolicyChange({ enabled: checked });
                  }}
                />
              </SettingsRow>
              <div className="flex flex-wrap items-end justify-between gap-4 px-3.5 pb-3.5 pt-0.5">
                <div className="min-w-[200px] flex-1 max-w-xs">
                  <label
                    id={block.retentionLabelId}
                    className="mb-1.5 block text-label-sm font-medium text-secondary"
                  >
                    {t('aIConfigPanel.cache-retention')}
                  </label>
                  <Select
                    value={String(snapAICacheRetentionDays(block.policy.retentionDays))}
                    onValueChange={(value) => {
                      const parsed = Number(value);
                      if (Number.isFinite(parsed)) {
                        void block.onPolicyChange({ retentionDays: parsed });
                      }
                    }}
                  >
                    <SelectTrigger aria-labelledby={block.retentionLabelId} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AI_CACHE_RETENTION_OPTIONS.map((days) => (
                        <SelectItem key={days} value={String(days)}>
                          {t(AI_CACHE_RETENTION_LABEL_KEYS[days])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-label-sm text-secondary tabular-nums">
                    {t('aIConfigPanel.cached-items-count', { count: block.count })}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={block.isClearing}
                    onClick={async () => {
                      const confirmed = await confirm(block.confirmTitle, block.confirmDesc, {
                        type: 'danger',
                        confirmText: t('aIConfigPanel.clear-cache'),
                      });
                      if (!confirmed) return;
                      try {
                        await block.onClear();
                        toast(block.clearedMessage, 'success');
                      } catch {
                        toast(t('aIConfigPanel.clear-cache-failed'), 'error');
                      }
                    }}
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    <span>{t('aIConfigPanel.clear-cache')}</span>
                  </Button>
                </div>
              </div>
            </React.Fragment>
          ))}
        </SettingsCard>
      </SettingsSection>
    </SettingsPageStack>
  );
};
