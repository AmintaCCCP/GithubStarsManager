import { useT } from '../i18n/useT';
import React, { Suspense, useState, useEffect, useCallback, useId, useMemo, useRef } from 'react';
import {
  Settings,
  ArrowLeft,
  Globe,
  Bot,
  Cloud,
  Database,
  Server,
  Package,
  Palette,
  X,
  Trash2,
  Wifi,
  PanelsTopLeft,
  Search,
  Cable,
  Star,
  Plug,
  ChevronDown,
  Check,
  HardDrive,
  SlidersHorizontal,
  Activity,
  Puzzle,
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { Button } from './ui/button';
import { IconTooltipButton } from './ui/icon-tooltip';
import { Input } from './ui/input';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog';
import { SettingsSectionSkeleton } from './ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { ComboboxListbox, Listbox, ListboxOption, type ComboboxInputAriaProps } from './ui/listbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { ContextSidebarBody } from './ContextSidebarBody';
import { cn } from '../lib/utils';
import { isElectron } from '../services/electronProxy';
import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
  readSettingsTabFromHash,
  syncSettingsTabHash,
} from '../hooks/useWebHashRouting';
import {
  VALID_SETTINGS_TABS,
  resolveSettingsTabTarget,
  type ConsolidatedSettingsSectionId,
  type ResolvedSettingsTabTarget,
  type SettingsSubTabId,
  type SettingsTabId,
} from '../utils/webHashRoute';
import { useBackendAvailability } from '../features/settings/hooks/useBackendAvailability';
import { useUnindexedRepoCount } from '../features/settings/hooks/useUnindexedRepoCount';
import { ErrorBoundary } from './ErrorBoundary';
import { GeneralPanel } from './settings/GeneralPanel';
import type { DataManagementSubSection } from './settings/data-management/types';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import * as dialogHook from '../hooks/useDialog';
import {
  SettingsDirtyContext,
  requestLeaveSettingsIfDirty,
  setGlobalSettingsDirtyEntry,
  setGlobalSettingsDirtyMeta,
  useSettingsDirtyState,
  type SettingsDirtyContextValue,
  type SettingsDirtyRegistration,
} from './settings/SettingsDirtyContext';
import {
  buildSettingsSearchIndex,
  filterSettingsSearchEntries,
  type SettingsSearchEntry,
} from './settings/settingsSearchIndex';

const useNullDialog = () => null;

function useSafeOptionalDialog() {
  const useDialogContext = Object.hasOwn(dialogHook, 'useOptionalDialog')
    ? dialogHook.useOptionalDialog
    : useNullDialog;
  return useDialogContext();
}

const LazyAppearancePanel = React.lazy(() =>
  import('./settings/AppearancePanel').then((module) => ({ default: module.AppearancePanel })),
);
const LazyStarSyncPanel = React.lazy(() =>
  import('./settings/StarSyncPanel').then((module) => ({ default: module.StarSyncPanel })),
);
const LazyAIConfigPanel = React.lazy(() =>
  import('./settings/AIConfigPanel').then((module) => ({ default: module.AIConfigPanel })),
);
const LazyVectorSearchSettings = React.lazy(() =>
  import('./settings/VectorSearchSettings').then((module) => ({
    default: module.VectorSearchSettings,
  })),
);
const LazyWebDAVPanel = React.lazy(() =>
  import('./settings/WebDAVPanel').then((module) => ({ default: module.WebDAVPanel })),
);
const LazyBackupPanel = React.lazy(() =>
  import('./settings/BackupPanel').then((module) => ({ default: module.BackupPanel })),
);
const LazyBackendPanel = React.lazy(() =>
  import('./settings/BackendPanel').then((module) => ({ default: module.BackendPanel })),
);
const LazyDataManagementPanel = React.lazy(() =>
  import('./settings/DataManagementPanel').then((module) => ({
    default: module.DataManagementPanel,
  })),
);
const LazyCategoryPanel = React.lazy(() =>
  import('./settings/CategoryPanel').then((module) => ({ default: module.CategoryPanel })),
);
const LazyMenuManagementPanel = React.lazy(() =>
  import('./settings/MenuManagementPanel').then((module) => ({
    default: module.MenuManagementPanel,
  })),
);
const LazyDiagnosticLogsPanel = React.lazy(() =>
  import('./settings/DiagnosticLogsPanel').then((module) => ({
    default: module.DiagnosticLogsPanel,
  })),
);
const LazyNetworkPanel = React.lazy(() =>
  import('./settings/NetworkPanel').then((module) => ({ default: module.NetworkPanel })),
);
const LazyMcpSettingsPanel = React.lazy(() =>
  import('./settings/McpSettingsPanel').then((module) => ({ default: module.McpSettingsPanel })),
);
const LazyPluginSettingsPanel = React.lazy(() =>
  import('./settings/PluginSettingsPanel').then((module) => ({
    default: module.PluginSettingsPanel,
  })),
);

type SettingsSectionGroupId = 'primary' | 'advanced';

interface SettingsSubTabItem {
  id: SettingsSubTabId;
  label: string;
  icon: React.ReactNode;
  badge?: number;
}

interface ConsolidatedSectionItem {
  id: ConsolidatedSettingsSectionId;
  group: SettingsSectionGroupId;
  groupLabel: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
  subTabs?: SettingsSubTabItem[];
}

interface SettingsSectionGroup {
  id: SettingsSectionGroupId;
  label: string;
  items: ConsolidatedSectionItem[];
}

interface SettingsPanelProps {
  isOpen?: boolean;
  onClose?: () => void;
  isModal?: boolean;
}

interface SettingsSearchInputProps {
  inputRef?: React.RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  onSubmitFirst: () => void;
  comboboxProps?: ComboboxInputAriaProps;
  placeholder: string;
  ariaLabel: string;
  clearLabel: string;
  className?: string;
}

type SettingsFallbackReason = 'plugins-desktop-only' | 'mcp-unavailable' | 'network-unavailable';

interface SettingsAvailabilityFlags {
  showNetwork: boolean;
  showMcp: boolean;
  showPlugins: boolean;
}

interface AvailableSettingsTargetResult {
  target: ResolvedSettingsTabTarget;
  fallbackReason?: SettingsFallbackReason;
}

const resolveAvailableSettingsTarget = (
  tabId: SettingsTabId,
  availability: SettingsAvailabilityFlags,
): AvailableSettingsTargetResult => {
  const target = resolveSettingsTabTarget(tabId);
  // Deep links to unavailable sections/subtabs fall back to an available target with a user notice.
  if (target.section === 'network' && !availability.showNetwork) {
    return { target: { section: 'diagnostics' }, fallbackReason: 'network-unavailable' };
  }
  if (target.section === 'extensions') {
    const { showMcp, showPlugins } = availability;
    if (target.subTab === 'plugins' && !showPlugins) {
      return {
        target: showMcp ? { section: 'extensions', subTab: 'mcp' } : { section: 'general' },
        fallbackReason: 'plugins-desktop-only',
      };
    }
    if (target.subTab === 'mcp' && !showMcp) {
      return {
        target: showPlugins ? { section: 'extensions', subTab: 'plugins' } : { section: 'general' },
        fallbackReason: 'mcp-unavailable',
      };
    }
    if (!showMcp && !showPlugins) {
      return {
        target: { section: 'general' },
        fallbackReason: tabId === 'plugins' ? 'plugins-desktop-only' : 'mcp-unavailable',
      };
    }
  }
  return { target };
};

const SettingsSearchInput: React.FC<SettingsSearchInputProps> = ({
  inputRef,
  value,
  onChange,
  onSubmitFirst,
  comboboxProps,
  placeholder,
  ariaLabel,
  clearLabel,
  className,
}) => (
  <div className={cn('relative', className)}>
    <Search
      aria-hidden="true"
      className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
    />
    <Input
      ref={inputRef}
      type="search"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      {...comboboxProps}
      onKeyDown={(event) => {
        if (comboboxProps) {
          comboboxProps.onKeyDown(event);
          return;
        }
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onSubmitFirst();
        }
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
      className="h-control-lg w-full rounded-md pl-8 pr-8 text-label [&::-webkit-search-cancel-button]:appearance-none"
    />
    {value && (
      <IconTooltipButton
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => onChange('')}
        label={clearLabel}
        className="absolute right-1.5 top-1/2 size-5 -translate-y-1/2 rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground"
      >
        <X className="size-3.5" />
      </IconTooltipButton>
    )}
  </div>
);

interface MobileSettingsNavProps {
  groups: SettingsSectionGroup[];
  activeSectionItem: ConsolidatedSectionItem;
  onSelectSection: (sectionId: ConsolidatedSettingsSectionId) => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchResults: SettingsSearchEntry[];
  onSelectSearchResult: (entry: SettingsSearchEntry) => void;
  searchPlaceholder: string;
  searchAriaLabel: string;
  clearSearchLabel: string;
  pickerAriaLabel: string;
  noResultsLabel: string;
  hasUnsavedChanges?: boolean;
  unsavedChangesLabel?: string;
}

const MobileSettingsNav: React.FC<MobileSettingsNavProps> = ({
  groups,
  activeSectionItem,
  onSelectSection,
  searchInputRef,
  searchQuery,
  onSearchChange,
  searchResults,
  onSelectSearchResult,
  searchPlaceholder,
  searchAriaLabel,
  clearSearchLabel,
  pickerAriaLabel,
  noResultsLabel,
  hasUnsavedChanges = false,
  unsavedChangesLabel,
}) => {
  const hasQuery = searchQuery.trim().length > 0;

  return (
    <div className="w-full space-y-2.5 border-b border-subtle bg-navigator/95 px-4 py-3 backdrop-blur-sm">
      <SettingsSearchInput
        inputRef={searchInputRef}
        value={searchQuery}
        onChange={onSearchChange}
        onSubmitFirst={() => {
          if (searchResults[0]) {
            onSelectSearchResult(searchResults[0]);
          }
        }}
        placeholder={searchPlaceholder}
        ariaLabel={searchAriaLabel}
        clearLabel={clearSearchLabel}
      />

      {hasQuery ? (
        <div
          role="listbox"
          aria-label={searchAriaLabel}
          className="max-h-60 overflow-y-auto rounded-lg border border-subtle bg-raised p-1 shadow-elev-1"
        >
          {searchResults.length > 0 ? (
            searchResults.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => onSelectSearchResult(entry)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-label text-foreground transition-colors hover:bg-fill-hover focus-visible:bg-fill-hover"
              >
                <span className="truncate font-medium">{entry.title}</span>
                <span className="shrink-0 text-label-sm text-tertiary">{entry.sectionLabel}</span>
              </button>
            ))
          ) : (
            <p className="px-2.5 py-2 text-label-sm text-tertiary">{noResultsLabel}</p>
          )}
        </div>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={pickerAriaLabel}
              className="flex h-10 w-full items-center justify-between gap-2 rounded-lg border border-subtle bg-raised px-3 text-left transition-colors hover:border-default"
            >
              <span className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="flex size-4 shrink-0 items-center justify-center text-foreground [&_svg]:size-4">
                  {activeSectionItem.icon}
                </span>
                <span className="truncate text-label font-semibold text-foreground">
                  {activeSectionItem.label}
                </span>
                {hasUnsavedChanges && (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-warning"
                    title={unsavedChangesLabel}
                    aria-label={unsavedChangesLabel}
                  />
                )}
                <span className="truncate text-label-sm text-tertiary">
                  {activeSectionItem.groupLabel}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {activeSectionItem.badge != null && (
                  <span className="text-label-sm text-tertiary tabular-nums">
                    {activeSectionItem.badge > 99 ? '99+' : activeSectionItem.badge}
                  </span>
                )}
                <ChevronDown className="size-4 text-tertiary" aria-hidden="true" />
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-(--radix-dropdown-menu-trigger-width) max-h-[70vh] overflow-y-auto"
          >
            {groups.map((group, groupIndex) => (
              <React.Fragment key={group.id}>
                {groupIndex > 0 && <DropdownMenuSeparator />}
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
                  {group.items.map((item) => {
                    const isActive = item.id === activeSectionItem.id;
                    return (
                      <DropdownMenuItem
                        key={item.id}
                        onSelect={() => onSelectSection(item.id)}
                        className={cn(
                          'flex items-center justify-between gap-2 py-2',
                          isActive && 'bg-fill-selected font-medium text-foreground',
                        )}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
                            {item.icon}
                          </span>
                          <span className="truncate">{item.label}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          {item.badge != null && (
                            <span className="text-label-sm text-tertiary tabular-nums">
                              {item.badge > 99 ? '99+' : item.badge}
                            </span>
                          )}
                          {isActive && (
                            <Check className="size-3.5 text-foreground" aria-hidden="true" />
                          )}
                        </span>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
              </React.Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
};

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  isOpen = true,
  onClose,
  isModal = false,
}) => {
  const { setCurrentView, settingsReturnView } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      setCurrentView: state.setCurrentView,
      settingsReturnView: state.settingsReturnView,
    })),
  );

  const t = useT('app');
  const dialog = useSafeOptionalDialog();
  const isMobile = useIsMobile();
  const desktopSearchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);
  const activeSearchInputRef = isMobile ? mobileSearchInputRef : desktopSearchInputRef;
  const dirtyEntryRef = useRef<SettingsDirtyRegistration | null>(null);
  const settingsDirty = useSettingsDirtyState();
  const confirmingLeaveRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isOpenRef = useRef(isOpen);
  const mountedRef = useRef(true);
  const sessionRef = useRef(0);

  const registerDirtyState = useCallback((entry: SettingsDirtyRegistration | null) => {
    dirtyEntryRef.current = entry;
    if (isOpenRef.current) {
      setGlobalSettingsDirtyEntry(entry);
    }
  }, []);

  const dirtyContextValue = useMemo<SettingsDirtyContextValue>(
    () => ({ registerDirtyState }),
    [registerDirtyState],
  );

  const cancelPendingConfirm = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    confirmingLeaveRef.current = false;
  }, []);

  useEffect(() => {
    isOpenRef.current = isOpen;
    if (!isOpen) {
      sessionRef.current += 1;
      cancelPendingConfirm();
      setGlobalSettingsDirtyEntry(null);
    } else if (dirtyEntryRef.current) {
      setGlobalSettingsDirtyEntry(dirtyEntryRef.current);
    }
  }, [cancelPendingConfirm, isOpen]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current += 1;
      cancelPendingConfirm();
      setGlobalSettingsDirtyEntry(null);
    };
  }, [cancelPendingConfirm]);
  const backendAvailable = useBackendAvailability();
  const electronMode = isElectron();
  const showNetwork = electronMode || backendAvailable;
  const showMcp = electronMode || backendAvailable;
  const showPlugins = electronMode;
  const showExtensions = showMcp || showPlugins;

  const unindexedRepoCount = useUnindexedRepoCount();

  const availability = useMemo<SettingsAvailabilityFlags>(
    () => ({ showNetwork, showMcp, showPlugins }),
    [showNetwork, showMcp, showPlugins],
  );

  const notifyUnavailableTab = useCallback(
    (reason: SettingsFallbackReason | undefined) => {
      if (!reason || !dialog?.toast) return;
      if (reason === 'plugins-desktop-only') {
        dialog.toast(t('settings:settingsPanel.plugins-desktop-only-fallback'), 'info');
      } else if (reason === 'mcp-unavailable') {
        dialog.toast(t('settings:settingsPanel.mcp-unavailable-fallback'), 'info');
      } else {
        dialog.toast(t('settings:settingsPanel.network-unavailable-fallback'), 'info');
      }
    },
    [dialog, t],
  );

  const initialTargetResult = useMemo<AvailableSettingsTargetResult>(() => {
    if (!isModal) {
      const fromHash = readSettingsTabFromHash();
      if (fromHash) return resolveAvailableSettingsTarget(fromHash, availability);
    }
    return { target: { section: 'general' as ConsolidatedSettingsSectionId } };
  }, [isModal, availability]);
  const initialTarget = initialTargetResult.target;
  const initialFallbackNotifiedRef = useRef(false);

  useEffect(() => {
    if (initialFallbackNotifiedRef.current || !initialTargetResult.fallbackReason) return;
    initialFallbackNotifiedRef.current = true;
    notifyUnavailableTab(initialTargetResult.fallbackReason);
    if (!isModal) {
      const hashTab: SettingsTabId =
        initialTargetResult.target.subTab ?? initialTargetResult.target.section;
      syncSettingsTabHash(hashTab, 'replace');
    }
  }, [initialTargetResult, isModal, notifyUnavailableTab]);

  const [activeSection, setActiveSection] = useState<ConsolidatedSettingsSectionId>(
    initialTarget.section,
  );
  const [subTabBySection, setSubTabBySection] = useState<
    Partial<Record<ConsolidatedSettingsSectionId, SettingsSubTabId>>
  >(() => (initialTarget.subTab ? { [initialTarget.section]: initialTarget.subTab } : {}));
  const [dataSubSection, setDataSubSection] = useState<DataManagementSubSection | undefined>(
    undefined,
  );
  const [searchQuery, setSearchQuery] = useState('');

  const sections: ConsolidatedSectionItem[] = useMemo(() => {
    const primaryGroupLabel = t('settingsPanel.section-primary');
    const advancedGroupLabel = t('settingsPanel.section-advanced');

    const extensionsSubTabs: SettingsSubTabItem[] = [
      ...(showMcp
        ? [
            {
              id: 'mcp' as SettingsSubTabId,
              label: t('settingsPanel.mcp-server'),
              icon: <Cable className="size-3.5" strokeWidth={1.75} />,
            },
          ]
        : []),
      ...(showPlugins
        ? [
            {
              id: 'plugins' as SettingsSubTabId,
              label: t('settingsPanel.plugins'),
              icon: <Plug className="size-3.5" strokeWidth={1.75} />,
            },
          ]
        : []),
    ];

    return [
      {
        id: 'general',
        group: 'primary',
        groupLabel: primaryGroupLabel,
        label: t('settingsPanel.general'),
        icon: <Globe className="size-4" strokeWidth={1.75} />,
      },
      {
        id: 'appearance',
        group: 'primary',
        groupLabel: primaryGroupLabel,
        label: t('settingsPanel.appearance'),
        icon: <Palette className="size-4" strokeWidth={1.75} />,
      },
      {
        id: 'syncData',
        group: 'primary',
        groupLabel: primaryGroupLabel,
        label: t('settingsPanel.sync-backup'),
        icon: <HardDrive className="size-4" strokeWidth={1.75} />,
        subTabs: [
          {
            id: 'starSync',
            label: t('settingsPanel.github-sync'),
            icon: <Star className="size-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'backup',
            label: t('settingsPanel.backup-export'),
            icon: <Database className="size-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'data',
            label: t('settingsPanel.storage-cleanup'),
            icon: <Trash2 className="size-3.5" strokeWidth={1.75} />,
          },
        ],
      },
      {
        id: 'aiSearch',
        group: 'primary',
        groupLabel: primaryGroupLabel,
        label: t('settingsPanel.ai-search'),
        icon: <Bot className="size-4" strokeWidth={1.75} />,
        badge: unindexedRepoCount > 0 ? unindexedRepoCount : undefined,
        subTabs: [
          {
            id: 'ai',
            label: t('settingsPanel.ai-config'),
            icon: <Bot className="size-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'vectorSearch',
            label: t('settingsPanel.vector-search'),
            icon: <Search className="size-3.5" strokeWidth={1.75} />,
            badge: unindexedRepoCount > 0 ? unindexedRepoCount : undefined,
          },
        ],
      },
      {
        id: 'workspace',
        group: 'primary',
        groupLabel: primaryGroupLabel,
        label: t('settingsPanel.workspace'),
        icon: <SlidersHorizontal className="size-4" strokeWidth={1.75} />,
        subTabs: [
          {
            id: 'category',
            label: t('settingsPanel.categories'),
            icon: <Package className="size-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'menu',
            label: t('settingsPanel.menu'),
            icon: <PanelsTopLeft className="size-3.5" strokeWidth={1.75} />,
          },
        ],
      },
      {
        id: 'webdav',
        group: 'advanced',
        groupLabel: advancedGroupLabel,
        label: t('settingsPanel.webdav-backend'),
        icon: <Cloud className="size-4" strokeWidth={1.75} />,
        subTabs: [
          {
            id: 'webdav',
            label: t('settingsPanel.webdav'),
            icon: <Cloud className="size-3.5" strokeWidth={1.75} />,
          },
          {
            id: 'backend',
            label: t('settingsPanel.backend'),
            icon: <Server className="size-3.5" strokeWidth={1.75} />,
          },
        ],
      },
      ...(showNetwork
        ? [
            {
              id: 'network' as ConsolidatedSettingsSectionId,
              group: 'advanced' as const,
              groupLabel: advancedGroupLabel,
              label: t('settingsPanel.network'),
              icon: <Wifi className="size-4" strokeWidth={1.75} />,
            },
          ]
        : []),
      {
        id: 'diagnostics',
        group: 'advanced',
        groupLabel: advancedGroupLabel,
        label: t('settingsPanel.diagnostics'),
        icon: <Activity className="size-4" strokeWidth={1.75} />,
      },
      ...(showExtensions
        ? [
            {
              id: 'extensions' as ConsolidatedSettingsSectionId,
              group: 'advanced' as const,
              groupLabel: advancedGroupLabel,
              label: t('settingsPanel.extensions'),
              icon: <Puzzle className="size-4" strokeWidth={1.75} />,
              subTabs: extensionsSubTabs,
            },
          ]
        : []),
    ];
  }, [t, unindexedRepoCount, showNetwork, showMcp, showPlugins, showExtensions]);

  const sectionById = useMemo(
    () => new Map(sections.map((section) => [section.id, section])),
    [sections],
  );

  const normalizedActiveSection = resolveAvailableSettingsTarget(activeSection, availability).target
    .section;
  const resolvedActiveSectionItem = sectionById.get(normalizedActiveSection) ?? sections[0];
  const resolvedActiveSection = resolvedActiveSectionItem.id;

  const activeSubTab: SettingsSubTabId | undefined = useMemo(() => {
    const subTabs = resolvedActiveSectionItem.subTabs;
    if (!subTabs || subTabs.length === 0) return undefined;
    const saved = subTabBySection[resolvedActiveSection];
    if (saved && subTabs.some((item) => item.id === saved)) {
      return saved;
    }
    return subTabs[0].id;
  }, [resolvedActiveSection, resolvedActiveSectionItem.subTabs, subTabBySection]);

  useEffect(() => {
    if (activeSection !== resolvedActiveSection) {
      setActiveSection(resolvedActiveSection);
      if (!isModal) {
        syncSettingsTabHash(activeSubTab ?? resolvedActiveSection, 'replace');
      }
    }
  }, [activeSection, resolvedActiveSection, activeSubTab, isModal]);

  const activeTabLabel = useMemo(() => {
    const activeSubTabItem = resolvedActiveSectionItem.subTabs?.find(
      (item) => item.id === activeSubTab,
    );
    return (
      activeSubTabItem?.label ?? resolvedActiveSectionItem.label ?? t('settingsPanel.settings')
    );
  }, [activeSubTab, resolvedActiveSectionItem, t]);

  useEffect(() => {
    if (!isOpen) return;
    setGlobalSettingsDirtyMeta({
      tabLabel: activeTabLabel,
      sectionId: resolvedActiveSection,
    });
  }, [activeTabLabel, isOpen, resolvedActiveSection]);

  const runWithDirtyGuard = useCallback(
    (action: () => void, targetLabel?: string) => {
      const dirtyEntry = dirtyEntryRef.current;
      if (!dirtyEntry?.isDirty || !dialog) {
        action();
        return;
      }

      if (confirmingLeaveRef.current) return;
      confirmingLeaveRef.current = true;
      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      const requestSession = sessionRef.current;

      void requestLeaveSettingsIfDirty({
        dialog,
        t,
        targetLabel,
        tabLabel: activeTabLabel,
        signal: abortController.signal,
        entryOverride: dirtyEntry,
        isStillValid: () =>
          mountedRef.current && isOpenRef.current && sessionRef.current === requestSession,
      })
        .then((allowed) => {
          if (!allowed) return;
          if (!mountedRef.current || !isOpenRef.current || sessionRef.current !== requestSession) {
            return;
          }
          dirtyEntryRef.current = null;
          action();
        })
        .finally(() => {
          if (abortControllerRef.current === abortController) {
            abortControllerRef.current = null;
          }
          if (sessionRef.current === requestSession) {
            confirmingLeaveRef.current = false;
          }
        });
    },
    [activeTabLabel, dialog, t],
  );

  const returnViewTarget =
    !isModal && settingsReturnView && settingsReturnView !== 'settings' ? settingsReturnView : null;
  const returnButtonLabel = returnViewTarget
    ? t('settingsPanel.back-to-view', { view: t(`header.menu-${returnViewTarget}`) })
    : null;
  const handleReturnToCaller = useCallback(() => {
    if (!returnViewTarget) return;
    runWithDirtyGuard(
      () => {
        setCurrentView(returnViewTarget);
      },
      t(`header.menu-${returnViewTarget}`),
    );
  }, [returnViewTarget, runWithDirtyGuard, setCurrentView, t]);

  const handleClose = useCallback(() => {
    runWithDirtyGuard(() => {
      if (onClose) {
        onClose();
      } else {
        setCurrentView(returnViewTarget ?? 'repositories');
      }
    });
  }, [onClose, returnViewTarget, runWithDirtyGuard, setCurrentView]);

  const navigateToTarget = useCallback(
    (
      tabId: SettingsTabId,
      options: {
        syncHash: boolean;
        hashMode?: 'push' | 'replace';
        dataSub?: DataManagementSubSection;
        onAfterNavigate?: () => void;
      } = {
        syncHash: true,
      },
    ) => {
      const resolved = resolveAvailableSettingsTarget(tabId, availability);
      const target = resolved.target;
      const fellBack =
        Boolean(resolved.fallbackReason) ||
        target.section !== resolveSettingsTabTarget(tabId).section;
      const targetSectionItem = sectionById.get(target.section) ?? sections[0];
      const nextSection = targetSectionItem.id;
      const validSubTab =
        target.subTab && targetSectionItem.subTabs?.some((item) => item.id === target.subTab)
          ? target.subTab
          : targetSectionItem.subTabs?.[0]?.id;

      const changed =
        nextSection !== resolvedActiveSection ||
        (validSubTab !== undefined && validSubTab !== activeSubTab) ||
        (options.dataSub !== undefined && options.dataSub !== dataSubSection);

      const performNavigate = () => {
        setActiveSection(nextSection);
        if (validSubTab) {
          setSubTabBySection((prev) => ({ ...prev, [nextSection]: validSubTab }));
        }
        setDataSubSection(options.dataSub);

        if (resolved.fallbackReason) {
          notifyUnavailableTab(resolved.fallbackReason);
        }

        if (!isModal) {
          if (options.syncHash || fellBack) {
            const hashTab: SettingsTabId = validSubTab ?? nextSection;
            syncSettingsTabHash(
              hashTab,
              options.syncHash ? (options.hashMode ?? 'push') : 'replace',
            );
          }
          if (changed) {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        }
        options.onAfterNavigate?.();
      };

      if (!changed) {
        performNavigate();
        return;
      }

      const targetSubTabLabel = targetSectionItem.subTabs?.find(
        (item) => item.id === validSubTab,
      )?.label;
      const targetLabel =
        nextSection === resolvedActiveSection
          ? (targetSubTabLabel ?? targetSectionItem.label)
          : targetSectionItem.label;

      runWithDirtyGuard(performNavigate, targetLabel);
    },
    [
      sectionById,
      sections,
      resolvedActiveSection,
      activeSubTab,
      dataSubSection,
      isModal,
      availability,
      notifyUnavailableTab,
      runWithDirtyGuard,
    ],
  );

  const handleSelectSection = useCallback(
    (sectionId: ConsolidatedSettingsSectionId) => {
      const sectionItem = sectionById.get(sectionId);
      const preferredSubTab = subTabBySection[sectionId] ?? sectionItem?.subTabs?.[0]?.id;
      navigateToTarget(preferredSubTab ?? sectionId, { syncHash: true });
    },
    [navigateToTarget, sectionById, subTabBySection],
  );

  const handleSelectSubTab = useCallback(
    (subTabId: SettingsSubTabId) => {
      navigateToTarget(subTabId, { syncHash: true });
    },
    [navigateToTarget],
  );

  const VALID_TABS: ReadonlySet<string> = useMemo(() => new Set(VALID_SETTINGS_TABS), []);

  useEffect(() => {
    const stored = sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY);
    if (stored && VALID_TABS.has(stored)) {
      sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
      navigateToTarget(stored as SettingsTabId, { syncHash: !isModal, hashMode: 'replace' });
    } else if (stored) {
      sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onNavigate = (e: Event) => {
      const detail = (e as CustomEvent<{ tab: SettingsTabId; fromHash?: boolean }>).detail;
      const tab = detail?.tab;
      if (!tab || !VALID_TABS.has(tab)) return;
      try {
        sessionStorage.removeItem(PENDING_SETTINGS_TAB_KEY);
      } catch {
        // Ignore sessionStorage errors in restricted environments
      }
      navigateToTarget(tab, { syncHash: !detail?.fromHash });
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, onNavigate);
    return () => window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, onNavigate);
  }, [navigateToTarget, VALID_TABS]);

  const searchIndex = useMemo(
    () => buildSettingsSearchIndex({ t, showNetwork, showMcp, showPlugins }),
    [t, showNetwork, showMcp, showPlugins],
  );

  const searchResults = useMemo(
    () => filterSettingsSearchEntries(searchIndex, searchQuery),
    [searchIndex, searchQuery],
  );

  const handleSelectSearchResult = useCallback(
    (entry: SettingsSearchEntry) => {
      const targetTab: SettingsTabId = entry.subTab ?? entry.section;
      navigateToTarget(targetTab, {
        syncHash: true,
        dataSub: entry.dataSubSection,
        onAfterNavigate: () => setSearchQuery(''),
      });
    },
    [navigateToTarget],
  );

  const allSectionGroups: SettingsSectionGroup[] = useMemo(
    () =>
      (
        [
          { id: 'primary', label: t('settingsPanel.section-primary') },
          { id: 'advanced', label: t('settingsPanel.section-advanced') },
        ] as const
      )
        .map((group) => ({
          ...group,
          items: sections.filter((section) => section.group === group.id),
        }))
        .filter((group) => group.items.length > 0),
    [sections, t],
  );

  const desktopSearchHasQuery = searchQuery.trim().length > 0;
  const desktopSearchListboxId = useId();

  const renderDesktopSearch = () => (
    <div
      className={cn(
        'px-3 pb-2 pt-1',
        desktopSearchHasQuery ? 'flex min-h-0 flex-1 flex-col' : 'shrink-0',
      )}
    >
      <ComboboxListbox
        isOpen={desktopSearchHasQuery}
        items={searchResults}
        getItemId={(entry) => `${desktopSearchListboxId}-option-${entry.id}`}
        onSelect={handleSelectSearchResult}
        onEscape={() => setSearchQuery('')}
        listboxId={desktopSearchListboxId}
        resetKey={searchQuery}
      >
        {({ getInputProps, getListboxProps, getOptionProps }) => (
          <>
            <SettingsSearchInput
              inputRef={desktopSearchInputRef}
              value={searchQuery}
              onChange={setSearchQuery}
              onSubmitFirst={() => {
                if (searchResults[0]) {
                  handleSelectSearchResult(searchResults[0]);
                }
              }}
              comboboxProps={getInputProps()}
              placeholder={t('settingsPanel.search-placeholder')}
              ariaLabel={t('settingsPanel.search-settings')}
              clearLabel={t('settingsPanel.clear-search')}
            />
            {desktopSearchHasQuery && (
              <Listbox
                {...getListboxProps()}
                aria-label={t('settingsPanel.search-results')}
                emptyState={
                  <p className="px-2 py-3 text-label-sm text-tertiary">
                    {t('settingsPanel.no-search-results')}
                  </p>
                }
                className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-lg border border-subtle bg-raised p-1 shadow-elev-1"
              >
                {searchResults.map((entry, index) => {
                  const optionProps = getOptionProps(entry, index);
                  const subtitle =
                    entry.subTabLabel &&
                    entry.subTabLabel !== entry.title &&
                    entry.subTabLabel !== entry.sectionLabel
                      ? `${entry.sectionLabel} · ${entry.subTabLabel}`
                      : entry.sectionLabel;
                  const showSubtitle = subtitle !== entry.title;
                  return (
                    <ListboxOption
                      key={entry.id}
                      {...optionProps}
                      onMouseDown={(event) => event.preventDefault()}
                      className="flex w-full flex-col rounded-md px-2 py-1.5 text-left transition-colors hover:bg-fill-hover data-[active=true]:bg-fill-hover"
                    >
                      <span className="truncate text-label font-medium text-foreground">
                        {entry.title}
                      </span>
                      {showSubtitle && (
                        <span className="truncate text-label-sm text-tertiary">{subtitle}</span>
                      )}
                    </ListboxOption>
                  );
                })}
              </Listbox>
            )}
          </>
        )}
      </ComboboxListbox>
    </div>
  );

  const renderSidebarRows = () => (
    <TabsList
      aria-label={t('settingsPanel.settings-tabs')}
      className="flex h-auto w-full flex-col items-stretch justify-start gap-0 rounded-none bg-transparent p-0 text-inherit"
    >
      {allSectionGroups.map((group) => (
        <div key={group.id} role="presentation" className="app-side-section">
          <p
            role="presentation"
            aria-hidden="true"
            className="app-section-label app-side-group-label text-label-sm font-medium text-tertiary select-none"
          >
            {group.label}
          </p>
          <div role="presentation" className="app-side-list">
            {group.items.map((section) => {
              const isActive = resolvedActiveSection === section.id;
              return (
                <TabsTrigger
                  key={section.id}
                  value={section.id}
                  id={`settings-tab-${section.id}`}
                  aria-controls={`settings-tabpanel-${section.id}`}
                  onClick={() => {
                    if (!isActive) {
                      handleSelectSection(section.id);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === ' ' || event.key === 'Enter') {
                      event.preventDefault();
                      if (!isActive) {
                        handleSelectSection(section.id);
                      }
                    }
                  }}
                  className={cn(
                    'app-side-item flex h-row-sidebar min-h-row-sidebar w-full items-center justify-between gap-2 rounded-sm px-2 text-left text-label select-none -outline-offset-2 transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant data-[state=active]:bg-fill-selected data-[state=active]:shadow-none [&_svg]:size-4',
                    isActive
                      ? 'bg-fill-selected font-medium text-foreground'
                      : 'font-normal text-secondary hover:bg-fill-hover hover:text-foreground',
                  )}
                >
                  <span className="app-side-item-label min-w-0 flex-1">
                    <span
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center [&_svg]:size-4',
                        isActive ? 'text-foreground' : 'text-tertiary',
                      )}
                    >
                      {section.icon}
                    </span>
                    <span className="truncate">{section.label}</span>
                    {isActive && settingsDirty.isDirty && (
                      <span
                        data-testid="settings-sidebar-dirty-dot"
                        className="size-1.5 shrink-0 rounded-full bg-warning"
                        title={t('header.settings-unsaved-changes')}
                        aria-label={t('header.settings-unsaved-changes')}
                      />
                    )}
                  </span>
                  {section.badge != null && (
                    <span
                      aria-label={`${section.label}: ${section.badge}`}
                      className={cn(
                        'app-side-count ml-auto shrink-0 text-label-sm tabular-nums',
                        isActive ? 'font-medium text-foreground' : 'font-normal text-tertiary',
                      )}
                    >
                      {section.badge > 99 ? '99+' : section.badge}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </div>
        </div>
      ))}
    </TabsList>
  );

  const renderSubTabBar = (panelContent: React.ReactNode) => {
    const subTabs = resolvedActiveSectionItem.subTabs;
    if (!subTabs || subTabs.length <= 1 || !activeSubTab) {
      return panelContent;
    }

    return (
      <Tabs
        value={activeSubTab}
        onValueChange={(value) => handleSelectSubTab(value as SettingsSubTabId)}
        orientation="horizontal"
        activationMode="manual"
      >
        <TabsList
          aria-label={resolvedActiveSectionItem.label}
          className="mb-5 flex h-auto flex-wrap items-center justify-start gap-1 rounded-lg bg-fill-hover p-1"
        >
          {subTabs.map((subTab) => {
            const isSelected = activeSubTab === subTab.id;
            return (
              <TabsTrigger
                key={subTab.id}
                value={subTab.id}
                id={`settings-subtab-${subTab.id}`}
                aria-controls={`settings-subtabpanel-${subTab.id}`}
                onClick={() => {
                  if (!isSelected) {
                    handleSelectSubTab(subTab.id);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault();
                    if (!isSelected) {
                      handleSelectSubTab(subTab.id);
                    }
                  }
                }}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-label-sm font-medium transition-[background-color,color,box-shadow] duration-micro ease-out-subtle',
                  isSelected
                    ? 'bg-floating text-foreground shadow-elev-1'
                    : 'text-secondary hover:text-foreground',
                )}
              >
                <span
                  className={cn(
                    'shrink-0 [&_svg]:size-3.5',
                    isSelected ? 'text-foreground' : 'text-tertiary',
                  )}
                >
                  {subTab.icon}
                </span>
                <span>{subTab.label}</span>
                {subTab.badge != null && (
                  <span className="ml-0.5 text-label-sm text-tertiary tabular-nums">
                    {subTab.badge > 99 ? '99+' : subTab.badge}
                  </span>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
        <TabsContent
          value={activeSubTab}
          id={`settings-subtabpanel-${activeSubTab}`}
          aria-labelledby={`settings-subtab-${activeSubTab}`}
          className="mt-0 focus-visible:ring-0"
        >
          {panelContent}
        </TabsContent>
      </Tabs>
    );
  };

  const renderTabContent = () => {
    const activeViewKey = activeSubTab ?? resolvedActiveSection;
    const content = (() => {
      switch (activeViewKey) {
        case 'general':
          return <GeneralPanel t={t} />;
        case 'appearance':
          return <LazyAppearancePanel t={t} />;
        case 'starSync':
          return <LazyStarSyncPanel t={t} />;
        case 'ai':
          return <LazyAIConfigPanel t={t} />;
        case 'vectorSearch':
          return <LazyVectorSearchSettings t={t} />;
        case 'webdav':
          return <LazyWebDAVPanel t={t} />;
        case 'backup':
          return <LazyBackupPanel t={t} />;
        case 'backend':
          return <LazyBackendPanel t={t} />;
        case 'data':
          return (
            <LazyDataManagementPanel
              t={t}
              activeSubSection={dataSubSection}
              onSubSectionChange={setDataSubSection}
            />
          );
        case 'category':
          return <LazyCategoryPanel t={t} />;
        case 'menu':
          return <LazyMenuManagementPanel t={t} />;
        case 'diagnostics':
          return <LazyDiagnosticLogsPanel t={t} />;
        case 'network':
          return <LazyNetworkPanel t={t} />;
        case 'mcp':
          return <LazyMcpSettingsPanel t={t} />;
        case 'plugins':
          return <LazyPluginSettingsPanel t={t} />;
        default:
          return <GeneralPanel t={t} />;
      }
    })();

    const panelContent = (
      <div key={activeViewKey} className="motion-safe:animate-tab-fade">
        <ErrorBoundary scope="view" key={activeViewKey} resetKey={activeViewKey}>
          <Suspense fallback={<SettingsSectionSkeleton label={t('appShell.loading')} />}>
            {content}
          </Suspense>
        </ErrorBoundary>
      </div>
    );

    return (
      <SettingsDirtyContext value={dirtyContextValue}>
        <TabsContent
          value={resolvedActiveSection}
          id={`settings-tabpanel-${resolvedActiveSection}`}
          aria-labelledby={`settings-tab-${resolvedActiveSection}`}
          data-settings-sections
          className="mt-0 focus-visible:ring-0"
        >
          {renderSubTabBar(panelContent)}
        </TabsContent>
      </SettingsDirtyContext>
    );
  };

  useSearchShortcuts({
    inputRef: activeSearchInputRef,
    enabled: isOpen,
    onFocusSearch: () => {
      activeSearchInputRef.current?.focus();
    },
    onClearSearch: () => {
      setSearchQuery('');
    },
  });

  if (!isOpen && !isModal) return null;

  const mobileNavProps: MobileSettingsNavProps = {
    groups: allSectionGroups,
    activeSectionItem: resolvedActiveSectionItem,
    onSelectSection: handleSelectSection,
    searchInputRef: mobileSearchInputRef,
    searchQuery,
    onSearchChange: setSearchQuery,
    searchResults,
    onSelectSearchResult: handleSelectSearchResult,
    searchPlaceholder: t('settingsPanel.search-placeholder'),
    searchAriaLabel: t('settingsPanel.search-settings'),
    clearSearchLabel: t('settingsPanel.clear-search'),
    pickerAriaLabel: t('settingsPanel.select-section'),
    noResultsLabel: t('settingsPanel.no-search-results'),
    hasUnsavedChanges: settingsDirty.isDirty,
    unsavedChangesLabel: t('header.settings-unsaved-changes'),
  };

  if (isModal) {
    return (
      <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
        <DialogContent
          showClose={false}
          aria-labelledby="settings-modal-title"
          aria-describedby={undefined}
          className="h-[85vh] max-w-5xl overflow-hidden bg-paper p-0"
        >
          <Tabs
            value={resolvedActiveSection}
            onValueChange={(value) => handleSelectSection(value as ConsolidatedSettingsSectionId)}
            orientation="vertical"
            activationMode="manual"
            className="flex h-full min-h-0 flex-col md:flex-row"
          >
            <div className="hidden w-(--app-sidebar-width) shrink-0 flex-col border-r border-subtle bg-navigator md:flex">
              <div className="context-sidebar-head h-12 shrink-0 justify-start gap-2 px-4">
                <Settings className="size-4 text-tertiary" strokeWidth={1.75} />
                <DialogTitle id="settings-modal-title" className="app-side-title">
                  {t('settingsPanel.settings')}
                </DialogTitle>
              </div>
              {renderDesktopSearch()}
              {!desktopSearchHasQuery && (
                <ContextSidebarBody as="nav" aria-label={t('common:landmarks.settings-nav')}>
                  {renderSidebarRows()}
                </ContextSidebarBody>
              )}
            </div>

            <div className="md:hidden">
              <div className="flex h-12 items-center justify-between border-b border-subtle bg-navigator px-4">
                <div className="flex items-center gap-2">
                  <Settings className="size-4 text-tertiary" strokeWidth={1.75} />
                  <span className="text-label-lg font-semibold text-foreground">
                    {t('settingsPanel.settings')}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleClose}
                  aria-label={t('settingsPanel.close-settings')}
                >
                  <X className="size-4 text-secondary" />
                </Button>
              </div>
              <MobileSettingsNav {...mobileNavProps} />
            </div>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-paper">
              <div className="hidden h-12 shrink-0 items-center justify-between border-b border-subtle px-6 md:flex">
                <h2 className="truncate text-label-lg font-semibold text-foreground">
                  {resolvedActiveSectionItem.label ?? t('settingsPanel.settings')}
                </h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleClose}
                  aria-label={t('settingsPanel.close-settings')}
                >
                  <X className="size-4 text-secondary" />
                </Button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-6">
                <div className="mx-auto max-w-3xl">{renderTabContent()}</div>
              </div>
            </div>
          </Tabs>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Tabs
      value={resolvedActiveSection}
      onValueChange={(value) => handleSelectSection(value as ConsolidatedSettingsSectionId)}
      orientation="vertical"
      activationMode="manual"
      className="w-full"
    >
      <div className="route-workspace">
        <aside
          id="workspace-sidebar"
          tabIndex={-1}
          data-context-sidebar="settings"
          aria-label={t('settingsPanel.settings')}
          className="context-sidebar hidden w-(--app-sidebar-width) shrink-0 bg-navigator lg:flex"
        >
          <div className="context-sidebar-head h-12 shrink-0 px-4">
            <h2 className="app-side-title">{t('settingsPanel.settings')}</h2>
          </div>
          {renderDesktopSearch()}
          {!desktopSearchHasQuery && (
            <ContextSidebarBody as="nav" aria-label={t('common:landmarks.settings-nav')}>
              {renderSidebarRows()}
            </ContextSidebarBody>
          )}
        </aside>

        <div className="lg:hidden">
          {returnButtonLabel && (
            <div className="flex items-center border-b border-subtle bg-navigator/95 px-4 py-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleReturnToCaller}
                className="h-7 gap-1.5 px-2 text-label-sm text-secondary hover:text-foreground"
              >
                <ArrowLeft className="size-3.5 shrink-0" />
                <span>{returnButtonLabel}</span>
              </Button>
            </div>
          )}
          <MobileSettingsNav {...mobileNavProps} />
        </div>

        <div
          id="main-content"
          tabIndex={-1}
          className="min-h-[calc(100dvh-var(--app-header-offset))] min-w-0 flex-1 bg-paper"
        >
          <header className="hidden h-12 items-center justify-between gap-3 border-b border-subtle px-5 sm:px-6 lg:flex">
            <h1 className="truncate text-label-lg font-semibold text-foreground">
              {resolvedActiveSectionItem.label ?? t('settingsPanel.settings')}
            </h1>
            {returnButtonLabel && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleReturnToCaller}
                className="h-7 shrink-0 gap-1.5 px-2.5 text-label-sm"
              >
                <ArrowLeft className="size-3.5 shrink-0" />
                <span>{returnButtonLabel}</span>
              </Button>
            )}
          </header>
          <div className="px-4 py-5 sm:px-6 sm:py-6">
            <div className="mx-auto max-w-3xl">{renderTabContent()}</div>
          </div>
        </div>
      </div>
    </Tabs>
  );
};

export default SettingsPanel;
