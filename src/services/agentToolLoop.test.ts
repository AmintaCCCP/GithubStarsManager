import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIConfig, Repository } from '../types';
import type { RepositoryChatSession } from '../types/repositoryChat';

const mocks = vi.hoisted(() => ({
  generateChatText: vi.fn(),
  generateChatTextStream: vi.fn(),
  generateWithTools: vi.fn(),
  getRepositoryTree: vi.fn(),
  getRepositoryFile: vi.fn(),
  getRepositoryMarkdownEvidenceFile: vi.fn(),
  getRepositoryReleases: vi.fn(),
  searchRepositoryIssues: vi.fn(),
  getRepositoryIssueComments: vi.fn(),
}));

vi.mock('./aiService', () => ({
  AIService: class {
    generateChatText = mocks.generateChatText;
    generateChatTextDetailed = async (...args: Parameters<typeof mocks.generateChatText>) => ({
      text: await mocks.generateChatText(...args),
      finishReason: 'stop',
    });
    generateChatTextStream = mocks.generateChatTextStream;
    generateWithTools = mocks.generateWithTools;
  },
  isAIStreamUnsupportedError: (error: unknown): boolean =>
    error instanceof Error && error.name === 'AIStreamUnsupportedError',
  isAIToolCallUnsupportedError: (error: unknown): boolean =>
    error instanceof Error && error.name === 'AIToolCallUnsupportedError',
  supportsChatToolCalls: (): boolean => true,
}));

vi.mock('./githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getRepositoryTree: mocks.getRepositoryTree,
    getRepositoryFile: mocks.getRepositoryFile,
    getRepositoryMarkdownEvidenceFile: mocks.getRepositoryMarkdownEvidenceFile,
    getRepositoryReleases: mocks.getRepositoryReleases,
    searchRepositoryIssues: mocks.searchRepositoryIssues,
    getRepositoryIssueComments: mocks.getRepositoryIssueComments,
  }),
}));

import { runToolLoopRepositoryChatTurn } from './agentToolLoop';

const repository: Repository = {
  id: 1,
  name: 'example',
  full_name: 'owner/example',
  description: 'Example repository',
  html_url: 'https://github.com/owner/example',
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-08-01T00:00:00.000Z',
  updated_at: '2026-08-01T00:00:00.000Z',
  pushed_at: '2026-08-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: ['example'],
};

const session: RepositoryChatSession = {
  id: 'session-1',
  repoId: repository.id,
  repoFullName: repository.full_name,
  sourceRefSha: 'abcdef1234567890',
  title: 'New conversation',
  createdAt: '2026-08-26T00:00:00.000Z',
  updatedAt: '2026-08-26T00:00:00.000Z',
};

const aiConfig: AIConfig = {
  id: 'ai-1',
  name: 'Test AI',
  apiType: 'openai',
  baseUrl: 'https://example.com/v1',
  apiKey: 'test-key',
  model: 'test-model',
  isActive: true,
};

const turnInput = (question: string) => ({
  repository,
  session,
  messages: [],
  question,
  githubToken: 'github-token',
  aiConfig,
  language: 'en' as const,
  maxToolsPerTurn: 12,
  // 本套件覆盖原生工具循环自身的决策行为；README 快速路径由 loop.fastPath.test.ts 覆盖。
  fastPath: false,
  agentBudget: {
    maxTurns: 6,
    maxToolCalls: 12,
    maxReadFiles: 8,
    maxCodeReads: 3,
    maxNoProgressRounds: 2,
    maxDurationMs: 90_000,
  },
});

const README = [
  '# Example Project',
  '',
  '## Overview',
  'A documented example project for repository research.',
].join('\n');

const overviewEvidence = {
  id: 'evidence-overview',
  source: 'github' as const,
  repoFullName: repository.full_name,
  refSha: session.sourceRefSha,
  path: 'README.md',
  lineStart: 1,
  lineEnd: 4,
  url: `https://github.com/${repository.full_name}/blob/${session.sourceRefSha}/README.md#L1-L4`,
  excerpt: 'A documented example project for repository research.',
  retrievedAt: '2026-08-26T00:00:00.000Z',
};

const toolCall = (id: string, name: string, args: Record<string, unknown> = {}) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const modelTurn = (toolCalls: ReturnType<typeof toolCall>[]) => ({ content: '', toolCalls });
const coverageGate = (reference = '/README.md - 1-4') =>
  JSON.stringify({
    sufficient: true,
    confidence: 0.95,
    reason: 'The evidence covers the question.',
    requirements: [
      {
        requirement_id: 'explicit-1',
        requirement: 'question',
        status: 'verified',
        evidence: [reference],
      },
    ],
    next_action: 'answer',
  });

const configureTreeAndFiles = (contents: Record<string, string>) => {
  mocks.getRepositoryTree.mockResolvedValue({
    ref: session.sourceRefSha,
    truncated: false,
    entries: Object.keys(contents).map((path) => ({ path, type: 'blob' })),
  });
  mocks.getRepositoryFile.mockImplementation(
    async (_owner: string, _repo: string, path: string) => ({
      path,
      ref: session.sourceRefSha,
      sha: `file-${path}`,
      size: contents[path]?.length ?? 0,
      content: contents[path],
    }),
  );
  mocks.getRepositoryMarkdownEvidenceFile.mockImplementation((...args: unknown[]) =>
    mocks.getRepositoryFile(...args),
  );
};

const releasesPayload = [
  {
    id: 1,
    tag_name: 'v1.0.0',
    name: 'First release',
    body: 'Adds a dashboard.',
    published_at: '2026-07-01T00:00:00.000Z',
    html_url: 'https://github.com/owner/example/releases/tag/v1.0.0',
    prerelease: false,
    assets: [
      {
        id: 11,
        name: 'app-macos.dmg',
        size: 1024,
        download_count: 5,
        browser_download_url: 'https://example.com/a.dmg',
        content_type: 'application/x-apple-diskimage',
        created_at: '2026-07-01T00:00:00.000Z',
        updated_at: '2026-07-01T00:00:00.000Z',
      },
    ],
  },
];

describe('runToolLoopRepositoryChatTurn (native function-calling loop)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks 不清 Once 队列：显式 reset，防止用例间响应串味。
    mocks.generateWithTools.mockReset();
    mocks.generateChatText.mockReset();
    mocks.generateChatTextStream.mockReset();
    configureTreeAndFiles({
      'README.md': README,
      'src/engine.ts': 'export const switchProxy = () => "implementation detail";',
    });
  });

  it('gathers documentation then release evidence and synthesizes a cited answer', async () => {
    mocks.getRepositoryReleases.mockResolvedValue(releasesPayload);
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c2', 'read_recent_releases')]))
      .mockResolvedValueOnce(modelTurn([toolCall('c3', 'ready_to_answer', { missing: [] })]));
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate()
        : '## Updates\n\nThe first release adds a dashboard. `/README.md - 1-4`\n\nAssets ship for macOS. `/release-v1.0.0.md - 1-3`',
    );

    const result = await runToolLoopRepositoryChatTurn(turnInput('What changed recently?'));

    expect(mocks.generateWithTools).toHaveBeenCalledTimes(3);
    expect(mocks.getRepositoryReleases).toHaveBeenCalledTimes(1);
    expect(result.content).toContain('/README.md - 1-4');
    expect(result.content).toContain('/release-v1.0.0.md - 1-3');
    expect(result.evidences.length).toBeGreaterThanOrEqual(2);
  });

  it('rewrites a follow-up and can answer immediately from prior evidence', async () => {
    mocks.getRepositoryTree.mockRejectedValue(new Error('tree unavailable'));
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) => {
      if (options.system?.includes('rewrite repository-chat follow-up')) {
        return '{"standalone_question":"How do I install this project on Windows?"}';
      }
      if (options.system?.includes('Evidence Gate')) return coverageGate();
      return 'A documented example project. `/README.md - 1-4`';
    });
    const messages = [
      {
        id: 'm1',
        sessionId: session.id,
        role: 'user' as const,
        content: 'How do I install this project?',
        status: 'complete' as const,
        evidenceIds: [overviewEvidence.id],
        createdAt: '2026-08-26T00:00:01.000Z',
      },
      {
        id: 'm2',
        sessionId: session.id,
        role: 'assistant' as const,
        content: 'A documented example project. `/README.md - 1-4`',
        status: 'complete' as const,
        evidenceIds: [overviewEvidence.id],
        createdAt: '2026-08-26T00:00:02.000Z',
      },
      {
        id: 'm3',
        sessionId: session.id,
        role: 'user' as const,
        content: 'What about Windows?',
        status: 'complete' as const,
        evidenceIds: [],
        createdAt: '2026-08-26T00:00:03.000Z',
      },
    ];

    const result = await runToolLoopRepositoryChatTurn({
      ...turnInput('What about Windows?'),
      messages,
      priorEvidence: [overviewEvidence],
    });

    expect(mocks.generateChatText.mock.calls[0]?.[0]?.system).toContain(
      'rewrite repository-chat follow-up',
    );
    expect(mocks.generateWithTools).not.toHaveBeenCalled();
    expect(mocks.getRepositoryTree).not.toHaveBeenCalled();
    expect(mocks.getRepositoryFile).not.toHaveBeenCalled();
    expect(result.content).toContain('/README.md - 1-4');
  });

  it('uses the complete rewritten follow-up in the tool-loop context', async () => {
    const rewritten =
      `How do I install this project on Windows when the shell is PowerShell and the package registry uses a corporate proxy? ${'detail '.repeat(50)}`.trim();
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) => {
      if (options.system?.includes('rewrite repository-chat follow-up')) {
        return JSON.stringify({ standalone_question: rewritten });
      }
      if (options.system?.includes('Evidence Gate')) return coverageGate();
      return '## Install\n\nRun the documented installer. `/README.md - 1-4`';
    });
    mocks.generateWithTools
      .mockImplementationOnce(
        async ({ messages }: { messages: Array<{ role: string; content?: unknown }> }) => {
          expect(String(messages[0]?.content)).toContain(rewritten);
          return modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]);
        },
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c2', 'ready_to_answer', { missing: [] })]));
    const messages = [
      {
        id: 'm1',
        sessionId: session.id,
        role: 'user' as const,
        content: 'How do I install this project?',
        status: 'complete' as const,
        evidenceIds: [],
        createdAt: '2026-08-26T00:00:01.000Z',
      },
      {
        id: 'm2',
        sessionId: session.id,
        role: 'assistant' as const,
        content: 'Run the installer.',
        status: 'complete' as const,
        evidenceIds: [],
        createdAt: '2026-08-26T00:00:02.000Z',
      },
      {
        id: 'm3',
        sessionId: session.id,
        role: 'user' as const,
        content: 'What about Windows?',
        status: 'complete' as const,
        evidenceIds: [],
        createdAt: '2026-08-26T00:00:03.000Z',
      },
    ];

    await runToolLoopRepositoryChatTurn({ ...turnInput('What about Windows?'), messages });

    expect(mocks.generateWithTools).toHaveBeenCalledTimes(2);
  });

  it('rejects ready_to_answer until the evidence covers the required answer', async () => {
    let gateCalls = 0;
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) => {
      if (options.system?.includes('Evidence Gate')) {
        gateCalls += 1;
        if (gateCalls === 1) {
          return JSON.stringify({
            sufficient: false,
            confidence: 0.9,
            reason: 'The overview does not cover installation.',
            requirements: [
              {
                requirement_id: 'explicit-1',
                requirement: 'question',
                status: 'missing',
                evidence: [],
              },
            ],
            next_action: 'retrieve_more',
          });
        }
        return coverageGate();
      }
      return '## Install\n\nRun the documented installer. `/README.md - 1-4`';
    });
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c2', 'ready_to_answer', { missing: [] })]))
      .mockImplementationOnce(
        async ({ messages }: { messages: Array<{ role: string; content?: unknown }> }) => {
          expect(String(messages.at(-1)?.content)).toContain(
            'rejected by the evidence coverage gate',
          );
          return modelTurn([toolCall('c3', 'ready_to_answer', { missing: [] })]);
        },
      );

    const result = await runToolLoopRepositoryChatTurn(turnInput('How do I install this project?'));

    expect(gateCalls).toBe(2);
    expect(mocks.generateWithTools).toHaveBeenCalledTimes(3);
    expect(result.content).toContain('/README.md - 1-4');
  });

  it('allows ready_to_answer with explicit gaps once no usable targets remain', async () => {
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? JSON.stringify({
            sufficient: false,
            confidence: 0.9,
            reason: 'Windows-specific installation is not documented.',
            requirements: [
              {
                requirement_id: 'explicit-1',
                requirement: 'question',
                status: 'missing',
                evidence: [],
              },
            ],
            next_action: 'retrieve_more',
            recommended_targets: [],
          })
        : '## Install\n\nRun the documented installer. `/README.md - 1-4`',
    );
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(
        modelTurn([toolCall('c2', 'ready_to_answer', { missing: ['Windows-specific installer'] })]),
      );

    const result = await runToolLoopRepositoryChatTurn(
      turnInput('How do I install this project on Windows?'),
    );

    expect(mocks.generateWithTools).toHaveBeenCalledTimes(2);
    expect(mocks.generateChatText.mock.calls.at(-1)?.[0]?.user).toContain(
      'Windows-specific installer',
    );
    expect(mocks.generateChatText.mock.calls.at(-1)?.[0]?.user).toContain(
      'Explicitly mark what remains unverified.',
    );
    expect(result.content).toContain('/README.md - 1-4');
  });

  it('treats recommended targets as exhausted once the file-read budget is spent', async () => {
    configureTreeAndFiles({
      'README.md': README,
      'docs/other.md': '# Other\n\nExtra notes.',
    });
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? JSON.stringify({
            sufficient: false,
            confidence: 0.9,
            reason: 'The Windows installer is not documented.',
            requirements: [
              {
                requirement_id: 'explicit-1',
                requirement: 'question',
                status: 'missing',
                evidence: [],
              },
            ],
            next_action: 'retrieve_more',
            recommended_targets: [
              { path: 'docs/other.md', sections: [], purpose: 'windows install' },
            ],
          })
        : '## Install\n\nRun the documented installer. `/README.md - 1-4`',
    );
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(
        modelTurn([toolCall('c2', 'ready_to_answer', { missing: ['Windows-specific installer'] })]),
      );

    const result = await runToolLoopRepositoryChatTurn({
      ...turnInput('How do I install this project on Windows?'),
      agentBudget: {
        maxTurns: 6,
        maxToolCalls: 12,
        maxReadFiles: 1,
        maxCodeReads: 3,
        maxNoProgressRounds: 2,
        maxDurationMs: 90_000,
      },
    });

    expect(mocks.generateWithTools).toHaveBeenCalledTimes(2);
    expect(
      mocks.getRepositoryFile.mock.calls.some((call: unknown[]) => call[2] === 'docs/other.md'),
    ).toBe(false);
    expect(mocks.generateChatText.mock.calls.at(-1)?.[0]?.user).toContain(
      'Windows-specific installer',
    );
    expect(result.content).toContain('/README.md - 1-4');
  });

  it('keeps an already-read document target viable while one of its requested sections is unread', async () => {
    configureTreeAndFiles({
      'README.md': [
        '# Example Project',
        '',
        '## Overview',
        'A documented example project.',
        '',
        '## Install',
        'Run the installer.',
        '',
        '## Configuration',
        'Set the configuration file.',
      ].join('\n'),
    });
    let gateCalls = 0;
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) => {
      if (options.system?.includes('Evidence Gate')) {
        gateCalls += 1;
        return JSON.stringify({
          sufficient: false,
          confidence: 0.9,
          reason: 'Configuration is not covered yet.',
          requirements: [
            {
              requirement_id: 'explicit-1',
              requirement: 'question',
              status: 'missing',
              evidence: [],
            },
          ],
          next_action: 'retrieve_more',
          recommended_targets:
            gateCalls === 1
              ? [
                  {
                    path: 'README.md',
                    sections: ['Configuration'],
                    purpose: 'configuration',
                    scope: 'documentation',
                  },
                ]
              : [],
        });
      }
      return '## Configuration\n\nSet the configuration file. `/README.md - 9-10`';
    });
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c1', 'read_documentation', { path: 'README.md', sections: ['Install'] }),
        ]),
      )
      .mockResolvedValueOnce(
        modelTurn([toolCall('c2', 'ready_to_answer', { missing: ['configuration steps'] })]),
      )
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c3', 'read_documentation', { path: 'README.md', sections: ['Configuration'] }),
        ]),
      )
      .mockResolvedValueOnce(
        modelTurn([toolCall('c4', 'ready_to_answer', { missing: ['configuration steps'] })]),
      );

    await runToolLoopRepositoryChatTurn(turnInput('How do I configure this project?'));

    expect(gateCalls).toBe(2);
    expect(mocks.generateWithTools).toHaveBeenCalledTimes(4);
  });

  it('refreshes rejected gaps before answering when later reads fill them', async () => {
    configureTreeAndFiles({
      'README.md': [
        '# Example Project',
        '',
        '## Install',
        'Run the installer.',
        '',
        '## Configuration',
        'Set the configuration file.',
      ].join('\n'),
    });
    let gateCalls = 0;
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) => {
      if (options.system?.includes('Evidence Gate')) {
        gateCalls += 1;
        return gateCalls === 1
          ? JSON.stringify({
              sufficient: false,
              confidence: 0.9,
              reason: 'Configuration is not covered yet.',
              requirements: [
                {
                  requirement_id: 'explicit-1',
                  requirement: 'question',
                  status: 'missing',
                  evidence: [],
                },
              ],
              next_action: 'retrieve_more',
              recommended_targets: [
                { path: 'README.md', sections: ['Configuration'], scope: 'documentation' },
              ],
            })
          : JSON.stringify({
              sufficient: true,
              confidence: 0.95,
              reason: 'Configuration is now covered.',
              requirements: [
                {
                  requirement_id: 'explicit-1',
                  requirement: 'question',
                  status: 'verified',
                  evidence: ['/README.md - 6-7'],
                },
              ],
              next_action: 'answer',
            });
      }
      return '## Configuration\n\nSet the configuration file. `/README.md - 6-7`';
    });
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c1', 'read_documentation', { path: 'README.md', sections: ['Install'] }),
        ]),
      )
      .mockResolvedValueOnce(
        modelTurn([toolCall('c2', 'ready_to_answer', { missing: ['configuration steps'] })]),
      )
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c3', 'read_documentation', { path: 'README.md', sections: ['Configuration'] }),
        ]),
      );

    const result = await runToolLoopRepositoryChatTurn({
      ...turnInput('How do I configure this project?'),
      agentBudget: {
        maxTurns: 3,
        maxToolCalls: 12,
        maxReadFiles: 8,
        maxCodeReads: 3,
        maxNoProgressRounds: 2,
        maxDurationMs: 90_000,
      },
    });

    expect(gateCalls).toBe(2);
    expect(mocks.generateChatText.mock.calls.at(-1)?.[0]?.user).not.toContain(
      'Unmet answer requirements',
    );
    expect(result.content).toContain('/README.md - 6-7');
  });

  it('rejects non-documentation reads before documentation evidence exists (README-first, enforced in code)', async () => {
    mocks.generateWithTools
      .mockResolvedValueOnce(modelTurn([toolCall('c1', 'read_recent_releases')]))
      .mockImplementationOnce(
        async ({ messages }: { messages: Array<{ role: string; content?: unknown }> }) => {
          const last = messages[messages.length - 1] as { role: string; content: string };
          expect(last.role).toBe('tool');
          expect(last.content).toContain('Rejected: call read_documentation');
          return modelTurn([toolCall('c2', 'read_documentation', { path: 'README.md' })]);
        },
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c3', 'ready_to_answer', {})]));
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate()
        : '## Overview\n\nA documented example project. `/README.md - 1-4`',
    );

    const result = await runToolLoopRepositoryChatTurn(turnInput('What is this project?'));

    // 被拒绝的那一轮不得触发任何 Release 读取。
    expect(mocks.getRepositoryReleases).not.toHaveBeenCalled();
    expect(result.content).toContain('/README.md - 1-4');
  });

  it('keeps fast-path README evidence counted after falling back to the native tool loop', async () => {
    configureTreeAndFiles({
      'README.md': ['# Example Project', '', '## Install', 'Run `npx example install`.'].join('\n'),
      'src/engine.ts': 'export const switchProxy = () => "implementation detail";',
    });
    mocks.getRepositoryReleases.mockResolvedValue(releasesPayload);
    mocks.generateChatText.mockImplementation(
      async (options: { system?: string; user?: string }) => {
        if (options.system?.includes('Evidence Gate')) return coverageGate();
        return options.user?.includes('This turn used the fast path')
          ? 'I cannot verify this draft.'
          : '## Updates\n\nThe first release adds a dashboard. `/release-v1.0.0.md - 1-4`';
      },
    );
    mocks.generateWithTools
      .mockImplementationOnce(
        async ({ messages }: { messages: Array<{ role: string; content?: unknown }> }) => {
          expect(messages[0]?.role).toBe('user');
          expect(String(messages[0]?.content)).toContain('Run `npx example install`.');
          return modelTurn([toolCall('c1', 'read_recent_releases')]);
        },
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c2', 'ready_to_answer', { missing: [] })]));

    const result = await runToolLoopRepositoryChatTurn({
      ...turnInput('How do I install this project?'),
      fastPath: true,
    });

    expect(mocks.getRepositoryReleases).toHaveBeenCalledTimes(1);
    expect(result.content).toContain('/release-v1.0.0.md - 1-4');
  });

  it('retries a failed release fetch when the model asks again after a tool error', async () => {
    // 工具失败会释放 actionHash 并回退 metaFetched 标记：相同的 read_recent_releases
    // 第二次调用必须真正重新请求 GitHub，而不是被当作重复动作拦截。
    mocks.getRepositoryReleases
      .mockRejectedValueOnce(new Error('network glitch'))
      .mockResolvedValueOnce(releasesPayload);
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c2', 'read_recent_releases')]))
      .mockResolvedValueOnce(modelTurn([toolCall('c3', 'read_recent_releases')]))
      .mockResolvedValueOnce(modelTurn([toolCall('c4', 'ready_to_answer', {})]));
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate()
        : '## Updates\n\nShips macOS builds. `/release-v1.0.0.md - 1-11`',
    );

    const result = await runToolLoopRepositoryChatTurn(turnInput('What changed recently?'));

    expect(mocks.getRepositoryReleases).toHaveBeenCalledTimes(2);
    expect(result.content).toContain('/release-v1.0.0.md - 1-11');
  });

  it('keeps keyword windows from a headingless workflow when the requested section does not exist', async () => {
    configureTreeAndFiles({
      'README.md': README,
      '.github/workflows/build-release.yml': [
        'name: Build',
        'jobs:',
        '  release:',
        '    steps:',
        '      - name: Build normal and offline apps',
        '        run: |',
        '          xcodebuild SWIFT_ACTIVE_COMPILATION_CONDITIONS="OFFLINE"',
      ].join('\n'),
    });
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c2', 'read_documentation', {
            path: '.github/workflows/build-release.yml',
            sections: ['Build normal and offline apps'],
          }),
        ]),
      )
      .mockResolvedValueOnce(modelTurn([toolCall('c3', 'ready_to_answer', { missing: [] })]));
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate()
        : '## Release assets\n\nThe offline variant sets the OFFLINE compilation condition. `/.github/workflows/build-release.yml - 1-7`',
    );

    const result = await runToolLoopRepositoryChatTurn(
      turnInput('What is the difference between offline and non-offline release assets?'),
    );

    expect(result.content).toContain('/.github/workflows/build-release.yml - 1-7');
    expect(
      result.evidences.some((evidence) => evidence.path === '.github/workflows/build-release.yml'),
    ).toBe(true);
  });

  it('returns the insufficient-evidence response when the model never gathers evidence', async () => {
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c1', 'read_documentation', { path: 'docs/missing.md' })]),
      )
      .mockResolvedValueOnce(
        modelTurn([toolCall('c2', 'ready_to_answer', { missing: ['everything'] })]),
      );

    const result = await runToolLoopRepositoryChatTurn(turnInput('What does this project do?'));

    expect(result.evidences).toHaveLength(0);
    expect(result.content).toContain('insufficient');
  });

  it('dispatches 3 independent read-only calls concurrently and caps 5 calls at concurrency 3', async () => {
    const files: Record<string, string> = {
      'README.md': README,
      'docs/install.md': '# Install\n\nRun npm install.',
      'docs/config.md': '# Config\n\nEdit config.json.',
      'docs/faq.md': '# FAQ\n\nCommon answers.',
      'src/engine.ts': 'export const engine = () => "core";',
      'src/proxy.ts': 'export const proxy = () => "proxy";',
    };
    configureTreeAndFiles(files);

    const delayMs = 60;
    let inFlight = 0;
    let maxInFlight = 0;
    mocks.getRepositoryFile.mockImplementation(
      async (_owner: string, _repo: string, path: string) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => globalThis.setTimeout(resolve, delayMs));
        inFlight -= 1;
        return {
          path,
          ref: session.sourceRefSha,
          sha: `file-${path}`,
          size: files[path]?.length ?? 0,
          content: files[path],
        };
      },
    );

    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate()
        : '## Answer\n\nDocumented across files. `/README.md - 1-4`',
    );

    vi.useFakeTimers();
    try {
      // Part 1: 3 independent read-only calls finish in 1 call duration instead of 3.
      let batchStartedAt = 0;
      let batchElapsedMs = 0;
      mocks.generateWithTools
        .mockResolvedValueOnce(
          modelTurn([toolCall('c0', 'read_documentation', { path: 'README.md' })]),
        )
        .mockImplementationOnce(async () => {
          maxInFlight = 0;
          batchStartedAt = Date.now();
          return modelTurn([
            toolCall('c1', 'read_documentation', { path: 'docs/install.md' }),
            toolCall('c2', 'read_documentation', { path: 'docs/config.md' }),
            toolCall('c3', 'read_code', { path: 'src/engine.ts' }),
          ]);
        })
        .mockImplementationOnce(async () => {
          batchElapsedMs = Date.now() - batchStartedAt;
          return modelTurn([toolCall('c4', 'ready_to_answer', { missing: [] })]);
        });

      const part1Promise = runToolLoopRepositoryChatTurn(
        turnInput('How do I install and configure the engine?'),
      );
      await vi.runAllTimersAsync();
      await part1Promise;

      expect(maxInFlight).toBe(3);
      expect(batchElapsedMs).toBe(delayMs);

      // Part 2: 5 independent read-only calls respect the concurrency cap of 3.
      mocks.generateWithTools.mockReset();
      inFlight = 0;
      maxInFlight = 0;
      mocks.generateWithTools
        .mockResolvedValueOnce(
          modelTurn([toolCall('d0', 'read_documentation', { path: 'README.md' })]),
        )
        .mockImplementationOnce(async () => {
          maxInFlight = 0;
          return modelTurn([
            toolCall('d1', 'read_documentation', { path: 'docs/install.md' }),
            toolCall('d2', 'read_documentation', { path: 'docs/config.md' }),
            toolCall('d3', 'read_documentation', { path: 'docs/faq.md' }),
            toolCall('d4', 'read_code', { path: 'src/engine.ts' }),
            toolCall('d5', 'read_code', { path: 'src/proxy.ts' }),
          ]);
        })
        .mockResolvedValueOnce(modelTurn([toolCall('d6', 'ready_to_answer', { missing: [] })]));

      const part2Promise = runToolLoopRepositoryChatTurn(
        turnInput('Summarize all docs and code modules.'),
      );
      await vi.runAllTimersAsync();
      await part2Promise;

      expect(maxInFlight).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deduplicates concurrent reads of different sections in the same uncached file without duplicate_action', async () => {
    const guide = [
      '# Guide',
      '',
      '## Install',
      'Run `npm install example`.',
      '',
      '## Configuration',
      'Set `EXAMPLE_TOKEN` in your environment.',
    ].join('\n');
    configureTreeAndFiles({ 'README.md': guide });

    mocks.getRepositoryFile.mockImplementation(
      async (_owner: string, _repo: string, path: string) => {
        await new Promise((resolve) => globalThis.setTimeout(resolve, 30));
        return {
          path,
          ref: session.sourceRefSha,
          sha: `file-${path}`,
          size: guide.length,
          content: guide,
        };
      },
    );

    let observedToolMessages: Array<{ role: string; toolCallId?: string; content?: string }> = [];
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c1', 'read_documentation', { path: 'README.md', sections: ['Install'] }),
          toolCall('c2', 'read_documentation', { path: 'README.md', sections: ['Configuration'] }),
        ]),
      )
      .mockImplementationOnce(
        async ({
          messages,
        }: {
          messages: Array<{ role: string; toolCallId?: string; content?: string }>;
        }) => {
          observedToolMessages = messages.filter((message) => message.role === 'tool');
          return modelTurn([toolCall('c3', 'ready_to_answer', { missing: [] })]);
        },
      );
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate('/README.md - 3-4')
        : '## Guide\n\nInstall with npm and configure EXAMPLE_TOKEN. `/README.md - 3-4` `/README.md - 6-7`',
    );

    const result = await runToolLoopRepositoryChatTurn({
      ...turnInput('How do I install and configure this project?'),
      agentBudget: {
        maxTurns: 6,
        maxToolCalls: 12,
        maxReadFiles: 1,
        maxCodeReads: 3,
        maxNoProgressRounds: 2,
        maxDurationMs: 90_000,
      },
    });

    expect(mocks.getRepositoryFile).toHaveBeenCalledTimes(1);
    expect(observedToolMessages).toHaveLength(2);
    expect(observedToolMessages[0]?.toolCallId).toBe('c1');
    expect(observedToolMessages[0]?.content).toContain('npm install example');
    expect(observedToolMessages[0]?.content).not.toContain('duplicate');
    expect(observedToolMessages[1]?.toolCallId).toBe('c2');
    expect(observedToolMessages[1]?.content).toContain('EXAMPLE_TOKEN');
    expect(observedToolMessages[1]?.content).not.toContain('duplicate');
    expect(result.evidences.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces README-first ordering in mixed batches and releases budget when documentation fails', async () => {
    const files: Record<string, string> = {
      'README.md': README,
      'src/engine.ts': 'export const switchProxy = () => "implementation detail";',
    };
    configureTreeAndFiles(files);

    // Case 1: documentation succeeds -> read_documentation runs before read_code, and messages stay in call order.
    const events: string[] = [];
    mocks.getRepositoryFile.mockImplementation(
      async (_owner: string, _repo: string, path: string) => {
        events.push(`start:${path}`);
        await new Promise((resolve) => globalThis.setTimeout(resolve, 20));
        events.push(`end:${path}`);
        return {
          path,
          ref: session.sourceRefSha,
          sha: `file-${path}`,
          size: files[path].length,
          content: files[path],
        };
      },
    );

    let successTurnToolMessages: Array<{ role: string; toolCallId?: string; content?: string }> =
      [];
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c1', 'read_code', { path: 'src/engine.ts' }),
          toolCall('c2', 'read_documentation', { path: 'README.md' }),
        ]),
      )
      .mockImplementationOnce(
        async ({
          messages,
        }: {
          messages: Array<{ role: string; toolCallId?: string; content?: string }>;
        }) => {
          successTurnToolMessages = messages.filter((message) => message.role === 'tool');
          return modelTurn([toolCall('c3', 'ready_to_answer', { missing: [] })]);
        },
      );
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) =>
      options.system?.includes('Evidence Gate')
        ? coverageGate()
        : '## Engine\n\nOverview and implementation. `/README.md - 1-4` `/src/engine.ts - 1-1`',
    );

    await runToolLoopRepositoryChatTurn(turnInput('How does the engine work?'));

    expect(events.indexOf('end:README.md')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('start:src/engine.ts')).toBeGreaterThan(events.indexOf('end:README.md'));
    expect(successTurnToolMessages.map((message) => message.toolCallId)).toEqual(['c1', 'c2']);
    expect(successTurnToolMessages[0]?.content).toContain('switchProxy');
    expect(successTurnToolMessages[1]?.content).toContain('Example Project');

    // Case 2: documentation fails -> read_code is rejected by README-first guard and failed read releases budget.
    mocks.generateWithTools.mockReset();
    mocks.getRepositoryFile.mockReset();
    let readmeAttempts = 0;
    mocks.getRepositoryFile.mockImplementation(
      async (_owner: string, _repo: string, path: string) => {
        if (path === 'README.md') {
          readmeAttempts += 1;
          if (readmeAttempts === 1) throw new Error('permanent readme error');
        }
        return {
          path,
          ref: session.sourceRefSha,
          sha: `file-${path}`,
          size: files[path].length,
          content: files[path],
        };
      },
    );

    let failedTurnToolMessages: Array<{ role: string; toolCallId?: string; content?: string }> = [];
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('f1', 'read_documentation', { path: 'README.md' }),
          toolCall('f2', 'read_code', { path: 'src/engine.ts' }),
        ]),
      )
      .mockImplementationOnce(
        async ({
          messages,
        }: {
          messages: Array<{ role: string; toolCallId?: string; content?: string }>;
        }) => {
          failedTurnToolMessages = messages.filter((message) => message.role === 'tool');
          return modelTurn([toolCall('f3', 'read_documentation', { path: 'README.md' })]);
        },
      )
      .mockResolvedValueOnce(modelTurn([toolCall('f4', 'ready_to_answer', { missing: [] })]));

    const retryResult = await runToolLoopRepositoryChatTurn({
      ...turnInput('What is this project?'),
      agentBudget: {
        maxTurns: 6,
        maxToolCalls: 12,
        maxReadFiles: 1,
        maxCodeReads: 3,
        maxNoProgressRounds: 2,
        maxDurationMs: 90_000,
      },
    });

    expect(
      mocks.getRepositoryFile.mock.calls.some((call: unknown[]) => call[2] === 'src/engine.ts'),
    ).toBe(false);
    expect(failedTurnToolMessages.map((message) => message.toolCallId)).toEqual(['f1', 'f2']);
    expect(failedTurnToolMessages[1]?.content).toContain('Rejected: call read_documentation');
    expect(readmeAttempts).toBe(2);
    expect(retryResult.content).toContain('/README.md - 1-4');
  });

  it('completes preceding retrieval calls before ready_to_answer, stops on approval, and preserves original call order', async () => {
    const files: Record<string, string> = {
      'README.md': README,
      'src/slow.ts': 'export const slowFn = () => "slow-result";',
      'src/fast.ts': 'export const fastFn = () => "fast-result";',
    };
    configureTreeAndFiles(files);

    const completedReads: string[] = [];
    mocks.getRepositoryFile.mockImplementation(
      async (_owner: string, _repo: string, path: string) => {
        const waitMs = path === 'src/slow.ts' ? 50 : path === 'src/fast.ts' ? 5 : 0;
        if (waitMs > 0) await new Promise((resolve) => globalThis.setTimeout(resolve, waitMs));
        completedReads.push(path);
        return {
          path,
          ref: session.sourceRefSha,
          sha: `file-${path}`,
          size: files[path].length,
          content: files[path],
        };
      },
    );

    // First verify rejected ready_to_answer preserves exact result.toolCalls order in messages
    // even when src/fast.ts resolves before src/slow.ts.
    let gateCalls = 0;
    let readsCompletedAtGate: string[] = [];
    mocks.generateChatText.mockImplementation(async (options: { system?: string }) => {
      if (options.system?.includes('Evidence Gate')) {
        gateCalls += 1;
        readsCompletedAtGate = [...completedReads];
        if (gateCalls === 1) {
          return JSON.stringify({
            sufficient: false,
            confidence: 0.9,
            reason: 'Need one more check.',
            requirements: [
              {
                requirement_id: 'explicit-1',
                requirement: 'question',
                status: 'missing',
                evidence: [],
              },
            ],
            next_action: 'retrieve_more',
          });
        }
        return coverageGate('/src/slow.ts - 1-1');
      }
      return '## Details\n\nSlow and fast modules. `/src/slow.ts - 1-1` `/src/fast.ts - 1-1`';
    });

    let messagesAfterMixedBatch: Array<{ role: string; toolCallId?: string; content?: string }> =
      [];
    mocks.generateWithTools
      .mockResolvedValueOnce(
        modelTurn([toolCall('c0', 'read_documentation', { path: 'README.md' })]),
      )
      .mockResolvedValueOnce(
        modelTurn([
          toolCall('c1', 'read_code', { path: 'src/slow.ts' }),
          toolCall('c2', 'read_code', { path: 'src/fast.ts' }),
          toolCall('c3', 'ready_to_answer', { missing: [] }),
        ]),
      )
      .mockImplementationOnce(
        async ({
          messages,
        }: {
          messages: Array<{ role: string; toolCallId?: string; content?: string }>;
        }) => {
          messagesAfterMixedBatch = messages.filter((message) => message.role === 'tool').slice(-3);
          return modelTurn([
            toolCall('c4', 'ready_to_answer', { missing: [] }),
            toolCall('c5', 'read_recent_releases'),
          ]);
        },
      );

    await runToolLoopRepositoryChatTurn(turnInput('Compare slow.ts and fast.ts.'));

    // Both preceding reads completed before Evidence Gate evaluated ready_to_answer.
    expect(readsCompletedAtGate).toContain('src/slow.ts');
    expect(readsCompletedAtGate).toContain('src/fast.ts');
    // fast.ts resolved before slow.ts, yet messages preserve exact result.toolCalls order [c1, c2, c3].
    expect(completedReads.indexOf('src/fast.ts')).toBeLessThan(
      completedReads.indexOf('src/slow.ts'),
    );
    expect(messagesAfterMixedBatch.map((message) => message.toolCallId)).toEqual([
      'c1',
      'c2',
      'c3',
    ]);
    expect(messagesAfterMixedBatch[0]?.content).toContain('slowFn');
    expect(messagesAfterMixedBatch[1]?.content).toContain('fastFn');
    expect(messagesAfterMixedBatch[2]?.content).toContain('rejected by the evidence coverage gate');
    // Trailing call c5 after approved ready_to_answer (c4) was never executed.
    expect(mocks.getRepositoryReleases).not.toHaveBeenCalled();
  });
});
