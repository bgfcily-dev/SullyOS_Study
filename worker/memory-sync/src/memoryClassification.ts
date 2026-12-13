import type { Env, MemoryRow } from './index';

type Json = (data: unknown, status?: number) => Response;
type Snapshot = Pick<MemoryRow, 'memory_id' | 'char_id' | 'content' | 'archived' | 'is_summary' | 'metadata_json'>;
type ClassificationInput = Partial<Record<'char_id' | 'memory_id' | 'content' | 'kind' | 'event_id' | 'event_content', unknown>>;

function canClassify(row: Snapshot, metadata: Record<string, unknown>) {
  return !row.archived && !row.is_summary && (!metadata.status || metadata.status === 'active');
}

export async function handleMemoryClassification(request: Request, env: Env, json: Json): Promise<Response> {
  if (request.method !== 'POST') return json({ error: '仅支持提交手动分类' }, 405);
  const input = await request.json().catch(() => null) as ClassificationInput | null;
  if (!input || typeof input.char_id !== 'string' || !input.char_id.trim() || input.char_id.length > 256
    || typeof input.memory_id !== 'string' || !input.memory_id.trim() || input.memory_id.length > 300
    || typeof input.content !== 'string' || typeof input.kind !== 'string' || !['event', 'reflection', 'identity'].includes(input.kind)) {
    return json({ error: '角色、记忆或分类无效' }, 400);
  }

  const load = (id: string) => env.DB.prepare('SELECT memory_id,char_id,content,archived,is_summary,metadata_json FROM memory_vectors WHERE char_id=? AND memory_id=?')
    .bind(input.char_id, id).first<Snapshot>();
  const row = await load(input.memory_id);
  if (!row) return json({ error: '云端原记忆不存在' }, 404);
  const metadata = JSON.parse(row.metadata_json || '{}') as Record<string, unknown>;
  if (row.content !== input.content || !canClassify(row, metadata)) {
    return json({ error: '原记忆已变化或不可分类，请重新打开' }, 409);
  }
  const linkedId = input.kind === 'reflection' ? input.event_id : undefined;
  if (metadata.kind) {
    if (metadata.kind === input.kind && (input.kind !== 'reflection' || (typeof linkedId === 'string' && metadata.event_id === linkedId))) return json({ ok: true });
    return json({ error: '这条记忆已经分类，请重新打开' }, 409);
  }

  const updates: { row: Snapshot; metadata: Record<string, unknown> }[] = [{ row, metadata: { ...metadata, kind: input.kind, status: 'active' } }];
  if (input.kind === 'reflection') {
    if (typeof linkedId !== 'string' || !linkedId.trim() || linkedId.length > 300 || linkedId === row.memory_id || typeof input.event_content !== 'string') {
      return json({ error: '请为感想选择同一角色的一条事实' }, 400);
    }
    const fact = await load(linkedId);
    const factMetadata = JSON.parse(fact?.metadata_json || '{}') as Record<string, unknown>;
    if (!fact || fact.content.trim() !== input.event_content || !canClassify(fact, factMetadata) || factMetadata.kind !== 'event') {
      return json({ error: '关联事实已变化或不可用，请重新查找' }, 409);
    }
    if (factMetadata.current_reflection_id) {
      return json({ error: '这条事实已有当前感想，请选择另一条事实' }, 409);
    }
    updates[0].metadata.event_id = fact.memory_id;
    updates.push({ row: fact, metadata: { ...factMetadata, current_reflection_id: row.memory_id } });
  }

  // The same transaction checks both snapshots and writes both sides of the link.
  const guardId = `classify_${crypto.randomUUID()}`;
  const matches = 'EXISTS(SELECT 1 FROM memory_vectors WHERE char_id=? AND memory_id=? AND content=? AND archived=? AND is_summary=? AND metadata_json IS ?)';
  const values = updates.flatMap(({ row: current }) => [current.char_id, current.memory_id, current.content, current.archived, current.is_summary, current.metadata_json]);
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO memory_change_guards(proposal_id,valid) VALUES (?,CASE WHEN ${updates.map(() => matches).join(' AND ')} THEN 1 ELSE 0 END)`).bind(guardId, ...values),
      ...updates.map(({ row: current, metadata: next }) => env.DB.prepare('UPDATE memory_vectors SET metadata_json=? WHERE char_id=? AND memory_id=?')
        .bind(JSON.stringify(next), current.char_id, current.memory_id)),
      env.DB.prepare('DELETE FROM memory_change_guards WHERE proposal_id=?').bind(guardId),
    ]);
  } catch {
    return json({ error: '记忆已变化或分类保存失败，请重新打开后重试' }, 409);
  }
  return json({ ok: true });
}
