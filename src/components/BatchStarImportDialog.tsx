import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { ChevronDown, ChevronRight, ExternalLink, History, Search, X } from 'lucide-react';
import { useT } from '../i18n/useT';
import { formatDate, formatNumber, parseValidDate } from '../i18n/format';
import { useAppStore } from '../store/useAppStore';
import {
  useBatchStarImport,
  type BatchStarCategoryStrategy,
  type BatchStarRow,
} from '../features/repositories/hooks/useBatchStarImport';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Modal } from './Modal';
import { logger } from '../services/logger';
import { useBatchStarHistory } from '../features/repositories/hooks/useBatchStarHistory';
import { composeAccessibleName } from '../utils/accessibleName';
import type { Repository } from '../types';

const LazyReadmeModal = lazy(() =>
  import('./ReadmeModal').then((module) => ({ default: module.ReadmeModal })),
);
type ReadmeRepository = Pick<Repository, 'full_name' | 'html_url' | 'owner' | 'default_branch'>;
type BatchStarInputMode = 'url' | 'text';

const CATEGORY_NONE = '__none__';
const CATEGORY_BY_GROUP = '__by_group__';
const CATEGORY_SINGLE_PREFIX = 'single:';

class ReadmeLoadBoundary extends Component<
  {
    title: string;
    closeLabel: string;
    errorMessage: string;
    onClose: () => void;
    children: ReactNode;
  },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    logger.errorFromError('ui.batchStar', 'Failed to load README preview', error, {
      componentStack: errorInfo.componentStack,
    });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Modal isOpen onClose={this.props.onClose} title={this.props.title}>
        <p role="alert">{this.props.errorMessage}</p>
        <Button variant="outline" className="mt-4" onClick={this.props.onClose}>
          {this.props.closeLabel}
        </Button>
      </Modal>
    );
  }
}

interface BatchStarImportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  initialText?: string;
  autoPreview?: boolean;
  requestKey?: string | number;
}

/**
 * Dialog for starring repositories parsed from online lists (GitHub Star Lists,
 * public Stars, Awesome Markdown) or pasted text: previews grouped details,
 * supports filtering, description translation, README preview, and target
 * category assignment.
 */
export function BatchStarImportDialog({
  isOpen,
  onClose,
  initialText,
  autoPreview = false,
  requestKey,
}: BatchStarImportDialogProps) {
  const t = useT('repositories');
  const language = useAppStore((state) => state.language);
  const customCategories = useAppStore((state) => state.customCategories);
  const [inputMode, setInputMode] = useState<BatchStarInputMode>('text');
  const [urlInput, setUrlInput] = useState('');
  const [text, setText] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editingText, setEditingText] = useState<string>();
  const [readmeRepository, setReadmeRepository] = useState<ReadmeRepository | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [onlyUnstarred, setOnlyUnstarred] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [categoryChoice, setCategoryChoice] = useState<string>(CATEGORY_NONE);
  const { history, historyError, record, edit } = useBatchStarHistory();
  const {
    rows,
    duplicateCount,
    inputError,
    isResolving,
    resolveProgress,
    sourceTitle,
    isStarring,
    syncError,
    translations,
    isTranslating,
    translationError,
    translationsVisible,
    preview,
    previewFromUrl,
    cancelPreview,
    toggleRow,
    toggleGroupSelection,
    selectAll,
    invertSelection,
    clearPreview,
    starSelected,
    toggleTranslations,
  } = useBatchStarImport();
  const lastHandledKeyRef = useRef<string | number | null>(null);

  useEffect(() => {
    if (!isOpen) {
      lastHandledKeyRef.current = null;
      return;
    }
    if (initialText === undefined) return;
    if (isStarring || isTranslating || (!autoPreview && isResolving)) return;
    const effectiveKey = requestKey ?? initialText;
    if (lastHandledKeyRef.current === effectiveKey) return;
    lastHandledKeyRef.current = effectiveKey;
    setInputMode('text');
    setText(initialText);
    setEditingText(undefined);
    setReadmeRepository(null);
    setHistoryOpen(false);
    setFilterQuery('');
    setOnlyUnstarred(false);
    setCollapsedGroups(new Set());
    if (autoPreview) {
      void preview(initialText, { supersede: true });
    } else {
      clearPreview();
    }
  }, [
    isOpen,
    initialText,
    autoPreview,
    requestKey,
    isResolving,
    isStarring,
    isTranslating,
    preview,
    clearPreview,
  ]);

  const hasGroups = useMemo(() => rows.some((row) => Boolean(row.groupName)), [rows]);

  useEffect(() => {
    if (!hasGroups && categoryChoice === CATEGORY_BY_GROUP) {
      setCategoryChoice(CATEGORY_NONE);
    }
  }, [hasGroups, categoryChoice]);

  const selectedCount = rows.filter((row) => row.status === 'ready' && row.selected).length;
  const starredCount = rows.filter((row) => row.status === 'starred').length;
  // locked 在解析与 Star 批处理期间同时禁用关闭，避免中途打断半完成的批次；
  // 翻译只读不改选区，允许随时关闭弹窗。
  const locked = isResolving || isStarring;
  const busy = locked || isTranslating;
  const hasSelectable = rows.some((row) => row.status === 'ready');
  const hasDescription = rows.some((row) => Boolean(row.detail?.description));

  const filteredIndexedRows = useMemo(() => {
    const query = filterQuery.trim().toLowerCase();
    return rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => {
        if (onlyUnstarred && (row.status === 'already-starred' || row.status === 'starred')) {
          return false;
        }
        if (!query) return true;
        const name = (
          row.detail?.full_name ??
          row.candidate.repositoryFullName ??
          row.candidate.originalValue
        ).toLowerCase();
        const desc = (row.detail?.description ?? '').toLowerCase();
        const group = (row.groupName ?? '').toLowerCase();
        const note = (row.inlineNote ?? '').toLowerCase();
        return (
          name.includes(query) ||
          desc.includes(query) ||
          group.includes(query) ||
          note.includes(query)
        );
      });
  }, [rows, filterQuery, onlyUnstarred]);

  const groupedSections = useMemo(() => {
    if (!hasGroups) return [];
    const map = new Map<string, Array<{ row: BatchStarRow; index: number }>>();
    for (const entry of filteredIndexedRows) {
      const key = entry.row.groupName ?? '';
      const bucket = map.get(key);
      if (bucket) {
        bucket.push(entry);
      } else {
        map.set(key, [entry]);
      }
    }
    return Array.from(map.entries()).map(([groupKey, entries]) => ({
      groupKey,
      entries,
    }));
  }, [hasGroups, filteredIndexedRows]);

  const availableCategories = useMemo(
    () => (Array.isArray(customCategories) ? customCategories.filter((c) => Boolean(c?.name)) : []),
    [customCategories],
  );

  const handleStarSelected = () => {
    if (categoryChoice === CATEGORY_BY_GROUP && hasGroups) {
      const strategy: BatchStarCategoryStrategy = { mode: 'by-group' };
      void starSelected(strategy);
      return;
    }
    if (categoryChoice.startsWith(CATEGORY_SINGLE_PREFIX)) {
      const categoryName = categoryChoice.slice(CATEGORY_SINGLE_PREFIX.length);
      if (categoryName) {
        const strategy: BatchStarCategoryStrategy = { mode: 'single', categoryName };
        void starSelected(strategy);
        return;
      }
    }
    void starSelected();
  };

  const toggleGroupCollapsed = (groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const errorLabels: Record<string, string> = {
    'sign-in': t('batchStar.sign-in'),
    'no-repositories': t('batchStar.no-repositories'),
    'too-many-repositories': t('batchStar.too-many-repositories'),
    'input-too-large': t('batchStar.input-too-large'),
    'unsupported-url': t('batchStar.unsupported-url'),
    'list-not-found': t('batchStar.list-not-found'),
    'empty-list': t('batchStar.empty-list'),
    'fetch-failed': t('batchStar.fetch-failed'),
    'response-too-large': t('batchStar.response-too-large'),
  };

  const renderRow = (row: BatchStarRow, index: number) => {
    const renamed =
      row.detail &&
      row.detail.full_name.toLowerCase() !== row.candidate.repositoryFullName.toLowerCase();
    const label =
      row.detail?.full_name ?? (row.candidate.repositoryFullName || row.candidate.originalValue);
    const statusKey =
      row.status === 'ready' && row.candidate.confidence === 'low' ? 'check-name' : row.status;
    // 已 Star（含本次批处理刚 Star 成功）的仓库固定为选中禁用态，
    // 与"无法再次 Star"的业务状态保持一致。
    const rowStarred = row.status === 'already-starred' || row.status === 'starred';
    const originalDescription =
      row.detail?.description || row.inlineNote || t('batchStar.no-description');
    const translatedDescription = row.detail ? translations[row.detail.full_name] : undefined;
    const description =
      translationsVisible && translatedDescription ? translatedDescription : originalDescription;
    const titleText =
      row.detail && renamed ? `${row.candidate.repositoryFullName} → ${label}` : label;
    const metadataId = `batch-star-row-meta-${index}`;

    return (
      <div
        key={`${row.candidate.originalValue}-${index}`}
        className={`p-3 transition-colors hover:bg-fill-hover ${rowStarred ? 'opacity-70' : ''}`}
      >
        <div className="flex items-start gap-2.5">
          <Checkbox
            checked={rowStarred ? true : row.selected}
            disabled={busy || row.status !== 'ready'}
            onCheckedChange={() => toggleRow(index)}
            aria-label={t('batchStar.select-repository', { name: label })}
            className="mt-1"
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                className="min-w-0 rounded-sm text-left"
                aria-label={composeAccessibleName(
                  titleText,
                  t('batchStar.view-readme', { name: label }),
                )}
                aria-describedby={row.detail || row.error ? metadataId : undefined}
                disabled={
                  locked || !row.candidate.repositoryFullName || row.candidate.status === 'invalid'
                }
                onClick={() => {
                  const fullName = row.detail?.full_name ?? row.candidate.repositoryFullName;
                  setReadmeRepository(
                    row.detail ?? {
                      full_name: fullName,
                      html_url: `https://github.com/${fullName}`,
                      owner: { login: fullName.split('/')[0], avatar_url: '' },
                    },
                  );
                }}
              >
                {row.detail ? (
                  <span className="break-all text-label font-medium text-foreground hover:underline">
                    {titleText}
                  </span>
                ) : (
                  <span className="break-all text-label font-medium text-foreground">
                    {titleText}
                  </span>
                )}
              </button>
              <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-fill-hover px-1.5 text-label-sm text-secondary">
                {t(`batchStar.${statusKey}`)}
              </span>
            </div>
            {(row.detail || row.error) && (
              <div id={metadataId}>
                {row.detail && (
                  <>
                    <p className="mt-1 text-label-sm leading-4.5 text-secondary">{description}</p>
                    <p className="mt-1 text-label-sm text-tertiary tabular-nums">
                      {row.detail.language || '—'} · ★{' '}
                      {formatNumber(row.detail.stargazers_count, language)}
                    </p>
                  </>
                )}
                {row.error && (
                  <p className="mt-1 break-all text-label-sm text-destructive">{row.error}</p>
                )}
              </div>
            )}
            {row.detail && (
              <a
                href={row.detail.html_url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('batchStar.open-github', { name: label })}
                className="mt-1.5 inline-flex items-center text-tertiary hover:text-foreground"
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      <Modal
        isOpen={isOpen && !readmeRepository}
        onClose={() => {
          if (!locked) onClose();
        }}
        closeDisabled={locked}
        title={t('batchStar.title')}
        maxWidth="max-w-3xl"
        scrollable
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex items-center gap-2 text-label-sm text-secondary">
                <span>{t('batchStar.target-category-label')}</span>
                <select
                  aria-label={t('batchStar.target-category-label')}
                  disabled={busy}
                  value={categoryChoice}
                  onChange={(event) => setCategoryChoice(event.target.value)}
                  className="h-8 rounded-md border border-subtle bg-sunken px-2.5 text-label-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                  data-testid="batch-star-category-select"
                >
                  <option value={CATEGORY_NONE}>{t('batchStar.category-none')}</option>
                  {hasGroups && (
                    <option value={CATEGORY_BY_GROUP}>{t('batchStar.category-by-group')}</option>
                  )}
                  {availableCategories.map((category) => (
                    <option key={category.id} value={`${CATEGORY_SINGLE_PREFIX}${category.name}`}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </label>
              <span className="text-label-sm text-tertiary tabular-nums">
                {starredCount > 0
                  ? t('batchStar.completed', { count: starredCount })
                  : t('batchStar.selected', { count: selectedCount })}
              </span>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="md" disabled={locked} onClick={onClose}>
                {t('batchStar.close')}
              </Button>
              <Button
                variant="primary"
                size="md"
                disabled={busy || selectedCount === 0}
                onClick={handleStarSelected}
              >
                {isStarring
                  ? t('batchStar.starring')
                  : t('batchStar.star-selected', { count: selectedCount })}
              </Button>
            </div>
          </div>
        }
      >
        {/* Top Mode Tabs + Paste History */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label={t('batchStar.mode-tabs-label')}
            className="inline-flex rounded-lg border border-subtle bg-sunken p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'url'}
              disabled={busy}
              onClick={() => {
                setInputMode('url');
                setHistoryOpen(false);
              }}
              className={`rounded-md px-3 py-1 text-label-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                inputMode === 'url'
                  ? 'bg-raised text-foreground shadow-sm'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              {t('batchStar.tab-online-url')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'text'}
              disabled={busy}
              onClick={() => setInputMode('text')}
              className={`rounded-md px-3 py-1 text-label-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                inputMode === 'text'
                  ? 'bg-raised text-foreground shadow-sm'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              {t('batchStar.tab-paste-text')}
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((value) => !value)}
            className="gap-1.5"
          >
            <History className="size-3.5" aria-hidden="true" />
            <span>{t('batchStar.history')}</span>
          </Button>
        </div>

        {inputMode === 'url' ? (
          <div className="space-y-2">
            <p className="text-label text-secondary">{t('batchStar.url-hint')}</p>
            <div className="flex items-center gap-2">
              <Input
                type="url"
                aria-label={t('batchStar.url-input-label')}
                value={urlInput}
                onChange={(event) => {
                  setUrlInput(event.target.value);
                  clearPreview();
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !busy && urlInput.trim()) {
                    event.preventDefault();
                    setCollapsedGroups(new Set());
                    void previewFromUrl?.(urlInput);
                  }
                }}
                disabled={busy}
                placeholder={t('batchStar.url-placeholder')}
                className="flex-1"
              />
              {isResolving ? (
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => cancelPreview?.()}
                  className="shrink-0 gap-1.5"
                  data-testid="batch-star-cancel-parse-btn"
                >
                  <X className="size-3.5" aria-hidden="true" />
                  <span>{t('batchStar.cancel-parse')}</span>
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="md"
                  disabled={busy || !urlInput.trim()}
                  onClick={() => {
                    setCollapsedGroups(new Set());
                    void previewFromUrl?.(urlInput);
                  }}
                  className="shrink-0"
                >
                  {t('batchStar.parse-url')}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            <p className="mb-2.5 text-label text-secondary">{t('batchStar.hint')}</p>
            <Textarea
              aria-label={t('batchStar.input-label')}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                clearPreview();
              }}
              disabled={busy}
              placeholder={t('batchStar.placeholder')}
              className="min-h-28 resize-y"
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="md"
                disabled={busy || !text.trim()}
                onClick={() => {
                  if (record(text, editingText)) setEditingText(text);
                  setCollapsedGroups(new Set());
                  void preview(text);
                }}
              >
                {isResolving ? t('batchStar.checking') : t('batchStar.preview')}
              </Button>
              {isResolving && (
                <Button
                  variant="outline"
                  size="md"
                  onClick={() => cancelPreview?.()}
                  className="gap-1.5"
                  data-testid="batch-star-cancel-parse-btn"
                >
                  <X className="size-3.5" aria-hidden="true" />
                  <span>{t('batchStar.cancel-parse')}</span>
                </Button>
              )}
              {editingText !== undefined && (
                <Button
                  variant="outline"
                  size="md"
                  disabled={busy || !text.trim()}
                  onClick={() => {
                    if (edit(editingText, text)) setEditingText(text);
                  }}
                >
                  {t('batchStar.save-history')}
                </Button>
              )}
              {duplicateCount > 0 && (
                <span className="text-label-sm text-tertiary tabular-nums">
                  {t('batchStar.duplicates', { count: duplicateCount })}
                </span>
              )}
            </div>
          </>
        )}

        {/* Batch Resolution Progress Bar */}
        {isResolving && resolveProgress && (
          <div
            aria-live="polite"
            data-testid="batch-star-resolve-progress"
            className="mt-2.5 space-y-1.5 rounded-md border border-subtle bg-sunken px-3 py-2"
          >
            <div className="flex items-center justify-between text-caption text-secondary tabular-nums">
              <span>
                {t('batchStar.resolving-progress', {
                  resolved: resolveProgress.resolved,
                  total: resolveProgress.total,
                  batch: resolveProgress.currentBatch,
                  totalBatches: resolveProgress.totalBatches,
                })}
              </span>
              <span>
                {Math.round((resolveProgress.resolved / Math.max(1, resolveProgress.total)) * 100)}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-raised">
              <div
                className="h-full rounded-full bg-accent-solid transition-all"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round(
                      (resolveProgress.resolved / Math.max(1, resolveProgress.total)) * 100,
                    ),
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {/* Source summary line for URL mode */}
        {inputMode === 'url' && (sourceTitle || duplicateCount > 0) && !isResolving && (
          <p className="mt-2 text-label-sm text-tertiary tabular-nums">
            {sourceTitle && (
              <span>
                {t('batchStar.parsed-source-summary', { title: sourceTitle, count: rows.length })}
              </span>
            )}
            {sourceTitle && duplicateCount > 0 ? ' · ' : ''}
            {duplicateCount > 0 && t('batchStar.duplicates', { count: duplicateCount })}
          </p>
        )}

        {historyError && (
          <p
            role="alert"
            className="mt-2.5 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive"
          >
            {t('batchStar.history-error')}
          </p>
        )}
        {historyOpen && (
          <section className="mt-3 space-y-1.5" aria-label={t('batchStar.history')}>
            <p className="text-label-sm text-tertiary">{t('batchStar.history-hint')}</p>
            {history.length === 0 && (
              <p className="text-label-sm text-tertiary">{t('batchStar.history-empty')}</p>
            )}
            {history.map((entry) => {
              const generatedDate = parseValidDate(entry.generatedAt);
              return (
                <button
                  key={entry.text}
                  type="button"
                  disabled={busy}
                  className="block w-full rounded-md bg-sunken p-2.5 text-left text-label shadow-elev-0 transition-colors hover:bg-fill-hover"
                  onClick={() => {
                    setInputMode('text');
                    setText(entry.text);
                    setEditingText(entry.text);
                    clearPreview();
                  }}
                >
                  {generatedDate && (
                    <time
                      dateTime={generatedDate.toISOString()}
                      className="text-label-sm text-tertiary tabular-nums"
                    >
                      {formatDate(generatedDate, language, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </time>
                  )}
                  <span className="mt-1 block whitespace-pre-wrap break-all line-clamp-2 text-foreground">
                    {entry.text}
                  </span>
                </button>
              );
            })}
          </section>
        )}
        {inputError && (
          <p
            role="alert"
            className="mt-2.5 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive"
          >
            {errorLabels[inputError] ?? inputError}
          </p>
        )}
        {syncError && (
          <p
            role="alert"
            className="mt-2.5 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive"
          >
            {t('batchStar.sync-failed')}: {syncError}
          </p>
        )}
        {translationError && (
          <p
            role="alert"
            className="mt-2.5 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive"
          >
            {t('batchStar.translation-failed')}: {translationError}
          </p>
        )}
        {rows.length > 0 && (
          <div className="mt-4 space-y-2.5" aria-label={t('batchStar.results')}>
            {/* Filter & Batch Actions Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative w-52">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
                    aria-hidden="true"
                  />
                  <Input
                    type="search"
                    aria-label={t('batchStar.filter-placeholder')}
                    value={filterQuery}
                    onChange={(event) => setFilterQuery(event.target.value)}
                    placeholder={t('batchStar.filter-placeholder')}
                    className="h-8 pl-8 text-label-sm"
                  />
                </div>
                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-label-sm text-secondary">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={onlyUnstarred}
                    onClick={() => setOnlyUnstarred((value) => !value)}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                      onlyUnstarred
                        ? 'border-accent-solid bg-accent-solid'
                        : 'border-subtle bg-sunken'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block size-3.5 rounded-full bg-raised shadow-xs transition-transform ${
                        onlyUnstarred ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <span>{t('batchStar.only-unstarred')}</span>
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !hasSelectable}
                  onClick={selectAll}
                >
                  {t('batchStar.select-all')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !hasSelectable}
                  onClick={invertSelection}
                >
                  {t('batchStar.invert-selection')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !hasDescription}
                  onClick={() => void toggleTranslations()}
                >
                  {isTranslating
                    ? t('batchStar.translating')
                    : translationsVisible
                      ? t('batchStar.show-original')
                      : t('batchStar.translate-descriptions')}
                </Button>
              </div>
            </div>

            {filteredIndexedRows.length === 0 ? (
              <div className="rounded-lg border border-subtle bg-sunken px-4 py-6 text-center text-label-sm text-tertiary">
                {t('batchStar.no-filtered-results')}
              </div>
            ) : hasGroups ? (
              <div className="divide-y divide-separator overflow-hidden rounded-lg border border-subtle bg-raised shadow-elev-0">
                {groupedSections.map(({ groupKey, entries }) => {
                  const displayGroupName = groupKey || t('batchStar.ungrouped-section');
                  const collapsed = collapsedGroups.has(groupKey);
                  const groupReadyRows = rows.filter(
                    (row) => (row.groupName ?? '') === groupKey && row.status === 'ready',
                  );
                  const groupSelectedReady = groupReadyRows.filter((row) => row.selected).length;
                  const allGroupReadySelected =
                    groupReadyRows.length > 0 && groupSelectedReady === groupReadyRows.length;

                  return (
                    <div
                      key={groupKey || '__ungrouped__'}
                      data-testid={`batch-star-group-${groupKey || 'ungrouped'}`}
                    >
                      <div className="flex items-center justify-between gap-2 bg-sunken/70 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Checkbox
                            checked={allGroupReadySelected}
                            disabled={busy || groupReadyRows.length === 0}
                            onCheckedChange={() => toggleGroupSelection?.(groupKey)}
                            aria-label={t('batchStar.select-group', { name: displayGroupName })}
                          />
                          <button
                            type="button"
                            aria-expanded={!collapsed}
                            onClick={() => toggleGroupCollapsed(groupKey)}
                            className="flex min-w-0 items-center gap-1.5 text-left text-label font-semibold text-foreground hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 rounded-xs"
                          >
                            {collapsed ? (
                              <ChevronRight
                                className="size-4 shrink-0 text-tertiary"
                                aria-hidden="true"
                              />
                            ) : (
                              <ChevronDown
                                className="size-4 shrink-0 text-tertiary"
                                aria-hidden="true"
                              />
                            )}
                            <span className="truncate">{displayGroupName}</span>
                          </button>
                        </div>
                        <span className="shrink-0 text-caption text-tertiary tabular-nums">
                          {t('batchStar.group-starable-count', {
                            selected: groupSelectedReady,
                            total: groupReadyRows.length,
                          })}
                        </span>
                      </div>
                      {!collapsed && (
                        <div className="divide-y divide-separator border-t border-subtle">
                          {entries.map(({ row, index }) => renderRow(row, index))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="divide-y divide-separator overflow-hidden rounded-lg bg-raised shadow-elev-0">
                {filteredIndexedRows.map(({ row, index }) => renderRow(row, index))}
              </div>
            )}
          </div>
        )}
      </Modal>
      {readmeRepository && (
        <ReadmeLoadBoundary
          title={t('batchStar.view-readme', { name: readmeRepository.full_name })}
          closeLabel={t('batchStar.close')}
          errorMessage={t('batchStar.readme-load-error')}
          onClose={() => setReadmeRepository(null)}
        >
          <Suspense
            fallback={
              <Modal
                isOpen
                onClose={() => setReadmeRepository(null)}
                title={t('batchStar.view-readme', { name: readmeRepository.full_name })}
              >
                <p role="status">{t('batchStar.loading-readme')}</p>
              </Modal>
            }
          >
            <LazyReadmeModal
              isOpen
              repository={readmeRepository}
              onClose={() => setReadmeRepository(null)}
            />
          </Suspense>
        </ReadmeLoadBoundary>
      )}
    </>
  );
}
