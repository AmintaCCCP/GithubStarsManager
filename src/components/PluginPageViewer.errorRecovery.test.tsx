import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getPage, requestPageCapability, getSearchEndpoint, searchWeb, confirm, getState } =
  vi.hoisted(() => ({
    getPage: vi.fn(),
    requestPageCapability: vi.fn(),
    getSearchEndpoint: vi.fn(),
    searchWeb: vi.fn(),
    confirm: vi.fn(),
    getState: vi.fn(),
  }));

vi.mock('../plugins/pluginClient', () => ({
  pluginClient: { getPage, requestPageCapability, getSearchEndpoint, searchWeb },
}));
vi.mock('../hooks/useDialog', () => ({ useDialog: () => ({ confirm }) }));
const storeState: Record<string, unknown> = { language: 'en', getState };
vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    (selector?: (state: unknown) => unknown) => (selector ? selector(storeState) : storeState),
    { getState: (...args: unknown[]) => getState(...(args as [])) },
  ),
}));

import { makeT } from '../i18n/useT';
import { PluginPageViewer } from './PluginPageViewer';

const t = makeT('en', 'app');

describe('PluginPageViewer error recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows InlineErrorState on page load failure and reloads on Retry', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();

    getPage
      .mockResolvedValueOnce({
        success: false,
        error: { code: 'SOURCE_LIST_TIMEOUT', message: 'Internal IPC timeout stack trace' },
      })
      .mockResolvedValueOnce({
        success: true,
        url: 'plugin-page://com.example.page/dashboard/index.html',
      });

    try {
      render(
        <PluginPageViewer
          pluginId="com.example.page"
          pluginName="Example"
          pageId="dashboard"
          pageTitle="Dashboard"
          onClose={vi.fn()}
          t={t}
        />,
      );

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('timed out');
      expect(alert).not.toHaveTextContent('Internal IPC timeout stack trace');
      expect(alert).not.toHaveTextContent('SOURCE_LIST_TIMEOUT');
      expect(consoleErrorSpy).toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Retry' }));

      await waitFor(() => {
        expect(screen.getByTitle('Example: Dashboard')).toBeInTheDocument();
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(getPage).toHaveBeenCalledTimes(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
