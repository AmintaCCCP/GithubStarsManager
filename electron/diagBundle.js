'use strict';

/**
 * Diagnostics bundle size fitter.
 *
 * Pre-computes each entry's exact UTF-8 byte contribution under
 * `JSON.stringify(..., null, 2)` once, drops the globally oldest entries in
 * memory until the remaining budget fits `maxBytes`, then performs a single
 * final serialization and reuses that string for disk output.
 *
 * Returns `{ bundle, serialized }` when the bundle fits within `maxBytes`,
 * or `null` when even a metadata-only bundle exceeds `maxBytes`.
 */

const LIST_SPECS = [
  { get: (b) => b.frontendLogs, set: (b, v) => (b.frontendLogs = v), indentDepth: 1 },
  { get: (b) => b.backendLogs, set: (b, v) => (b.backendLogs = v), indentDepth: 1 },
  { get: (b) => b.sources?.main, set: (b, v) => (b.sources.main = v), indentDepth: 2 },
  { get: (b) => b.sources?.network, set: (b, v) => (b.sources.network = v), indentDepth: 2 },
  { get: (b) => b.sources?.plugins, set: (b, v) => (b.sources.plugins = v), indentDepth: 2 },
];

/**
 * Exact UTF-8 byte length of a single array element when serialized as part of
 * `JSON.stringify(root, null, 2)` at `indentDepth` (where `frontendLogs` is at
 * depth 1 and `sources.main` is at depth 2).
 */
function measureIndentedEntryBytes(entry, indentDepth) {
  const raw = JSON.stringify(entry, null, 2);
  // JSON.stringify(undefined) returns undefined; inside an array it serializes as 'null'.
  const json = raw === undefined ? 'null' : raw;
  let newlineCount = 0;
  for (let i = 0; i < json.length; i += 1) {
    if (json.charCodeAt(i) === 10) newlineCount += 1;
  }
  const itemIndentSpaces = 2 * (indentDepth + 1);
  return Buffer.byteLength(json, 'utf8') + (newlineCount + 1) * itemIndentSpaces;
}

/**
 * Overhead added when an array transitions from `[]` (2 bytes) to non-empty
 * `[\n  ...\n]` at `indentDepth`: opening `\n` (1) + closing `\n` (1) + closing
 * bracket indent (`2 * indentDepth`).
 */
function nonEmptyArrayWrapperBytes(indentDepth) {
  return 2 + 2 * indentDepth;
}

function entryTimestamp(entry) {
  return typeof entry?.timestamp === 'string' ? entry.timestamp : '';
}

function fitBundleSize(bundle, maxBytes) {
  const initialSerialized = JSON.stringify(bundle, null, 2);
  if (Buffer.byteLength(initialSerialized, 'utf8') <= maxBytes) {
    return { bundle, serialized: initialSerialized };
  }

  const outBase = {
    ...bundle,
    truncated: true,
    frontendLogs: [],
    backendLogs: [],
    sources: {
      ...(bundle.sources || {}),
      main: [],
      network: [],
      plugins: [],
    },
  };
  const shellSerialized = JSON.stringify(outBase, null, 2);
  const shellBytes = Buffer.byteLength(shellSerialized, 'utf8');
  if (shellBytes > maxBytes) return null;

  const states = LIST_SPECS.map((spec) => {
    const rawList = spec.get(bundle);
    const items = Array.isArray(rawList) ? rawList : [];
    const entryBytes = new Array(items.length);
    let listBytes = 0;
    if (items.length > 0) {
      listBytes = nonEmptyArrayWrapperBytes(spec.indentDepth);
      for (let i = 0; i < items.length; i += 1) {
        const bytes = measureIndentedEntryBytes(items[i], spec.indentDepth);
        entryBytes[i] = bytes;
        listBytes += bytes;
        if (i > 0) listBytes += 2; // ",\n"
      }
    }
    return {
      spec,
      items,
      entryBytes,
      start: 0,
      bytes: listBytes,
    };
  });

  let estimatedTotal = shellBytes;
  for (const state of states) estimatedTotal += state.bytes;

  const dropOldestOne = () => {
    let target = -1;
    let targetTs = null;
    for (let i = 0; i < states.length; i += 1) {
      const state = states[i];
      if (state.start >= state.items.length) continue;
      const ts = entryTimestamp(state.items[state.start]);
      if (targetTs === null || ts < targetTs) {
        targetTs = ts;
        target = i;
      }
    }
    if (target < 0) return false;
    const state = states[target];
    const droppedBytes = state.entryBytes[state.start];
    state.start += 1;
    const remaining = state.items.length - state.start;
    if (remaining === 0) {
      estimatedTotal -= state.bytes;
      state.bytes = 0;
    } else {
      // Removing the head element removes its own bytes plus the following ",\n" (2 bytes).
      const delta = droppedBytes + 2;
      state.bytes -= delta;
      estimatedTotal -= delta;
    }
    return true;
  };

  while (estimatedTotal > maxBytes) {
    if (!dropOldestOne()) return null;
  }

  const assemble = () => {
    const out = {
      ...bundle,
      truncated: true,
      sources: { ...(bundle.sources || {}) },
    };
    for (const state of states) {
      state.spec.set(out, state.start === 0 ? state.items : state.items.slice(state.start));
    }
    return out;
  };

  // Final exact verification (guards against any exotic serialization edge case).
  for (;;) {
    const out = assemble();
    const serialized = JSON.stringify(out, null, 2);
    if (Buffer.byteLength(serialized, 'utf8') <= maxBytes) {
      return { bundle: out, serialized };
    }
    if (!dropOldestOne()) return null;
  }
}

module.exports = {
  fitBundleSize,
};
