import { useT } from '../i18n/useT';
import { useUserFacingError } from '../utils/userFacingError';
import React, { Suspense, useState, useMemo, useEffect } from 'react';
import {
  Settings,
  Calendar,
  FolderGit2,
  MonitorCog,
  Moon,
  Sun,
  LogOut,
  Compass,
  GitFork,
  FileCode2,
  Menu,
  X,
  Check,
  ChevronDown,
  Trash2,
  UserPlus,
  ArrowLeftRight,
  Search,
  Bell,
} from 'lucide-react';
import { Button } from './ui/button';
import { Avatar } from './ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useDialog } from '../hooks/useDialog';
import { useAccountProfiles } from '../hooks/useAccountProfiles';
import type { ProfileEntry } from '../services/profileStorage';
import { isElectron } from '../services/electronProxy';
import { detectDevicePlatformSync } from '../utils/deviceTarget';
import { composeAccessibleName } from '../utils/accessibleName';
import {
  getSettingsDirtySnapshot,
  requestLeaveSettingsIfDirty,
  useSettingsDirtyState,
} from './settings/SettingsDirtyContext';
import { HeaderMenuId, AppState } from '../types';
import {
  COMMAND_PALETTE_OPEN_ACCOUNT_SWITCHER_EVENT,
  OPEN_COMMAND_PALETTE_EVENT,
} from '../features/command-palette/hooks/useGlobalCommandPalette';
import { useWatchInbox } from '../features/notifications/hooks/useWatchInbox';
import { formatUnreadBadgeCount } from '../features/notifications/application/watchInboxFilters';
import { WatchInboxSheet } from './WatchInboxSheet';

const LazyAddAccountModal = React.lazy(() =>
  import('./AddAccountModal').then((module) => ({ default: module.AddAccountModal })),
);

const MENU_META: Record<
  HeaderMenuId,
  {
    icon: React.ComponentType<{ className?: string }>;
    labelZh: string;
    labelEn: string;
  }
> = {
  repositories: { icon: FolderGit2, labelZh: '仓库', labelEn: 'Repositories' },
  gists: { icon: FileCode2, labelZh: 'Gist', labelEn: 'Gist' },
  releases: { icon: Calendar, labelZh: '发布', labelEn: 'Releases' },
  forks: { icon: GitFork, labelZh: '复刻', labelEn: 'Forks' },
  subscription: { icon: Compass, labelZh: '发现', labelEn: 'Discover' },
  settings: { icon: Settings, labelZh: '设置', labelEn: 'Settings' },
};

const NEXT_THEME_MODE: Record<AppState['themeMode'], AppState['themeMode']> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

const THEME_MODE_META: Record<
  AppState['themeMode'],
  {
    icon: React.ComponentType<{ className?: string }>;
    labelKey: 'themeSettingsCard.system' | 'themeSettingsCard.light' | 'themeSettingsCard.dark';
  }
> = {
  system: { icon: MonitorCog, labelKey: 'themeSettingsCard.system' },
  light: { icon: Sun, labelKey: 'themeSettingsCard.light' },
  dark: { icon: Moon, labelKey: 'themeSettingsCard.dark' },
};

const LG_MEDIA_QUERY = '(min-width: 1024px)';

export const Header: React.FC = () => {
  const {
    user,
    themeMode,
    currentView,
    headerMenuConfig,
    setThemeMode,
    setCurrentView,
    setSettingsReturnView,
    logout,
  } = useAppStore(
    useShallow((state) => ({
      user: state.user,
      themeMode: state.themeMode,
      currentView: state.currentView,
      headerMenuConfig: state.headerMenuConfig,
      setThemeMode: state.setThemeMode,
      setCurrentView: state.setCurrentView,
      setSettingsReturnView: state.setSettingsReturnView,
      logout: state.logout,
      language: state.language,
    })),
  );

  const { confirm, toast } = useDialog();
  const resolveError = useUserFacingError();
  const settingsDirty = useSettingsDirtyState();
  const showSettingsDirtyDot = currentView === 'settings' && settingsDirty.isDirty;
  const {
    profiles,
    activeProfileId,
    isSwitching,
    removingProfileIds,
    switchAccount,
    addAccount,
    removeProfile,
  } = useAccountProfiles();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const {
    isOpen: inboxOpen,
    setOpen: setInboxOpen,
    unreadCount: inboxUnreadCount,
  } = useWatchInbox({ enablePolling: Boolean(user) });
  const inboxBadgeText = formatUnreadBadgeCount(inboxUnreadCount);

  useEffect(() => {
    const handleOpenAccountSwitcher = () => {
      setAccountMenuOpen(true);
    };
    window.addEventListener(COMMAND_PALETTE_OPEN_ACCOUNT_SWITCHER_EVENT, handleOpenAccountSwitcher);
    return () => {
      window.removeEventListener(
        COMMAND_PALETTE_OPEN_ACCOUNT_SWITCHER_EVENT,
        handleOpenAccountSwitcher,
      );
    };
  }, []);
  const [isLgViewport, setIsLgViewport] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(LG_MEDIA_QUERY).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia(LG_MEDIA_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      setIsLgViewport(event.matches);
    };
    setIsLgViewport(mediaQuery.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
    return undefined;
  }, []);

  const visibleMenus = useMemo(
    () => [...headerMenuConfig].filter((item) => item.visible).sort((a, b) => a.order - b.order),
    [headerMenuConfig],
  );

  const t = useT('app');

  const currentThemeMeta = THEME_MODE_META[themeMode] ?? THEME_MODE_META.system;
  const nextThemeMode = NEXT_THEME_MODE[themeMode] ?? 'light';
  const nextThemeMeta = THEME_MODE_META[nextThemeMode];
  const ThemeIcon = currentThemeMeta.icon;
  const themeCycleLabel = t('header.theme-cycle', {
    current: t(currentThemeMeta.labelKey),
    next: t(nextThemeMeta.labelKey),
  });

  const needsStoplightClearance = useMemo(() => {
    if (typeof window === 'undefined' || !isElectron()) return false;
    const isMac = detectDevicePlatformSync() === 'macos';
    const hasInsetTitlebar =
      document.documentElement.dataset.titlebar === 'hidden-inset' ||
      document.documentElement.dataset.titlebar === 'hiddenInset';
    return isMac && hasInsetTitlebar;
  }, []);

  // A fresh install has no registry entry for the signed-in profile, so fall
  // back to the live user data — otherwise the switch submenu renders empty.
  const menuProfiles = useMemo<ProfileEntry[]>(() => {
    if (profiles.length > 0) return profiles;
    return [
      {
        id: activeProfileId,
        login: user?.login,
        name: user?.name ?? undefined,
        avatarUrl: user?.avatar_url,
      },
    ];
  }, [profiles, activeProfileId, user]);

  const requestRemoveProfile = async (profileId: string, displayName: string) => {
    const confirmed = await confirm(
      t('accountSwitcher.remove-account-confirm-title'),
      t('accountSwitcher.remove-account-confirm-desc', { account: displayName }),
      { type: 'danger', confirmText: t('accountSwitcher.remove-account-confirm-action') },
    );
    if (!confirmed) return;
    try {
      await removeProfile(profileId);
    } catch (err) {
      console.error('Failed to remove profile:', err);
      toast(resolveError(err, { fallback: t('accountSwitcher.remove-account-failed') }), 'error');
    }
  };

  const navigateToView = async (targetView: AppState['currentView'], targetLabel: string) => {
    if (currentView === 'settings' && targetView !== 'settings' && settingsDirty.isDirty) {
      const allowed = await requestLeaveSettingsIfDirty({
        dialog: { confirm },
        t,
        targetLabel,
      });
      if (!allowed) return;
    }
    if (targetView === 'settings') {
      setSettingsReturnView?.(null);
    }
    setCurrentView(targetView);
  };

  const requestOpenAddAccount = async () => {
    if (currentView === 'settings' && getSettingsDirtySnapshot().isDirty) {
      const allowed = await requestLeaveSettingsIfDirty({
        dialog: { confirm },
        t,
        targetLabel: t('accountSwitcher.add-account'),
      });
      if (!allowed) return;
    }
    setAddAccountOpen(true);
  };

  const handleAddAccountSubmit = async (token: string, copySettings: boolean) => {
    if (currentView === 'settings' && getSettingsDirtySnapshot().isDirty) {
      const allowed = await requestLeaveSettingsIfDirty({
        dialog: { confirm },
        t,
        targetLabel: t('accountSwitcher.add-account'),
      });
      if (!allowed) return;
    }
    await addAccount(token, copySettings);
  };

  const requestSwitchAccount = async (profileId: string, displayName: string) => {
    if (currentView === 'settings' && settingsDirty.isDirty) {
      const allowed = await requestLeaveSettingsIfDirty({
        dialog: { confirm },
        t,
        targetLabel: displayName,
      });
      if (!allowed) return;
    }
    try {
      await switchAccount(profileId);
    } catch (err) {
      console.error('Failed to switch account:', err);
      toast(
        resolveError(err, {
          fallback: t('accountSwitcher.switch-account-failed'),
        }),
        'error',
      );
    }
  };

  const requestLogout = async () => {
    if (currentView === 'settings' && getSettingsDirtySnapshot().isDirty) {
      const allowed = await requestLeaveSettingsIfDirty({
        dialog: { confirm },
        t,
        targetLabel: t('header.logout'),
        messageOverride: `${t('settingsPanel.unsaved-changes-switch-message', { target: t('header.logout') })} ${t('header.logout-only-clears-credentials-repositories-ai-a')}`,
        confirmTextOverride: t('header.discard-and-logout'),
        extraActionTextOverride: t('header.save-and-logout'),
      });
      if (!allowed) return;
      logout();
      return;
    }

    const confirmed = await confirm(
      t('header.logout-confirmation'),
      t('header.logout-only-clears-credentials-repositories-ai-a'),
      { type: 'warning' },
    );
    if (!confirmed) return;

    logout();
  };

  return (
    <header className="linear-header titlebar-drag-region hd-drag sticky top-0 z-(--app-z-header) border-b border-subtle bg-navigator">
      <div className="h-full w-full px-3 sm:px-4">
        <div
          className={`flex h-full items-center justify-between gap-3 ${
            needsStoplightClearance ? 'pl-[76px]' : ''
          }`}
        >
          {/* Logo and Title */}
          <div className="flex min-w-0 items-center gap-2">
            {/* Mobile Dropdown Menu (<768px) */}
            <DropdownMenu open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="titlebar-no-drag hd-btns size-control shrink-0 text-secondary hover:bg-fill-hover hover:text-foreground md:hidden"
                  aria-label={t('header.menu')}
                >
                  {mobileMenuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52 md:hidden">
                {visibleMenus.map((menuItem) => {
                  const meta = MENU_META[menuItem.id];
                  const Icon = meta.icon;
                  const label = t(`header.menu-${menuItem.id}`);
                  const isActive = currentView === menuItem.id;
                  const hasDirtyDot = menuItem.id === 'settings' && showSettingsDirtyDot;
                  return (
                    <DropdownMenuItem
                      key={menuItem.id}
                      onSelect={() => {
                        const targetView = menuItem.id as AppState['currentView'];
                        setMobileMenuOpen(false);
                        void navigateToView(targetView, label);
                      }}
                      aria-current={isActive ? 'page' : undefined}
                      className={isActive ? 'bg-fill-selected text-foreground' : undefined}
                    >
                      <Icon className="mr-2 size-4" />
                      <span className="flex-1">{label}</span>
                      {hasDirtyDot && (
                        <span
                          aria-label={t('header.settings-unsaved-changes')}
                          title={t('header.settings-unsaved-changes')}
                          className="ml-2 inline-block size-1.5 shrink-0 rounded-full bg-warning"
                        />
                      )}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>

            <div className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-paper shadow-elev-0">
              <img
                src="./icon.png"
                alt="GitHub Stars Manager" // i18n-allow-literal
                className="h-full w-full object-cover"
              />
            </div>
            <div className="min-w-0 hidden sm:block">
              <span className="block truncate text-label font-semibold tracking-[-0.011em] text-foreground">
                GitHub Stars Manager {/* i18n-allow-literal */}
              </span>
            </div>
            <div className="min-w-0 sm:hidden">
              <span className="block truncate text-label font-semibold tracking-[-0.011em] text-foreground">
                GitHub Stars {/* i18n-allow-literal */}
              </span>
            </div>
          </div>

          {/* Navigation - Desktop & Tablet (≥768px) */}
          <nav
            aria-label={t('header.menu')}
            className="titlebar-no-drag hd-btns hidden items-center gap-1 md:inline-flex"
          >
            {visibleMenus.map((menuItem) => {
              const meta = MENU_META[menuItem.id];
              const Icon = meta.icon;
              const label = t(`header.menu-${menuItem.id}`);
              const isActive = currentView === menuItem.id;
              const hasDirtyDot = menuItem.id === 'settings' && showSettingsDirtyDot;
              const navButton = (
                <button
                  type="button"
                  onClick={() => {
                    const targetView = menuItem.id as AppState['currentView'];
                    void navigateToView(targetView, label);
                  }}
                  aria-pressed={isActive}
                  aria-label={
                    hasDirtyDot ? `${label} (${t('header.settings-unsaved-changes')})` : label
                  }
                  title={hasDirtyDot ? t('header.settings-unsaved-changes') : undefined}
                  className={`motion-press inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-label font-medium select-none outline-none transition-colors duration-micro ease-out-subtle focus-visible:ring-2 focus-visible:ring-ring ${
                    isActive
                      ? 'bg-fill-selected text-foreground'
                      : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                >
                  <Icon
                    className={`size-3.5 shrink-0 ${isActive ? 'text-foreground' : 'text-tertiary'}`}
                  />
                  <span className="hidden lg:inline">{label}</span>
                  {hasDirtyDot && (
                    <span
                      data-testid="settings-nav-dirty-dot"
                      aria-hidden="true"
                      className="inline-block size-1.5 shrink-0 rounded-full bg-warning"
                    />
                  )}
                </button>
              );

              if (isLgViewport) {
                return <React.Fragment key={menuItem.id}>{navButton}</React.Fragment>;
              }

              return (
                <Tooltip key={menuItem.id}>
                  <TooltipTrigger asChild>{navButton}</TooltipTrigger>
                  <TooltipContent className="lg:hidden">{label}</TooltipContent>
                </Tooltip>
              );
            })}
          </nav>

          {/* User Actions */}
          <div className="titlebar-no-drag hd-btns flex items-center gap-1">
            {/* Command Palette Trigger */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT))}
                  aria-label={t('commandPalette.open-trigger')}
                  aria-keyshortcuts="Control+K Meta+K"
                  className="hidden h-7 items-center gap-1.5 rounded-md border border-subtle bg-sunken/80 px-2 text-caption text-secondary hover:bg-fill-hover hover:text-foreground md:inline-flex"
                >
                  <Search className="size-3" aria-hidden="true" />
                  <kbd aria-hidden="true" className="font-mono text-caption text-tertiary">
                    {detectDevicePlatformSync() === 'macos' ? '⌘K' : 'Ctrl+K'}
                  </kbd>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t('commandPalette.open-trigger')}</TooltipContent>
            </Tooltip>

            {/* Watch Inbox Bell Trigger */}
            {user && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => setInboxOpen(!inboxOpen)}
                    aria-label={
                      inboxBadgeText
                        ? composeAccessibleName(
                            t('common:watchInbox.open-trigger'),
                            t('common:watchInbox.unread-count', { count: inboxUnreadCount }),
                          )
                        : t('common:watchInbox.open-trigger')
                    }
                    aria-expanded={inboxOpen}
                    data-testid="header-watch-inbox-trigger"
                    className={`relative size-control rounded-md transition-colors ${
                      inboxOpen
                        ? 'bg-accent-tint text-accent-text'
                        : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                    }`}
                  >
                    <Bell className="size-4" aria-hidden="true" />
                    {inboxBadgeText && (
                      <span
                        data-testid="header-watch-inbox-badge"
                        aria-hidden="true"
                        className="pointer-events-none absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-white tabular-nums"
                      >
                        {inboxBadgeText}
                      </span>
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{t('common:watchInbox.open-trigger')}</TooltipContent>
              </Tooltip>
            )}

            {/* Theme Toggle */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setThemeMode(nextThemeMode)}
                  aria-label={themeCycleLabel}
                  className="size-control rounded-md text-secondary hover:bg-fill-hover hover:text-foreground"
                >
                  <ThemeIcon className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{themeCycleLabel}</TooltipContent>
            </Tooltip>

            {/* User Profile */}
            {user && (
              <DropdownMenu open={accountMenuOpen} onOpenChange={setAccountMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="motion-press inline-flex h-control min-w-0 items-center gap-1.5 rounded-md pl-1 pr-1.5 text-label font-medium text-secondary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-fill-hover data-[state=open]:text-foreground"
                    aria-label={`${user.name || user.login}, ${t('accountSwitcher.account-menu')}`}
                  >
                    <Avatar
                      src={user.avatar_url}
                      alt=""
                      fallbackName={user.name || user.login}
                      className="size-5 rounded-sm shadow-elev-0"
                    />
                    <span className="hidden min-w-0 max-w-[9rem] truncate text-left text-label-sm font-medium text-foreground sm:block">
                      {user.name || user.login}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-tertiary" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem
                    onSelect={() => {
                      void requestOpenAddAccount();
                    }}
                  >
                    <UserPlus className="mr-2 size-4" />
                    {t('accountSwitcher.add-account')}
                  </DropdownMenuItem>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger disabled={isSwitching}>
                      <ArrowLeftRight className="mr-2 size-4" />
                      {t('accountSwitcher.switch-account')}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="w-60">
                      {menuProfiles.map((profile) => {
                        const isCurrent = profile.id === activeProfileId;
                        const displayName = profile.login || profile.name || profile.id;
                        return (
                          <DropdownMenuItem
                            key={profile.id}
                            disabled={isSwitching || removingProfileIds.includes(profile.id)}
                            onSelect={() => {
                              if (!isCurrent) {
                                void requestSwitchAccount(profile.id, displayName);
                              }
                            }}
                            className="flex items-center justify-between gap-2"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Avatar
                                src={profile.avatarUrl}
                                alt={displayName}
                                fallbackName={displayName}
                                className="size-5 rounded-sm shadow-elev-0"
                              />
                              <span className="truncate text-label">{displayName}</span>
                            </div>
                            {isCurrent && (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-accent-tint px-1.5 py-0.5 text-caption font-medium text-accent-text">
                                <Check className="size-3" />
                                {t('accountSwitcher.active-badge')}
                              </span>
                            )}
                          </DropdownMenuItem>
                        );
                      })}
                      {menuProfiles.some((p) => p.id !== activeProfileId) && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuLabel className="text-caption font-medium text-destructive">
                            {t('accountSwitcher.danger-zone')}
                          </DropdownMenuLabel>
                          {menuProfiles
                            .filter((p) => p.id !== activeProfileId)
                            .map((profile) => {
                              const displayName = profile.login || profile.name || profile.id;
                              return (
                                <DropdownMenuItem
                                  key={`remove-${profile.id}`}
                                  disabled={isSwitching || removingProfileIds.includes(profile.id)}
                                  onSelect={() => {
                                    void requestRemoveProfile(profile.id, displayName);
                                  }}
                                  className="text-destructive focus:bg-destructive-tint focus:text-destructive"
                                >
                                  <Trash2 className="mr-2 size-4 text-destructive" />
                                  <span className="truncate">
                                    {t('accountSwitcher.remove-account')}: {displayName}
                                  </span>
                                </DropdownMenuItem>
                              );
                            })}
                        </>
                      )}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      void requestLogout();
                    }}
                  >
                    <LogOut className="mr-2 size-4" />
                    {t('header.logout')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      </div>
      {user && <WatchInboxSheet />}
      {addAccountOpen && (
        <Suspense fallback={null}>
          <LazyAddAccountModal
            open={addAccountOpen}
            onOpenChange={setAddAccountOpen}
            onSubmit={handleAddAccountSubmit}
          />
        </Suspense>
      )}
    </header>
  );
};
