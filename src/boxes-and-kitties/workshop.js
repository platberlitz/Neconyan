import { randomUUID } from 'node:crypto';

import { listCastLibrary, readSafeCastCard } from './cast-library.js';
import { listPersonas, personaAvatarBytes } from './personas.js';
import {
    copyLibrarySetToCampaign,
    clearLibraryFace,
    faceSlot,
    findLibrarySet,
    libraryFaces,
    libraryKey,
    putLibraryFace,
    readCampaignFaces,
    readLibrary,
    readLibraryObject,
} from './art/library.js';
import { getQigStatus, prepareLibraryQigRequest, runCampaignQigProvider } from './art/qig.js';
import { CORE_FACES, WORKSHOP_FACES, assertWritableCampaign, campaignAssetUrl, readCampaignAssetById } from './art/store.js';
import { cleanAndEncodeSpriteWebp } from './art/sprite-cleanup.js';
import { assignCampaignSlot, decodeUploadPayload, uploadCampaignAsset } from './art/uploads.js';
import { loadCampaign, readPersona, readWorld } from './store/campaign-store.js';
import { readCampaignCast } from './store/cast.js';
import { StoreError, assertCampaignId } from './store/paths.js';
import { failureDetail } from './llm-dispatch.js';

// Workshop: one place to prepare sprites for every person, before or during a
// campaign. Campaign art lives in the campaign; reusable cast art also lands in
// the account Library so a deleted campaign never takes it away.
const FACE_SET = new Set(WORKSHOP_FACES);
const BASE_PATTERN = /^(pc|gm|(party|cast|enemy):[a-z0-9_-]{1,48})$/;
const MAX_LIBRARY_RECENT = 32;

const urlOf = value => (typeof value === 'string' ? value : value?.url || '');
const foeOwner = name => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80);

function cleanFaces(list) {
    const faces = [...new Set(Array.isArray(list) ? list : [])].filter(face => FACE_SET.has(face));
    if (!faces.length) throw new StoreError(400, 'bad_faces', 'Choose at least one expression.');
    return faces;
}

function cleanTarget(raw) {
    const kind = String(raw?.kind || '');
    const owner = typeof raw?.owner === 'string' ? raw.owner.slice(0, 200) : '';
    if (!['persona', 'gm', 'character', 'foe'].includes(kind) || !owner) {
        throw new StoreError(400, 'bad_target', 'That Workshop person is not valid.');
    }
    return { kind, owner, name: String(raw?.name || '').slice(0, 80) };
}

function baseOfSlot(slot) {
    const parts = String(slot || '').split(':');
    if (parts[0] === 'pc' || parts[0] === 'gm') return parts[0];
    return parts.length >= 2 ? `${parts[0]}:${parts[1]}` : '';
}

function cleanBase(base) {
    if (!BASE_PATTERN.test(String(base || ''))) throw new StoreError(400, 'bad_target', 'That Workshop person is not valid.');
    return base;
}

function libraryPerson(set, extra) {
    const faces = {};
    for (const [face, url] of Object.entries(libraryFaces(set))) faces[face] = { url, source: 'library' };
    return { faces, have: Object.keys(faces).length, ...extra };
}

export function createWorkshop({ ready, listGms, artQueue, generateCampaignArtAsset, publishFresh, isFenced, withCampaignLock, directoriesOf, qigOverride }) {
    const libraryQueues = new Map();

    async function accountGroups(root, q) {
        const directories = directoriesOf(root);
        const library = readLibrary(root).sets;
        const setOf = (kind, owner) => library[libraryKey(kind, owner)] ?? null;
        const groups = [];

        let personas = [];
        try {
            personas = directories ? listPersonas(directories) : [];
        } catch { /* Personas unavailable: show the rest. */ }
        groups.push({
            id: 'personas',
            people: personas.map(item => libraryPerson(setOf('persona', item.id), {
                key: libraryKey('persona', item.id), tag: 'persona', name: item.name, thumb: item.portraitUrl,
                lib: { kind: 'persona', owner: item.id }, autoSave: true,
            })),
        });

        const gms = await listGms(root);
        groups.push({
            id: 'gms',
            people: [...gms.house, ...gms.custom].map(gm => libraryPerson(setOf('gm', gm.id), {
                key: libraryKey('gm', gm.id), tag: 'gm', name: gm.displayName, thumb: urlOf(gm.sprites?.neutral) || urlOf(gm.portrait),
                defaults: Object.fromEntries(Object.entries(gm.sprites ?? {}).map(([face, value]) => [face, urlOf(value)]).filter(([, url]) => url)),
                lib: { kind: 'gm', owner: gm.id }, autoSave: true,
            })),
        });

        let characters = [];
        try {
            characters = directories ? (await listCastLibrary(directories, { q, limit: 60 })).items : [];
        } catch { /* Character list unavailable. */ }
        groups.push({
            id: 'characters',
            people: characters.filter(item => item.available !== false).map(item => libraryPerson(setOf('character', item.avatar), {
                key: libraryKey('character', item.avatar), tag: 'character', name: item.name,
                thumb: `/api/boxes-and-kitties/avatar-thumbnail/${encodeURIComponent(item.avatar)}?preset=mobile`,
                lib: { kind: 'character', owner: item.avatar }, autoSave: true,
            })),
        });

        const foes = Object.values(library).filter(set => set.kind === 'foe');
        if (foes.length) {
            groups.push({
                id: 'saved-foes',
                people: foes.map(set => libraryPerson(set, {
                    key: libraryKey('foe', set.owner), tag: 'foe', name: set.name || set.owner,
                    lib: { kind: 'foe', owner: set.owner }, autoSave: false,
                })),
            });
        }
        return groups;
    }

    function campaignGroups(root, campaignId) {
        const loaded = loadCampaign(root, campaignId);
        const world = readWorld(loaded.dir);
        const persona = readPersona(loaded.dir);
        const cast = readCampaignCast(loaded.dir)?.members ?? [];
        const castById = new Map(cast.map(member => [member.id, member]));
        const assets = loaded.state?.assets ?? {};
        const library = readLibrary(root).sets;
        const castThumb = member => (member?.portraitFile ? `/api/boxes-and-kitties/campaigns/${campaignId}/cast/${member.id}/portrait` : '');

        const person = (base, extra) => {
            const faces = {};
            for (const face of WORKSHOP_FACES) {
                const ref = assets[faceSlot(base, face)];
                if (ref?.assetId) faces[face] = { url: campaignAssetUrl(campaignId, ref.assetId), source: ref.source || 'qig' };
            }
            const lib = extra.lib ?? null;
            const set = lib ? library[libraryKey(lib.kind, lib.owner)] : null;
            return { key: base, base, faces, have: Object.keys(faces).length, libraryCount: Object.keys(libraryFaces(set)).length, ...extra };
        };

        const party = loaded.state?.party ?? {};
        const members = party.members ?? {};
        const ids = [...(party.active ?? []), ...(party.reserve ?? [])].filter(id => members[id]);
        const gmInParty = ids.some(id => members[id]?.gm);
        const gm = loaded.campaign?.frozen?.gm ?? null;
        const partyPeople = [person('pc', {
            tag: 'persona', name: persona?.name || 'Persona',
            thumb: persona?.portrait ? `/api/boxes-and-kitties/campaigns/${campaignId}/portrait` : '',
            lib: persona?.personaId ? { kind: 'persona', owner: persona.personaId } : null, autoSave: true,
        })];
        if (gm?.id) {
            partyPeople.push(person('gm', {
                tag: gmInParty ? 'gm-party' : 'gm', name: gm.displayName || 'Game Master', thumb: urlOf(gm.sprites?.neutral),
                defaults: Object.fromEntries(Object.entries(gm.sprites ?? {}).map(([face, value]) => [face, urlOf(value)]).filter(([, url]) => url)),
                lib: { kind: 'gm', owner: gm.id }, autoSave: true,
            }));
        }
        const shownCast = new Set();
        for (const id of ids) {
            const member = members[id];
            if (member.gm) continue;
            const castMember = castById.get(member.castId);
            if (castMember) shownCast.add(castMember.id);
            partyPeople.push(person(`party:${id}`, {
                tag: 'party', name: member.name || id, role: member.role || '', thumb: castThumb(castMember),
                lib: castMember?.avatar ? { kind: 'character', owner: castMember.avatar } : { kind: 'foe', owner: foeOwner(member.name || id) },
                autoSave: Boolean(castMember?.avatar),
            }));
        }

        const castPeople = [];
        for (const member of cast) {
            if (shownCast.has(member.id)) continue;
            shownCast.add(member.id);
            castPeople.push(person(`cast:${member.id}`, {
                tag: 'cast', name: member.name || member.id, role: member.role || '', thumb: castThumb(member),
                lib: member.avatar ? { kind: 'character', owner: member.avatar } : null, autoSave: Boolean(member.avatar),
            }));
        }
        const met = new Set(loaded.state?.met ?? []);
        for (const npc of world?.sealed?.cast ?? []) {
            if (!npc?.id || !met.has(npc.id) || shownCast.has(npc.id) || !/^[a-z0-9_-]{1,48}$/.test(npc.id)) continue;
            shownCast.add(npc.id);
            castPeople.push(person(`cast:${npc.id}`, {
                tag: 'cast', name: npc.name || npc.id, role: npc.role || '',
                lib: { kind: 'foe', owner: foeOwner(npc.name || npc.id) }, autoSave: false,
            }));
        }

        const foePeople = [];
        for (const actor of Object.values(loaded.state?.battle?.actors ?? {})) {
            if (!actor?.id || (actor.side !== 'enemy' && actor.side !== 'foe') || !/^[a-z0-9_-]{1,48}$/.test(actor.id)) continue;
            foePeople.push(person(`enemy:${actor.id}`, {
                tag: 'foe', name: actor.name || actor.id, lib: { kind: 'foe', owner: foeOwner(actor.name || actor.id) }, autoSave: false,
            }));
        }
        return [
            { id: 'party', people: partyPeople },
            { id: 'cast', people: castPeople },
            { id: 'foes', people: foePeople },
        ].filter(group => group.people.length);
    }

    async function roster(accountRoot, { campaignId = '', q = '' } = {}) {
        const root = await ready(accountRoot);
        const groups = [];
        let readOnly = false;
        if (campaignId) {
            assertCampaignId(campaignId);
            try {
                assertWritableCampaign(root, campaignId);
            } catch {
                readOnly = true;
            }
            if (!readOnly) groups.push(...campaignGroups(root, campaignId).map(group => ({ ...group, scope: 'campaign' })));
        }
        groups.push(...(await accountGroups(root, String(q || '').slice(0, 80))).map(group => ({ ...group, scope: 'library' })));
        const status = getQigStatus({ directories: directoriesOf(root), settingsOverride: qigOverride()?.settings ?? null });
        const qig = { available: Boolean(status.available), reason: status.available ? '' : String(status.reason || '') };
        return { campaignId, readOnly, faces: WORKSHOP_FACES, core: CORE_FACES, qig, groups };
    }

    // ---- Library-only jobs (no campaign) ----------------------------------

    function libQueue(root) {
        if (!libraryQueues.has(root)) libraryQueues.set(root, { jobs: [], draining: false });
        return libraryQueues.get(root);
    }

    const publicLibJob = job => ({
        jobId: job.jobId, groupId: job.groupId, person: job.person, expression: job.expression,
        status: job.status, paused: job.paused, error: job.error,
    });

    async function referenceFor(root, directories, job) {
        const { kind, owner } = job.target;
        if (job.expression !== 'neutral') {
            const neutral = findLibrarySet(root, kind, owner).set?.faces?.neutral?.assetId;
            if (neutral) {
                try {
                    return { bytes: readLibraryObject(root, neutral).bytes };
                } catch { /* fall back to the base picture */ }
            }
        }
        try {
            if (kind === 'persona') return { bytes: personaAvatarBytes(directories, owner) };
            if (kind === 'character') return { bytes: (await readSafeCastCard(directories, owner))?.portraitBytes ?? null };
            if (kind === 'gm') {
                const gms = await listGms(root);
                return { gm: [...gms.house, ...gms.custom].find(gm => gm.id === owner) ?? null };
            }
        } catch { /* no reference: draw from the description */ }
        return {};
    }

    async function drainLibrary(root) {
        const queue = libQueue(root);
        if (queue.draining) return;
        queue.draining = true;
        try {
            for (;;) {
                const job = queue.jobs.find(item => item.status === 'queued' && !item.paused);
                if (!job) break;
                job.status = 'running';
                try {
                    const reference = await referenceFor(root, job.directories, job);
                    const prepared = prepareLibraryQigRequest({
                        root,
                        directories: job.directories,
                        name: job.target.name,
                        face: job.expression,
                        styleNote: job.details,
                        chromaKey: job.chromaKey,
                        cutout: job.cutout,
                        referenceBytes: reference.bytes ?? null,
                        gm: reference.gm ?? null,
                        settingsOverride: qigOverride()?.settings ?? null,
                    });
                    const encoded = await runCampaignQigProvider({
                        prepared, directories: job.directories, qigRunner: qigOverride()?.runner ?? null, signal: job.controller.signal,
                    });
                    if (job.status === 'cancelled') continue;
                    await putLibraryFace(root, { ...job.target, face: job.expression, ...encoded, source: 'qig' });
                    job.status = 'done';
                } catch (error) {
                    if (job.status !== 'cancelled') {
                        job.status = 'failed';
                        job.error = failureDetail(error) || 'The picture could not be drawn.';
                    }
                }
            }
        } finally {
            queue.draining = false;
            const finished = queue.jobs.filter(item => !['queued', 'running'].includes(item.status));
            if (finished.length > MAX_LIBRARY_RECENT) {
                const drop = new Set(finished.slice(0, finished.length - MAX_LIBRARY_RECENT));
                queue.jobs = queue.jobs.filter(item => !drop.has(item));
            }
        }
    }

    function enqueueLibrary(root, target, faces, options, groupId = `bklib_${randomUUID().replace(/-/g, '').slice(0, 12)}`) {
        const queue = libQueue(root);
        const person = libraryKey(target.kind, target.owner);
        const sorted = [...faces].sort((a, b) => Number(b === 'neutral') - Number(a === 'neutral'));
        const jobs = [];
        for (const expression of sorted) {
            if (queue.jobs.some(item => item.person === person && item.expression === expression && ['queued', 'running'].includes(item.status))) continue;
            const job = {
                jobId: `bklibjob_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
                groupId, person, expression, target, status: 'queued', paused: false, error: null,
                directories: directoriesOf(root), controller: new AbortController(), ...options,
            };
            queue.jobs.push(job);
            jobs.push(job);
        }
        void drainLibrary(root);
        return { background: true, accepted: true, groupId, jobs: jobs.map(publicLibJob) };
    }

    // ---- Shared actions ------------------------------------------------------

    function campaignOptions(root, campaignId, base, person) {
        const loaded = loadCampaign(root, campaignId);
        const assets = loaded.state?.assets ?? {};
        const hasNeutral = Boolean(assets[faceSlot(base, 'neutral')]?.assetId);
        return { loaded, hasNeutral, person };
    }

    async function generate(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        let faces = cleanFaces(body.expressions);
        const details = typeof body.details === 'string' ? body.details.slice(0, 400) : '';
        const chromaKey = body.chromaKey === 'green' ? 'green' : 'magenta';
        const cutout = body.cutout !== false;
        if (!body.campaignId) {
            const target = cleanTarget(body.target);
            return enqueueLibrary(root, target, faces, { details, chromaKey, cutout });
        }
        const campaignId = body.campaignId;
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        const lib = body.target?.lib && body.target?.autoSave ? cleanTarget({ ...body.target.lib, name: body.target.name }) : null;
        const { loaded, hasNeutral } = campaignOptions(root, campaignId, base);
        if (base !== 'gm' && !hasNeutral && !faces.includes('neutral')) faces = ['neutral', ...faces];
        const persona = base === 'pc' ? readPersona(loaded.dir) : null;
        let referenceSource = null;
        if (base === 'pc' && persona?.portrait) referenceSource = 'persona';
        if (base === 'gm') referenceSource = 'gm';
        if (base.startsWith('cast:') || base.startsWith('party:')) referenceSource = 'cast';
        const request = {
            kind: 'sprite',
            slot: base === 'pc' || base === 'gm' ? `${base}:neutral` : base,
            expressions: faces.slice(0, WORKSHOP_FACES.length),
            subject: body.target?.name ? String(body.target.name).slice(0, 80) : undefined,
            actorName: body.target?.name ? String(body.target.name).slice(0, 80) : undefined,
            styleNote: details || undefined,
            chromaKey,
            cutout,
            ...(referenceSource ? { useReference: true, referenceSource } : {}),
        };
        return generateCampaignArtAsset(accountRoot, campaignId, request, {
            chainReference: base !== 'gm' || hasNeutral || faces.includes('neutral'),
            library: lib,
        });
    }

    async function jobs(accountRoot, { campaignId = '' } = {}) {
        const root = await ready(accountRoot);
        const list = libQueue(root).jobs.map(publicLibJob);
        if (campaignId) {
            assertCampaignId(campaignId);
            const campaign = artQueue.listJobs(root, campaignId);
            for (const job of campaign.jobs ?? []) {
                if (job.kind !== 'sprite') continue;
                list.push({ ...job, person: baseOfSlot(job.slot) });
            }
        }
        return { jobs: list, pending: list.filter(job => job.status === 'queued' || job.status === 'running').length };
    }

    async function control(accountRoot, { campaignId = '', groupId = '', action = '' } = {}) {
        const root = await ready(accountRoot);
        if (!['pause', 'resume', 'cancel', 'retry'].includes(action)) throw new StoreError(400, 'bad_action', 'That job action is not valid.');
        if (String(groupId).startsWith('bklib_')) {
            const queue = libQueue(root);
            const group = queue.jobs.filter(job => job.groupId === groupId);
            if (action === 'retry') {
                const failed = group.filter(job => job.status === 'failed');
                queue.jobs = queue.jobs.filter(job => !failed.includes(job));
                if (failed.length) {
                    const first = failed[0];
                    return enqueueLibrary(root, first.target, failed.map(job => job.expression), {
                        details: first.details, chromaKey: first.chromaKey, cutout: first.cutout,
                    }, groupId);
                }
                return { accepted: true, groupId, jobs: [] };
            }
            for (const job of group) {
                if (action === 'pause' && job.status === 'queued') job.paused = true;
                if (action === 'resume') job.paused = false;
                if (action === 'cancel' && ['queued', 'running'].includes(job.status)) {
                    job.status = 'cancelled';
                    job.controller.abort();
                }
            }
            if (action === 'resume') void drainLibrary(root);
            return { accepted: true, groupId, jobs: group.map(publicLibJob) };
        }
        assertCampaignId(campaignId);
        return artQueue.controlGroup(root, campaignId, groupId, action);
    }

    async function upload(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const face = cleanFaces([body.expression])[0];
        const cutout = body.cutout !== false;
        if (!body.campaignId) {
            const target = cleanTarget(body.target);
            const { buffer, mime } = decodeUploadPayload(body.data);
            const encoded = await cleanAndEncodeSpriteWebp(buffer, { removeBackground: cutout, forceCutout: cutout, declaredMime: mime });
            return putLibraryFace(root, { ...target, face, ...encoded, source: 'upload' });
        }
        const campaignId = body.campaignId;
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        const lib = body.target?.lib && body.target?.autoSave ? cleanTarget({ ...body.target.lib, name: body.target.name }) : null;
        const result = await withCampaignLock(root, campaignId, async () => {
            if (isFenced(root, campaignId)) throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            return uploadCampaignAsset(root, campaignId, {
                kind: 'sprite', slot: faceSlot(base, face), data: body.data, cutout, focalX: 50, focalY: 20,
                label: `${body.target?.name || 'Sprite'} (${face})`.slice(0, 120),
            });
        });
        publishFresh(root, campaignId);
        if (lib && result?.asset?.id) {
            const picture = readCampaignAssetById(root, campaignId, result.asset.id);
            if (picture?.bytes) {
                await putLibraryFace(root, { ...lib, face, bytes: picture.bytes, width: result.asset.width, height: result.asset.height, sha256: result.asset.sha256, source: 'upload' });
            }
        }
        return { ok: true, asset: result?.asset ?? null };
    }

    async function clear(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const face = cleanFaces([body.expression])[0];
        if (!body.campaignId) {
            const target = cleanTarget(body.target);
            return clearLibraryFace(root, target.kind, target.owner, '', face);
        }
        const campaignId = body.campaignId;
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        await withCampaignLock(root, campaignId, () => assignCampaignSlot(root, campaignId, { slot: faceSlot(base, face), assetId: null }));
        publishFresh(root, campaignId);
        return { ok: true };
    }

    // Save to Library copies a campaign set out; Use this set copies a Library set in.
    async function library(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const campaignId = body.campaignId;
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        const target = cleanTarget({ ...body.target?.lib, name: body.target?.name });
        if (body.action === 'save') {
            const faces = readCampaignFaces(root, campaignId, base);
            for (const face of faces) await putLibraryFace(root, { ...target, ...face, source: 'qig' });
            return { ok: true, saved: faces.length };
        }
        if (body.action !== 'use') throw new StoreError(400, 'bad_action', 'That Library action is not valid.');
        const { set } = findLibrarySet(root, target.kind, target.owner);
        if (!set) throw new StoreError(404, 'not_found', 'This person has no Library set yet.');
        const result = await withCampaignLock(root, campaignId, () => {
            if (isFenced(root, campaignId)) throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            assertWritableCampaign(root, campaignId);
            return copyLibrarySetToCampaign(root, campaignId, set, base, { overwrite: true });
        });
        publishFresh(root, campaignId);
        return { ok: true, copied: result.copied };
    }

    /** Begin: copy Library sets for the Persona, GM and cast into the new campaign. Caller holds the lock. */
    function copyOnBegin(root, campaignId) {
        let copied = 0;
        try {
            const loaded = loadCampaign(root, campaignId);
            const sets = readLibrary(root).sets;
            const copy = (kind, owner, base) => {
                const set = owner ? sets[libraryKey(kind, owner)] : null;
                if (set) copied += copyLibrarySetToCampaign(root, campaignId, set, base).copied;
            };
            copy('persona', readPersona(loaded.dir)?.personaId, 'pc');
            copy('gm', loaded.campaign?.frozen?.gm?.id, 'gm');
            for (const member of readCampaignCast(loaded.dir)?.members ?? []) {
                if (member.avatar && /^[a-z0-9_-]{1,48}$/.test(member.id)) copy('character', member.avatar, `cast:${member.id}`);
            }
        } catch (error) {
            console.warn('[boxes-and-kitties] Library copy on Begin skipped:', error?.message);
        }
        return copied;
    }

    /** Queue hook: new campaign cast sprites also land in the account Library. */
    async function autoSave(root, { library: lib, expression, encoded }) {
        if (!lib || lib.kind === 'foe' || !encoded?.bytes || !FACE_SET.has(expression || 'neutral')) return;
        await putLibraryFace(root, { ...lib, face: expression || 'neutral', ...encoded, source: 'qig' });
    }

    async function libraryAsset(accountRoot, assetId) {
        const root = await ready(accountRoot);
        return readLibraryObject(root, assetId);
    }

    return Object.freeze({ roster, generate, jobs, control, upload, clear, library, copyOnBegin, autoSave, libraryAsset });
}
