import type { Env, MemoryRow } from './index';
import { buildNewMemoryMetadata } from '../../../utils/memoryPalace/metadata';
import type { handleMemoryChanges } from './memoryChanges';
type Services = Parameters<typeof handleMemoryChanges>[3];

export const memorySplitReceiptSchema = `CREATE TABLE IF NOT EXISTS memory_split_receipts (
  version TEXT PRIMARY KEY, char_id TEXT NOT NULL, memory_id TEXT NOT NULL, vector_key TEXT
)`;

export async function handleMemorySplit(request: Request, env: Env, url: URL, svc: Services): Promise<Response> {
  const body = request.method === 'POST' ? await request.json() as any : Object.fromEntries(url.searchParams);
  const fail = (error: string, status = 400) => svc.json({ error }, status);
  const removeOriginal = url.pathname === '/memory/split/replace';
  if (!body.char_id || !body.memory_id) return fail('必须指定角色和记忆');
  if (request.method !== 'GET' && (request.method !== 'POST' || body.confirmed !== true)) return fail('请逐条确认拆分');

  const cleanOriginalVector = async (vectorKey: string | null) => {
    if (!vectorKey) return svc.json({ ok: true, original_deleted: true });
    try {
      // A different device may have since restored a record using the old key.
      const inUse = await env.DB.prepare('SELECT 1 FROM memory_vectors WHERE vector_key=? LIMIT 1').bind(vectorKey).first();
      if (!inUse) await env.VECTORS.deleteByIds([vectorKey]);
      await env.DB.prepare('UPDATE memory_split_receipts SET vector_key=NULL WHERE version=?').bind(body.version).run();
    } catch {
      return fail('拆分结果已保存，原记忆的向量待清理。再次确认可重试清理，无需重新生成向量。', 503);
    }
    return svc.json({ ok: true, original_deleted: true });
  };
  if (removeOriginal && typeof body.version === 'string') {
    const receipt = await env.DB.prepare('SELECT vector_key FROM memory_split_receipts WHERE version=? AND char_id=? AND memory_id=?')
      .bind(body.version, body.char_id, body.memory_id).first<{ vector_key: string | null }>();
    if (receipt) return request.method === 'GET' ? svc.json({ completed: true }) : await cleanOriginalVector(receipt.vector_key);
  }
  const row = await env.DB.prepare('SELECT * FROM memory_vectors WHERE memory_id=? AND char_id=?').bind(body.memory_id, body.char_id).first<MemoryRow>();
  if (!row) return fail('原记忆已删除', 404);
  const meta = JSON.parse(row.metadata_json || '{}');
  const fingerprint = await svc.hash('split_', JSON.stringify(row));
  if (request.method === 'GET') {
    const memory = svc.publicMemory(row); delete memory.vector;
    return svc.json({ memory, version: fingerprint });
  }
  if (!removeOriginal && meta.split_version === body.version) return svc.json({ ok: true });
  if (body.version !== fingerprint) return fail('原记忆已变化，请重新分析', 409);
  if (row.archived || row.is_summary || meta.kind) return fail('仅支持未归档、未分类的普通旧记忆');
  const drafts = body.drafts;
  const dimensions = Number(env.VECTOR_DIMENSIONS || 1024);
  if (!Array.isArray(drafts) || !drafts.length || drafts.length > 8 || !drafts.every(d => d && typeof d.content === 'string' && d.content.trim() && d.content.length <= 4000 && ['event','reflection'].includes(d.metadata?.kind) && Array.isArray(d.vector) && d.vector.length === dimensions && d.vector.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)))) return fail('拆分正文、分类或向量无效');
  const model = (v: string) => v.replace(/^Pro\//i, '').trim().toLowerCase();
  if (typeof body.model !== 'string' || !body.model.trim() || (row.model && model(row.model) !== model(body.model))) return fail('请使用与原记忆一致的 Embedding 模型');
  const ids = drafts.map((_: unknown, i: number) => `${fingerprint}_${i}`);
  let metadata;
  try { metadata = buildNewMemoryMetadata(drafts, ids); } catch (e) { return fail((e as Error).message); }
  const normalized = await Promise.all(drafts.map((d: any, i: number) => svc.normalize({ ...svc.publicMemory(row), memory_id: ids[i], content: d.content.trim(), metadata: { ...metadata[i], ...(!removeOriginal ? { source_memory_id: row.memory_id } : {}), review_revision: 1 }, vector: d.vector, model: body.model, dimensions, archived: false, is_summary: false, event_box_id: null, mood: metadata[i].kind === 'event' ? 'neutral' : row.mood }, dimensions)));
  // Unique staged keys keep concurrent attempts and failed commits away from live vectors.
  for (const n of normalized) n.row.vector_key = await svc.hash('m_', crypto.randomUUID());
  await env.VECTORS.upsert(normalized.map(n => ({ id: n.row.vector_key, namespace: n.row.namespace_key, values: n.vector })));
  const fields = Object.keys(row) as Array<keyof MemoryRow>;
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO memory_change_guards(proposal_id,valid) VALUES (?,CASE WHEN EXISTS(SELECT 1 FROM memory_vectors WHERE ${fields.map(f => `${f} IS ?`).join(' AND ')}) THEN 1 ELSE 0 END)`).bind(fingerprint, ...fields.map(f => row[f] ?? null)),
      ...normalized.map(n => svc.bind(n.row)),
      ...(removeOriginal ? [
        env.DB.prepare('INSERT INTO memory_split_receipts(version,char_id,memory_id,vector_key) VALUES (?,?,?,?)').bind(fingerprint, row.char_id, row.memory_id, row.vector_key),
        env.DB.prepare('DELETE FROM memory_vectors WHERE memory_id=? AND char_id=?').bind(row.memory_id, row.char_id),
      ] : [env.DB.prepare('UPDATE memory_vectors SET archived=1,metadata_json=? WHERE memory_id=? AND char_id=?').bind(JSON.stringify({ ...meta, status: 'superseded', review_revision: 1, split_version: fingerprint, replacement_ids: ids }), row.memory_id, row.char_id)]),
      env.DB.prepare('DELETE FROM memory_change_guards WHERE proposal_id=?').bind(fingerprint),
    ]);
  } catch {
    await env.VECTORS.deleteByIds(normalized.map(n => n.row.vector_key)).catch(() => {});
    return fail('原记忆已变化或保存失败，未替换原记录，请刷新重试', 409);
  }
  return removeOriginal ? await cleanOriginalVector(row.vector_key) : svc.json({ ok: true });
}
