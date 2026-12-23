import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    BUNDLED_KAMIGE_IDS, BUNDLED_SCENARIO_IDS, KAMIGE_DIR, bundledKamige, bundledScenarios, loadBundledKamige, loadKamigeFile,
} from '../src/boxes-and-kitties/scenarios.js';
import { chartEnding } from '../src/boxes-and-kitties/worldgen/kamige.js';

const GOOD = new Set(['triumph', 'victory']);
const entry = id => {
    const found = loadKamigeFile(path.join(KAMIGE_DIR, `${id}.json`), id);
    assert.deepEqual(found.errors, [], id);
    return found;
};

describe('Bundled kamige', () => {
    it('both pass every check and every route reaches its endings', () => {
        assert.deepEqual([...BUNDLED_KAMIGE_IDS], ['kneading-you', 'twelve-for-supper']);
        assert.deepEqual(loadBundledKamige(KAMIGE_DIR).rejected, []);
        const scenes = { 'kneading-you': 30, 'twelve-for-supper': 20 };
        const routes = { 'kneading-you': ['billie', 'noor', 'own', 'toby'], 'twelve-for-supper': ['bryony', 'kit', 'own'] };
        for (const id of BUNDLED_KAMIGE_IDS) {
            const { world, routes: reached } = entry(id);
            assert.equal(world.sealed.kamige.chart.scenes.length, scenes[id]);
            assert.deepEqual(Object.keys(reached).sort(), routes[id]);
            const classOf = new Map(world.sealed.endings.map(ending => [ending.id, ending.class]));
            assert.deepEqual(Object.values(reached).flatMap(route => route.endings).sort(), [...classOf.keys()].sort(), 'every ending is reached');
            for (const [route, { endings }] of Object.entries(reached)) {
                assert.ok(endings.some(ending => GOOD.has(classOf.get(ending))), `${route} ends well`);
                assert.ok(endings.some(ending => !GOOD.has(classOf.get(ending))), `${route} can end otherwise`);
            }
        }
    });

    it('opens Noor only after a first telling, and after Toby or Billie', () => {
        const { world, routes } = entry('kneading-you');
        assert.deepEqual(Object.fromEntries(Object.entries(routes).map(([id, route]) => [id, route.opensIn])), { toby: 1, billie: 1, noor: 2, own: 1 });
        const noor = world.sealed.kamige.routes.routes.find(route => route.id === 'noor');
        assert.deepEqual([...noor.opensAfter.routes].sort(), ['billie', 'toby']);
    });

    it('keeps the true ending of the mystery for someone who carries both facts', () => {
        const { sealed } = entry('twelve-for-supper').world;
        const facts = ['bryony-held-rumia-down', 'rumia-was-buried-alive'];
        const at = (dread, carried) => chartEnding(sealed, {
            flags: {}, revealedFacts: [], npcs: {},
            kamige: { route: 'own', meters: sealed.kamige.meters, story: { dread }, bonds: {}, chose: {}, past: [], carried: { facts: carried, telling: carried.length + 1 } },
        });
        const idOf = ending => ending?.id ?? ending;
        assert.notEqual(idOf(at(0, [])), 'thirteen-for-supper');
        for (const fact of facts) assert.notEqual(idOf(at(0, [fact])), 'thirteen-for-supper');
        assert.equal(idOf(at(7, facts)), 'a-place-laid-for-you');
        assert.notEqual(idOf(at(6, facts)), 'thirteen-for-supper');
    });

    it('carries the approved names, level and warnings', () => {
        const { scenario, card, world } = entry('twelve-for-supper');
        assert.equal(scenario.title, 'Twelve for Supper');
        assert.equal(scenario.genre, 'gothic-horror');
        assert.equal(scenario.content.intensity, 'grim');
        assert.ok(card.description.endsWith('Content level: Grim. Murder, blood and gore, including your own death. Being buried alive. A body, described. Drugging and restraint. Betrayal by people you trust. Memory loss, grief and guilt.'));
        assert.ok(world.sealed.cast.some(person => person.name === 'Rumia Rudd'));
        assert.equal(entry('kneading-you').scenario.title, 'Kneading You');
        for (const id of BUNDLED_KAMIGE_IDS) {
            const file = fs.readFileSync(path.join(KAMIGE_DIR, `${id}.json`), 'utf8');
            assert.doesNotMatch(file, /Tamsin|\u2014/);
        }
    });

    it('names who is there at each finale, the person followed first', () => {
        const present = id => Object.fromEntries(entry(id).world.sealed.kamige.chart.scenes.filter(scene => scene.kind === 'finale').map(scene => [scene.route, scene.present]));
        const [peake, agnes, edwin, noor] = ['dr-orrin-peake', 'mrs-agnes-thistlewood', 'edwin-tansy', 'noor-castellan'];
        assert.deepEqual(present('twelve-for-supper'), { bryony: ['bryony-sallow', peake, agnes], kit: ['kit-arkwright', peake, agnes], own: [agnes, peake] });
        assert.deepEqual(present('kneading-you'), { toby: ['tobias-toby-penhallow', noor, edwin], billie: ['billie-oduya', noor, edwin], noor: [noor, edwin], own: [edwin] });
    });

    it('stays out of the campaign list', () => {
        assert.deepEqual(BUNDLED_KAMIGE_IDS.filter(id => BUNDLED_SCENARIO_IDS.includes(id)), []);
        const { entries } = bundledScenarios();
        const campaigns = [...(entries instanceof Map ? entries.values() : Object.values(entries))];
        assert.equal(campaigns.length, BUNDLED_SCENARIO_IDS.length);
        for (const { scenario } of campaigns) assert.ok(!BUNDLED_KAMIGE_IDS.includes(scenario.id));
        assert.equal(bundledKamige(), bundledKamige(), 'read once');
    });

    it('refuses a file with no scenes instead of filling it with stock ones', t => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-kamige-'));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const raw = JSON.parse(fs.readFileSync(path.join(KAMIGE_DIR, 'kneading-you.json'), 'utf8'));
        delete raw.kamige.chart;
        const file = path.join(dir, 'kneading-you.json');
        fs.writeFileSync(file, JSON.stringify(raw));
        const refused = loadKamigeFile(file, 'kneading-you');
        assert.equal(refused.ok, false);
        assert.ok(refused.errors.includes('kamige:chart'));
    });
});
