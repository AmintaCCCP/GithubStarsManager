import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentActivity } from './AgentActivity';
import type { RepositoryChatToolEvent } from '../../../types/repositoryChat';

const event = (overrides: Partial<RepositoryChatToolEvent>): RepositoryChatToolEvent => ({
  id: overrides.id ?? 'event-1',
  sessionId: 'session-1',
  messageId: 'message-1',
  toolName: 'read_repo_file',
  status: 'success',
  paramSummary: 'README.md',
  durationMs: 3000,
  createdAt: '2026-08-26T00:00:00.000Z',
  ...overrides,
});

describe('AgentActivity', () => {
  it('uses wall-clock turn time instead of summing overlapping tool durations', () => {
    render(
      <AgentActivity
        isRunning={false}
        events={[
          event({ id: 'first', createdAt: '2026-08-26T00:00:00.000Z' }),
          event({ id: 'second', createdAt: '2026-08-26T00:00:05.000Z' }),
        ]}
      />,
    );

    expect(screen.getByText(/5\.0s/)).toBeInTheDocument();
  });

  it('shows a failed summary icon when the turn failed', () => {
    render(<AgentActivity isRunning={false} failed events={[event({})]} />);

    const summary = screen.getByText(/Finished|已完成/).closest('summary');
    expect(summary?.querySelector('.lucide-x')).toBeInTheDocument();
  });

  it('shows a muted stopped icon and summary when the turn was aborted', () => {
    const { container } = render(
      <AgentActivity isRunning={false} aborted events={[event({ status: 'running' })]} />,
    );

    const summary = screen.getByText(/Stopped|已停止/).closest('summary');
    expect(summary?.querySelector('.lucide-circle-stop')).toBeInTheDocument();
    expect(summary?.querySelector('.lucide-x')).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-circle-dashed')).not.toBeInTheDocument();
  });

  it('does not keep a retried tool spinning after its latest event succeeds', () => {
    const { container } = render(
      <AgentActivity
        isRunning={false}
        events={[
          event({ id: 'running', status: 'running' }),
          event({ id: 'success', status: 'success' }),
        ]}
      />,
    );

    expect(container.querySelector('.lucide-circle-dashed')).not.toBeInTheDocument();
  });

  it('renders global chat vector recall summary, non-zero duration, and expanded recall details', () => {
    render(
      <AgentActivity
        isRunning={false}
        events={[
          event({
            id: 'recall-1',
            toolName: 'recall_starred_repositories',
            stage: 'retrieval',
            paramSummary: 'Which monitoring tools are self-hosted?',
            detail: '8 repositories (vector)',
            resultSize: 8,
            durationMs: 400,
            createdAt: '2026-08-26T00:00:00.000Z',
          }),
          event({
            id: 'metrics-1',
            toolName: 'turn_metrics',
            stage: 'answer',
            paramSummary: '8 repositories (vector)',
            detail: JSON.stringify({
              llmCalls: 1,
              toolCalls: 1,
              rounds: 1,
              ttftMs: 500,
              totalMs: 2400,
              fastPath: false,
              endReason: 'global_recall_complete',
            }),
            durationMs: 2400,
            createdAt: '2026-08-26T00:00:02.400Z',
          }),
        ]}
      />,
    );

    expect(
      screen.getByText(
        /已完成 · 召回 8 个仓库 · 向量检索 · 2\.4s|Finished · Recalled 8 repositories · Vector search · 2\.4s/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /召回 8 个星标仓库 · 向量检索|Recalled 8 starred repositories · Vector search/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('0.4s')).toBeInTheDocument();
  });

  it('renders local search mode and falls back to single-event durationMs for legacy global sessions without turn_metrics', () => {
    render(
      <AgentActivity
        isRunning={false}
        events={[
          event({
            id: 'legacy-recall',
            toolName: 'recall_starred_repositories',
            stage: 'retrieval',
            paramSummary: 'Compare frontend frameworks',
            detail: '5 repositories (local)',
            resultSize: undefined,
            durationMs: 650,
            createdAt: '2026-08-26T00:00:00.000Z',
          }),
        ]}
      />,
    );

    expect(
      screen.getByText(
        /已完成 · 召回 5 个仓库 · 本地检索 · 0\.7s|Finished · Recalled 5 repositories · Local search · 0\.7s/,
      ),
    ).toBeInTheDocument();
  });

  it('renders global stopped summary when a global chat turn is aborted', () => {
    render(
      <AgentActivity
        isRunning={false}
        aborted
        events={[
          event({
            id: 'aborted-recall',
            toolName: 'recall_starred_repositories',
            stage: 'retrieval',
            paramSummary: 'Find CLI tools',
            detail: '3 repositories (local)',
            resultSize: 3,
            durationMs: 300,
          }),
        ]}
      />,
    );

    expect(
      screen.getByText(
        /已停止 · 召回 3 个仓库 · 本地检索 · 0\.3s|Stopped · Recalled 3 repositories · Local search · 0\.3s/,
      ),
    ).toBeInTheDocument();
  });
});
