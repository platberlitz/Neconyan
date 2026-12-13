import fs from 'node:fs';

import { readJson, writeJsonAtomic } from './files.js';
import { campaignLookPath, campaignColoursPath } from './paths.js';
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
    if (!data || !data.colours) return null;
    return {
        colours: data.colours,
        updatedAt: data.updatedAt ?? null,
    };
}

export async function writeCampaignColours(root, familyId, colours) {
    return withFamilyLock(root, familyId, () => {
        const file = campaignColoursPath(root, familyId);
        if (colours === null || colours === undefined) {
            fs.rmSync(file, { force: true });
            return { colours: null, updatedAt: null };
        }
        const record = {
            schema: APPEARANCE_SCHEMA,
            colours,
            updatedAt: new Date().toISOString(),
        };
        writeJsonAtomic(file, record);
        return { colours: record.colours, updatedAt: record.updatedAt };
    });
}
