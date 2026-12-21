import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AISetupPopover } from './AISetupPopover';
import { navigateToSettingsTab } from '../utils/settingsNavigation';

vi.mock('../utils/settingsNavigation', () => ({
  navigateToSettingsTab: vi.fn(),
}));

describe('AISetupPopover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens an inline optional AI setup prompt and navigates to AI settings on confirmation', async () => {
    render(
      <AISetupPopover reason="missing">
        <button type="button">AI Analyze</button>
      </AISetupPopover>,
    );

    expect(screen.queryByText('尚未配置 AI 服务')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'AI Analyze' }));
    expect(await screen.findByText('尚未配置 AI 服务')).toBeInTheDocument();
    expect(screen.getByText('可选')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '打开 AI 设置' }));
    expect(navigateToSettingsTab).toHaveBeenCalledWith('ai');
  });

  it('dismisses the inline prompt without navigating when Not now is clicked', async () => {
    render(
      <AISetupPopover reason="incomplete">
        <button type="button">AI Analyze</button>
      </AISetupPopover>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'AI Analyze' }));
    expect(await screen.findByText(/当前 AI 服务配置不完整/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '暂不配置' }));
    expect(screen.queryByText('尚未配置 AI 服务')).not.toBeInTheDocument();
    expect(navigateToSettingsTab).not.toHaveBeenCalled();
  });
});
