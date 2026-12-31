import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { listCastLibrary, readSafeCastCard } from './cast-library.js';
import { readGmPack } from './gms.js';
import { listPersonas, notePortrait, personaAvatarBytes } from './personas.js';
import {
    copyLibrarySetToCampaign,
    clearLibraryFace,
    faceSlot,
    findLibrarySet,
    libraryFaces,
    libraryKey,
    libraryObjectPath,
    personaNoteOutfit,
    putLibraryFace,
    putLibraryFaces,
    readCampaignFaces,
    readLibrary,
    readLibraryObject,
    resolvePersonaSprites,
    targetLibraryKey,
} from './art/library.js';
import { getQigStatus, prepareLibraryQigRequest, qigSettingsOf, readCampaignPersonaPortraitBytes, resolveLibrarySpriteDetails, runCampaignQigProvider } from './art/qig.js';
import { installedChaptersSet, resolveArtDataRoot } from './art/packs.js';
import { resolvePartyCastLink } from './party-cast-link.js';
import { legacyImplicitName } from './rules/register.js';
import { matchScenarioSprite } from './art/match.js';
import { canonicalNpcName, stripNpcNamePrefix } from '../../public/scripts/boxes-and-kitties/shared/display-names.js';
import { applyPromptOverride, promptLimitsFor } from './art/prompt-fit.js';
import { draftFrom, looksToKeep, rememberLooks } from './art/picture-brief.js';
import { applyWrittenPrompt, askForPrompt, forgetFailedAnswer, standardPromptNote } from './art/prompt-writer.js';
import { CORE_FACES, WORKSHOP_FACES, assertWritableCampaign, campaignAssetUrl, readAssetManifest, readCampaignAssetById, resolveCampaignOrArchiveDir } from './art/store.js';
import { exportCollector, faceTitle, safeName } from './art/export.js';
import { cleanAndEncodeSpriteWebp } from './art/sprite-cleanup.js';
import { assignCampaignSlot, decodeUploadPayload, uploadCampaignAsset } from './art/uploads.js';
import { loadCampaign, readPersona, readWorld, writePersona } from './store/campaign-store.js';
import { readCampaignCast } from './store/cast.js';
import { readJson } from './store/files.js';
import { StoreError, assertCampaignId, campaignAsset, campaignFile } from './store/paths.js';
import { faceKey, revisionTick, writtenSince } from './art/revisions.js';
import { failureDetail } from './llm-dispatch.js';

// Workshop: one place to prepare sprites for every person, before or during a
// campaign. Campaign art lives in the campaign; reusable cast art also lands in
// the account Library so a deleted campaign never takes it away.
const FACE_SET = new Set(WORKSHOP_FACES);
const BASE_PATTERN = /^(pc|gm|(party|cast|enemy):[a-z0-9_-]{1,48})$/;
const MAX_LIBRARY_RECENT = 32;
const PENDING = new Set(['queued', 'running', 'saving']);
const SUPERSEDED = 'A newer picture replaced this face first, so this drawing was discarded.';
const BASE_MISSING = 'The base picture did not finish, so this expression was not drawn. Retry to draw the base first.';

const urlOf = value => (typeof value === 'string' ? value : value?.url || '');
const foeOwner = name => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80);

function cleanFaces(list) {
    const faces = [...new Set(Array.isArray(list) ? list : [])].filter(face => FACE_SET.has(face));
    if (!faces.length) throw new StoreError(400, 'bad_faces', 'Choose at least one expression.');
    return faces;
}

function exportFaces(value) {
    if (!value) return WORKSHOP_FACES;
    const wanted = new Set(String(value).split(','));
    return cleanFaces(WORKSHOP_FACES.filter(face => wanted.has(face)));
}

const LIBRARY_SET = /^(persona|gm|character|foe)-[0-9a-f]{16}$/;
const LIBRARY_FOLDERS = Object.freeze({ persona: 'Personas', gm: 'Game Masters', character: 'Characters', foe: 'Foes' });

function cleanTarget(raw) {
    const kind = String(raw?.kind || '');
    const owner = typeof raw?.owner === 'string' ? raw.owner.slice(0, 200) : '';
    if (!['persona', 'gm', 'character', 'foe'].includes(kind) || !owner) {
        throw new StoreError(400, 'bad_target', 'That Workshop person is not valid.');
    }
    const target = { kind, owner, name: String(raw?.name || '').slice(0, 80) };
    // A Persona sprite set can belong to one Scenario Note; its outfit comes from the ids, never the label.
    if (raw?.noteId !== undefined && raw?.noteId !== null && raw?.noteId !== '') {
        if (kind !== 'persona' || typeof raw.noteId !== 'string' || raw.noteId.length > 120) {
            throw new StoreError(400, 'bad_target', 'That Scenario Note is not valid.');
        }
        const label = String(raw.noteName || '').slice(0, 80);
        Object.assign(target, { noteId: raw.noteId, outfit: personaNoteOutfit(owner, raw.noteId), variant: { kind: 'note', noteId: raw.noteId, label } });
    }
    return target;
}

export function cleanSpriteChoice(raw) {
    const mode = ['auto', 'default', 'note'].includes(raw?.mode) ? raw.mode : 'auto';
    if (mode !== 'note') return { mode };
    if (typeof raw?.noteId !== 'string' || !raw.noteId || raw.noteId.length > 120) {
        throw new StoreError(400, 'bad_sprite_set', 'That sprite set is not valid.');
    }
    return { mode, noteId: raw.noteId };
}

/** What persona.json records about the stage sprite set, beside the frozen snapshot. */
function spriteSetRecord(resolved) {
    return {
        mode: resolved.mode,
        ...(resolved.noteId ? { noteId: resolved.noteId } : {}),
        label: resolved.label,
        setKey: resolved.setKey,
        faces: Object.fromEntries(Object.entries(resolved.sources).map(([face, from]) => [face, { sourceVariant: from }])),
    };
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

export function createWorkshop({ ready, listGms, artQueue, generateCampaignArtAsset, publishFresh, isFenced, withCampaignLock, directoriesOf, qigOverride, artInstructions = () => '', globalArtCues = () => '', askPrompt = null }) {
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
                notes: (item.notes ?? []).map(note => {
                    const key = libraryKey('persona', item.id, personaNoteOutfit(item.id, note.id));
                    return { id: note.id, name: note.name, ...libraryPerson(library[key] ?? null, { key }) };
                }),
            })),
        });

        const gms = await listGms(path.dirname(root));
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
        const assets = loaded.state?.assets ?? {};
        const library = readLibrary(root).sets;
        const castThumb = member => (member?.portraitFile ? `/api/boxes-and-kitties/campaigns/${campaignId}/cast/${member.id}/portrait` : '');

        const scenarioId = loaded.campaign?.frozen?.scenario?.id || null;
        const useArtPacks = loaded.state?.table?.useArtPacks !== false;
        const installedChapters = installedChaptersSet(resolveArtDataRoot(path.dirname(root)));
        const packFor = actor => matchScenarioSprite({ actor, scenarioId, installedChapters, useArtPacks });
        const castArt = ({ id, name, legacyName, role, earlierEntry = false }) => {
            const owner = foeOwner(name);
            const legacyOwner = foeOwner(legacyName);
            const pack = packFor({ id, name: legacyName, role }) || (!earlierEntry && packFor({ id, name, role }));
            return {
                pack: packObj(pack),
                lib: { kind: 'foe', owner: earlierEntry || library[libraryKey('foe', legacyOwner)] ? legacyOwner : owner },
            };
        };
        const packObj = hit => (hit?.assetId ? {
            neutral: {
                url: hit.url.startsWith('/') ? hit.url : `/${hit.url}`,
                assetId: hit.assetId,
                source: 'pack',
                x: hit.focus?.x ?? 50,
                y: hit.focus?.y ?? 20,
                ...(hit.focus?.headTop !== undefined ? { headTop: hit.focus.headTop } : {}),
                ...(hit.focus?.headH !== undefined ? { headH: hit.focus.headH } : {}),
            },
        } : null);

        const person = (base, extra) => {
            const { altBase = '', ...rest } = extra;
            const faces = {};
            for (const face of WORKSHOP_FACES) {
                const primaryRef = assets[faceSlot(base, face)];
                const altRef = altBase ? assets[faceSlot(altBase, face)] : null;
                const primaryAuto = Boolean(primaryRef?.auto);
                const altPrepared = Boolean(altRef?.assetId && !altRef?.auto);
                const ref = (altPrepared && (!primaryRef?.assetId || primaryAuto))
                    ? altRef
                    : (primaryRef?.assetId ? primaryRef : (altRef?.assetId ? altRef : null));
                if (ref?.assetId) faces[face] = { url: campaignAssetUrl(campaignId, ref.assetId), source: ref.source || 'qig', assetId: ref.assetId, x: ref.focalX ?? 50, y: ref.focalY ?? 20, headTop: ref.headTop, headH: ref.headH };
            }
            const lib = rest.lib ?? null;
            const set = lib ? library[targetLibraryKey(lib)] : null;
            return { key: base, base, faces, have: Object.keys(faces).length, libraryCount: Object.keys(libraryFaces(set)).length, ...rest };
        };

        const party = loaded.state?.party ?? {};
        const members = party.members ?? {};
        const ids = [...(party.active ?? []), ...(party.reserve ?? [])].filter(id => members[id]);
        const gmInParty = ids.some(id => members[id]?.gm);
        const gm = loaded.campaign?.frozen?.gm ?? null;
        // The stage set decides where new campaign drawings of the Persona are saved in the Library.
        const spriteSet = persona?.spriteSet ?? null;
        const pcNote = spriteSet?.noteId ? (persona?.notes ?? []).find(note => note.id === spriteSet.noteId) : null;
        const pc = person('pc', {
            tag: 'persona', name: persona?.name || 'Persona',
            thumb: persona?.portrait ? `/api/boxes-and-kitties/campaigns/${campaignId}/portrait` : '',
            lib: persona?.personaId ? { kind: 'persona', owner: persona.personaId, ...(pcNote ? { noteId: pcNote.id, noteName: pcNote.name } : {}) } : null,
            autoSave: true,
            spriteSet: { mode: spriteSet?.mode || 'auto', noteId: pcNote?.id || '', label: pcNote ? (spriteSet.label || pcNote.name) : 'Default' },
            notes: persona?.personaId ? (persona.notes ?? []).map(note => ({
                id: note.id, name: note.name,
                have: Object.keys(libraryFaces(library[libraryKey('persona', persona.personaId, personaNoteOutfit(persona.personaId, note.id))])).length,
            })) : [],
        });
        if (pcNote) {
            for (const [face, item] of Object.entries(pc.faces)) {
                if (item.source === 'library' && spriteSet.faces?.[face]?.sourceVariant === 'default') item.inherited = true;
            }
        }
        const partyPeople = [pc];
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
            const castMember = resolvePartyCastLink(member, cast, { memberId: id });
            if (castMember) shownCast.add(castMember.id);
            const packHit = packFor({ id, name: member.name || id, role: member.role || '' })
                || (castMember ? packFor({ id: castMember.id, name: castMember.name || member.name || id, role: castMember.role || member.role || '' }) : null);
            partyPeople.push(person(`party:${id}`, {
                altBase: castMember ? `cast:${castMember.id}` : '',
                tag: 'party', name: member.name || id, role: member.role || '', thumb: castThumb(castMember),
                pack: packObj(packHit),
                lib: castMember?.avatar ? { kind: 'character', owner: castMember.avatar } : { kind: 'foe', owner: foeOwner(member.name || id) },
                autoSave: Boolean(castMember?.avatar),
            }));
        }

        const castPeople = [];
        for (const member of cast) {
            if (shownCast.has(member.id)) continue;
            shownCast.add(member.id);
            const packHit = packFor({ id: member.id, name: member.name || member.id, role: member.role || '' });
            castPeople.push(person(`cast:${member.id}`, {
                tag: 'cast', name: member.name || member.id, role: member.role || '', thumb: castThumb(member),
                pack: packObj(packHit),
                lib: member.avatar ? { kind: 'character', owner: member.avatar } : null, autoSave: Boolean(member.avatar),
            }));
        }
        const met = new Set(loaded.state?.met ?? []);
        const spoken = new Set();
        for (const scene of [loaded.state?.opening, ...(loaded.state?.turns ?? [])]) {
            for (const line of scene?.lines ?? []) {
                if (line.tag === 'say' && line.text?.trim()) spoken.add(line.speaker);
            }
        }
        for (const npc of world?.sealed?.cast ?? []) {
            if (!npc?.id || shownCast.has(npc.id) || !/^[a-z0-9_-]{1,48}$/.test(npc.id)) continue;
            const metNpc = met.has(npc.id);
            if (!metNpc && !spoken.has(npc.id)) continue;
            shownCast.add(npc.id);
            const known = metNpc ? loaded.state?.register?.people?.[npc.id] : null;
            const legacyName = canonicalNpcName(known?.name, npc.name, npc.id);
            const name = canonicalNpcName(stripNpcNamePrefix(known?.name), npc.name, npc.id);
            const role = metNpc ? known?.role || npc.role || '' : '';
            castPeople.push(person(`cast:${npc.id}`, {
                tag: 'cast', name, role,
                ...castArt({ id: npc.id, name, legacyName, role }), autoSave: false,
            }));
        }
        const shownNames = new Set([...partyPeople, ...castPeople].map(person => person.name.normalize('NFC').toLowerCase()));
        for (const entry of Object.values(loaded.state?.register?.people ?? {})) {
            const id = entry?.id;
            if (!id || (!met.has(id) && entry.implicit !== true) || shownCast.has(id) || !/^[a-z0-9_-]{1,48}$/.test(id)) continue;
            shownCast.add(id);
            const legacyName = canonicalNpcName(entry.name, id);
            const name = canonicalNpcName(stripNpcNamePrefix(entry.name || id), id);
            const role = entry.role || '';
            // Keep separately assigned art accessible and distinguish the old entry from the established cast.
            const earlierEntry = Boolean(legacyImplicitName(entry) && shownNames.has(name.normalize('NFC').toLowerCase()));
            castPeople.push(person(`cast:${id}`, {
                tag: 'cast', name, role, earlierEntry,
                ...castArt({ id, name, legacyName, role, earlierEntry }), autoSave: false,
            }));
        }

        const foePeople = [];
        for (const actor of Object.values(loaded.state?.battle?.actors ?? {})) {
            if (!actor?.id || (actor.side !== 'enemy' && actor.side !== 'foe') || !/^[a-z0-9_-]{1,48}$/.test(actor.id)) continue;
            const packHit = packFor({ id: actor.id, name: actor.name || actor.id, role: actor.role || '' });
            foePeople.push(person(`enemy:${actor.id}`, {
                tag: 'foe', name: actor.name || actor.id,
                pack: packObj(packHit),
                lib: { kind: 'foe', owner: foeOwner(actor.name || actor.id) }, autoSave: false,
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
        const directories = directoriesOf(root);
        const status = getQigStatus({ directories, settingsOverride: qigOverride()?.settings ?? null });
        const qig = {
            available: Boolean(status.available), edit: Boolean(status.supportsEditing), reason: status.available ? '' : String(status.reason || ''),
            hasSavedPixaiRef: Boolean(status.hasSavedPixaiRef),
            provider: status.provider || '',
        };
        return { campaignId, readOnly, faces: WORKSHOP_FACES, core: CORE_FACES, qig, groups };
    }

    // ---- Exports: saved pictures only, read straight from disk -------------

    async function exportLibrary(root, person, wanted, out) {
        const sets = readLibrary(root).sets;
        if (person && !LIBRARY_SET.test(person)) throw new StoreError(400, 'bad_target', 'That Workshop person is not valid.');
        const names = new Map();
        for (const group of await accountGroups(root, '')) {
            for (const item of group.people) {
                names.set(item.key, { name: item.name });
                for (const note of item.notes ?? []) names.set(note.key, { name: item.name, variant: note.name });
            }
        }
        const kinds = Object.keys(LIBRARY_FOLDERS);
        const rows = (person ? [person] : Object.keys(sets)).filter(key => sets[key]).map(key => {
            const set = sets[key];
            const known = names.get(key) ?? {};
            const name = safeName(known.name || set.name || path.parse(String(set.owner)).name, 'Unnamed');
            const variant = set.variant?.label || known.variant || set.outfit || '';
            return { set, name, variant: variant ? safeName(variant) : '' };
        }).sort((a, b) => kinds.indexOf(a.set.kind) - kinds.indexOf(b.set.kind) || a.name.localeCompare(b.name) || a.variant.localeCompare(b.variant));
        const one = rows.length === 1 ? rows[0] : null;
        const title = one ? [one.name, one.variant].filter(Boolean).join(' - ') : 'Workshop Library';
        const top = out.folder('', title);
        const owners = new Map();
        const kindFolders = new Map();
        const files = [];
        for (const { set, name, variant } of rows) {
            let folder = top;
            if (!one) {
                const ownerKey = `${set.kind}|${set.owner}`;
                if (!kindFolders.has(set.kind)) kindFolders.set(set.kind, out.folder(top, LIBRARY_FOLDERS[set.kind]));
                if (!owners.has(ownerKey)) owners.set(ownerKey, out.folder(kindFolders.get(set.kind), name));
                folder = variant ? out.folder(owners.get(ownerKey), variant) : owners.get(ownerKey);
            }
            for (const face of wanted) {
                const assetId = set.faces?.[face]?.assetId;
                if (!assetId) continue;
                let file;
                try {
                    file = libraryObjectPath(root, assetId);
                } catch {
                    continue;
                }
                files.push({ title: `${[name, variant].filter(Boolean).join(' - ')} - ${faceTitle(face)}`, file });
                out.add(folder, faceTitle(face), file);
            }
        }
        return { name: title, files };
    }

    function exportCampaign(root, campaignId, { person, wanted, asset, part }, out) {
        const { dir, archived } = resolveCampaignOrArchiveDir(root, campaignId);
        const campaignTitle = safeName(readJson(campaignFile(dir, 'campaign.json'), undefined, { optional: true })?.title, 'Campaign');
        const onlyBackgrounds = Boolean(asset) || part === 'backgrounds';
        let people = [];
        if (!onlyBackgrounds && !archived) people = campaignGroups(root, campaignId).flatMap(group => group.people);
        if (person) {
            const base = cleanBase(person);
            people = people.filter(item => item.base === base);
        }
        const backgrounds = person ? [] : Object.values(readAssetManifest(dir).items)
            .filter(item => item?.kind === 'background' && (!asset || item.id === asset))
            .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
        const label = asset ? '' : person ? people[0]?.name : part === 'backgrounds' ? 'Backgrounds' : 'Workshop';
        const title = label ? `${campaignTitle} - ${safeName(label)}` : campaignTitle;
        const top = out.folder('', title);
        const sprites = person ? top : out.folder(top, 'Sprites');
        const files = [];
        for (const item of people) {
            const folder = person ? sprites : out.folder(sprites, item.name);
            for (const face of wanted) {
                const assetId = item.faces?.[face]?.assetId;
                if (!assetId) continue;
                const file = campaignAsset(dir, `${assetId}.webp`);
                files.push({ title: `${safeName(item.name)} - ${faceTitle(face)}`, file });
                out.add(folder, faceTitle(face), file);
            }
        }
        const backFolder = backgrounds.length ? out.folder(top, 'Backgrounds') : top;
        for (const item of backgrounds) {
            if (!/^[a-z0-9-]{4,36}$/.test(String(item.id))) continue;
            const file = campaignAsset(dir, `${item.id}.webp`);
            const name = safeName(item.label, 'Background');
            files.push({ title: name, file });
            out.add(backFolder, name, file);
        }
        return { name: title, files };
    }

    /**
     * Lists the saved Workshop pictures one export covers: a single file when
     * one face or one background was asked for, otherwise a folder tree for a
     * ZIP. Only this account's own campaign and Library files are included.
     */
    async function exportPlan(accountRoot, { campaignId = '', person = '', faces = '', asset = '', part = '' } = {}) {
        const root = await ready(accountRoot);
        const wanted = exportFaces(faces);
        const out = exportCollector();
        const plan = campaignId
            ? exportCampaign(root, campaignId, { person, wanted, asset, part }, out)
            : await exportLibrary(root, person, wanted, out);
        if (!out.entries.length) throw new StoreError(404, 'nothing_to_export', 'Nothing saved here to export yet.');
        const single = out.entries.length === 1 && (asset || (person && wanted.length === 1));
        const bytes = out.entries.reduce((sum, entry) => sum + entry.bytes, 0);
        if (single) {
            const entry = out.entries[0];
            const named = plan.files.find(item => item.file === entry.file);
            return { name: `${safeName(named?.title || plan.name)}.webp`, single: true, count: 1, bytes, entries: out.entries };
        }
        return { name: `${plan.name}.zip`, single: false, count: out.entries.length, bytes, entries: out.entries };
    }

    // ---- Library-only jobs (no campaign) ----------------------------------

    function libQueue(root) {
        if (!libraryQueues.has(root)) libraryQueues.set(root, { jobs: [], draining: false, generation: 0, drainingPromise: null });
        return libraryQueues.get(root);
    }

    const publicLibJob = job => ({
        jobId: job.jobId, groupId: job.groupId, person: job.person, expression: job.expression,
        status: job.status, paused: job.paused, error: job.error, note: job.note ?? null, createdAt: job.createdAt,
    });

    async function referenceFor(root, directories, job) {
        const { kind, owner, outfit = '', noteId = '' } = job.target;
        const readNeutral = from => {
            const neutral = findLibrarySet(root, kind, owner, from).set?.faces?.neutral?.assetId;
            if (!neutral) return null;
            try {
                return readLibraryObject(root, neutral).bytes;
            } catch {
                return null;
            }
        };
        if (kind === 'persona' && noteId) {
            if (job.expression !== 'neutral') {
                const ownNeutral = readNeutral(outfit);
                if (ownNeutral?.length) return { bytes: ownNeutral };
            }
            try {
                const pic = notePortrait(directories, owner, noteId);
                if (pic?.bytes?.length) return { bytes: pic.bytes };
            } catch { /* fall back to Default neutral or Persona portrait */ }
            const defaultNeutral = readNeutral('');
            if (defaultNeutral?.length) return { bytes: defaultNeutral };
            try {
                const baseBytes = personaAvatarBytes(directories, owner);
                if (baseBytes?.length) return { bytes: baseBytes };
            } catch { /* draw from description */ }
            return {};
        }
        // Standard priority: matching set neutral (for non-neutral), then Default neutral, then portrait.
        const neutrals = job.expression === 'neutral' ? (outfit ? [''] : []) : [...new Set([outfit, ''])];
        for (const from of neutrals) {
            const bytes = readNeutral(from);
            if (bytes?.length) return { bytes };
        }
        try {
            if (kind === 'persona') return { bytes: personaAvatarBytes(directories, owner) };
            if (kind === 'character') return { bytes: (await readSafeCastCard(directories, owner))?.portraitBytes ?? null };
            if (kind === 'gm') {
                const customPack = readGmPack(root, owner);
                if (customPack) return { gm: customPack };
                const gms = await listGms(path.dirname(root));
                return { gm: [...gms.house, ...gms.custom].find(gm => gm.id === owner) ?? null };
            }
        } catch { /* no reference: draw from the description */ }
        return {};
    }

    async function drainLibrary(root) {
        const queue = libQueue(root);
        if (queue.draining) return queue.drainingPromise;
        queue.draining = true;
        const run = (async () => {
            try {
                for (;;) {
                    const job = queue.jobs.find(item => item.status === 'queued' && !item.paused && !PENDING.has(item.base?.status));
                    if (!job) break;
                    if (queue.generation !== job.generation || job.status === 'cancelled' || job.controller.signal.aborted || isFenced?.(root, null)) {
                        job.status = 'cancelled';
                        continue;
                    }
                    const key = faceKey(root, job.person, job.expression);
                    if (writtenSince(key, job.tick)) {
                        Object.assign(job, { status: 'superseded', error: SUPERSEDED });
                        continue;
                    }
                    if (job.base && job.base.status !== 'done' && job.base.status !== 'superseded') {
                        Object.assign(job, { status: 'failed', error: BASE_MISSING });
                        continue;
                    }
                    job.status = 'running';
                    try {
                        const prepared = await prepareLibraryJob(root, job);
                        if (queue.generation !== job.generation || job.status === 'cancelled' || job.controller.signal.aborted || isFenced?.(root, null)) {
                            job.status = 'cancelled';
                            continue;
                        }
                        job.note = await applyWrittenPrompt({
                            root, prepared, holder: job.writer, signal: job.controller.signal,
                            ask: askPrompt ? (brief, options) => askPrompt(root, '', brief, options) : null,
                        }) || null;
                        const encoded = await runCampaignQigProvider({
                            prepared, directories: job.directories, qigRunner: qigOverride()?.runner ?? null, signal: job.controller.signal,
                        });
                        if (queue.generation !== job.generation || job.status === 'cancelled' || job.controller.signal.aborted || isFenced?.(root, null)) {
                            job.status = 'cancelled';
                            continue;
                        }
                        const saved = await putLibraryFace(root, { ...job.target, face: job.expression, ...encoded, looks: prepared.looks, source: 'qig', since: job.tick });
                        Object.assign(job, saved.superseded ? { status: 'superseded', error: SUPERSEDED } : { status: 'done' });
                    } catch (error) {
                        if (queue.generation !== job.generation || job.status === 'cancelled' || job.controller.signal.aborted || isFenced?.(root, null)) {
                            job.status = 'cancelled';
                        } else {
                            job.status = 'failed';
                            job.error = failureDetail(error) || 'The picture could not be drawn.';
                        }
                    }
                }
            } finally {
                queue.draining = false;
                queue.drainingPromise = null;
                const finished = queue.jobs.filter(item => !PENDING.has(item.status));
                if (finished.length > MAX_LIBRARY_RECENT) {
                    const drop = new Set(finished.slice(0, finished.length - MAX_LIBRARY_RECENT));
                    queue.jobs = queue.jobs.filter(item => !drop.has(item));
                }
            }
        })();
        queue.drainingPromise = run;
        return run;
    }

    async function prepareLibraryJob(root, job) {
        const reference = await referenceFor(root, job.directories, job);
        const identity = await resolveLibrarySpriteDetails({
            root,
            directories: job.directories,
            kind: job.target.kind,
            owner: job.target.owner,
            noteId: job.target.noteId || '',
            fallbackName: job.target.name,
        });
        return prepareLibraryQigRequest({
            root,
            directories: job.directories,
            name: identity.name,
            role: identity.role,
            actorDetails: identity.actorDetails,
            actorDetailsMeta: identity.actorDetailsMeta || null,
            lookSource: identity.lookSource,
            lookMeta: identity.lookMeta || null,
            savedLooks: [findLibrarySet(root, job.target.kind, job.target.owner, job.target.outfit || '').set].filter(Boolean),
            writerFaces: job.writerFaces,
            face: job.expression,
            styleNote: job.details,
            chromaKey: job.chromaKey,
            cutout: job.cutout,
            usePixaiRef: job.usePixaiRef === true,
            referenceBytes: reference.bytes ?? null,
            gm: reference.gm ?? null,
            settingsOverride: qigOverride()?.settings ?? null,
            getArtInstructions: () => artInstructions(root),
            getGlobalArtCues: () => globalArtCues(root),
            promptOverride: job.prompts?.[job.expression] ?? null,
        });
    }

    function enqueueLibrary(root, target, faces, options, groupId = `bklib_${randomUUID().replace(/-/g, '').slice(0, 12)}`) {
        const queue = libQueue(root);
        const person = targetLibraryKey(target);
        const sorted = [...faces].sort((a, b) => Number(b === 'neutral') - Number(a === 'neutral'));
        const jobs = [];
        let base = null;
        for (const expression of sorted) {
            const existing = queue.jobs.find(item => item.person === person && item.expression === expression && PENDING.has(item.status));
            if (existing) {
                if (expression === 'neutral') base = existing;
                continue;
            }
            const job = {
                jobId: `bklibjob_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
                groupId, person, expression, target, status: 'queued', paused: false, error: null,
                tick: revisionTick(), generation: queue.generation, createdAt: new Date().toISOString(),
                // Expressions drawn with a new base wait for it and never fall back to an unrelated reference.
                base: expression === 'neutral' ? null : base,
                directories: directoriesOf(root), controller: new AbortController(), ...options, writerFaces: sorted,
            };
            if (expression === 'neutral') base = job;
            queue.jobs.push(job);
            jobs.push(job);
        }
        void drainLibrary(root);
        return { background: true, accepted: true, groupId, jobs: jobs.map(publicLibJob) };
    }

    // ---- Shared actions ------------------------------------------------------

    function packNeutralFor(root, loaded, base) {
        if (!base || base === 'pc' || base === 'gm') return null;
        const scenarioId = loaded.campaign?.frozen?.scenario?.id || null;
        const useArtPacks = loaded.state?.table?.useArtPacks !== false;
        if (!scenarioId || !useArtPacks) return null;
        const installedChapters = installedChaptersSet(resolveArtDataRoot(root));
        const matchFor = actor => matchScenarioSprite({ actor, scenarioId, installedChapters, useArtPacks });
        if (base.startsWith('party:')) {
            const actorId = base.slice(6);
            const member = loaded.state?.party?.members?.[actorId];
            if (!member) return null;
            const cast = [...(readCampaignCast(loaded.dir)?.members ?? []), ...(readWorld(loaded.dir)?.cast ?? [])];
            const castMember = resolvePartyCastLink(member, cast, { memberId: actorId });
            return matchFor({ id: actorId, name: member.name || actorId, role: member.role || '' })
                || (castMember ? matchFor({ id: castMember.id, name: castMember.name || member.name || actorId, role: castMember.role || member.role || '' }) : null);
        }
        if (base.startsWith('cast:')) {
            const actorId = base.slice(5);
            const world = readWorld(loaded.dir);
            const member = [...(world?.cast ?? []), ...(world?.sealed?.cast ?? [])].find(entry => entry?.id === actorId);
            return member ? matchFor({ id: member.id, name: member.name || member.id, role: member.role || '' }) : null;
        }
        if (base.startsWith('enemy:')) {
            const actorId = base.slice(6);
            const actor = loaded.state?.battle?.actors?.[actorId];
            return actor ? matchFor({ id: actor.id, name: actor.name || actor.id, role: actor.role || '' }) : null;
        }
        return null;
    }

    function campaignOptions(root, campaignId, base, person) {
        const loaded = loadCampaign(root, campaignId);
        const assets = loaded.state?.assets ?? {};
        const packNeutral = packNeutralFor(root, loaded, base);
        const hasNeutral = Boolean(assets[faceSlot(base, 'neutral')]?.assetId || packNeutral?.assetId);
        return { loaded, hasNeutral, packNeutral, person };
    }

    // A Library row shown inside a campaign has no campaign base, so it stays a Library request.
    const campaignOf = body => (body.target?.base ? body.campaignId || '' : '');

    // Approved prompts per face, checked again when each picture is prepared.
    function cleanPrompts(value) {
        if (!value || typeof value !== 'object') return null;
        const out = {};
        for (const [face, entry] of Object.entries(value)) {
            if (!FACE_SET.has(face) || typeof entry?.prompt !== 'string') continue;
            out[face] = { prompt: entry.prompt.slice(0, 20000), negative: typeof entry.negative === 'string' ? entry.negative.slice(0, 8000) : '' };
        }
        return Object.keys(out).length ? out : null;
    }

    // One answer per request id, so a resent request never draws or drafts twice.
    const answered = new Map();
    function remember(requestId, value) {
        answered.set(requestId, value);
        if (answered.size > 200) answered.delete(answered.keys().next().value);
        return value;
    }

    async function generate(accountRoot, body = {}, { preview = false } = {}) {
        const root = await ready(accountRoot);
        const requestId = typeof body.requestId === 'string' ? body.requestId.slice(0, 80) : '';
        const key = requestId && `${root}|${preview ? 'preview' : 'generate'}|${requestId}`;
        if (key && answered.has(key)) return { ...answered.get(key), idempotent: true };
        const prompts = preview ? null : cleanPrompts(body.prompts);
        if (prompts) {
            const limits = promptLimitsFor(qigSettingsOf(directoriesOf(root), qigOverride()?.settings ?? null));
            for (const entry of Object.values(prompts)) applyPromptOverride({}, entry, limits);
        }
        let faces = cleanFaces(body.expressions);
        const details = typeof body.details === 'string' ? body.details.slice(0, 400) : '';
        const chromaKey = body.chromaKey === 'green' ? 'green' : 'magenta';
        const cutout = body.cutout !== false;
        const usePixaiRef = body.usePixaiRef === true;
        const campaignId = campaignOf(body);
        if (!campaignId) {
            const target = cleanTarget(body.target);
            if (preview) {
                const sorted = [...faces].sort((a, b) => Number(b === 'neutral') - Number(a === 'neutral'));
                const directories = directoriesOf(root);
                const list = [];
                for (const expression of sorted) {
                    list.push({ expression, prepared: await prepareLibraryJob(root, { target, expression, details, chromaKey, cutout, usePixaiRef, directories, writerFaces: sorted }) });
                }
                return list;
            }
            const queued = enqueueLibrary(root, target, faces, { details, chromaKey, cutout, usePixaiRef, prompts, writer: {} });
            return key ? remember(key, queued) : queued;
        }
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        const lib = body.target?.lib && body.target?.autoSave ? cleanTarget({ ...body.target.lib, name: body.target.name }) : null;
        const { loaded, hasNeutral, packNeutral } = campaignOptions(root, campaignId, base);
        const hasCampaignNeutral = Boolean(loaded.state?.assets?.[faceSlot(base, 'neutral')]?.assetId);
        const persona = base === 'pc' ? readPersona(loaded.dir) : null;
        const noteId = typeof body.target?.noteId === 'string'
            ? body.target.noteId
            : (typeof body.target?.lib?.noteId === 'string' ? body.target.lib.noteId : '');
        const directories = directoriesOf(root);
        let referenceSource = null;
        if (base === 'pc' && readCampaignPersonaPortraitBytes(loaded, persona, directories, noteId)?.length) {
            referenceSource = 'persona';
        }
        if (base === 'gm') referenceSource = 'gm';
        if (base.startsWith('cast:') || base.startsWith('party:')) referenceSource = 'cast';
        if (base.startsWith('enemy:') && packNeutral?.assetId) referenceSource = 'pack';
        const request = {
            kind: 'sprite',
            slot: base === 'pc' || base === 'gm' ? `${base}:neutral` : base,
            expressions: faces.slice(0, WORKSHOP_FACES.length),
            noteId: noteId || undefined,
            styleNote: details || undefined,
            chromaKey,
            cutout,
            usePixaiRef,
            ...(referenceSource ? { useReference: true, referenceSource } : {}),
        };
        const result = await generateCampaignArtAsset(accountRoot, campaignId, request, {
            chainReference: hasCampaignNeutral || (hasNeutral && !packNeutral?.assetId) || faces.includes('neutral'),
            library: lib,
            prompts,
            preview,
        });
        return key && !preview ? remember(key, result) : result;
    }

    /**
     * The exact prompts a Workshop request would send, built by the same code as
     * a real drawing. 'draft' asks the Picture prompts model once for the whole batch;
     * nothing is drawn and no image provider is called here.
     */
    async function preview(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const directories = directoriesOf(root);
        const settings = qigSettingsOf(directories, qigOverride()?.settings ?? null);
        const status = getQigStatus({ directories, settingsOverride: qigOverride()?.settings ?? null });
        const limits = promptLimitsFor(settings);
        const requestId = typeof body.requestId === 'string' ? body.requestId.slice(0, 80) : '';
        const key = requestId && `${root}|preview|${requestId}`;
        if (key && answered.has(key)) return { ...answered.get(key), idempotent: true };
        const list = await generate(accountRoot, { ...body, requestId: '' }, { preview: true });
        let written = null;
        let note = '';
        if (body.mode === 'draft' && askPrompt && list.length) {
            const { brief } = list[0].prepared;
            const answer = await askForPrompt({ brief, ask: (facts, options) => askPrompt(root, campaignOf(body), facts, options) });
            if (answer.value) {
                const draft = draftFrom(brief, answer.value);
                rememberLooks(root, looksToKeep(draft));
                for (const { prepared } of list) prepared.promptSpec = prepared.compose(draft);
                const [person] = brief.people;
                written = {
                    label: answer.model,
                    requests: answer.usage.requests,
                    appearanceChars: person?.source?.length ?? 0,
                    ...(person?.meta ? {
                        appearanceSourceChars: person.meta.sourceChars,
                        appearanceLimit: person.meta.limit,
                        appearanceTruncated: Boolean(person.meta.truncated),
                        appearanceNoteChars: person.meta.noteChars || 0,
                        appearanceNoteTruncated: Boolean(person.meta.noteTruncated),
                    } : {}),
                };
            } else if (answer.standard) {
                note = standardPromptNote(answer.standard);
            }
        }
        const result = {
            faces: list.map(({ expression, prepared }) => ({
                expression,
                prompt: prepared.promptSpec.prompt,
                negative: prepared.promptSpec.negative,
                fit: prepared.promptSpec.fit ?? null,
                reference: Boolean(prepared.editReference),
            })),
            limits: limits ?? null,
            provider: status.provider || '',
            model: status.model || '',
            textOnly: !status.supportsEditing,
            promptHelper: status.provider === 'pixai' && settings.pixaiPromptHelper && settings.pixaiPromptHelper !== 'disable' ? String(settings.pixaiPromptHelper) : '',
            draft: written,
            note,
        };
        return key ? remember(key, result) : result;
    }

    /** Every Library and campaign drawing, newest attempt per face, with batch pauses shown on the drawing face too. */
    function listAll(root, campaignId) {
        // Newest first before the stable sort, so attempts made in the same millisecond still order correctly.
        const all = libQueue(root).jobs.map(publicLibJob).reverse();
        if (campaignId) {
            assertCampaignId(campaignId);
            for (const job of artQueue.listJobs(root, campaignId).jobs ?? []) {
                if (job.kind !== 'sprite') continue;
                all.push({ ...job, person: baseOfSlot(job.slot), paused: job.paused || artQueue.isGroupPaused(job.groupId) });
            }
        }
        all.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        const seen = new Set();
        return all.filter(job => {
            const face = job.expression ? `${job.person}|${job.expression}` : job.jobId;
            if (seen.has(face)) return false;
            seen.add(face);
            return true;
        });
    }

    async function jobs(accountRoot, { campaignId = '' } = {}) {
        const root = await ready(accountRoot);
        const list = listAll(root, campaignId);
        return { jobs: list, pending: list.filter(job => PENDING.has(job.status)).length };
    }

    function controlLibrary(root, groupId, action) {
        const queue = libQueue(root);
        const group = queue.jobs.filter(job => job.groupId === groupId);
        if (action === 'retry') {
            const failed = group.filter(job => job.status === 'failed');
            queue.jobs = queue.jobs.filter(job => !failed.includes(job));
            if (failed.length) {
                const first = failed[0];
                forgetFailedAnswer(first.writer);
                return enqueueLibrary(root, first.target, failed.map(job => job.expression), {
                    details: first.details, chromaKey: first.chromaKey, cutout: first.cutout, usePixaiRef: first.usePixaiRef, prompts: first.prompts, writer: first.writer,
                }, groupId);
            }
            return { accepted: true, groupId, jobs: [] };
        }
        for (const job of group) {
            if (action === 'pause' && PENDING.has(job.status)) job.paused = true;
            if (action === 'resume') job.paused = false;
            if (action === 'cancel' && PENDING.has(job.status)) {
                job.status = 'cancelled';
                job.controller.abort();
            }
        }
        if (action === 'resume' && group.some(job => job.status === 'queued')) void drainLibrary(root);
        return { accepted: true, groupId, jobs: group.map(publicLibJob) };
    }

    /**
     * Controls one batch by `groupId`, or every batch of one `person` at once, so
     * the single status a person shows always matches what the buttons change.
     * A drawing outside any batch (opening art, an outfit) can only be cancelled.
     */
    async function control(accountRoot, { campaignId = '', groupId = '', person = '', action = '' } = {}) {
        const root = await ready(accountRoot);
        if (!['pause', 'resume', 'cancel', 'retry'].includes(action)) throw new StoreError(400, 'bad_action', 'That job action is not valid.');
        const one = id => {
            if (String(id).startsWith('bklib_')) return controlLibrary(root, id, action);
            assertCampaignId(campaignId);
            return artQueue.controlGroup(root, campaignId, id, action);
        };
        if (!person) return one(groupId);
        const mine = listAll(root, campaignId).filter(job => job.person === person
            && (action === 'retry' ? job.status === 'failed' : PENDING.has(job.status)));
        const results = [];
        for (const id of new Set(mine.map(job => job.groupId).filter(Boolean))) results.push(await one(id));
        if (action === 'cancel') {
            for (const job of mine.filter(item => !item.groupId)) results.push(artQueue.cancelJob(root, campaignId, job.jobId));
        }
        return { accepted: true, person, count: results.length };
    }

    async function upload(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const face = cleanFaces([body.expression])[0];
        const cutout = body.cutout !== false;
        const campaignId = campaignOf(body);
        if (!campaignId) {
            const target = cleanTarget(body.target);
            const { buffer, mime } = decodeUploadPayload(body.data);
            const encoded = await cleanAndEncodeSpriteWebp(buffer, { removeBackground: cutout, forceCutout: cutout, declaredMime: mime });
            return putLibraryFace(root, { ...target, face, ...encoded, source: 'upload' });
        }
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

    /**
     * Clears one face (`expression`) or several (`expressions`) of one person in one
     * sprite set: a Library set (its own outfit or Scenario Note key) or one
     * campaign's assigned slots. Clearing marks each face written, so a drawing
     * still waiting or in progress for it is superseded and never lands.
     * Downloaded and built-in art is never touched: a cleared campaign slot
     * falls back to it. Each face succeeds or fails on its own, and the result
     * lists both.
     */
    async function clear(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const faces = cleanFaces(Array.isArray(body.expressions) ? body.expressions : [body.expression]);
        const campaignId = campaignOf(body);
        const cleared = [];
        const failed = [];
        if (!campaignId) {
            const target = cleanTarget(body.target);
            for (const face of faces) {
                try {
                    await clearLibraryFace(root, target.kind, target.owner, target.outfit || '', face);
                    cleared.push(face);
                } catch {
                    failed.push(face);
                }
            }
            return { ok: !failed.length, key: targetLibraryKey(target), cleared, failed };
        }
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        await withCampaignLock(root, campaignId, async () => {
            for (const face of faces) {
                try {
                    await assignCampaignSlot(root, campaignId, { slot: faceSlot(base, face), assetId: null });
                    cleared.push(face);
                } catch {
                    failed.push(face);
                }
            }
        });
        publishFresh(root, campaignId);
        return { ok: !failed.length, cleared, failed };
    }

    const describeCopy = ({ copied, unchanged, unavailable }, verb) => [
        `${verb} ${copied} expression${copied === 1 ? '' : 's'}`,
        unchanged ? `${unchanged} already matched` : '',
        unavailable.length ? `${unavailable.length} unavailable` : '',
    ].filter(Boolean).join(', ') + '.';

    // Save to Library copies a campaign set out; Use this set copies a Library set in.
    async function library(accountRoot, body = {}) {
        const root = await ready(accountRoot);
        const campaignId = body.campaignId;
        assertCampaignId(campaignId);
        const base = cleanBase(body.target?.base);
        const target = cleanTarget({ ...body.target?.lib, name: body.target?.name });
        if (body.action === 'save') {
            // Read the whole set in one tick under the campaign lock, then publish it with one Library index write.
            const { faces: all, unavailable } = await withCampaignLock(root, campaignId, () => readCampaignFaces(root, campaignId, base));
            // A note set keeps only its own faces; expressions still borrowed from Default stay in Default.
            let faces = all;
            if (base === 'pc' && target.noteId) {
                const loaded = loadCampaign(root, campaignId);
                const sources = readPersona(loaded.dir)?.spriteSet?.faces ?? {};
                const assets = loaded.state?.assets ?? {};
                faces = all.filter(({ face }) => !(sources[face]?.sourceVariant === 'default' && assets[faceSlot('pc', face)]?.source === 'library'));
            }
            if (!faces.length) throw new StoreError(404, 'not_found', 'This person has no campaign pictures to save yet.');
            const saved = await putLibraryFaces(root, { ...target, faces, source: 'qig' });
            const result = { copied: saved.saved.length, unchanged: saved.unchanged.length, unavailable };
            return { ok: true, saved: result.copied, ...result, message: describeCopy(result, 'Saved') };
        }
        if (body.action !== 'use') throw new StoreError(400, 'bad_action', 'That Library action is not valid.');
        if (base === 'pc' && target.kind === 'persona' && body.spriteChoice) {
            const choice = cleanSpriteChoice(body.spriteChoice);
            const result = await withCampaignLock(root, campaignId, () => {
                if (isFenced(root, campaignId)) throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
                assertWritableCampaign(root, campaignId);
                return applyPersonaSprites(root, campaignId, choice, { overwrite: true, strict: true });
            });
            publishFresh(root, campaignId);
            return { ok: true, ...result, message: `Using ${result.label} sprites. ${describeCopy(result, 'Copied')}` };
        }
        const result = await withCampaignLock(root, campaignId, () => {
            if (isFenced(root, campaignId)) throw new StoreError(409, 'campaign_fenced', 'This campaign is closing or being removed.');
            assertWritableCampaign(root, campaignId);
            // The set and its pictures are read in the same tick as the copy, so a replacement cannot slip between them.
            const { set } = findLibrarySet(root, target.kind, target.owner, target.outfit || '');
            if (!set) throw new StoreError(404, 'not_found', 'This person has no Library set yet.');
            return copyLibrarySetToCampaign(root, campaignId, set, base, { overwrite: true, strict: true });
        });
        publishFresh(root, campaignId);
        return { ok: true, ...result, message: describeCopy(result, 'Copied') };
    }

    /**
     * Puts one Persona sprite set on stage: the chosen note's faces, each missing
     * expression from the Default set, and records the choice in persona.json.
     * Switching empties faces the previous set brought in that this one lacks.
     * Caller holds the campaign lock.
     */
    function applyPersonaSprites(root, campaignId, choice, { overwrite = false, strict = false } = {}) {
        const loaded = loadCampaign(root, campaignId);
        const persona = readPersona(loaded.dir);
        if (!persona?.personaId) throw new StoreError(404, 'not_found', 'This campaign has no Persona to dress.');
        const notes = persona.notes ?? [];
        if (choice.mode === 'note' && !notes.some(note => note.id === choice.noteId)) {
            throw new StoreError(400, 'bad_sprite_set', 'That Scenario Note is not part of this campaign.');
        }
        const resolved = resolvePersonaSprites(readLibrary(root).sets, persona.personaId, notes, choice);
        const assets = loaded.state?.assets ?? {};
        const clear = overwrite ? WORKSHOP_FACES.filter(face => assets[faceSlot('pc', face)]?.source === 'library') : [];
        const copied = copyLibrarySetToCampaign(root, campaignId, resolved.set, 'pc', { overwrite, strict, clear });
        writePersona(loaded.dir, { ...persona, spriteChoice: choice, spriteSet: spriteSetRecord(resolved) });
        return { ...copied, mode: resolved.mode, noteId: resolved.noteId, label: resolved.label };
    }

    /** Begin: copy Library sets for the Persona, GM and cast into the new campaign. Caller holds the lock. */
    function copyOnBegin(root, campaignId) {
        let copied = 0;
        let loaded;
        let sets;
        try {
            loaded = loadCampaign(root, campaignId);
            sets = readLibrary(root).sets;
        } catch (error) {
            console.warn('[boxes-and-kitties] Library copy on Begin skipped:', error?.message);
            return 0;
        }
        // Each person is best-effort on its own, so one broken set never skips the rest.
        const copy = (kind, owner, base) => {
            try {
                const set = owner ? sets[libraryKey(kind, owner)] : null;
                if (set) copied += copyLibrarySetToCampaign(root, campaignId, set, base).copied;
            } catch (error) {
                console.warn(`[boxes-and-kitties] Library copy on Begin skipped ${base}:`, error?.message);
            }
        };
        let persona = null;
        let cast = [];
        try {
            persona = readPersona(loaded.dir);
            cast = readCampaignCast(loaded.dir)?.members ?? [];
        } catch { /* copy whatever can be read */ }
        if (persona?.personaId) {
            try {
                copied += applyPersonaSprites(root, campaignId, cleanSpriteChoice(persona.spriteChoice)).copied;
            } catch (error) {
                console.warn('[boxes-and-kitties] Library copy on Begin skipped pc:', error?.message);
            }
        }
        copy('gm', loaded.campaign?.frozen?.gm?.id, 'gm');
        for (const member of cast) {
            if (member.avatar && /^[a-z0-9_-]{1,48}$/.test(member.id)) copy('character', member.avatar, `cast:${member.id}`);
        }
        return copied;
    }

    /** Queue hook: new campaign cast sprites also land in the account Library, unless that face changed since the request. */
    async function autoSave(root, { library: lib, expression, encoded, since, looks = null }) {
        if (!lib || lib.kind === 'foe' || !encoded?.bytes || !FACE_SET.has(expression || 'neutral')) return null;
        return putLibraryFace(root, { ...lib, face: expression || 'neutral', ...encoded, looks, source: 'qig', since });
    }

    async function libraryAsset(accountRoot, assetId) {
        const root = await ready(accountRoot);
        return readLibraryObject(root, assetId);
    }

    function cancelAccount(root) {
        if (!root) return { cancelled: 0, settled: [] };
        const queue = libraryQueues.get(root);
        if (!queue) return { cancelled: 0, settled: [] };
        queue.generation += 1;
        let cancelled = 0;
        for (const job of queue.jobs) {
            if (PENDING.has(job.status)) {
                cancelled += 1;
                job.status = 'cancelled';
                job.paused = false;
                job.controller?.abort();
            }
        }
        queue.jobs = [];
        return { cancelled, settled: queue.drainingPromise ? [queue.drainingPromise] : [] };
    }

    return Object.freeze({ roster, generate: (accountRoot, body) => generate(accountRoot, body), preview, jobs, control, upload, clear, library, copyOnBegin, autoSave, libraryAsset, exportPlan, cancelAccount });
}
