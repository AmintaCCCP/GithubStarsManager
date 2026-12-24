const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const {
  applyRepoFilters,
  buildBatchLookupResult,
  buildRepoEvidence,
  buildRepositoryEmbeddingText,
  filterVectorCandidates,
  getLatestCachedRelease,
  hasActiveVectorFilters,
} = require('./mcpDiscovery');
const {
  createMcpLocalServer,
  getMcpToolDefinitions,
  getMcpToolAvailability,
} = require('./mcpLocalServer');
const { version: applicationVersion } = require('../package.json');

function repo(overrides = {}) {
  return {
    id: 1,
    name: 'alpha',
    full_name: 'acme/alpha',
    description: 'retrieval repository',
    html_url: 'https://github.com/acme/alpha',
    stargazers_count: 100,
    language: 'Rust',
    topics: ['retrieval'],
    ai_summary: 'A retrieval system',
    ai_tags: ['semantic'],
    ai_platforms: ['linux'],
    custom_tags: [],
    custom_category: 'infrastructure',
    analyzed_at: '2026-02-04T00:00:00.000Z',
    analysis_failed: false,
    subscribed_to_releases: true,
    license: 'MIT',
    ...overrides,
  };
}

test('Electron discovery preserves batch order and duplicates', () => {
  const value = repo();
  const result = buildBatchLookupResult(['acme/alpha', 'missing/repo', 'acme/alpha'], (input) =>
    input === 'acme/alpha' ? value : null,
  );

  assert.equal(result.requested, 3);
  assert.equal(result.foundCount, 2);
  assert.deepEqual(result.notFound, ['missing/repo']);
  assert.deepEqual(
    result.items.map((item) => item.input),
    ['acme/alpha', 'missing/repo', 'acme/alpha'],
  );
  assert.deepEqual(result.items[0], result.items[2]);
});

test('Electron discovery mirrors structured similarity text and vector filtering', () => {
  const value = repo({
    description: 'A description',
    ai_summary: 'A summary',
    custom_description: 'An internal note',
    topics: ['one'],
    ai_tags: ['two'],
    custom_tags: ['three'],
    language: 'TypeScript',
  });
  assert.equal(
    buildRepositoryEmbeddingText(value),
    'Repository: acme/alpha\n' +
      'Description: A description\n' +
      'About: An internal note\n' +
      'Summary: A summary\n' +
      'Topics: one, two, three\n' +
      'Language: TypeScript\n' +
      'License: MIT',
  );

  const other = repo({ id: 2, full_name: 'acme/other', language: 'Python' });
  const filtered = filterVectorCandidates(
    [
      { id: '1', score: 0.9, repository: value },
      { id: '2', score: 0.8, repository: other },
    ],
    { languages: ['TypeScript'] },
    1,
  );
  assert.deepEqual(
    filtered.matches.map((match) => match.repository.full_name),
    ['acme/alpha'],
  );
  assert.equal(filtered.candidateCount, 2);
  assert.equal(filtered.filteredCount, 1);
  assert.equal(hasActiveVectorFilters({ isSubscribed: false }), true);
});

test('Electron health facts cap locally cached releases at 500 newest', () => {
  const value = repo({ id: 1, created_at: '2020-01-01T00:00:00.000Z', has_fetched_releases: true });
  const releases = Array.from({ length: 520 }, (_, index) => ({
    id: index + 1,
    repo_id: 1,
    tag_name: `v1.${index}.0`,
    published_at: new Date(Date.UTC(2026, 0, 1) + index * 86400000).toISOString(),
    prerelease: false,
  }));
  const result = buildRepoEvidence(value, releases[releases.length - 1], releases);
  assert.equal(result.evidence.health.release_count, 500);
  assert.match(result.evidence.limitations.join('\n'), /at most 500 locally cached releases/);
});

test('Electron evidence is cache-only and does not infer unavailable fields', () => {
  const value = repo({ updated_at: '2026-02-04T00:00:00.000Z' });
  const result = buildRepoEvidence(value, {
    id: 10,
    tag_name: 'v1.0.0',
    name: 'Release',
    html_url: 'https://github.com/acme/alpha/releases/tag/v1.0.0',
    published_at: '2026-03-01T00:00:00.000Z',
    prerelease: false,
    draft: false,
  });
  assert.equal(result.evidence.repository.archived, null);
  assert.equal(result.evidence.sources.latest_release, 'releases_cache');
  assert.deepEqual(result.evidence.evidenceFreshness, {
    repositoryUpdatedAt: '2026-02-04T00:00:00.000Z',
    repositorySyncedAt: null,
    releaseCacheUpdatedAt: null,
    analyzedAt: '2026-02-04T00:00:00.000Z',
    latestReleasePublishedAt: '2026-03-01T00:00:00.000Z',
    limitations: [
      'repositoryUpdatedAt is the stored repository updated_at, not a local sync timestamp',
      'repositorySyncedAt and release-cache update time are not stored locally',
    ],
  });
  assert.match(result.evidence.limitations[0], /archived is not stored locally/);
  assert.doesNotMatch(JSON.stringify(result), /ADOPT|ADAPT|REFERENCE|REJECT/);
});

test('Electron applyRepoFilters preserves ordering across all sort modes and does not mutate input', () => {
  const fixtures = [
    repo({
      id: 1,
      name: 'Zulu',
      full_name: 'acme/zulu',
      stargazers_count: 50,
      pushed_at: '2025-03-01T00:00:00.000Z',
      updated_at: '2025-03-01T00:00:00.000Z',
      starred_at: '2026-01-10T00:00:00.000Z',
      created_at: '2022-05-01T00:00:00.000Z',
    }),
    repo({
      id: 2,
      name: 'alpha',
      full_name: 'acme/alpha',
      stargazers_count: 200,
      pushed_at: null,
      updated_at: '2026-06-01T00:00:00.000Z',
      starred_at: null,
      created_at: '2024-01-01T00:00:00.000Z',
    }),
    repo({
      id: 3,
      name: 'Alpha',
      full_name: 'beta/alpha',
      stargazers_count: 200,
      pushed_at: '2026-06-01T00:00:00.000Z',
      updated_at: '2025-01-01T00:00:00.000Z',
      starred_at: '2026-05-01T00:00:00.000Z',
      created_at: null,
    }),
    repo({
      id: 4,
      name: 'mid',
      full_name: 'acme/mid',
      stargazers_count: 100,
      pushed_at: '2025-03-01T00:00:00.000Z',
      updated_at: '2025-03-01T00:00:00.000Z',
      starred_at: '2026-01-10T00:00:00.000Z',
      created_at: '2022-05-01T00:00:00.000Z',
    }),
  ];
  const originalOrder = fixtures.map((item) => item.id);

  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'stars', sortOrder: 'desc' }).map((item) => item.id),
    [2, 3, 4, 1],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'stars', sortOrder: 'asc' }).map((item) => item.id),
    [1, 4, 2, 3],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'updated', sortOrder: 'desc' }).map((item) => item.id),
    [2, 3, 4, 1],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'updated', sortOrder: 'asc' }).map((item) => item.id),
    [4, 1, 2, 3],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'name', sortOrder: 'asc' }).map((item) => item.id),
    [2, 3, 4, 1],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'name', sortOrder: 'desc' }).map((item) => item.id),
    [1, 4, 2, 3],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'starred', sortOrder: 'desc' }).map((item) => item.id),
    [3, 4, 1, 2],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'created', sortOrder: 'desc' }).map((item) => item.id),
    [2, 4, 1, 3],
  );
  assert.deepEqual(
    applyRepoFilters(fixtures, { sortBy: 'unknown', sortOrder: 'desc' }).map((item) => item.id),
    [2, 3, 4, 1],
  );
  assert.deepEqual(
    fixtures.map((item) => item.id),
    originalOrder,
  );
});

test('Electron applyRepoFilters evaluates sort keys once per filtered repository', () => {
  const count = 64;
  for (const sortBy of ['updated', 'starred', 'created']) {
    const fixtures = Array.from({ length: count }, (_, index) => {
      const iso = new Date(Date.UTC(2025, 0, 1) + ((index * 19) % count) * 86400000).toISOString();
      return repo({
        id: index + 1,
        full_name: `acme/repo-${index + 1}`,
        pushed_at: iso,
        updated_at: iso,
        starred_at: iso,
        created_at: iso,
      });
    });

    const originalGetTime = Date.prototype.getTime;
    let getTimeCalls = 0;
    Date.prototype.getTime = function () {
      getTimeCalls += 1;
      return originalGetTime.call(this);
    };

    try {
      const sorted = applyRepoFilters(fixtures, { sortBy, sortOrder: 'desc' });
      assert.equal(sorted.length, count);
      assert.equal(
        getTimeCalls,
        count,
        `expected ${count} Date#getTime calls for sortBy=${sortBy}, got ${getTimeCalls}`,
      );
    } finally {
      Date.prototype.getTime = originalGetTime;
    }
  }

  let nameReads = 0;
  const nameFixtures = Array.from({ length: count }, (_, index) => {
    const value = `Repo-${String((index * 19) % count).padStart(3, '0')}`;
    const item = repo({
      id: index + 1,
      full_name: `acme/repo-${index + 1}`,
    });
    Object.defineProperty(item, 'name', {
      enumerable: true,
      get() {
        nameReads += 1;
        return value;
      },
    });
    return item;
  });

  const sortedByName = applyRepoFilters(nameFixtures, { sortBy: 'name', sortOrder: 'asc' });
  assert.equal(sortedByName.length, count);
  assert.equal(nameReads, count);
});

test('Electron getLatestCachedRelease scans in one pass, breaks ties by id, and handles edge cases', () => {
  assert.equal(getLatestCachedRelease(null, 1), null);
  assert.equal(getLatestCachedRelease([], 1), null);

  const releases = [
    { id: 5, repo_id: 1, tag_name: 'v1.0.0', published_at: '2025-01-01T00:00:00.000Z' },
    { id: 12, repo_id: 1, tag_name: 'v2.0.0-a', published_at: '2026-03-01T00:00:00.000Z' },
    {
      id: 18,
      repository: { id: 1 },
      tag_name: 'v2.0.0-b',
      published_at: '2026-03-01T00:00:00.000Z',
    },
    { id: 99, repo_id: 2, tag_name: 'v9.0.0', published_at: '2027-01-01T00:00:00.000Z' },
    { id: 30, repo_id: 1, tag_name: 'v-invalid', published_at: 'not-a-date' },
    { id: 40, repo_id: 1, tag_name: 'v-null', published_at: null },
  ];
  const snapshotIds = releases.map((item) => item.id);

  const originalParse = Date.parse;
  let parseCalls = 0;
  Date.parse = (...args) => {
    parseCalls += 1;
    return originalParse(...args);
  };

  try {
    const latest = getLatestCachedRelease(releases, 1);
    assert.equal(latest.id, 18);
    assert.equal(latest.tag_name, 'v2.0.0-b');
    // 4 matching releases have truthy published_at; repo_id=2 and published_at=null must not parse
    assert.equal(parseCalls, 4);
    assert.deepEqual(
      releases.map((item) => item.id),
      snapshotIds,
    );
  } finally {
    Date.parse = originalParse;
  }

  // When all matching releases lack valid timestamps, tie-break by descending numeric id
  const nullOnly = [
    { id: 3, repo_id: 7, tag_name: 'draft-a', published_at: null },
    { id: 9, repo_id: 7, tag_name: 'draft-b', published_at: 'not-a-date' },
    { id: 5, repo_id: 7, tag_name: 'draft-c', published_at: '' },
  ];
  assert.equal(getLatestCachedRelease(nullOnly, 7).id, 9);
});

test('Electron lists the same ten-tool conditional surface', () => {
  const allTools = getMcpToolDefinitions(true);
  const byName = new Map(allTools.map((tool) => [tool.name, tool]));
  assert.deepEqual(
    allTools.map((tool) => tool.name),
    [
      'gsm_status',
      'gsm_search_repos',
      'gsm_get_repo',
      'gsm_get_repos',
      'gsm_get_repo_evidence',
      'gsm_list_categories',
      'gsm_list_repos_by_category',
      'gsm_stats',
      'gsm_find_similar_repos',
      'gsm_vector_search',
    ],
  );
  assert.deepEqual(Object.keys(byName.get('gsm_search_repos').inputSchema.properties), [
    'query',
    'languages',
    'tags',
    'platforms',
    'licenses',
    'category',
    'minStars',
    'maxStars',
    'isAnalyzed',
    'isSubscribed',
    'healthArchived',
    'healthRecentActivity',
    'healthHasLicense',
    'sortBy',
    'sortOrder',
    'limit',
    'offset',
  ]);
  assert.deepEqual(Object.keys(byName.get('gsm_vector_search').inputSchema.properties), [
    'query',
    'topK',
    'threshold',
    'languages',
    'tags',
    'platforms',
    'licenses',
    'category',
    'minStars',
    'maxStars',
    'isAnalyzed',
    'isSubscribed',
  ]);
  assert.deepEqual(byName.get('gsm_get_repos').inputSchema.required, ['idsOrFullNames']);
  assert.deepEqual(byName.get('gsm_get_repo_evidence').inputSchema.required, ['idOrFullName']);
  assert.deepEqual(byName.get('gsm_find_similar_repos').inputSchema.required, ['idOrFullName']);
  assert.deepEqual(
    getMcpToolDefinitions(false).map((tool) => tool.name),
    [
      'gsm_status',
      'gsm_search_repos',
      'gsm_get_repo',
      'gsm_get_repos',
      'gsm_get_repo_evidence',
      'gsm_list_categories',
      'gsm_list_repos_by_category',
      'gsm_stats',
    ],
  );
});

function listen(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: address.port });
    });
  });
}

async function postJson(url, payload, token) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json();
  return { response, body };
}

test('Electron status accurately describes both vector tools when vector search is unavailable', async () => {
  const portProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => portProbe.server.close(resolve));
  const state = {
    config: { enabled: true, host: '127.0.0.1', port: portProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [],
      customCategories: [],
      releases: [],
      vectorSearchConfig: { enabled: false },
    },
  };
  const local = createMcpLocalServer(() => state);
  const started = await local.start();

  try {
    const result = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'gsm_status', arguments: {} },
      },
      'local-token',
    );
    const text = result.body.result.content[0].text;
    const payload = JSON.parse(text);
    assert.equal(payload.version, applicationVersion);
    assert.equal(
      payload.toolsNote,
      'gsm_find_similar_repos and gsm_vector_search are not listed until vector search is configured and enabled',
    );
    assert.deepEqual(
      payload.availableTools,
      getMcpToolDefinitions(false).map((tool) => tool.name),
    );
    assert.deepEqual(payload.conditionalTools, ['gsm_find_similar_repos', 'gsm_vector_search']);
  } finally {
    await local.stop();
  }
});

test('Electron status reports exact registered and conditional tools when vector search is available', async () => {
  const mcpPortProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => mcpPortProbe.server.close(resolve));
  const state = {
    config: { enabled: true, host: '127.0.0.1', port: mcpPortProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [],
      customCategories: [],
      releases: [],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'http://worker.example',
        authToken: 'worker-token',
        embedding: { apiType: 'ollama', model: 'bge-m3' },
      },
    },
  };
  const local = createMcpLocalServer(() => state);
  const started = await local.start();

  try {
    const result = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'gsm_status', arguments: {} },
      },
      'local-token',
    );
    const initialize = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      },
      'local-token',
    );
    const payload = JSON.parse(result.body.result.content[0].text);
    assert.equal(payload.version, applicationVersion);
    assert.equal(initialize.body.result.serverInfo.version, applicationVersion);
    assert.deepEqual(
      payload.availableTools,
      getMcpToolDefinitions(true).map((tool) => tool.name),
    );
    assert.deepEqual(payload.conditionalTools, ['gsm_find_similar_repos', 'gsm_vector_search']);
    assert.deepEqual(getMcpToolAvailability(true), {
      availableTools: getMcpToolDefinitions(true).map((tool) => tool.name),
      conditionalTools: ['gsm_find_similar_repos', 'gsm_vector_search'],
    });
  } finally {
    await local.stop();
  }
});

test('Electron MCP executes batch, evidence, and candidate-set vector calls', async () => {
  const workerBodies = [];
  const embeddingUpstream = await listen((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [[0.1, 0.2]] }));
  });
  const workerUpstream = await listen((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      workerBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          matches: [
            { id: '1', score: 1 },
            { id: '2', score: 0.8 },
            { id: '3', score: 0.8 },
          ],
        }),
      );
    });
  });
  const mcpPortProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => mcpPortProbe.server.close(resolve));

  const source = repo({ id: 1, full_name: 'acme/source', name: 'source', language: 'Go' });
  const rust = repo({ id: 2, full_name: 'acme/rust', name: 'rust', language: 'Rust' });
  const python = repo({ id: 3, full_name: 'acme/python', name: 'python', language: 'Python' });
  const state = {
    config: { enabled: true, host: '127.0.0.1', port: mcpPortProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [source, rust, python],
      customCategories: [],
      releases: [
        {
          id: 99,
          tag_name: 'v1.0.0',
          name: 'Release',
          html_url: 'https://github.com/acme/source/releases/tag/v1.0.0',
          published_at: '2026-03-01T00:00:00.000Z',
          prerelease: false,
          draft: false,
          repository: { id: 1, full_name: 'acme/source', name: 'source' },
        },
      ],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: `http://127.0.0.1:${workerUpstream.port}`,
        authToken: 'worker-token',
        searchTopK: 20,
        embedding: {
          apiType: 'ollama',
          baseUrl: `http://127.0.0.1:${embeddingUpstream.port}`,
          model: 'bge-m3',
        },
      },
    },
  };
  const local = createMcpLocalServer(() => state);

  try {
    const started = await local.start();
    assert.equal(started.success, true);
    const unauthorized = await fetch(started.url, { method: 'POST', body: '{}' });
    assert.equal(unauthorized.status, 401);

    const batch = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'gsm_get_repos',
          arguments: {
            idsOrFullNames: ['acme/rust', 'missing/repo', 'acme/rust'],
          },
        },
      },
      'local-token',
    );
    const batchData = JSON.parse(batch.body.result.content[0].text);
    assert.deepEqual(
      batchData.items.map((item) => item.input),
      ['acme/rust', 'missing/repo', 'acme/rust'],
    );
    assert.equal(batchData.items[1].status, 'not_found');

    const evidence = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'gsm_get_repo_evidence',
          arguments: {
            idOrFullName: 'acme/source',
          },
        },
      },
      'local-token',
    );
    const evidenceData = JSON.parse(evidence.body.result.content[0].text);
    assert.equal(evidenceData.evidence.latest_release.id, 99);
    assert.equal(evidenceData.evidence.repository.archived, null);

    const vector = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'gsm_vector_search',
          arguments: {
            query: 'retrieval',
            topK: 1,
            languages: ['Rust'],
          },
        },
      },
      'local-token',
    );
    const vectorData = JSON.parse(vector.body.result.content[0].text);
    assert.deepEqual(
      vectorData.matches.map((match) => match.full_name),
      ['acme/rust'],
    );
    assert.equal(vectorData.filtering.exactCorpusFilteredTopK, false);
    assert.equal(workerBodies[0].topK, 50);

    const similar = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'gsm_find_similar_repos',
          arguments: {
            idOrFullName: 'acme/source',
            topK: 2,
          },
        },
      },
      'local-token',
    );
    const similarData = JSON.parse(similar.body.result.content[0].text);
    assert.equal(similarData.sourceExcluded, true);
    assert.equal(
      similarData.matches.some((match) => match.id === 1),
      false,
    );
    assert.equal(workerBodies[1].topK, 10);
  } finally {
    await local.stop();
    await new Promise((resolve) => embeddingUpstream.server.close(resolve));
    await new Promise((resolve) => workerUpstream.server.close(resolve));
  }
});

test('Electron vector tools report worker_query_failed for a non-JSON worker response', async () => {
  const embeddingUpstream = await listen((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [[0.1, 0.2]] }));
  });
  const workerUpstream = await listen((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<html>gateway error</html>');
  });
  const mcpPortProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => mcpPortProbe.server.close(resolve));

  const state = {
    config: { enabled: true, host: '127.0.0.1', port: mcpPortProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [repo()],
      customCategories: [],
      releases: [],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: `http://127.0.0.1:${workerUpstream.port}`,
        authToken: 'worker-token',
        searchTopK: 20,
        embedding: {
          apiType: 'ollama',
          baseUrl: `http://127.0.0.1:${embeddingUpstream.port}`,
          model: 'bge-m3',
        },
      },
    },
  };
  const local = createMcpLocalServer(() => state);

  try {
    const started = await local.start();
    const vector = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'gsm_vector_search', arguments: { query: 'retrieval' } },
      },
      'local-token',
    );
    const vectorData = JSON.parse(vector.body.result.content[0].text);
    assert.equal(vectorData.available, false);
    assert.equal(vectorData.reason, 'worker_query_failed');

    const similar = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'gsm_find_similar_repos', arguments: { idOrFullName: 'acme/alpha' } },
      },
      'local-token',
    );
    const similarData = JSON.parse(similar.body.result.content[0].text);
    assert.equal(similarData.available, false);
    assert.equal(similarData.reason, 'worker_query_failed');
  } finally {
    await local.stop();
    await new Promise((resolve) => embeddingUpstream.server.close(resolve));
    await new Promise((resolve) => workerUpstream.server.close(resolve));
  }
});

test('Electron vector tools reject malformed worker payloads instead of returning empty matches', async () => {
  const embeddingUpstream = await listen((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ embeddings: [[0.1, 0.2]] }));
  });
  let workerRequests = 0;
  const workerUpstream = await listen((_request, response) => {
    workerRequests += 1;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    // 第 1 次返回 JSON null，第 2 次返回 matches 非数组的合法 JSON
    response.end(workerRequests === 1 ? 'null' : JSON.stringify({ matches: 42 }));
  });
  const mcpPortProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => mcpPortProbe.server.close(resolve));

  const state = {
    config: { enabled: true, host: '127.0.0.1', port: mcpPortProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [repo({ id: 1, full_name: 'acme/source', name: 'source' })],
      customCategories: [],
      releases: [],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: `http://127.0.0.1:${workerUpstream.port}`,
        authToken: 'worker-token',
        searchTopK: 20,
        embedding: {
          apiType: 'ollama',
          baseUrl: `http://127.0.0.1:${embeddingUpstream.port}`,
          model: 'bge-m3',
        },
      },
    },
  };
  const local = createMcpLocalServer(() => state);

  try {
    const started = await local.start();
    const vector = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'gsm_vector_search', arguments: { query: 'retrieval' } },
      },
      'local-token',
    );
    const vectorData = JSON.parse(vector.body.result.content[0].text);
    assert.deepEqual(vectorData, { available: false, reason: 'worker_query_failed' });

    const similar = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'gsm_find_similar_repos', arguments: { idOrFullName: 'acme/source' } },
      },
      'local-token',
    );
    const similarData = JSON.parse(similar.body.result.content[0].text);
    assert.deepEqual(similarData, { available: false, reason: 'worker_query_failed' });
  } finally {
    await local.stop();
    await new Promise((resolve) => embeddingUpstream.server.close(resolve));
    await new Promise((resolve) => workerUpstream.server.close(resolve));
  }
});

test('Electron MCP sends Gemini key via x-goog-api-key header and redacts secrets on HTTP 400', async () => {
  const canaryKey = 'test-gemini-canary-key-98765';
  const capturedRequests = [];
  let callCount = 0;

  const embeddingUpstream = await listen((request, response) => {
    callCount += 1;
    capturedRequests.push({ url: request.url || '', headers: request.headers });
    response.writeHead(400, { 'Content-Type': 'application/json' });
    const message = callCount === 1 ? 'Invalid argument' : `Invalid argument echoing ${canaryKey}`;
    response.end(JSON.stringify({ error: { code: 400, message } }));
  });
  const mcpPortProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => mcpPortProbe.server.close(resolve));

  const state = {
    config: { enabled: true, host: '127.0.0.1', port: mcpPortProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [repo({ id: 1, full_name: 'acme/source', name: 'source' })],
      customCategories: [],
      releases: [],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'http://127.0.0.1:1',
        authToken: 'worker-token',
        searchTopK: 20,
        embedding: {
          apiType: 'gemini',
          baseUrl: `http://127.0.0.1:${embeddingUpstream.port}`,
          model: 'text-embedding-004',
          apiKey: canaryKey,
        },
      },
    },
  };
  const local = createMcpLocalServer(() => state);

  try {
    const started = await local.start();

    const vector = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'gsm_vector_search', arguments: { query: 'test query' } },
      },
      'local-token',
    );
    const vectorRaw = JSON.stringify(vector.body);
    const vectorData = JSON.parse(vector.body.result.content[0].text);
    assert.equal(vectorData.available, false);
    assert.match(vectorData.reason, /embedding_failed/);
    assert.match(vectorData.reason, /400/);
    assert.equal(vectorRaw.includes(canaryKey), false);

    const similar = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'gsm_find_similar_repos', arguments: { idOrFullName: 'acme/source' } },
      },
      'local-token',
    );
    const similarRaw = JSON.stringify(similar.body);
    const similarData = JSON.parse(similar.body.result.content[0].text);
    assert.equal(similarData.available, false);
    assert.match(similarData.reason, /embedding_failed/);
    assert.match(similarData.reason, /400/);
    assert.equal(similarRaw.includes(canaryKey), false);

    assert.equal(capturedRequests.length, 2);
    for (const req of capturedRequests) {
      const parsed = new URL(req.url, `http://127.0.0.1:${embeddingUpstream.port}`);
      assert.equal(parsed.pathname, '/v1beta/models/text-embedding-004:batchEmbedContents');
      assert.equal(parsed.searchParams.has('key'), false);
      assert.equal(req.headers['x-goog-api-key'], canaryKey);
    }
  } finally {
    await local.stop();
    await new Promise((resolve) => embeddingUpstream.server.close(resolve));
  }
});

test('Electron MCP redacts custom baseUrl query params and upstream secrets in embedding errors', async () => {
  const proxySecret = 'test-proxy-secret-12345';
  const bearerSecret = 'test-bearer-secret-67890';
  const upstreamSecret = 'test-upstream-secret-54321';

  const embeddingUpstream = await listen((_request, response) => {
    response.writeHead(400, { 'Content-Type': 'application/json' });
    response.end(
      JSON.stringify({
        error: `Rejected Bearer ${bearerSecret} for https://upstream.example/embed?key=${upstreamSecret}`,
      }),
    );
  });
  const mcpPortProbe = await listen((_request, response) => response.end());
  await new Promise((resolve) => mcpPortProbe.server.close(resolve));

  const state = {
    config: { enabled: true, host: '127.0.0.1', port: mcpPortProbe.port, token: 'local-token' },
    snapshot: {
      repositories: [repo({ id: 1, full_name: 'acme/source', name: 'source' })],
      customCategories: [],
      releases: [],
      vectorSearchConfig: {
        enabled: true,
        workerUrl: 'http://127.0.0.1:1',
        authToken: 'worker-token',
        searchTopK: 20,
        embedding: {
          apiType: 'openai-compatible',
          baseUrl: `http://127.0.0.1:${embeddingUpstream.port}/v1/embeddings?api_key=${proxySecret}`,
          model: 'text-embedding-3-small',
          apiKey: bearerSecret,
        },
      },
    },
  };
  const local = createMcpLocalServer(() => state);

  try {
    const started = await local.start();
    const vector = await postJson(
      started.url,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'gsm_vector_search', arguments: { query: 'test query' } },
      },
      'local-token',
    );
    const vectorRaw = JSON.stringify(vector.body);
    const vectorData = JSON.parse(vector.body.result.content[0].text);
    assert.equal(vectorData.available, false);
    assert.match(vectorData.reason, /embedding_failed/);
    assert.match(vectorData.reason, /400/);
    assert.equal(vectorRaw.includes(proxySecret), false);
    assert.equal(vectorRaw.includes(bearerSecret), false);
    assert.equal(vectorRaw.includes(upstreamSecret), false);
  } finally {
    await local.stop();
    await new Promise((resolve) => embeddingUpstream.server.close(resolve));
  }
});
