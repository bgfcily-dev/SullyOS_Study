import { describe, expect, it, vi } from 'vitest';
import { MemoryNodeDB, MemoryVectorDB } from './db';
import { decideLocalMemoryChange, listLocalMemoryChanges, queueLocalMemoryChanges } from './localChanges';
import type { MemoryNode } from './types';

async function seed(charId: string) {
    const id = `${charId}-memory`;
    const original: MemoryNode = { id, charId, content: '用户去了上海。', room: 'living_room', tags: [], importance: 5,
        mood: 'neutral', createdAt: 1, lastAccessedAt: 1, accessCount: 0, embedded: true };
    const correction = { targetId: id, note: '当天去的是北京', source: { role: 'user' as const, content: '地点记错了。我那天去了北京。', quotes: ['我那天去了北京。'] } };
    await MemoryNodeDB.saveVectorizedMany([{ node: original, vector: { memoryId: id, charId, vector: [1, 0], dimensions: 2, model: 'test' } }]);
    await queueLocalMemoryChanges(charId, [correction, correction]);
    const proposals = await listLocalMemoryChanges(charId);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].evidence_messages).toEqual([correction.source]);
    return { id, original, proposal: proposals[0] };
}

describe('local memory review', () => {
    it('keeps the original and vector until the explicit decision, then commits both', async () => {
        const charId = 'review-local-approve';
        const { id, original, proposal } = await seed(charId);
        expect((await MemoryNodeDB.getById(id))?.content).toBe(original.content);
        expect(Array.from((await MemoryVectorDB.getByMemoryId(id))!.vector)).toEqual([1, 0]);
        const embed = vi.fn(async () => [0, 1]);
        await decideLocalMemoryChange(proposal, true, 'test', embed);
        expect(embed).toHaveBeenCalledWith(proposal.content);
        expect((await MemoryNodeDB.getById(id))?.content).toBe(proposal.content);
        expect(Array.from((await MemoryVectorDB.getByMemoryId(id))!.vector)).toEqual([0, 1]);
        expect(await listLocalMemoryChanges(charId)).toEqual([]);
    });

    it('preserves a newer edit made while embedding and can still dismiss the earlier suggestion', async () => {
        const charId = 'review-local-conflict';
        const { id, original, proposal } = await seed(charId);
        const embed = vi.fn(async () => {
            await MemoryNodeDB.save({ ...original, content: '用户的手动修改' });
            return [0, 1];
        });
        await expect(decideLocalMemoryChange(proposal, true, 'test', embed)).rejects.toThrow('本机原记忆已变化');
        expect((await MemoryNodeDB.getById(id))?.content).toBe('用户的手动修改');
        expect(Array.from((await MemoryVectorDB.getByMemoryId(id))!.vector)).toEqual([1, 0]);
        expect(await listLocalMemoryChanges(charId)).toHaveLength(1);
        embed.mockClear();
        await decideLocalMemoryChange(proposal, false, 'test', embed);
        expect(embed).not.toHaveBeenCalled();
        expect(await listLocalMemoryChanges(charId)).toEqual([]);
    });
});
