// The character sheet a setup is drafting (plan 8.4), beside its powers in
// drafts/<id>/sheet.json. It has an id and a revision, as a powers draft
// does, so a reload or a second device finds it. Nothing here is part of a
// campaign until Begin checks it again.

import fs from 'node:fs';
import path from 'node:path';

import { readJson, writeJsonAtomic } from './files.js';
import { draftDir } from './paths.js';

export const SHEET_DRAFT_SCHEMA = 'bk.sheet-draft/1';

export function readDraftSheet(root, id) {
    return readJson(path.join(draftDir(root, id), 'sheet.json'), SHEET_DRAFT_SCHEMA, { optional: true });
}

export function writeDraftSheet(root, id, sheet) {
    const dir = draftDir(root, id);
    fs.mkdirSync(dir, { recursive: true });
    const saved = { ...sheet, schema: SHEET_DRAFT_SCHEMA };
    writeJsonAtomic(path.join(dir, 'sheet.json'), saved);
    return saved;
}
