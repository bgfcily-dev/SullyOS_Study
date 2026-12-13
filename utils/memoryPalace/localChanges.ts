import { getLocalDateKey } from '../localDate';
import type { MemoryChangeEvidenceMessage, MemoryChangeProposal } from './changeContract';
import { LocalMemoryChangeDB, MemoryNodeDB } from './db';

export const LOCAL_MEMORY_CHANGES_UPDATED = 'local-memory-change-proposals-updated';
export interface LocalMemoryCorrection {
    targetId: string;
    note: string;
    source: MemoryChangeEvidenceMessage;
}

function announce(charId: string) {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LOCAL_MEMORY_CHANGES_UPDATED, { detail: { charId } }));
}

export async function queueLocalMemoryChanges(charId: string, corrections: LocalMemoryCorrection[]): Promise<void> {
    if (!corrections.length) return;
    const date = getLocalDateKey();
    const byTarget = new Map<string, LocalMemoryCorrection[]>();
    for (const correction of corrections) {
        const group = byTarget.get(correction.targetId) || [];
        group.push(correction);
        byTarget.set(correction.targetId, group);
    }
    const proposals = await Promise.all([...byTarget].map(async ([targetId, group]): Promise<MemoryChangeProposal | null> => {
        const node = await MemoryNodeDB.getById(targetId);
        const note = [...new Set(group.map(item => item.note.trim()).filter(Boolean))].join('；');
        if (!node || node.charId !== charId || node.archived || !note) return null;
        const correction = `（${date} 纠正：${note}）`;
        if (node.content.endsWith(correction)) return null;
        const messages = new Map<string, MemoryChangeEvidenceMessage>();
        for (const { source } of group) {
            const key = JSON.stringify([source.role, source.content]);
            const quotes = [...new Set([...(messages.get(key)?.quotes || []), ...source.quotes])];
            messages.set(key, { ...source, quotes });
        }
        const evidence_messages = [...messages.values()];
        return {
            id: crypto.randomUUID(), char_id: charId, target_id: node.id, action: 'correct_fact', status: 'pending',
            content: `${node.content}\n${correction}`, reason: '整理对话时发现你明确纠正了这条记忆。', evidence: [...new Set(evidence_messages.flatMap(message => message.quotes))],
            evidence_messages, created_at: Date.now(), current_reflection: null,
            before: { memory_id: node.id, char_id: node.charId, content: node.content, metadata: node.metadata },
        };
    }));
    const pending = proposals.filter((proposal): proposal is MemoryChangeProposal => !!proposal);
    if (!pending.length) return;
    await LocalMemoryChangeDB.enqueue(charId, pending);
    announce(charId);
}

export async function listLocalMemoryChanges(charId: string): Promise<MemoryChangeProposal[]> {
    return (await LocalMemoryChangeDB.list(charId)).filter(proposal => proposal.status === 'pending').sort((a, b) => b.created_at - a.created_at);
}

export async function decideLocalMemoryChange(proposal: MemoryChangeProposal, approve: boolean, model: string, embed: (text: string) => Promise<number[]>): Promise<void> {
    if (!approve) {
        await LocalMemoryChangeDB.decide(proposal);
    } else {
        const node = await MemoryNodeDB.getById(proposal.target_id);
        if (!node || node.charId !== proposal.char_id || node.archived || node.content !== proposal.before.content) {
            throw new Error('本机原记忆已变化，旧建议无法应用');
        }
        const vector = await embed(proposal.content);
        if (!vector.length || !vector.every(Number.isFinite)) throw new Error('Embedding API 返回了无效向量');
        await LocalMemoryChangeDB.decide(proposal, { memoryId: node.id, charId: node.charId, vector, dimensions: vector.length, model });
    }
    announce(proposal.char_id);
}
