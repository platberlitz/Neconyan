// Scenarios the player made, copied or imported: one bk.scenario/1 file each
// in scenarios/<id>.json. Bundled scenarios never live here.

import fs from 'node:fs';

import { readJson, writeJsonAtomic } from './files.js';
import { StoreError, isCampaignId, userScenarioPath, userScenariosDir } from './paths.js';

const SCHEMA = 'bk.scenario/1';

export function listUserScenarioIds(root) {
    let names;
    try {
        names = fs.readdirSync(userScenariosDir(root));
    } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
    return names
        .filter(name => name.endsWith('.json'))
        .map(name => name.slice(0, -'.json'.length))
        .filter(isCampaignId)
        .sort();
}

export function readUserScenario(root, id) {
    if (!isCampaignId(id)) return null;
    return readJson(userScenarioPath(root, id), SCHEMA, { optional: true });
}

export function requireUserScenario(root, id) {
    const scenario = readUserScenario(root, id);
    if (!scenario) throw new StoreError(404, 'unknown_scenario', 'No scenario has that id.');
    return scenario;
}

export function listUserScenarios(root) {
    return listUserScenarioIds(root).map(id => readUserScenario(root, id)).filter(Boolean);
}

export function writeUserScenario(root, scenario) {
    fs.mkdirSync(userScenariosDir(root), { recursive: true });
    writeJsonAtomic(userScenarioPath(root, scenario.id), { ...scenario, schema: SCHEMA, source: 'user' });
    return scenario;
}

export function removeUserScenario(root, id) {
    fs.rmSync(userScenarioPath(root, id), { force: true });
}
