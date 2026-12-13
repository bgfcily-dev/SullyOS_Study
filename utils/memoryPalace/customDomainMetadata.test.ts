import { afterEach, describe, expect, it, vi } from 'vitest';
import { areEventBoxesDisabled } from './eventBoxPolicy';
import { fetchRemoteVectorsForCharacter, metadataEnabled, syncLocalToRemote, upsertVector } from './supabaseVector';
import { fetchMemoryChanges, supportsMemoryChanges } from './changeClient';

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
describe('reviewed memory backend on custom domains', () => {
    it('recognizes the authenticated backend and retains event/reflection links on upload', async () => {
        const config = { enabled: true, initialized: true, supabaseUrl: 'https://custom-memory.example', supabaseAnonKey: 'test' };
        const fetch = vi.fn(async (url: string | URL) => String(url).endsWith('/health')
            ? Response.json({backend:'cloudflare-memory-sync',capabilities:['confirmed_memory_changes_v1','memory_metadata_v1']})
            : new Response(null,{status:204}));
        vi.stubGlobal('fetch',fetch);
        expect(metadataEnabled(config)).toBe(false);
        expect(await areEventBoxesDisabled('c',config)).toBe(true);
        expect(metadataEnabled(config)).toBe(true);
        expect(supportsMemoryChanges(config)).toBe(true);
        const metadata = {kind:'reflection' as const,event_id:'event',status:'active'};
        await upsertVector(config,'reflection','c',[1,0],{id:'reflection',charId:'c',content:'我很开心',room:'study',importance:5,mood:'happy',tags:[],createdAt:1,lastAccessedAt:1,accessCount:0,embedded:true,metadata},2);
        const init = (fetch.mock.calls[1] as unknown as [unknown, RequestInit])[1];
        expect(JSON.parse(String(init.body)).metadata).toEqual(metadata);
    });
    it('does not treat unrelated custom sites or legacy Supabase as a reviewed backend', async () => {
        const fetch = vi.fn(async () => Response.json({capabilities:['confirmed_memory_changes_v1']}));
        vi.stubGlobal('fetch',fetch);
        const config = {enabled:true,initialized:true,supabaseUrl:'https://unrelated-memory.example',supabaseAnonKey:'test'};
        expect(await areEventBoxesDisabled('c',config)).toBe(false);
        expect(metadataEnabled(config)).toBe(false);
        expect(supportsMemoryChanges(config)).toBe(false);
        expect(await areEventBoxesDisabled('c',{...config,supabaseUrl:'https://old.supabase.co'})).toBe(false);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('keeps classifications during manual receive and upload before the event box policy runs', async () => {
        const config = { enabled: true, initialized: true, supabaseUrl: 'https://manual-memory.example', supabaseAnonKey: 'test' };
        const metadata = { kind: 'reflection', event_id: 'event', status: 'active' };
        const fetchMock = vi.fn(async (address: string | URL, init: RequestInit) => {
            const url = new URL(address);
            if (url.pathname === '/health') {
                expect(new Headers(init.headers).get('apikey')).toBe('test');
                return Response.json({ backend: 'cloudflare-memory-sync', capabilities: ['memory_metadata_v1'] });
            }
            if (init.method === 'HEAD') return new Response(null, { headers: { 'Content-Range': '*/0' } });
            if (init.method === 'POST') return new Response(null, { status: 204 });
            const withMetadata = url.searchParams.get('select')?.split(',').includes('metadata');
            return Response.json([{ memory_id: 'reflection', char_id: 'c', content: '我很开心', vector: [1, 0], dimensions: 2, metadata: withMetadata ? metadata : undefined }]);
        });
        vi.stubGlobal('fetch', fetchMock);
        const onBatch = vi.fn();
        expect(await fetchRemoteVectorsForCharacter(config, 'c', onBatch)).toEqual({ fetched: 1, invalid: 0 });
        const [snapshot] = onBatch.mock.calls[0][0];
        expect(snapshot.node.metadata).toEqual(metadata);
        const result = await syncLocalToRemote(config, async () => [{ ...snapshot, memoryId: snapshot.node.id, charId: 'c' }]);
        expect(result).toEqual({ synced: 1, failed: 0, skipped: 0 });
        const upload = fetchMock.mock.calls.find(([, init]) => init.method === 'POST');
        expect(JSON.parse(String(upload?.[1].body))[0].metadata).toEqual(metadata);
    });

    it('loads pending corrections on a custom domain before any chat or extraction', async () => {
        const config = { enabled: true, initialized: true, supabaseUrl: 'https://pending-memory.example', supabaseAnonKey: 'test' };
        const fetchMock = vi.fn(async (address: string | URL) => {
            const url = new URL(address);
            if (url.pathname === '/health') return Response.json({ backend: 'cloudflare-memory-sync', capabilities: ['confirmed_memory_changes_v1'] });
            expect(url.pathname).toBe('/memory/change-proposals');
            expect(url.searchParams.get('char_id')).toBe('c');
            return Response.json({ proposals: [], total: 0 });
        });
        vi.stubGlobal('fetch', fetchMock);
        expect(supportsMemoryChanges(config)).toBe(false);
        expect(await fetchMemoryChanges(config, 'c')).toEqual({ proposals: [], total: 0 });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(supportsMemoryChanges(config)).toBe(true);
    });
});
