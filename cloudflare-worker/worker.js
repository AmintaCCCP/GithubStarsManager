/**
 * GitHub Stars Vectorize — 极简代理 Worker
 *
 * 纯 Vectorize 存/查/删代理，不持有任何 AI Key。
 * 前端负责 Embedding 生成，Worker 只负责向量存储和检索。
 *
 * ── 部署方式 ──
 * 方式一：wrangler deploy（CLI）
 * 方式二：Cloudflare Dashboard → Workers & Pages → 创建 → 粘贴本文件内容
 */

const GET_BY_IDS_VECTORIZE_BATCH_SIZE = 20;
const GET_BY_IDS_MAX_REQUEST_IDS = 200;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: CORS_HEADERS,
  });
}

const BEARER_PREFIX = 'Bearer ';
const textEncoder = new TextEncoder();

async function isAuthorizedRequest(request, expectedToken) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith(BEARER_PREFIX)) {
    return false;
  }

  const token = authHeader.slice(BEARER_PREFIX.length);
  if (!token) {
    return false;
  }

  const [providedDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', textEncoder.encode(token)),
    crypto.subtle.digest('SHA-256', textEncoder.encode(expectedToken)),
  ]);

  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(providedDigest, expectedDigest);
  }

  const a = new Uint8Array(providedDigest);
  const b = new Uint8Array(expectedDigest);
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export default {
  async fetch(request, env) {
    // CORS 预检
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS_HEADERS });
    }

    // 认证
    if (!env.AUTH_TOKEN) {
      return jsonResponse({ success: false, error: 'Server auth not configured' }, 500);
    }
    if (!(await isAuthorizedRequest(request, env.AUTH_TOKEN))) {
      return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
    }

    const url = new URL(request.url);

    try {
      // POST /upsert — 批量写入向量
      if (request.method === 'POST' && url.pathname === '/upsert') {
        const { vectors } = await request.json();
        if (!Array.isArray(vectors) || vectors.length === 0) {
          return jsonResponse({ success: false, error: 'vectors array required' }, 400);
        }
        await env.VECTORIZE.upsert(vectors);
        return jsonResponse({ success: true, upserted: vectors.length });
      }

      // POST /query — 向量相似度查询
      if (request.method === 'POST' && url.pathname === '/query') {
        const { vector, topK = 20, threshold = 0.3 } = await request.json();
        if (!Array.isArray(vector) || vector.length === 0) {
          return jsonResponse({ success: false, error: 'vector array required' }, 400);
        }
        // returnMetadata:'all' caps topK at 50; clamp to avoid silent truncation
        const clampedTopK = Math.min(topK, 50);
        const matches = await env.VECTORIZE.query(vector, {
          topK: clampedTopK,
          returnMetadata: 'all',
        });
        // 过滤低分结果
        const filtered = matches.matches.filter((m) => m.score >= threshold);
        return jsonResponse({ success: true, matches: filtered });
      }

      // POST /delete — 删除指定向量
      if (request.method === 'POST' && url.pathname === '/delete') {
        const { ids } = await request.json();
        if (!Array.isArray(ids) || ids.length === 0) {
          return jsonResponse({ success: false, error: 'ids array required' }, 400);
        }
        await env.VECTORIZE.deleteByIds(ids);
        return jsonResponse({ success: true, deleted: ids.length });
      }

      // POST /cleanup — 删除不在 keepIds 列表中的向量（清理已 unstar 的仓库）
      if (request.method === 'POST' && url.pathname === '/cleanup') {
        const { keepIds } = await request.json();
        if (!Array.isArray(keepIds)) {
          return jsonResponse({ success: false, error: 'keepIds array required' }, 400);
        }
        const keepSet = new Set(keepIds);
        const info = await env.VECTORIZE.describe();
        if ((info.vectorCount ?? 0) === 0) {
          return jsonResponse({ success: true, deleted: 0 });
        }
        // 使用 query + 零向量采样，循环删除不在 keepSet 中的向量
        const dimensions = info.dimensions ?? 1536;
        let totalDeleted = 0;
        const zeroVector = new Array(dimensions).fill(0);
        for (let round = 0; round < 10; round++) {
          const result = await env.VECTORIZE.query(zeroVector, {
            topK: 100,
            returnMetadata: 'none',
          });
          const staleIds = result.matches.filter((m) => !keepSet.has(m.id)).map((m) => m.id);
          if (staleIds.length === 0) break;
          await env.VECTORIZE.deleteByIds(staleIds);
          totalDeleted += staleIds.length;
        }
        return jsonResponse({ success: true, deleted: totalDeleted });
      }

      // POST /get-by-ids — 按 ID 批量查询已存在的向量元数据（不返回 values，用于增量状态恢复与对账）
      if (request.method === 'POST' && url.pathname === '/get-by-ids') {
        const { ids } = await request.json();
        if (!Array.isArray(ids)) {
          return jsonResponse({ success: false, error: 'ids array required' }, 400);
        }
        const uniqueIds = Array.from(
          new Set(
            ids
              .filter((id) => typeof id === 'string')
              .map((id) => id.trim())
              .filter(Boolean),
          ),
        );
        if (uniqueIds.length === 0) {
          return jsonResponse({ success: true, records: [] });
        }
        if (uniqueIds.length > GET_BY_IDS_MAX_REQUEST_IDS) {
          return jsonResponse(
            {
              success: false,
              error: `Maximum ${GET_BY_IDS_MAX_REQUEST_IDS} ids per request`,
            },
            400,
          );
        }
        if (typeof env.VECTORIZE.getByIds !== 'function') {
          return jsonResponse(
            { success: false, error: 'Vectorize getByIds is not supported' },
            501,
          );
        }
        const records = [];
        for (let i = 0; i < uniqueIds.length; i += GET_BY_IDS_VECTORIZE_BATCH_SIZE) {
          const chunk = uniqueIds.slice(i, i + GET_BY_IDS_VECTORIZE_BATCH_SIZE);
          const found = await env.VECTORIZE.getByIds(chunk);
          if (Array.isArray(found)) {
            for (const item of found) {
              if (item && typeof item.id === 'string') {
                records.push({
                  id: item.id,
                  metadata: item.metadata ?? null,
                });
              }
            }
          }
        }
        return jsonResponse({ success: true, records });
      }

      // GET /status — 返回索引信息
      if (request.method === 'GET' && url.pathname === '/status') {
        const info = await env.VECTORIZE.describe();
        return jsonResponse({
          success: true,
          vectorCount: info.vectorCount ?? 0,
          dimensions: info.dimensions ?? 0,
        });
      }

      return jsonResponse({ error: 'Not Found' }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return jsonResponse({ success: false, error: message }, 500);
    }
  },
};
