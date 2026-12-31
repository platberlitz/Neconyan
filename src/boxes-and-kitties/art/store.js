import fs from 'node:fs';
import path from 'node:path';
import { canonicalNpcName } from '../../../public/scripts/boxes-and-kitties/shared/display-names.js';

import { clone } from '../rules/canonical.js';
import { commitEvents, loadCampaign, readPersona, readWorld } from '../store/campaign-store.js';
import { exists, readJson, writeFileAtomic, writeJsonAtomic } from '../store/files.js';
import {
    StoreError,
    archiveDir,
    assertCampaignId,
    assertInside,
    campaignAsset,
    campaignDir,
    newId,
} from '../store/paths.js';
import { readArchive } from '../store/seal.js';
import { readRegister } from '../store/register.js';
import { markWritten, slotKey } from './revisions.js';

export const ASSETS_MANIFEST_SCHEMA = 'bk-assets/1';
export const ASSET_ID_PATTERN = /^[a-z0-9-]{4,36}$/;
export const CANONICAL_GM_EXPRESSIONS = Object.freeze([
    'neutral', 'pleased', 'smug', 'flustered', 'worried', 'shocked',
    'wince', 'grim', 'laughing', 'thinking', 'proud', 'mourning',
]);
export const CANONICAL_PERSONA_EXPRESSIONS = CANONICAL_GM_EXPRESSIONS;
export const GM_COMBAT_SLOTS = Object.freeze(['combat-ready', 'combat-struck']);
export const GM_EXPRESSION_ALIASES = Object.freeze({
    dramatic: 'shocked',
    mischievous: 'smug',
    battle: 'combat-ready',
});
export const GM_EXPRESSIONS = Object.freeze([
    'default',
    ...CANONICAL_GM_EXPRESSIONS,
    ...GM_COMBAT_SLOTS,
    ...Object.keys(GM_EXPRESSION_ALIASES),
]);
// Workshop face order: Core 6 first, then the rest of the 14.
export const WORKSHOP_FACES = Object.freeze([
    'neutral', 'pleased', 'worried', 'grim', 'smug', 'shocked',
    'flustered', 'wince', 'laughing', 'thinking', 'proud', 'mourning',
    ...GM_COMBAT_SLOTS,
]);
export const CORE_FACES = Object.freeze(WORKSHOP_FACES.slice(0, 6));
const GM_EXPRESSION_SET = new Set(GM_EXPRESSIONS);
const PERSONA_EXPRESSION_SET = new Set(WORKSHOP_FACES);
const SLOT_KEY_PATTERN = /^[a-z0-9_-]{1,48}$/;
const ASSET_SOURCES = new Set(['qig', 'upload', 'library']);
const assetSource = value => (ASSET_SOURCES.has(value) ? value : 'upload');

export function assertAssetId(assetId) {
    if (typeof assetId !== 'string' || !ASSET_ID_PATTERN.test(assetId)) {
        throw new StoreError(400, 'bad_id', 'That asset id is not valid.');
    }
    return assetId;
}

export function clampFocal(value, fallback = 50) {
    if (value === undefined || value === null || value === '') return fallback;
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(100, Math.round(num)));
}

export function validateSlot(slot) {
    if (typeof slot !== 'string' || !slot) {
        throw new StoreError(400, 'bad_slot', 'Choose a background or sprite slot.');
    }
    if (slot === 'scene') return { slot, group: 'scene', key: 'scene', kind: 'background' };
    const idx = slot.indexOf(':');
    if (idx <= 0) {
        throw new StoreError(400, 'bad_slot', 'That artwork slot is not valid.');
    }
    const group = slot.slice(0, idx);
    const key = slot.slice(idx + 1);
    if (group === 'location') {
        if (!SLOT_KEY_PATTERN.test(key)) throw new StoreError(400, 'bad_slot', 'That location slot is not valid.');
        return { slot, group, key, kind: 'background' };
    }
    if (group === 'gm') {
        if (!GM_EXPRESSION_SET.has(key)) throw new StoreError(400, 'bad_slot', 'That narrator expression slot is not valid.');
        return { slot, group, key, kind: 'sprite' };
    }
    if (group === 'pc') {
        if (!PERSONA_EXPRESSION_SET.has(key)) throw new StoreError(400, 'bad_slot', 'That Persona expression slot is not valid.');
        return { slot, group, key, kind: 'sprite' };
    }
    if (group === 'party' || group === 'cast' || group === 'enemy') {
        // `cast:<id>` is the base (neutral) sprite; `cast:<id>:<face>` holds one expression.
        const [actorId, face, extra] = key.split(':');
        if (extra !== undefined || !SLOT_KEY_PATTERN.test(actorId) || (face !== undefined && (face === 'neutral' || !PERSONA_EXPRESSION_SET.has(face)))) {
            throw new StoreError(400, 'bad_slot', 'That character slot is not valid.');
        }
        return { slot, group, key, kind: 'sprite', actorId, face: face || 'neutral' };
    }
    throw new StoreError(400, 'bad_slot', 'That artwork slot is not valid.');
}

/** The one actor a slot's picture belongs to: `gm:<id>`, `cast:<id>`, `party:<id>`, `enemy:<id>`, `pc`, `location:<id>` or `scene`. */
export function subjectIdForSlot(slot, gmId = '') {
    const parsed = typeof slot === 'string' ? validateSlot(slot) : slot;
    if (parsed.group === 'scene') return 'scene';
    if (parsed.group === 'gm') return `gm:${String(gmId || '').trim() || 'gm'}`;
    if (parsed.group === 'pc') return 'pc';
    if (parsed.group === 'location') return `location:${parsed.key}`;
    return `${parsed.group}:${parsed.actorId}`;
}

/** Bundled House GMs (Beau, Bella, Mecha-Kris) wear their official art unless a person picks otherwise. */
export function isBundledGm(gm) {
    return gm?.kind === 'bundled' || gm?.kind === 'house';
}

export function campaignAssetUrl(campaignId, assetId) {
    return `api/boxes-and-kitties/campaigns/${assertCampaignId(campaignId)}/assets/${assertAssetId(assetId)}`;
}

/**
 * Points every campaign-owned artwork slot at this run's own copy. A run that
 * continues from a save carries the slots of the run it was saved from.
 */
export function rebaseAssetSlots(assets, campaignId) {
    if (!assets || typeof assets !== 'object') return assets;
    let out = null;
    for (const [slot, asset] of Object.entries(assets)) {
        if (!asset?.assetId || typeof asset.url !== 'string' || !asset.url.startsWith('api/boxes-and-kitties/campaigns/')) continue;
        let url;
        try {
            url = campaignAssetUrl(campaignId, asset.assetId);
        } catch {
            continue;
        }
        if (url === asset.url) continue;
        out ??= { ...assets };
        out[slot] = { ...asset, url };
    }
    return out ?? assets;
}

function assertNotRemoved(root, id) {
    const row = readRegister(root)?.campaigns?.[id];
    if (row?.status === 'removed' || row?.removedFromDevice === true) {
        throw new StoreError(410, 'campaign_removed', 'That campaign was removed from this device.');
    }
}

export function resolveCampaignOrArchiveDir(root, id) {
    assertCampaignId(id);
    assertNotRemoved(root, id);
    const live = campaignDir(root, id);
    if (exists(live)) return { dir: live, archived: false };
    const sealed = archiveDir(root, id);
    if (exists(sealed)) return { dir: sealed, archived: true };
    throw new StoreError(404, 'not_found', 'That campaign does not exist.');
}

export function assertWritableCampaign(root, id) {
    assertCampaignId(id);
    assertNotRemoved(root, id);
    const sealed = archiveDir(root, id);
    if (exists(sealed)) {
        throw new StoreError(409, 'campaign_archived', 'Archived campaigns are read-only and cannot change artwork.');
    }
    const live = campaignDir(root, id);
    if (!exists(live)) {
        throw new StoreError(404, 'not_found', 'That campaign does not exist.');
    }
    if (exists(path.join(live, 'campaign.json'))) {
        const loaded = loadCampaign(root, id);
        if (loaded.state?.status && loaded.state.status !== 'active') {
            throw new StoreError(409, 'campaign_archived', 'Archived campaigns are read-only and cannot change artwork.');
        }
    }
    return live;
}

function manifestPath(dir) {
    return assertInside(dir, path.join(dir, 'assets', 'manifest.json'));
}

export function readAssetManifest(dir) {
    const data = readJson(manifestPath(dir), ASSETS_MANIFEST_SCHEMA, { optional: true });
    if (!data || typeof data.items !== 'object' || !data.items) {
        return { schema: ASSETS_MANIFEST_SCHEMA, items: {} };
    }
    return { schema: ASSETS_MANIFEST_SCHEMA, items: clone(data.items) };
}

export function writeAssetManifest(dir, manifest) {
    writeJsonAtomic(manifestPath(dir), {
        schema: ASSETS_MANIFEST_SCHEMA,
        items: manifest.items ?? {},
    });
}

function normaliseOutfitGroup(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const groupId = String(raw.groupId ?? '').trim().slice(0, 64);
    const gmId = String(raw.gmId ?? '').trim().slice(0, 64);
    const genre = String(raw.genre ?? '').trim().slice(0, 64);
    const expression = String(raw.expression ?? 'neutral').trim().toLowerCase().slice(0, 24);
    if (!groupId || !gmId || !genre) return null;
    return {
        groupId,
        gmId,
        genre,
        expression: /^[a-z][a-z-]{0,23}$/.test(expression) ? expression : 'neutral',
        wearing: typeof raw.wearing === 'string' && raw.wearing.trim()
            ? raw.wearing.trim().slice(0, 240)
            : null,
    };
}

function normaliseMoment(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.key !== 'string' || !/^[a-z0-9-]{1,48}$/.test(raw.key)) return null;
    return { key: raw.key, kind: String(raw.kind || '').slice(0, 24) };
}

export function publicAssetRecord(campaignId, item) {
    if (!item || typeof item !== 'object') return null;
    const outfitGroup = normaliseOutfitGroup(item.outfitGroup);
    const moment = normaliseMoment(item.moment);
    return {
        id: item.id,
        url: campaignAssetUrl(campaignId, item.id),
        kind: item.kind === 'sprite' ? 'sprite' : 'background',
        source: assetSource(item.source),
        label: String(item.label || '').slice(0, 120),
        prompt: item.prompt ? String(item.prompt).slice(0, 600) : null,
        model: item.model ? String(item.model).slice(0, 120) : null,
        provider: item.provider ? String(item.provider).slice(0, 64) : null,
        editReferenceId: item.editReferenceId ?? null,
        cutout: Boolean(item.cutout),
        auto: Boolean(item.auto),
        ...(outfitGroup ? { outfitGroup } : {}),
        ...(moment ? { moment } : {}),
        focalX: clampFocal(item.focalX, 50),
        focalY: clampFocal(item.focalY, 50),
        focal: { x: clampFocal(item.focalX, 50), y: clampFocal(item.focalY, 50) },
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        bytes: Number(item.bytes) || 0,
        mime: 'image/webp',
        sha256: String(item.sha256 || ''),
        createdAt: item.createdAt || null,
        provenance: {
            source: assetSource(item.source),
            kind: item.kind === 'sprite' ? 'sprite' : 'background',
            prompt: item.prompt ? String(item.prompt).slice(0, 600) : null,
            provider: item.provider ? String(item.provider).slice(0, 64) : null,
            model: item.model ? String(item.model).slice(0, 120) : null,
            editReferenceId: item.editReferenceId ?? null,
            referenceAssetId: item.editReferenceId ?? null,
            sha256: String(item.sha256 || ''),
            createdAt: item.createdAt || null,
        },
    };
}

export function createAssetId(prefix = 'upl') {
    const clean = prefix === 'qig' || prefix === 'lib' ? prefix : 'upl';
    return `${clean}-${newId().slice(0, 12)}`;
}

// Which model wrote the prompt and what it cost, or why the standard one was used.
function normaliseWriter(raw) {
    if (raw?.standard) return { standard: String(raw.standard).slice(0, 240) };
    if (!raw?.model) return null;
    const count = value => Math.max(0, Math.floor(Number(value) || 0));
    return { model: String(raw.model).slice(0, 120), requests: count(raw.requests), tokensIn: count(raw.tokensIn), tokensOut: count(raw.tokensOut) };
}

/** The written look of a person, kept so the next picture describes them in the same words. */
export function normaliseLook(raw) {
    return { name: String(raw?.name ?? '').slice(0, 80), key: String(raw?.key ?? '').slice(0, 64), text: String(raw?.text ?? '').slice(0, 600) };
}

export function saveCampaignAsset(root, id, {
    prefix = 'upl',
    kind = 'background',
    source = 'upload',
    bytes,
    width = 0,
    height = 0,
    sha256 = '',
    label = '',
    prompt = null,
    model = null,
    provider = null,
    editReferenceId = null,
    cutout = false,
    auto = false,
    outfitGroup = null,
    moment = null,
    writer = null,
    looks = null,
    focalX = 50,
    focalY = 50,
} = {}) {
    const dir = assertWritableCampaign(root, id);
    const assetId = createAssetId(prefix);
    const fileName = `${assetId}.webp`;
    const filePath = campaignAsset(dir, fileName);
    writeFileAtomic(filePath, bytes);

    const manifest = readAssetManifest(dir);
    const cleanOutfitGroup = normaliseOutfitGroup(outfitGroup);
    const entry = {
        id: assetId,
        file: fileName,
        kind: kind === 'sprite' ? 'sprite' : 'background',
        source: assetSource(source),
        label: String(label || (kind === 'sprite' ? 'Custom sprite' : 'Custom background')).trim().slice(0, 120),
        prompt: prompt ? String(prompt).slice(0, 600) : null,
        model: model ? String(model).slice(0, 120) : null,
        provider: provider ? String(provider).slice(0, 64) : null,
        editReferenceId: editReferenceId ? assertAssetId(editReferenceId) : null,
        cutout: Boolean(cutout),
        auto: Boolean(auto),
        ...(cleanOutfitGroup ? { outfitGroup: cleanOutfitGroup } : {}),
        ...(normaliseMoment(moment) ? { moment: normaliseMoment(moment) } : {}),
        ...(normaliseWriter(writer) ? { writer: normaliseWriter(writer) } : {}),
        ...(looks?.length ? { looks: looks.slice(0, 4).map(normaliseLook) } : {}),
        focalX: clampFocal(focalX, 50),
        focalY: clampFocal(focalY, 50),
        width: Number(width) || 0,
        height: Number(height) || 0,
        bytes: Buffer.isBuffer(bytes) ? bytes.length : Number(bytes?.length) || 0,
        sha256: String(sha256 || ''),
        createdAt: new Date().toISOString(),
    };
    manifest.items[assetId] = entry;
    writeAssetManifest(dir, manifest);
    return publicAssetRecord(id, entry);
}

export function updateCampaignAssetBytes(root, id, assetId, { bytes, width, height, sha256, cutout }) {
    const dir = assertWritableCampaign(root, id);
    assertAssetId(assetId);
    const manifest = readAssetManifest(dir);
    const existing = manifest.items[assetId];
    if (!existing) {
        throw new StoreError(404, 'asset_not_found', 'That artwork asset does not exist.');
    }
    const filePath = campaignAsset(dir, existing.file || `${assetId}.webp`);
    writeFileAtomic(filePath, bytes);
    const updated = {
        ...existing,
        width: Number(width) || existing.width,
        height: Number(height) || existing.height,
        bytes: bytes.length,
        sha256: String(sha256 || existing.sha256),
        cutout: cutout === undefined ? existing.cutout : Boolean(cutout),
        updatedAt: new Date().toISOString(),
    };
    manifest.items[assetId] = updated;
    writeAssetManifest(dir, manifest);
    return publicAssetRecord(id, updated);
}

export function readCampaignAssetById(root, id, assetId) {
    assertAssetId(assetId);
    const { dir, archived } = resolveCampaignOrArchiveDir(root, id);
    const filePath = campaignAsset(dir, `${assetId}.webp`);
    try {
        const bytes = fs.readFileSync(filePath);
        return { mime: 'image/webp', bytes, archived };
    } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
    }
}

export function describeAvailableSlots(campaign, world, state, persona = null) {
    const backgrounds = [
        { slot: 'scene', label: 'Current scene', kind: 'background' },
    ];
    const places = new Map((world?.sealed?.locations ?? []).map(entry => [entry.id, entry]));
    const visited = [...new Set([state?.scene?.location, ...(state?.visited ?? [])].filter(Boolean))];
    for (const locId of visited) {
        if (!SLOT_KEY_PATTERN.test(locId)) continue;
        const name = places.get(locId)?.name || locId;
        backgrounds.push({ slot: `location:${locId}`, label: `Place: ${name}`, kind: 'background' });
    }

    const pcName = String(persona?.name || state?.character?.name || '').trim();
    const pcPrefix = pcName && pcName.toLowerCase() !== 'my persona'
        ? `My Persona: ${pcName}`
        : 'My Persona';
    const gmName = campaign?.frozen?.gm?.displayName || 'Narrator';
    const sprites = [
        ...CANONICAL_PERSONA_EXPRESSIONS.map(expr => ({
            slot: `pc:${expr}`,
            label: `${pcPrefix} (${expr})`,
            kind: 'sprite',
            group: 'pc',
            expression: expr,
        })),
        { slot: 'gm:default', label: `${gmName} (default)`, kind: 'sprite', group: 'gm' },
        ...CANONICAL_GM_EXPRESSIONS.map(expr => ({
            slot: `gm:${expr}`,
            label: `${gmName} (${expr})`,
            kind: 'sprite',
            group: 'gm',
            expression: expr,
        })),
        { slot: 'gm:combat-ready', label: `${gmName} (combat ready)`, kind: 'sprite', group: 'gm' },
        { slot: 'gm:combat-struck', label: `${gmName} (combat struck)`, kind: 'sprite', group: 'gm' },
    ];

    const partyMembers = state?.party?.members ?? {};
    for (const memberId of [...(state?.party?.active ?? []), ...(state?.party?.reserve ?? [])]) {
        const member = partyMembers[memberId];
        if (!member || !SLOT_KEY_PATTERN.test(memberId)) continue;
        sprites.push({ slot: `party:${memberId}`, label: `Party: ${member.name || memberId}`, kind: 'sprite' });
    }

    const castMap = new Map((world?.sealed?.cast ?? []).map(entry => [entry.id, entry]));
    const seenCastSlots = new Set();
    const castIds = new Set([...(state?.met ?? []), ...(state?.scene?.npcsPresent ?? [])]);
    for (const npcId of castIds) {
        if (!SLOT_KEY_PATTERN.test(npcId) || seenCastSlots.has(npcId)) continue;
        const npc = castMap.get(npcId);
        const person = state?.register?.people?.[npcId];
        if (!npc && !person) continue;
        seenCastSlots.add(npcId);
        sprites.push({ slot: `cast:${npcId}`, label: `Cast: ${canonicalNpcName(person?.name, npc?.name, npcId)}`, kind: 'sprite' });
    }

    const battleActors = state?.battle?.actors && typeof state.battle.actors === 'object'
        ? Object.values(state.battle.actors)
        : [];
    for (const actor of battleActors) {
        if (!actor || (actor.side !== 'enemy' && actor.side !== 'foe') || !SLOT_KEY_PATTERN.test(String(actor.id || ''))) continue;
        sprites.push({ slot: `enemy:${actor.id}`, label: `Foe: ${actor.name || actor.id}`, kind: 'sprite' });
    }

    return { backgrounds, sprites };
}

export function listCampaignAssets(root, id) {
    const { dir, archived } = resolveCampaignOrArchiveDir(root, id);
    const manifest = readAssetManifest(dir);
    const items = Object.values(manifest.items)
        .map(item => publicAssetRecord(id, item))
        .filter(Boolean)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

    if (archived) {
        const archive = readArchive(root, id);
        return {
            campaignId: id,
            archived: true,
            assets: items,
            slots: clone(archive.chronicle?.assets ?? {}),
            availableSlots: { backgrounds: [], sprites: [] },
        };
    }

    const loaded = loadCampaign(root, id);
    const world = readWorld(loaded.dir);
    const persona = readPersona(loaded.dir);
    return {
        campaignId: id,
        archived: false,
        assets: items,
        slots: clone(loaded.state?.assets ?? {}),
        availableSlots: describeAvailableSlots(loaded.campaign, world, loaded.state, persona),
        persona: (() => {
            const avatarTag = String(persona?.sourceHashes?.avatar || persona?.portraitHash || '').replace(/[^a-z0-9._-]/gi, '').slice(0, 12);
            return {
                name: String(persona?.name || loaded.state?.character?.name || 'My Persona').trim() || 'My Persona',
                title: String(persona?.title || '').trim(),
                hasPortrait: Boolean(persona?.portrait),
                portraitUrl: persona?.portrait
                    ? `/api/boxes-and-kitties/campaigns/${encodeURIComponent(id)}/portrait${avatarTag ? `?v=${encodeURIComponent(avatarTag)}` : ''}`
                    : null,
            };
        })(),
    };
}

export function assignCampaignAssetSlot(root, id, item = {}) {
    const { rows, slots } = assignCampaignAssetSlots(root, id, [item]);
    return { slot: rows[0].slot, asset: rows[0].asset, slots };
}

/** Assigns several slots in one committed batch, so a copy is never half applied. */
export function assignCampaignAssetSlots(root, id, items) {
    const dir = assertWritableCampaign(root, id);
    const parsedSlots = items.map(item => validateSlot(item.slot));
    const loaded = loadCampaign(root, id);
    const manifest = readAssetManifest(dir);
    let manifestChanged = false;

    const rows = items.map(({ assetId = null, focalX, focalY, headTop, headH }, index) => {
        const parsed = parsedSlots[index];
        if (assetId === null || assetId === '') return { slot: parsed.slot, asset: null };
        assertAssetId(assetId);
        const entry = manifest.items[assetId];
        if (!entry) {
            throw new StoreError(404, 'asset_not_found', 'That artwork asset does not exist.');
        }
        const filePath = campaignAsset(dir, entry.file || `${assetId}.webp`);
        if (!exists(filePath)) {
            throw new StoreError(404, 'asset_not_found', 'That artwork file is missing.');
        }
        const fx = clampFocal(focalX, entry.focalX ?? 50);
        const fy = clampFocal(focalY, entry.focalY ?? 50);
        // A saved face box ('Frame the face') stays until a new one replaces it.
        // A face height of 0 is no new box, so the slot and the asset keep the saved one.
        const fresh = clampFocal(headH, null);
        const hh = fresh || entry.headH || null;
        const head = hh ? { headTop: fresh ? clampFocal(headTop, entry.headTop ?? 0) : (entry.headTop ?? 0), headH: hh } : {};
        if (fx !== entry.focalX || fy !== entry.focalY || head.headH !== entry.headH || head.headTop !== entry.headTop) {
            manifest.items[assetId] = { ...entry, focalX: fx, focalY: fy, ...head };
            manifestChanged = true;
        }
        return {
            slot: parsed.slot,
            asset: {
                assetId,
                url: campaignAssetUrl(id, assetId),
                kind: parsed.kind,
                source: assetSource(entry.source),
                focalX: fx,
                focalY: fy,
                ...head,
                cutout: Boolean(entry.cutout),
                label: entry.label || '',
                model: entry.model || null,
                sha256: entry.sha256 || '',
                createdAt: entry.createdAt || null,
                auto: Boolean(entry.auto),
                subjectId: subjectIdForSlot(parsed, loaded.campaign?.frozen?.gm?.id),
            },
        };
    });
    if (manifestChanged) writeAssetManifest(dir, manifest);

    const state = commitEvents(root, id, loaded.state, rows.map(row => ({
        type: 'asset.assigned',
        data: { slot: row.slot, asset: row.asset },
    })), { campaign: loaded.campaign });
    // A clear always counts, so an empty slot the person cleared stays empty.
    for (const row of rows) {
        if (!row.asset || loaded.state?.assets?.[row.slot]?.assetId !== row.asset.assetId) markWritten(slotKey(root, id, row.slot));
    }

    return { rows, slots: clone(state.assets ?? {}) };
}

export function deleteCampaignAsset(root, id, assetId) {
    const dir = assertWritableCampaign(root, id);
    assertAssetId(assetId);
    const manifest = readAssetManifest(dir);
    const entry = manifest.items[assetId];
    if (!entry) {
        throw new StoreError(404, 'asset_not_found', 'That artwork asset does not exist.');
    }
    const filePath = campaignAsset(dir, entry.file || `${assetId}.webp`);
    fs.rmSync(filePath, { force: true });
    delete manifest.items[assetId];
    writeAssetManifest(dir, manifest);

    const loaded = loadCampaign(root, id);
    const assignedSlots = loaded.state?.assets ?? {};
    const clears = Object.entries(assignedSlots)
        .filter(([, ref]) => ref && ref.assetId === assetId)
        .map(([slot]) => ({ type: 'asset.assigned', data: { slot, asset: null } }));
    let state = loaded.state;
    if (clears.length) {
        state = commitEvents(root, id, loaded.state, clears, { campaign: loaded.campaign });
        for (const item of clears) markWritten(slotKey(root, id, item.data.slot));
    }
    return {
        deleted: assetId,
        clearedSlots: clears.map(item => item.data.slot),
        slots: clone(state.assets ?? {}),
    };
}

/**
 * Overlays campaign-assigned custom or QIG artwork onto the resolved art pack
 * view and GM expression map without mutating sealed campaign terms.
 * When a managed GM outfit (`gmAppearance.overrideManualGm`) is active, manual
 * `gm:*` slot assignments stay parked in `state.assets` without leaking over
 * the elected outfit family.
 */
export function applyCampaignAssetOverrides({ state, art, gmSprites, gmAppearance = null, gm = null, assetsManifest = null }) {
    const slots = state?.assets ?? {};
    const location = state?.scene?.location;
    const baseArt = art ?? {};
    const useArtPacks = baseArt.useArtPacks !== false;
    const isAutoRef = (ref) => Boolean(ref && (ref.auto || assetsManifest?.items?.[ref.assetId]?.auto));
    const nextAssignedSlots = clone(slots);
    const pickBgSlot = (key) => {
        const ref = key ? slots[key] : null;
        if (!ref) return null;
        // Downloaded art pack backdrops win over automatic QIG drawings while
        // 'Use downloaded art' is on; manual uploads and manual drawings still win.
        if (useArtPacks && baseArt.sceneBgInstalled && !baseArt.sceneBgKeepsDrawing && isAutoRef(ref)) {
            delete nextAssignedSlots[key];
            return null;
        }
        return ref;
    };
    const locSlot = location ? pickBgSlot(`location:${location}`) : null;
    const sceneSlot = pickBgSlot('scene');
    const bgSlot = locSlot || sceneSlot || null;
    const baseFocal = baseArt.sceneBgFocal && typeof baseArt.sceneBgFocal === 'object'
        ? { x: clampFocal(baseArt.sceneBgFocal.x, 50), y: clampFocal(baseArt.sceneBgFocal.y, 50) }
        : { x: 50, y: 50 };
    const nextArt = {
        ...baseArt,
        sceneBgSource: bgSlot ? bgSlot.source : (baseArt.sceneBgSource || (baseArt.sceneBg ? 'pack' : 'none')),
        sceneBgAssetId: bgSlot ? bgSlot.assetId : (baseArt.sceneBgAssetId ?? null),
        sceneBgFocal: bgSlot
            ? { x: clampFocal(bgSlot.focalX, 50), y: clampFocal(bgSlot.focalY, 50) }
            : baseFocal,
        assignedSlots: nextAssignedSlots,
        actorSprites: { ...(baseArt.actorSprites ?? {}) },
        actorFocus: { ...(baseArt.actorFocus ?? {}) },
    };
    if (bgSlot?.url) {
        nextArt.sceneBg = bgSlot.url;
        nextArt.sceneBgUpright = null;
        nextArt.sceneBgInstalled = true;
    }

    const focusFromSlot = (ref) => ({
        x: clampFocal(ref?.focalX ?? ref?.focal?.x, 50),
        y: clampFocal(ref?.focalY ?? ref?.focal?.y, 20),
        framing: 'custom',
        ...(ref?.headH > 0 ? { headTop: clampFocal(ref.headTop, 0), headH: clampFocal(ref.headH, 20) } : {}),
    });

    const pcSprites = nextArt.actorSprites.pc && typeof nextArt.actorSprites.pc === 'object'
        ? { ...nextArt.actorSprites.pc }
        : {};
    for (const [slotKey, ref] of Object.entries(slots)) {
        if (!ref?.url) continue;
        if (slotKey.startsWith('pc:')) {
            const expr = slotKey.slice(3);
            if (PERSONA_EXPRESSION_SET.has(expr)) {
                pcSprites[expr] = ref.url;
                nextArt.actorSprites[slotKey] = ref.url;
                if (ref.focalX !== undefined || ref.focalY !== undefined || ref.focal) {
                    nextArt.actorFocus[slotKey] = focusFromSlot(ref);
                }
            }
            continue;
        }
        if (slotKey.startsWith('party:') || slotKey.startsWith('cast:') || slotKey.startsWith('enemy:')) {
            const parts = slotKey.split(':');
            const baseActorSlot = parts.length >= 2 ? `${parts[0]}:${parts[1]}` : slotKey;
            if (useArtPacks && baseArt.actorSprites?.[baseActorSlot] && isAutoRef(ref)) {
                delete nextArt.assignedSlots[slotKey];
                continue;
            }
            if (isAutoRef(ref) && nextArt.assignedSlots[slotKey]) {
                nextArt.assignedSlots[slotKey].auto = true;
            }
            nextArt.actorSprites[slotKey] = ref.url;
            if (ref.focalX !== undefined || ref.focalY !== undefined || ref.focal) {
                nextArt.actorFocus[slotKey] = focusFromSlot(ref);
            }
        }
    }
    if (Object.keys(pcSprites).length > 0) {
        nextArt.actorSprites.pc = pcSprites;
    }

    const nextSprites = { ...(gmSprites ?? {}) };
    // A `gm:*` picture shows only for this campaign's GM, and auto art never
    // replaces a bundled House GM's official sprites.
    const gmId = String(gm?.id || '').trim();
    const bundled = isBundledGm(gm);
    const gmSlot = (key) => {
        const ref = slots[key];
        if (!ref?.url) return null;
        if ((ref.subjectId && gmId && ref.subjectId !== `gm:${gmId}`)
            || (bundled && (ref.auto || assetsManifest?.items?.[ref.assetId]?.auto))) {
            delete nextArt.assignedSlots[key];
            return null;
        }
        return ref;
    };
    for (const key of Object.keys(slots)) if (key.startsWith('gm:')) gmSlot(key);
    if (gmAppearance?.overrideManualGm) {
        return { art: nextArt, gmSprites: nextSprites };
    }
    const shipped = new Set(bundled ? Object.keys(nextSprites).filter(expr => nextSprites[expr]) : []);
    const defaultGm = gmSlot('gm:default');
    const reverseAlias = new Map(Object.entries(GM_EXPRESSION_ALIASES).map(([alias, canonical]) => [canonical, alias]));

    for (const expr of CANONICAL_GM_EXPRESSIONS) {
        const specific = gmSlot(`gm:${expr}`);
        const aliasName = reverseAlias.get(expr);
        const aliased = aliasName ? gmSlot(`gm:${aliasName}`) : null;
        if (specific?.url) {
            nextSprites[expr] = specific.url;
            // The stage reads a saved face box ('Frame the face') through these keys.
            nextArt.actorSprites[`gm:${expr}`] = specific.url;
            nextArt.actorFocus[`gm:${expr}`] = focusFromSlot(specific);
        } else if (aliased?.url) {
            nextSprites[expr] = aliased.url;
        } else if (defaultGm?.url && !shipped.has(expr)) {
            nextSprites[expr] = defaultGm.url;
        }
    }
    for (const [alias, canonical] of Object.entries(GM_EXPRESSION_ALIASES)) {
        const specific = gmSlot(`gm:${alias}`);
        if (specific?.url) {
            nextSprites[alias] = specific.url;
        } else if (nextSprites[canonical]) {
            nextSprites[alias] = nextSprites[canonical];
        }
    }

    const readySlot = gmSlot('gm:combat-ready') || gmSlot('gm:battle');
    const struckSlot = gmSlot('gm:combat-struck');
    const readyOverride = readySlot?.url || null;
    const struckOverride = struckSlot?.url || null;
    if (readyOverride) {
        nextSprites['combat-ready'] = readyOverride;
        nextArt.actorSprites['gm:combat-ready'] = readyOverride;
        if (readySlot.focalX !== undefined || readySlot.focalY !== undefined || readySlot.focal) {
            nextArt.actorFocus['gm:combat-ready'] = focusFromSlot(readySlot);
        }
    }
    if (struckOverride) {
        nextSprites['combat-struck'] = struckOverride;
        nextArt.actorSprites['gm:combat-struck'] = struckOverride;
        if (struckSlot.focalX !== undefined || struckSlot.focalY !== undefined || struckSlot.focal) {
            nextArt.actorFocus['gm:combat-struck'] = focusFromSlot(struckSlot);
        }
    }
    if (readyOverride || struckOverride) {
        const existingBattle = nextArt.battleSprites ? { ...nextArt.battleSprites } : { boss: null, foes: [], allies: [], gmCombat: null };
        existingBattle.gmCombat = {
            ready: readyOverride || existingBattle.gmCombat?.ready || null,
            struck: struckOverride || existingBattle.gmCombat?.struck || null,
        };
        nextArt.battleSprites = existingBattle;
    }

    return { art: nextArt, gmSprites: nextSprites };
}
