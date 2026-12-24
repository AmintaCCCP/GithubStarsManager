import type { PersistStorage, StorageValue } from 'zustand/middleware';
import {
  getStorageEntriesStrict,
  getStorageItemStrict,
  hasLegacySnapshot,
  indexedDBStorage,
  removeLegacySnapshot,
  setStorageEntries,
} from '../../services/indexedDbStorage';
import { logger } from '../../services/logger';
import {
  PERSISTENCE_SHARD_FORMAT,
  PERSISTENCE_SHARD_NAMES,
  buildShardViews,
  findDirtyShards,
  metaKeyFor,
  shardKeyFor,
  type PersistenceShardName,
  type ShardMeta,
  type ShardPayload,
} from './shards';

const scheduleIdleTask = (callback: () => void): number => {
  if (typeof window === 'undefined') {
    return setTimeout(callback, 0) as unknown as number;
  }

  if ('requestIdleCallback' in window) {
    return window.requestIdleCallback(callback, { timeout: idleCallbackTimeoutMs });
  }

  return globalThis.setTimeout(callback, 0) as unknown as number;
};

const cancelIdleTask = (id: number): void => {
  if (typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
    window.cancelIdleCallback(id);
    return;
  }

  clearTimeout(id);
};

let persistTimeoutId: ReturnType<typeof setTimeout> | null = null;
let persistIdleTaskId: number | null = null;
let latestPersistName: string | null = null;
let latestPersistValue: StorageValue<unknown> | null = null;
let persistWriteVersion = 0;
let persistFlushListenersRegistered = false;

// 分片持久化的会话内簿记：
// - lastWrittenShards 记录每个分片上次成功写入的字段引用，作为判脏基准；
// - committedShards 记录本会话已成功提交过的分片，用于判定 legacy 旧快照可以退役；
// - legacySnapshotHydrated 表示本次会话从旧版单键快照（或部分分片+旧快照兜底）水合，
//   下一次写入将强制提交全部分片，以便一次性完成迁移并退役旧键；
// - hydratedIncomplete 表示最近一次水合存在读取失败（IDB 故障/超时）。此时水合
//   结果不完整，绝不能写盘——否则会把磁盘上仍然完好的真实分片用默认值覆盖。
// 已知权衡（多标签页/多窗口）：判脏基准是各标签页自己水合时的快照，互相不感知；
// 一个标签页清盘后另一标签页的部分写入可能产生「meta 全量声明 + 部分分片缺失」，
// 读取端会走合并/best-effort 降级路径。与旧单键方案的整快照 LWW 相比，撕裂窗口
// 更小但存在；跨标签页仲裁（BroadcastChannel/版本号）留作后续跟进。
type ShardViews = Record<PersistenceShardName, Record<string, unknown>>;
let lastWrittenShards: ShardViews | null = null;
const committedShards = new Set<PersistenceShardName>();
let legacySnapshotHydrated = false;
let hydratedIncomplete = false;

// 空闲期大分片写入节流：
// - SHARD_SIZE_WARN_BYTES：大分片判定阈值（与「Large state shard serialized」日志共用），
//   按该分片上次成功写入的序列化体积判定；
// - LARGE_SHARD_IDLE_WRITE_MIN_INTERVAL_MS：同一大分片两次 idle 写入之间的最小间隔。
// 大分片的全量 stringify/写入开销显著（实测 140MB 分片单次 stringify 130-540ms），
// 空闲期被反复触发会造成持续主线程开销，故对含大分片的 idle 写入设置最小间隔。
// 节流只推迟不丢弃：冷却期内的 idle 写入请求把最新待写值保留在
// latestPersistValue/persistWriteVersion，冷却到期后合并为一次最终写入；
// flush（pagehide/visibilitychange）等非 idle 来源绕过节流立即写入。
const SHARD_SIZE_WARN_BYTES = 5 * 1024 * 1024;
// 时序参数为 let：默认值即生产行为；测试经 __setPersistTimingsForTest 注入
// 更小的值，用真实计时器确定性地验证节流时序（fake timers 与 fake-indexeddb
// 的 macrotask 交错在慢环境 CI 上不稳定）。
let largeShardIdleWriteMinIntervalMs = 60_000;
let persistDebounceMs = 1000;
let idleCallbackTimeoutMs = 3000;
const lastWrittenShardBytes = new Map<PersistenceShardName, number>();
const lastShardWriteAt = new Map<PersistenceShardName, number>();
// 「Large state *」属于性能观测而非可行动告警：同一分片体积增长 ≤10% 时
// 不再重复 warn，避免每次 idle persist 都刷一条大分片日志。
const lastWarnedShardBytes = new Map<PersistenceShardName, number>();
const SHARD_WARN_REGROWTH_RATIO = 1.1;
let deferredLargeShardWriteTimerId: ReturnType<typeof setTimeout> | null = null;

const shouldWarnLargeShard = (shard: PersistenceShardName, bytes: number): boolean => {
  const lastWarned = lastWarnedShardBytes.get(shard);
  if (lastWarned !== undefined && bytes <= lastWarned * SHARD_WARN_REGROWTH_RATIO) return false;
  lastWarnedShardBytes.set(shard, bytes);
  return true;
};

/**
 * 仅供测试注入更小的时序参数（写入防抖 / 空闲回调上限 / 大分片 idle 写入最小
 * 间隔）。不改变任何语义，只缩短等待；用例结束后应恢复默认值。
 */
export function __setPersistTimingsForTest(timings: {
  debounceMs?: number;
  idleTimeoutMs?: number;
  largeShardIdleMinIntervalMs?: number;
}): void {
  if (timings.debounceMs !== undefined) persistDebounceMs = timings.debounceMs;
  if (timings.idleTimeoutMs !== undefined) idleCallbackTimeoutMs = timings.idleTimeoutMs;
  if (timings.largeShardIdleMinIntervalMs !== undefined)
    largeShardIdleWriteMinIntervalMs = timings.largeShardIdleMinIntervalMs;
}

/** 仅供测试重置大分片告警基准，避免模块级状态跨用例/重复运行泄漏。 */
export function __resetLargeShardWarnStateForTest(): void {
  lastWarnedShardBytes.clear();
}

const emptyShardViews = (): ShardViews => {
  const views = {} as ShardViews;
  for (const shard of PERSISTENCE_SHARD_NAMES) {
    views[shard] = {};
  }
  return views;
};

const cancelPendingPersistTasks = (): void => {
  if (persistTimeoutId) {
    clearTimeout(persistTimeoutId);
    persistTimeoutId = null;
  }

  if (persistIdleTaskId !== null) {
    cancelIdleTask(persistIdleTaskId);
    persistIdleTaskId = null;
  }

  if (deferredLargeShardWriteTimerId !== null) {
    clearTimeout(deferredLargeShardWriteTimerId);
    deferredLargeShardWriteTimerId = null;
  }
};

const parseShardPayload = (
  raw: string | null,
): { state: Record<string, unknown>; version: number } | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ShardPayload | null;
    if (
      !parsed ||
      parsed.format !== PERSISTENCE_SHARD_FORMAT ||
      !parsed.state ||
      typeof parsed.state !== 'object'
    ) {
      return null;
    }
    return {
      state: parsed.state,
      version: typeof parsed.version === 'number' ? parsed.version : 0,
    };
  } catch {
    return null;
  }
};

/**
 * meta 是分片布局的目录，必须视为不可信输入：
 * - 分片名必须是已知分片，且集合与 PERSISTENCE_SHARD_NAMES 完全一致（无缺失、
 *   无重复、无未知项）。不完整的 meta 会让字段静默消失并被当作「分片齐全」，
 *   进而过早退役唯一的兜底（legacy 单键快照）。
 * - meta 本身读取失败（IDB 故障/超时）由调用方区分处理。
 */
const parseMeta = (raw: string | null): ShardMeta | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ShardMeta | null;
    if (
      !parsed ||
      parsed.format !== PERSISTENCE_SHARD_FORMAT ||
      typeof parsed.version !== 'number' ||
      !Array.isArray(parsed.shards) ||
      parsed.shards.length !== PERSISTENCE_SHARD_NAMES.length ||
      !PERSISTENCE_SHARD_NAMES.every((shard) => parsed.shards.includes(shard))
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

const readLegacySnapshot = async (name: string): Promise<StorageValue<unknown> | null> => {
  const raw = await getStorageItemStrict(name, name);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StorageValue<unknown>;
  } catch {
    return null;
  }
};

/** meta 缺失/损坏时的打捞：按已知分片名直接读取仍可解析的分片载荷。 */
const salvageOrphanedShards = async (
  name: string,
): Promise<{
  parts: Record<string, unknown> | null;
  version: number | null;
  readFailed: boolean;
  foundButUnreadable: boolean;
}> => {
  const keys = PERSISTENCE_SHARD_NAMES.map((shard) => shardKeyFor(name, shard));
  let results: Array<string | null>;
  try {
    results = await getStorageEntriesStrict(name, keys);
  } catch (error) {
    logger.errorFromError('store.persist', 'Failed to salvage orphaned persistence shards', error);
    return { parts: null, version: null, readFailed: true, foundButUnreadable: false };
  }

  const parts: Record<string, unknown> = {};
  let version: number | null = null;
  let foundButUnreadable = false;
  PERSISTENCE_SHARD_NAMES.forEach((_shard, index) => {
    const parsed = parseShardPayload(results[index]);
    if (results[index] !== null && !parsed) {
      foundButUnreadable = true;
    }
    if (!parsed) return;
    Object.assign(parts, parsed.state);
    version = version ?? parsed.version;
  });
  return {
    parts: Object.keys(parts).length > 0 ? parts : null,
    version,
    readFailed: false,
    foundButUnreadable,
  };
};

/**
 * 读取持久化快照。
 *
 * 读取顺序（保证升级无感、历史数据零丢失）：
 * 1. meta（精确分片集）+ 全部分片齐全 → 拼装新格式快照；
 * 2. meta 存在但部分分片缺失/损坏 → 存在的分片内容与旧版单键快照合并
 *    （分片提交时间晚于旧快照，是各字段的最新已知状态）；
 * 3. meta 缺失/损坏/不完整 → 回退旧版单键快照（v16 行为，升级首启即此路径）；
 * 4. legacy 也不存在 → 按已知分片名打捞孤儿分片（meta 被清/损坏但分片健在）；
 * 5. 任何「读取失败」（区别于「确定不存在」）都会置 hydratedIncomplete，
 *    之后拒绝写盘，防止用不完整的水合结果覆盖磁盘上的真实数据。
 */
const readPersistedSnapshot = async (name: string): Promise<StorageValue<unknown> | null> => {
  let readFailed = false;

  let meta: ShardMeta | null = null;
  try {
    meta = parseMeta(await getStorageItemStrict(name, metaKeyFor(name)));
  } catch (error) {
    readFailed = true;
    logger.errorFromError('store.persist', 'Failed to read persistence meta', error);
  }

  if (!meta) {
    const legacy = await readLegacySnapshot(name).catch(() => {
      readFailed = true;
      return null;
    });
    if (legacy && legacy.state && typeof legacy.state === 'object') {
      // meta 不可读但 legacy 单键快照可读：以 legacy 为准（完整快照，写全量安全）。
      legacySnapshotHydrated = true;
      lastWrittenShards = buildShardViews(legacy.state as Record<string, unknown>);
      hydratedIncomplete = false;
      return legacy;
    }

    // legacy 不存在：打捞孤儿分片（meta 键丢失/损坏但分片仍可读）。
    const salvage = await salvageOrphanedShards(name);
    if (salvage.readFailed) readFailed = true;
    if (salvage.parts) {
      logger.errorFromError(
        'store.persist',
        'Persistence meta missing but shards are readable; recovering from orphaned shards',
        new Error('meta missing'),
      );
      // 基准留空：下次写入全量重建（含 meta 自愈）；打捞内容会随全量写入写回。
      lastWrittenShards = null;
      hydratedIncomplete = false;
      return { state: salvage.parts, version: salvage.version ?? 0 };
    }
    if (readFailed || salvage.foundButUnreadable) {
      // 磁盘上存在持久化数据但当前不可读：拒绝以空状态水合（随后的写入会覆盖真实数据）。
      hydratedIncomplete = true;
      logger.errorFromError(
        'store.persist',
        'Persisted data exists but cannot be read; refusing to hydrate and overwrite',
        new Error('meta and shards unreadable'),
      );
      return null;
    }
    return null;
  }

  let shardResults: Array<string | null>;
  try {
    shardResults = await getStorageEntriesStrict(
      name,
      PERSISTENCE_SHARD_NAMES.map((shard) => shardKeyFor(name, shard)),
    );
  } catch (error) {
    readFailed = true;
    logger.errorFromError('store.persist', 'Failed to read persistence shards', error);
    shardResults = PERSISTENCE_SHARD_NAMES.map(() => null);
  }

  const parts: Record<string, unknown> = {};
  const views = emptyShardViews();
  const missing: PersistenceShardName[] = [];
  PERSISTENCE_SHARD_NAMES.forEach((shard, index) => {
    const parsed = parseShardPayload(shardResults[index]);
    if (!parsed) {
      missing.push(shard);
      return;
    }
    Object.assign(parts, parsed.state);
    views[shard] = parsed.state;
  });

  if (missing.length === 0 && !readFailed) {
    lastWrittenShards = views;
    // 分片齐全且读取成功：旧版单键快照已完成使命，确认仍存在时才退役（幂等、廉价）。
    if (await hasLegacySnapshot(name)) {
      void Promise.resolve(removeLegacySnapshot(name)).catch(() => undefined);
    }
    return { state: parts, version: meta.version };
  }

  if (readFailed) {
    logger.warn('store.persist', 'Some persistence shards failed to read; merge degraded', {
      missing,
    });
  } else {
    logger.warn(
      'store.persist',
      'Some persistence shards are missing; merging with legacy snapshot',
      {
        missing,
        shards: meta.shards,
      },
    );
  }

  const legacy = await readLegacySnapshot(name).catch(() => {
    readFailed = true;
    return null;
  });
  if (!legacy || !legacy.state || typeof legacy.state !== 'object') {
    // 无旧快照可兜底（极端：分片被外部清除），尽力返回可读分片，缺失字段按空处理。
    logger.errorFromError(
      'store.persist',
      'Persistence shards missing and no legacy snapshot available; hydrating best-effort',
      new Error(`missing shards: ${missing.join(', ')}`),
    );
    lastWrittenShards = views;
    hydratedIncomplete = readFailed;
    return { state: parts, version: meta.version };
  }

  // 以旧快照为底、存在的分片覆盖：每个字段都取最新已知状态，避免回退到整体旧数据。
  const legacyState = legacy.state as Record<string, unknown>;
  const legacyViews = buildShardViews(legacyState);
  const mergedState: Record<string, unknown> = { ...legacyState, ...parts };
  PERSISTENCE_SHARD_NAMES.forEach((shard, index) => {
    const parsed = parseShardPayload(shardResults[index]);
    views[shard] = parsed?.state ?? legacyViews[shard];
  });
  lastWrittenShards = views;
  legacySnapshotHydrated = true;
  hydratedIncomplete = readFailed;
  return { state: mergedState, version: meta.version };
};

const writeShardedSnapshot = async (
  name: string,
  value: StorageValue<unknown>,
  writeVersion: number,
  source: 'idle' | 'flush',
  shardFilter?: ReadonlyArray<PersistenceShardName>,
): Promise<void> => {
  if (
    latestPersistValue === null ||
    latestPersistName !== name ||
    persistWriteVersion !== writeVersion
  ) {
    return;
  }

  // 载荷中的 version 必须是 persist 版本号（水合时驱动 migrate），
  // writeVersion 仅用于丢弃过期的写入调度。
  const persistVersion = typeof value.version === 'number' ? value.version : 0;
  const state = (value.state ?? {}) as Record<string, unknown>;
  const views = buildShardViews(state);
  // 从旧版快照水合的会话：首次写入强制提交全部分片，完成迁移后即可退役旧键。
  let dirty = legacySnapshotHydrated
    ? [...PERSISTENCE_SHARD_NAMES]
    : findDirtyShards(views, lastWrittenShards);
  if (shardFilter) {
    const allowed = new Set(shardFilter);
    dirty = dirty.filter((shard) => allowed.has(shard));
  }
  if (source === 'idle') {
    // 写入真正执行时按最新提交时间复查冷却：派发与执行之间可能有在途写入
    // 提交（大分片冷却因此尚未结束）。被跳过的分片交还冷却到期后的派发
    // （届时读取模块级最新值），数据不会丢。
    let stillCoolingMs = 0;
    dirty = dirty.filter((shard) => {
      const remaining = cooldownRemainingMsFor(shard);
      if (remaining > stillCoolingMs) stillCoolingMs = remaining;
      return remaining === 0;
    });
    if (stillCoolingMs > 0) armDeferredLargeShardWrite(stillCoolingMs);
  }
  if (hydratedIncomplete) {
    // 最近一次水合存在读取失败：水合结果不完整，写盘会用默认值覆盖磁盘上
    // 仍然完好的真实分片。没有脏数据时本来就不会写盘，可正常返回；有脏数据
    // 则拒绝写入，并让严格 flush 看到失败而不是以为 reload 屏障已满足。
    if (dirty.length === 0) return;
    const refusal = new Error('hydrated incomplete');
    logger.errorFromError(
      'store.persist',
      'Skipping persist write: last hydration was incomplete; refusing to overwrite',
      refusal,
      { source },
    );
    throw refusal;
  }
  if (dirty.length === 0) return;

  const entries: Array<readonly [string, string]> = [];
  const serializedBytes = new Map<PersistenceShardName, number>();
  // serialized.length 是 UTF-16 码元数；含 CJK/emoji 等多字节字符时 UTF-8 字节数
  // 更大（至多 3 倍），而 UTF-8 字节数恒 ≥ 码元数。故码元数已达阈值可直接判定；
  // 大分片增长判定与日志依赖精确 UTF-8 字节数：纯 ASCII 时码元数即字节数，
  // 跳过整串转码；含非 ASCII 时才完整 encode，避免低估体积导致误抑制增长告警。
  // JSON.stringify 会转义全部控制字符（U+007F 除外，保守起见也走精确编码），
  // 因此「全部落在可见 ASCII 区间」即可断定码元数等于 UTF-8 字节数。
  const NON_PRINTABLE_ASCII_PATTERN = /[^\x20-\x7E]/;
  const byteLengthOf = (serialized: string): number => {
    if (serialized.length >= SHARD_SIZE_WARN_BYTES && !NON_PRINTABLE_ASCII_PATTERN.test(serialized))
      return serialized.length;
    return new TextEncoder().encode(serialized).length;
  };
  try {
    for (const shard of dirty) {
      const stringifyStartedAt = performance.now();
      const payload: ShardPayload = {
        format: PERSISTENCE_SHARD_FORMAT,
        version: persistVersion,
        state: views[shard],
      };
      const serialized = JSON.stringify(payload);
      const byteLength = byteLengthOf(serialized);
      serializedBytes.set(shard, byteLength);
      const stringifyMs = Math.round(performance.now() - stringifyStartedAt);
      if (stringifyMs > 50) {
        if (shouldWarnLargeShard(shard, byteLength)) {
          logger.warn('store.persist', 'Large state stringify completed', {
            source,
            shard,
            stringifyMs,
            bytes: byteLength,
          });
        }
      } else if (byteLength > SHARD_SIZE_WARN_BYTES && shouldWarnLargeShard(shard, byteLength)) {
        logger.warn('store.persist', 'Large state shard serialized', {
          source,
          shard,
          bytes: byteLength,
        });
      }
      entries.push([shardKeyFor(name, shard), serialized]);
    }
    const meta: ShardMeta = {
      format: PERSISTENCE_SHARD_FORMAT,
      version: persistVersion,
      shards: [...PERSISTENCE_SHARD_NAMES],
      savedAt: new Date().toISOString(),
    };
    entries.push([metaKeyFor(name), JSON.stringify(meta)]);
  } catch (e) {
    logger.errorFromError('store.persist', 'Failed to stringify state for persistence', e);
    throw e instanceof Error ? e : new Error(String(e));
  }

  const writeStartedAt = performance.now();
  try {
    await setStorageEntries(name, entries);
  } catch (error) {
    // 提交失败（原子回滚）：旧快照原样保留，无数据丢失，等待下次变更重试。
    // 向上抛出，让切换账号/重载前的 flush 知道落盘失败，不能继续 reload。
    logger.errorFromError(
      'store.persist',
      'Sharded persist write failed; previous snapshot kept',
      error,
      {
        source,
        shards: dirty,
      },
    );
    throw error;
  }
  const writeMs = Math.round(performance.now() - writeStartedAt);
  if (writeMs > 50) {
    logger.debug('store.persist', 'Large state IndexedDB write completed', {
      source,
      shards: dirty,
      writeMs,
    });
  }

  // 即使本写入期间已有更新的调度（版本过期），磁盘上落盘的也是本批内容，
  // 判脏缓存必须如实反映磁盘状态；更新的写入排在本批之后，会以该基准重新判脏。
  const writeCompletedAt = Date.now();
  const nextCache: ShardViews = { ...(lastWrittenShards ?? emptyShardViews()) };
  for (const shard of dirty) {
    nextCache[shard] = views[shard];
    committedShards.add(shard);
    // 记录该分片的序列化体积与提交时刻，作为空闲写入节流（dispatchIdleShardedWrite）的
    // 判定基准；写入失败/被跳过的路径不会走到这里，冷却不会因失败写入而启动。
    const bytes = serializedBytes.get(shard);
    if (bytes !== undefined) lastWrittenShardBytes.set(shard, bytes);
    lastShardWriteAt.set(shard, writeCompletedAt);
  }
  lastWrittenShards = nextCache;

  // 全部分片至少成功提交一次后，旧版单键快照才可安全退役（保证可回退读取）。
  if (
    legacySnapshotHydrated &&
    PERSISTENCE_SHARD_NAMES.every((shard) => committedShards.has(shard))
  ) {
    legacySnapshotHydrated = false;
    logger.info('store.persist', 'Legacy single-key snapshot retired after sharded migration');
    await removeLegacySnapshot(name);
  }
};

let writeChain: Promise<void> = Promise.resolve();

/**
 * 串行化分片写入：判脏必须基于上一次已完成写入的缓存（lastWrittenShards）。
 * idle 写入与 flush 写入可能重叠，若并发执行，后写入者会以过期基准判脏而
 * 跳过写盘，把已撤销的状态留在磁盘上且缓存不自知。
 */
const enqueueShardedWrite = (
  name: string,
  value: StorageValue<unknown>,
  writeVersion: number,
  source: 'idle' | 'flush',
  shardFilter?: ReadonlyArray<PersistenceShardName>,
  reportFailure = false,
): Promise<void> => {
  const write = writeChain
    .catch(() => undefined)
    .then(() => writeShardedSnapshot(name, value, writeVersion, source, shardFilter));
  // 链尾兜底 catch：writeChain 永不 reject，调用方（idle 的 void 调度、
  // pagehide 的同步事件处理器）不会产生 unhandled rejection。需要知道落盘
  // 是否成功的调用方（切换账号/重载前的 flush）传 reportFailure 拿如实 reject 的 Promise。
  writeChain = write.catch((error: unknown) => {
    logger.errorFromError('store.persist', 'Persist write chain failed', error, { source });
  });
  return reportFailure ? write : writeChain;
};

/**
 * 分片的大分片冷却剩余时间；非大分片或从未写入过返回 0（不冷却）。
 */
const cooldownRemainingMsFor = (shard: PersistenceShardName): number => {
  if ((lastWrittenShardBytes.get(shard) ?? 0) <= SHARD_SIZE_WARN_BYTES) return 0;
  const lastWriteAt = lastShardWriteAt.get(shard);
  if (lastWriteAt === undefined) return 0;
  return Math.max(0, largeShardIdleWriteMinIntervalMs - (Date.now() - lastWriteAt));
};

/** 冷却到期后重新派发（读取模块级最新值，合并为一次最终写入）。 */
const armDeferredLargeShardWrite = (remainingMs: number): void => {
  if (remainingMs <= 0) return;
  if (deferredLargeShardWriteTimerId !== null) {
    clearTimeout(deferredLargeShardWriteTimerId);
  }
  deferredLargeShardWriteTimerId = setTimeout(() => {
    deferredLargeShardWriteTimerId = null;
    dispatchIdleShardedWrite();
  }, remainingMs);
};

/**
 * idle 写入的统一派发口（含大分片节流）：
 *
 * - 先基于最新待写值计算脏分片。这只用于节流决策，权威判脏仍在
 *   writeShardedSnapshot 写入时进行；此处误判最多造成多等/少等一个冷却期，
 *   不影响落盘内容的正确性。
 * - 脏分片为空时也不能直接丢弃：写入链中可能仍有未提交的在途写入，
 *   lastWrittenShards 仍是旧基准——此时若最新值恰好等于旧基准（把状态改回
 *   旧值），按空脏早退会让该"恢复旧值"的更新被在途提交的新值覆盖丢失。
 *   照常入队，由写入链在提交时以最新基准重新判脏（确实无变化时自然跳过）。
 * - 冷却只推迟冷却中的大分片本身：脏分片按冷却分区，未冷却的（含 core 等
 *   小分片）立即入队写入，冷却中的大分片由定时器在冷却到期后重新派发。
 *   若整批推迟，小分片的变更也会被拖住最长一个冷却期，期间异常退出会丢数据。
 * - 冷却到期后重新走本函数，按最新状态重新判脏再写入——磁盘上落盘的
 *   一定是最新 scheduledVersion。
 */
const dispatchIdleShardedWrite = (): void => {
  if (latestPersistName === null || latestPersistValue === null) return;

  const views = buildShardViews((latestPersistValue.state ?? {}) as Record<string, unknown>);
  const dirty = legacySnapshotHydrated
    ? [...PERSISTENCE_SHARD_NAMES]
    : findDirtyShards(views, lastWrittenShards);
  if (dirty.length === 0) {
    void enqueueShardedWrite(latestPersistName, latestPersistValue, persistWriteVersion, 'idle');
    return;
  }

  // 冷却只推迟冷却中的大分片本身：脏分片按冷却分区，未冷却的（含 core 等
  // 小分片）立即入队写入，冷却中的大分片由定时器在冷却到期后重新派发。
  // 若整批推迟，小分片的变更也会被拖住最长一个冷却期，期间异常退出会丢数据。
  let maxCoolingRemainingMs = 0;
  const eligible = dirty.filter((shard) => {
    const remaining = cooldownRemainingMsFor(shard);
    if (remaining > maxCoolingRemainingMs) maxCoolingRemainingMs = remaining;
    return remaining === 0;
  });
  if (eligible.length > 0) {
    void enqueueShardedWrite(
      latestPersistName,
      latestPersistValue,
      persistWriteVersion,
      'idle',
      eligible,
    );
  }
  if (maxCoolingRemainingMs > 0) {
    armDeferredLargeShardWrite(maxCoolingRemainingMs);
  }
};

/**
 * Flush the pending snapshot. With `requireSuccess` the returned Promise rejects
 * when the write could not be committed, so switch/reload flows can abort
 * instead of discarding unsaved state. Strict flushes also repeat until no
 * newer snapshot was scheduled while waiting (bounded), otherwise a state change
 * right after the barrier would be left on the old side of a reload.
 */
const flushPendingPersistSnapshot = async (requireSuccess = false): Promise<void> => {
  if (!requireSuccess) {
    if (latestPersistName === null || latestPersistValue === null) return;
    cancelPendingPersistTasks();
    await enqueueShardedWrite(latestPersistName, latestPersistValue, persistWriteVersion, 'flush');
    return;
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    if (latestPersistName === null || latestPersistValue === null) return;
    cancelPendingPersistTasks();
    const name = latestPersistName;
    const value = latestPersistValue;
    const scheduledVersion = persistWriteVersion;
    await enqueueShardedWrite(name, value, scheduledVersion, 'flush', undefined, true);
    if (persistWriteVersion === scheduledVersion) return;
  }
  throw new Error('Persist snapshot kept changing while flushing');
};

const registerPersistFlushListeners = (): void => {
  if (persistFlushListenersRegistered || typeof window === 'undefined') return;
  persistFlushListenersRegistered = true;

  const flushOnPageExit = () => {
    void flushPendingPersistSnapshot();
  };
  window.addEventListener('pagehide', flushOnPageExit);
  window.addEventListener('beforeunload', flushOnPageExit);

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingPersistSnapshot();
      }
    });
  }
};

/**
 * 清空持久化快照（含 `${name}#` 派生键），返回覆盖整条串行链的 Promise：
 * 排队中的写入先完成、随后清盘、最后重置判脏簿记（含删除失败路径）。
 * 删除与写盘共用同一条串行链——若清盘即重置，in-flight 写入完成后会重新填充
 * 缓存，删除后的首个写入只补写脏分片，而 meta 仍列出全部分片，重启即缺失。
 *
 * 失败语义：共享写链永不 reject（后续写入不被删除失败连坐），但返回给调用方
 * 的 Promise 在删除失败时如实 reject——「清空所有数据」流据此跳过状态重置与
 * reload，而不是把残留快照当作已删除导致数据在重启后复活。
 *
 * 注意：zustand v4 的 persist.clearStorage() 不回传 removeItem 的 Promise，
 * 需要等待删除真正落盘的调用方应直接调用并 await 本函数。
 */
const removePersistedSnapshot = (name: string): Promise<void> => {
  latestPersistName = null;
  latestPersistValue = null;
  persistWriteVersion++;
  cancelPendingPersistTasks();
  const removal = writeChain.catch(() => undefined).then(() => indexedDBStorage.removeItem(name));
  writeChain = removal
    .catch((error: unknown) => {
      logger.errorFromError('store.persist', 'Failed to remove persisted state snapshot', error);
    })
    .then(() => {
      lastWrittenShards = null;
      committedShards.clear();
      legacySnapshotHydrated = false;
      hydratedIncomplete = false;
      // 节流簿记一并重置：清盘后的首次写入不得被上一个会话的大分片冷却推迟
      lastWrittenShardBytes.clear();
      lastShardWriteAt.clear();
    });
  return removal.then(() => writeChain);
};

// Create a debounced storage to avoid frequent JSON.stringify calls on large state objects
// which causes V8 JIT assertion failures (EXC_BREAKPOINT) on macOS ARM64.
//
// Since the sharded layout, each flush only stringifies and rewrites the shards whose
// persisted fields actually changed (reference-dirty check) — a trivial UI change now
// costs a few KB instead of re-serializing the whole ~100MB snapshot.
//
// Idle writes that would touch a large shard (last serialized size over
// SHARD_SIZE_WARN_BYTES) are additionally throttled to at most one write per
// LARGE_SHARD_IDLE_WRITE_MIN_INTERVAL_MS; flush sources bypass the throttle
// (see dispatchIdleShardedWrite).
const debouncedPersistStorage: PersistStorage<unknown> = {
  getItem: async (name) => {
    // 每次水合重新评估读取完整性；读取失败会在 readPersistedSnapshot 内置位，
    // 使后续写入被拒绝，直到出现一次完整读取。
    hydratedIncomplete = false;
    return await readPersistedSnapshot(name);
  },
  setItem: (name: string, value: StorageValue<unknown>) => {
    registerPersistFlushListeners();
    latestPersistName = name;
    latestPersistValue = value;
    persistWriteVersion++;

    cancelPendingPersistTasks();
    persistTimeoutId = setTimeout(() => {
      persistTimeoutId = null;
      persistIdleTaskId = scheduleIdleTask(() => {
        persistIdleTaskId = null;
        // 派发口读取模块级最新值与版本号：冷却期内的多次写入在此合并，
        // 由大分片节流决定立即写入或推迟到冷却期末（见 dispatchIdleShardedWrite）。
        dispatchIdleShardedWrite();
      });
    }, persistDebounceMs);
  },
  removeItem: (name) => removePersistedSnapshot(name),
};

export { debouncedPersistStorage, flushPendingPersistSnapshot, removePersistedSnapshot };
