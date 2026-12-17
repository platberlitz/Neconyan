import fs from 'node:fs';

import {
    applyAssignmentsPatch,
    normaliseAssignments,
} from '../../../public/scripts/boxes-and-kitties/shared/audio-assign.js';
import { readJson, writeJsonAtomic } from './files.js';
import { campaignAudioPath, campaignLookPath, campaignColoursPath } from './paths.js';
import { withFamilyLock } from './saves.js';

export const APPEARANCE_SCHEMA = 'bk.appearance/1';

export function readCampaignLook(root, familyId) {
    const file = campaignLookPath(root, familyId);
    const data = readJson(file, APPEARANCE_SCHEMA, { optional: true });
    if (!data || !data.ui) return null;
    return {
        ui: data.ui,
        updatedAt: data.updatedAt ?? null,
    };
}

export async function writeCampaignLook(root, familyId, ui) {
    return withFamilyLock(root, familyId, () => {
        const file = campaignLookPath(root, familyId);
        if (ui === null || ui === undefined) {
            fs.rmSync(file, { force: true });
            return { ui: null, updatedAt: null };
        }
        const record = {
            schema: APPEARANCE_SCHEMA,
            ui,
            updatedAt: new Date().toISOString(),
        };
        writeJsonAtomic(file, record);
        return { ui: record.ui, updatedAt: record.updatedAt };
    });
}

export function readCampaignColours(root, familyId) {
    const file = campaignColoursPath(root, familyId);
    const data = readJson(file, APPEARANCE_SCHEMA, { optional: true });
    if (!data || !data.colours || typeof data.colours !== 'object') {
        return { revision: 0, entries: {}, updatedAt: null };
    }
    return {
        revision: Number.isInteger(data.revision) && data.revision >= 0 ? data.revision : 0,
        entries: data.colours,
        updatedAt: data.updatedAt ?? null,
    };
}

export function pageCampaignColours(entries, { cursor = '', limit = 50 } = {}) {
    const keys = Object.keys(entries || {}).sort();
    const boundedLimit = Math.max(1, Math.min(200, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 50));
    let startIndex = 0;
    if (cursor && typeof cursor === 'string') {
        const idx = keys.findIndex((k) => k > cursor);
        startIndex = idx === -1 ? keys.length : idx;
    }
    const slice = keys.slice(startIndex, startIndex + boundedLimit);
    const items = slice.map((key) => ({ key, ...entries[key] }));
    const nextCursor = startIndex + slice.length < keys.length ? slice[slice.length - 1] : null;
    return { items, nextCursor, total: keys.length };
}

export async function updateCampaignColours(root, familyId, {
    revision = null,
    changes = [],
    resetAll = false,
    preserveLocked = true,
} = {}) {
    return withFamilyLock(root, familyId, () => {
        const file = campaignColoursPath(root, familyId);
        const current = readCampaignColours(root, familyId);
        if (revision !== null && revision !== undefined && Number(revision) !== current.revision) {
            return {
                conflict: true,
                revision: current.revision,
                entries: current.entries,
                updatedAt: current.updatedAt,
            };
        }
        const next = { ...current.entries };
        if (resetAll) {
            for (const key of Object.keys(next)) {
                if (preserveLocked && next[key]?.locked) continue;
                delete next[key];
            }
        }
        for (const change of changes) {
            if (change.reset) {
                delete next[change.key];
                continue;
            }
            const prior = next[change.key] || {};
            const merged = {
                ...prior,
                ...(change.baseColour !== undefined ? { baseColour: change.baseColour } : {}),
                ...(change.keep !== undefined ? { keep: Boolean(change.keep) } : {}),
                ...(change.locked !== undefined ? { locked: Boolean(change.locked) } : {}),
                ...(change.name !== undefined ? { name: change.name } : {}),
            };
            if (!merged.baseColour && !merged.keep && !merged.locked) {
                delete next[change.key];
            } else {
                next[change.key] = merged;
            }
        }
        const nextRevision = current.revision + 1;
        const record = {
            schema: APPEARANCE_SCHEMA,
            revision: nextRevision,
            colours: next,
            updatedAt: new Date().toISOString(),
        };
        writeJsonAtomic(file, record);
        return {
            conflict: false,
            revision: nextRevision,
            entries: next,
            updatedAt: record.updatedAt,
        };
    });
}

/** Campaign audio overrides: { revision, music, sfx } slots that refer to Library ids. */
export function readCampaignAudio(root, familyId) {
    const data = readJson(campaignAudioPath(root, familyId), APPEARANCE_SCHEMA, { optional: true });
    return {
        revision: Number.isInteger(data?.revision) && data.revision >= 0 ? data.revision : 0,
        ...normaliseAssignments(data?.audio),
        updatedAt: data?.updatedAt ?? null,
    };
}

export async function updateCampaignAudio(root, familyId, revision, patch, { resetAll = false } = {}) {
    return withFamilyLock(root, familyId, () => {
        const current = readCampaignAudio(root, familyId);
        if (Number(revision) !== current.revision) return { conflict: true, ...current };
        const audio = resetAll ? normaliseAssignments(null) : applyAssignmentsPatch(current, patch);
        const record = {
            schema: APPEARANCE_SCHEMA,
            revision: current.revision + 1,
            audio,
            updatedAt: new Date().toISOString(),
        };
        writeJsonAtomic(campaignAudioPath(root, familyId), record);
        return { conflict: false, revision: record.revision, ...audio, updatedAt: record.updatedAt };
    });
}
