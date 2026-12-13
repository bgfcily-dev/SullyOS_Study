import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { fetchMemoryChanges, decideMemoryChange, MEMORY_CHANGES_UPDATED, type ChangeCloud } from '../../utils/memoryPalace/changeClient';
import type { ChangeMemory, MemoryChangeProposal } from '../../utils/memoryPalace/changeContract';
import { decideLocalMemoryChange, listLocalMemoryChanges, LOCAL_MEMORY_CHANGES_UPDATED } from '../../utils/memoryPalace/localChanges';

export function usePendingMemoryChanges(cloud: ChangeCloud | undefined, charId: string, offset = 0, local = false) {
    const [state, setState] = useState<{ proposals: MemoryChangeProposal[]; total: number; error: string }>({ proposals: [], total: 0, error: '' });
    const [generation, setGeneration] = useState(0);
    const refresh = useCallback(() => setGeneration(value => value + 1), []);
    useEffect(() => {
        let alive = true;
        setState({ proposals: [], total: 0, error: '' });
        const request = local ? listLocalMemoryChanges(charId).then(rows => ({ proposals: rows.slice(offset, offset + 50), total: rows.length }))
            : cloud ? fetchMemoryChanges(cloud, charId, offset) : Promise.resolve({ proposals: [], total: 0 });
        request.then(value => { if (alive) setState({ ...value, error: '' }); }).catch(error => { if (alive) setState({ proposals: [], total: 0, error: error.message }); });
        return () => { alive = false; };
    }, [cloud?.supabaseUrl, cloud?.supabaseAnonKey, charId, offset, generation, local]);
    useEffect(() => {
        const update = (event: Event) => { if (!(event instanceof CustomEvent) || event.detail?.charId === charId) refresh(); };
        const event = local ? LOCAL_MEMORY_CHANGES_UPDATED : MEMORY_CHANGES_UPDATED;
        window.addEventListener(event, update); window.addEventListener('focus', refresh);
        return () => { window.removeEventListener(event, update); window.removeEventListener('focus', refresh); };
    }, [charId, refresh, local]);
    return { ...state, refresh };
}

interface ReviewProps {
    cloud?: ChangeCloud;
    local?: boolean;
    charId: string;
    embed: (text: string) => Promise<number[]>;
    model: string;
    onApplied?: (records: Array<ChangeMemory & Record<string, unknown>>) => Promise<void> | void;
    onError?: (detail: string) => void;
}

function ProposalEvidence({ proposal }: { proposal: MemoryChangeProposal }) {
    return <section aria-label="触发建议的对话" style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>
        <strong>触发建议的对话</strong>
        {proposal.evidence_messages?.length ? proposal.evidence_messages.map((message, index) => <div key={index}>
            <small>{message.role === 'user' ? '你发的消息' : '角色回复'}</small>
            {message.quotes.map((quote, quoteIndex) => <blockquote key={quoteIndex}>{quote}</blockquote>)}
            {!message.quotes.includes(message.content) && <details><summary>查看完整消息</summary><p>{message.content}</p></details>}
        </div>) : proposal.evidence.map((quote, index) => <blockquote key={index}>{quote}</blockquote>)}
    </section>;
}

export function MemoryChangeNotice(props: ReviewProps) {
    const pending = usePendingMemoryChanges(props.cloud, props.charId);
    const local = usePendingMemoryChanges(undefined, props.charId, 0, true);
    const total = pending.total + local.total;
    const first = pending.proposals[0] ?? local.proposals[0];
    const [open, setOpen] = useState(false);
    const [showLocal, setShowLocal] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    useEffect(() => {
        const element = dialog.current;
        if (!open || !element) return;
        if (typeof element.showModal === 'function') element.showModal();
        else element.open = true;
        return () => { if (element.open && typeof element.close === 'function') element.close(); };
    }, [open]);
    useEffect(() => { setOpen(false); }, [props.charId, props.cloud?.supabaseUrl, props.cloud?.supabaseAnonKey]);
    return <>
        {total > 0 && <button type="button" aria-haspopup="dialog" onClick={() => { setShowLocal(!props.cloud || local.total > 0); setOpen(true); }} style={{ display: 'block', width: '100%', padding: '10px 14px', textAlign: 'left', border: '1px solid #d8cbff', background: '#f4f0ff', color: '#503677', borderRadius: 12, fontSize: 13 }}>
            建议{first?.action === 'revise_reflection' ? '更新感想' : '修改记忆'}：“{first?.before.content.slice(0, 42)}{(first?.before.content.length || 0) > 42 ? '…' : ''}”<br />
            <small>{total} 条待确认 · 查看建议</small>
        </button>}
        {open && <dialog ref={dialog} aria-labelledby={titleId} className="rounded-3xl bg-white text-slate-800 shadow-2xl backdrop:bg-black/40"
            style={{ margin: 'auto', width: 'min(92vw, 560px)', maxHeight: '85dvh', overflowY: 'auto', padding: 20 }}
            onCancel={event => { event.preventDefault(); setOpen(false); }}>
            <header className="flex items-center justify-between gap-4">
                <h2 id={titleId} className="text-lg font-bold">确认记忆更改</h2>
                <button type="button" className="rounded-xl bg-slate-100 px-3 py-2 text-sm" onClick={() => setOpen(false)}>稍后处理</button>
            </header>
            {props.cloud && <MemoryChangeReview {...props} />}
            {(showLocal || local.total > 0) && <MemoryChangeReview {...props} local />}
        </dialog>}
    </>;
}

export default function MemoryChangeReview(props: ReviewProps) {
    const [offset, setOffset] = useState(0);
    const pending = usePendingMemoryChanges(props.cloud, props.charId, offset, props.local);
    const [busy, setBusy] = useState<string | null>(null);
    const [notice, setNotice] = useState('');
    const scope = JSON.stringify([props.cloud?.supabaseUrl, props.cloud?.supabaseAnonKey, props.charId, props.local]);
    const scopeRef = useRef(scope); scopeRef.current = scope;
    useEffect(() => { setOffset(0); setNotice(''); setBusy(null); }, [scope]);
    const decide = async (proposal: MemoryChangeProposal, approve: boolean) => {
        if (busy) return;
        setBusy(proposal.id); setNotice('');
        const decisionScope = scope;
        try {
            if (props.local) await decideLocalMemoryChange(proposal, approve, props.model, props.embed);
            else if (props.cloud) {
                const result = await decideMemoryChange({ cloud: props.cloud, proposal, approve, embed: props.embed, model: props.model });
                if (approve && result.records) await props.onApplied?.(result.records);
            }
            if (scopeRef.current !== decisionScope) return;
            setNotice(approve ? '已确认更新，之后的召回使用新版本。' : '已忽略，原记忆保持原样。');
            if (pending.proposals.length === 1 && offset > 0) setOffset(Math.max(0, offset - 50)); else pending.refresh();
        } catch (error: any) { if (scopeRef.current === decisionScope) { const detail = error.message || '更新失败，未确认修改'; setNotice(detail); props.onError?.(detail); } }
        finally { if (scopeRef.current === decisionScope) setBusy(null); }
    };
    return <section id={props.local ? 'local-memory-change-review' : 'memory-change-review'} style={{ padding: 14, margin: '12px 0', border: '1px solid #ddd4ed', borderRadius: 14, background: '#faf8ff', color: '#382c49' }}>
        <strong>{props.local ? '本机待确认的记忆更新' : '待确认的记忆更新'} · {pending.total}</strong>
        <p style={{ fontSize: 12 }}>{props.local ? '确认后将保存本机修正并更新向量。' : '确认事实修正会保存修改前版本；确认感想更新会追加历史，并切换当前感想。'}</p>
        {(pending.error || notice) && <p role="status" style={{ whiteSpace: 'pre-wrap', fontSize: 13 }}>{notice || pending.error}</p>}
        {!pending.total && !pending.error && <p style={{ fontSize: 12 }}>目前没有待确认建议。</p>}
        {pending.proposals.map(proposal => <article key={proposal.id} style={{ borderTop: '1px solid #e4dcef', padding: '12px 0', overflowWrap: 'anywhere' }}>
            <b>{proposal.action === 'correct_fact' ? '事实修正' : '感想更新'} · {proposal.before.memory_id}</b>
            {proposal.action === 'revise_reflection' && <p style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>关联事实：{proposal.before.content}</p>}
            <p style={{ whiteSpace: 'pre-wrap' }}>修改前：{proposal.action === 'correct_fact' ? proposal.before.content : proposal.current_reflection?.content || '尚无感想'}</p>
            <p style={{ whiteSpace: 'pre-wrap' }}>建议内容：{proposal.content}</p>
            {proposal.confidence !== undefined && <p>置信度：{(proposal.action === 'correct_fact' ? proposal.before : proposal.current_reflection)?.metadata?.confidence ?? '未填写'} → {proposal.confidence}</p>}
            {proposal.mood && <p>情绪标签：{proposal.mood}</p>}
            <p style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>理由：{proposal.reason}</p>
            <ProposalEvidence proposal={proposal} />
            <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" disabled={!!busy} onClick={() => void decide(proposal, true)}>{busy === proposal.id ? '处理中…' : '确认更新'}</button>
                <button type="button" disabled={!!busy} onClick={() => void decide(proposal, false)}>忽略建议</button>
            </div>
        </article>)}
        {pending.total > 50 && <div style={{ display: 'flex', gap: 10 }}><button type="button" disabled={offset === 0 || !!busy} onClick={() => setOffset(value => Math.max(0, value - 50))}>上一页</button><span>{Math.floor(offset / 50) + 1} / {Math.ceil(pending.total / 50)}</span><button type="button" disabled={offset + 50 >= pending.total || !!busy} onClick={() => setOffset(value => value + 50)}>下一页</button></div>}
    </section>;
}
