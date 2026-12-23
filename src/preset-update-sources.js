import fs from 'node:fs';
import path from 'node:path';

import { buildManifest, composeUpdateMaps } from '../public/scripts/preset-update.js';
import { serverDirectory } from './server-directory.js';

const CONTENT_ROOT = path.join(serverDirectory, 'default/content');

function readJson(root, file) {
    const target = path.resolve(root, file);
    if (!target.startsWith(path.resolve(root) + path.sep)) return null;
    try {
        return JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Could not read ${file}`, error);
        return null;
    }
}

function readFamilies(root) {
    const families = readJson(root, 'preset-families.json')?.families;
    return Array.isArray(families) ? families : [];
}

/**
 * Describes every shipped preset version, archived ones included, without their texts.
 * @param {string} [root] Folder holding preset-families.json
 */
export function getPresetUpdateManifest(root = CONTENT_ROOT) {
    return buildManifest(readFamilies(root).map(family => ({
        ...family,
        versions: family.versions
            .map(entry => ({ ...entry, preset: readJson(root, entry.file) }))
            .filter(entry => entry.preset),
    })));
}

/**
 * Reads what one update needs: the original of the copy (null when unknown), the new version and the prompt mapping.
 * @param {string} familyId Family id from the record
 * @param {string|null} from Version the copy is based on
 * @param {string} [root] Folder holding preset-families.json
 */
export function getPresetUpdateSources(familyId, from, root = CONTENT_ROOT) {
    const family = readFamilies(root).find(entry => entry.id === familyId);
    if (!family) return null;
    const read = version => {
        const entry = family.versions.find(candidate => candidate.version === version);
        return entry ? readJson(root, entry.file) : null;
    };
    const incoming = read(family.latest);
    if (!incoming) return null;
    const base = from ? read(from) : null;
    return { base, incoming, maps: composeUpdateMaps(family.steps, from ?? null, family.latest) };
}

/**
 * Answers the preset update check. It only reads: archived presets never reach a preset list.
 * @param {string} [root] Folder holding preset-families.json
 */
export function presetUpdateSourcesRoute(root) {
    return (request, response) => {
        const { family, from } = request.body ?? {};
        if (family === undefined) return response.send(getPresetUpdateManifest(root));
        if (typeof family !== 'string' || (from !== null && from !== undefined && typeof from !== 'string')) {
            return response.sendStatus(400);
        }
        const sources = getPresetUpdateSources(family, from, root);
        return sources ? response.send(sources) : response.sendStatus(404);
    };
}
