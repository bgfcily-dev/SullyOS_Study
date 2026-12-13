/** @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MemoryChangeNotice } from '../../components/chat/MemoryChangeReview';
import { decideLocalMemoryChange, listLocalMemoryChanges } from './localChanges';
import type { MemoryChangeProposal } from './changeContract';

vi.mock('./localChanges', () => ({
    LOCAL_MEMORY_CHANGES_UPDATED: 'test-local-changes',
    decideLocalMemoryChange: vi.fn(),
    listLocalMemoryChanges: vi.fn(),
}));

it('reviews a purely local correction in chat without changing memory when the dialog is dismissed', async () => {
    const proposal: MemoryChangeProposal = {
        id: 'p', char_id: 'c', target_id: 'm', action: 'correct_fact', status: 'pending', created_at: 1,
        before: { memory_id: 'm', char_id: 'c', content: '发生在上海。' }, current_reflection: null,
        content: '发生在北京。', reason: '用户纠正了地点', evidence: ['其实是在北京。'],
        evidence_messages: [{ role: 'user', content: '我刚才回想了一下。其实是在北京。', quotes: ['其实是在北京。'] }],
    };
    vi.mocked(listLocalMemoryChanges).mockResolvedValue([proposal]);
    vi.mocked(decideLocalMemoryChange).mockImplementation(async () => { vi.mocked(listLocalMemoryChanges).mockResolvedValue([]); });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const embed = vi.fn(async () => [1, 0]);
    const click = async (label: string) => {
        const button = [...host.querySelectorAll('button')].find(node => node.textContent?.includes(label));
        expect(button).toBeDefined();
        await act(async () => button!.click());
    };
    try {
        await act(async () => root.render(createElement(MemoryChangeNotice, { charId: 'c', model: 'test', embed })));
        await click('查看建议');
        expect(host.querySelector('dialog blockquote')?.textContent).toBe('其实是在北京。');
        expect(host.querySelector('dialog details')?.textContent).toContain('我刚才回想了一下。');
        await click('稍后处理');
        expect(host.querySelector('dialog')).toBeNull();
        expect(decideLocalMemoryChange).not.toHaveBeenCalled();
        await click('查看建议');
        await click('确认更新');
        expect(decideLocalMemoryChange).toHaveBeenCalledWith(proposal, true, 'test', embed);
        expect(host.textContent).toContain('已确认更新');
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
    }
});
