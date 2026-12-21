import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import { PART_IDS, newBuild, setLock, setPart } from '../src/boxes-and-kitties/builder/model.js';
import { buildSkeleton, compileBuild, compiledRecord, partForError, partsFromWords } from '../src/boxes-and-kitties/builder/compile.js';
import {
    BUILDER_JOBS,
    DEFAULT_STALL_MS,
    PART_DEPENDENCIES,
    PART_JOBS,
    PART_MODULES,
    THINKING_MODULES,
    THINKING_STALL_MS,
    basisFor,
    dependentsOf,
    jobDeadlineMs,
    jobForModule,
    jobStallTimeoutMs,
    markStale,
    partsToWrite,
    staleParts,
    stepOrder,
    stepThinks,
    stepTiming,
} from '../src/boxes-and-kitties/builder/plan.js';
import { loadBundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { createBuild } from '../src/boxes-and-kitties/store/builds.js';
import { listDraftIds } from '../src/boxes-and-kitties/store/drafts.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';
import { listUserScenarios } from '../src/boxes-and-kitties/store/user-scenarios.js';
import { worldCoreModule } from '../src/boxes-and-kitties/modules/worldgen.js';
import { authoredWorld } from '../src/boxes-and-kitties/worldgen/authored.js';
import { checkWorld } from '../src/boxes-and-kitties/worldgen/checks.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const AT = '2026-12-21T10:00:00.000Z';
const ID = 'abcdefghijklmnopqrst';
const CROWN = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/scenarios/crown-of-thistles.json', import.meta.url), 'utf8'));
const HASHES = JSON.parse(fs.readFileSync(new URL('./fixtures/boxes-and-kitties/bundled-world-hashes.json', import.meta.url), 'utf8'));
const MODEL = { kind: 'model', label: 'Mock model' };

/** Exactly n entries: the list's own, then made-up ones. */
function fit(list, n, make) {
    return Array.from({ length: n }, (_, i) => list[i] ?? make(i));
}

/**
 * A complete build, written as a model would write it: the Crown of Thistles
 * words for a style pack world, or the same story told as the player's own world.
 */
function completeBuild({ genre = 'high-fantasy', seed = 'fixture-seed', words = CROWN.words } = {}) {
    const scenario = CROWN.scenario;
    const parts = partsFromWords(words);
    delete parts.puzzles;
    parts.premise = {
        status: 'edited',
        value: {
            title: scenario.title, pitch: scenario.pitch, genre, length: scenario.length, recommendedTier: scenario.recommendedTier,
            intensity: scenario.content.intensity, ...scenario.premise, notes: '',
        },
    };
    if (genre === 'open-table') delete parts.ally;
    let { build } = newBuild({ id: ID, seed, at: AT, parts });
    const slots = buildSkeleton(build);
    build = setPart(build, 'places', slots.places.map((place, i) => ({ about: '', actions: fit(build.parts.places.value[i]?.actions ?? [], place.actions.length, n => `Look around the place, try ${n + 1}`) })), { by: MODEL });
    build = setPart(build, 'loot', fit(build.parts.loot.value, slots.loot.length, n => `Useful find ${n + 1}`), { by: MODEL });
    build = setPart(build, 'calamities', fit(build.parts.calamities.value, slots.calamities.length, n => ({ title: `Bad luck ${n + 1}`, mustDepict: 'Something goes wrong on the road.' })), { by: MODEL });
    build = setPart(build, 'endings', fit(build.parts.endings.value, slots.endings.length, n => ({ title: `Ending ${n + 1}`, epilogue: 'The road goes quiet.' })), { by: MODEL });
    build = setPart(build, 'encounters', slots.encounters.map((encounter, i) => ({
        title: words.encounters[i]?.title ?? `Battle ${i + 1}`,
        prompt: words.encounters[i]?.prompt ?? 'Riders block the road.',
        foes: encounter.foes.map((template, at) => `${['Thornguard', 'Wolf Rider', 'Hill Troll'][i]} ${template === 'minion' ? 'Squire' : at ? 'Second' : 'Captain'}`),
    })), { by: MODEL });
    build = setPart(build, 'bestiary', slots.bestiary.map((template, i) => ({ look: `Thorn-cloaked ${template} number ${i + 1}, armoured in grey.`, weak: ['ranged'], resist: ['intimidate'] })), { by: MODEL });
    return build;
}

function mechanics(world) {
    const sealed = world.sealed;
    return {
        locations: sealed.locations.map(place => ({ links: place.links.length, affordances: place.affordances.map(entry => [entry.skill, entry.band, entry.risk, entry.stakes, entry.reward]) })),
        acts: sealed.acts.map(act => ({ n: act.n, locations: act.locations.length, push: [act.pushOn.skill, act.pushOn.band, act.pushOn.risk], loot: act.lootTable.map(item => [item.tags, item.bonus, item.consumable ?? null, item.uses]) })),
        calamities: sealed.calamities.map(card => [card.stake, card.minor, card.effects]),
        finale: sealed.finale.map(entry => [entry.skill, entry.skills, entry.stakes, entry.reward]),
        encounters: sealed.encounters.map(encounter => [encounter.frame, encounter.act, encounter.risk, encounter.escape, encounter.enemies.map(enemy => [enemy.template, enemy.count])]),
        endings: sealed.endings.map(ending => [ending.class, ending.priority]),
        cast: sealed.cast.map(person => [person.disposition, person.health, person.key]),
        allies: sealed.allies.map(ally => [ally.role, ally.joinsAct, ally.loyalty]),
        counts: { facts: sealed.facts.length, flags: sealed.flags.length, bestiary: sealed.bestiary.length, puzzles: sealed.puzzles.length },
    };
}

// bundled-world-hashes.json holds the size and SHA-256 of JSON.stringify(world)
// for every bundled scenario, recorded from loadBundledScenarios() before
// worldgen/authored.js learnt campaign builds.
test('bundled scenarios still compile byte for byte as before the change', () => {
    const { entries, rejected } = loadBundledScenarios();
    assert.deepEqual(rejected, []);
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(HASHES).sort());
    for (const [id, entry] of Object.entries(entries)) {
        const text = JSON.stringify(entry.world);
        assert.equal(Buffer.byteLength(text), HASHES[id].bytes, `${id} size`);
        assert.equal(crypto.createHash('sha256').update(text).digest('hex'), HASHES[id].sha256, `${id} bytes`);
        assert.equal(entry.world.madeBy.kind, 'bundled');
    }
});

test('a complete build for a bundled style pack compiles and passes checkWorld', () => {
    const build = completeBuild();
    const result = compileBuild(build);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.equal(checkWorld(result.world).ok, true);
    assert.equal(result.world.madeBy.kind, 'build');
    assert.equal(result.world.checks.source, 'build');
    assert.equal(result.scenario.source, 'build');
    assert.equal(result.scenario.genre, 'high-fantasy');
    // The authored words are used word for word.
    const sealed = result.world.sealed;
    assert.equal(sealed.digest, CROWN.words.core.digest);
    assert.deepEqual(sealed.cast.map(person => person.name), CROWN.words.cast.people.map(person => person.name));
    assert.deepEqual(sealed.locations.map(place => place.name), CROWN.words.core.places);
    assert.equal(sealed.allies[0].name, 'Sir Hesketh Marr');
    assert.equal(sealed.allies[0].about, CROWN.words.ally.about);
    assert.deepEqual(sealed.facts.map(fact => fact.text), CROWN.words.facts);
    assert.equal(sealed.encounters[0].enemies[0].name, 'Thornguard Captain');
    assert.equal(sealed.bestiary[0].look, 'Thorn-cloaked elite number 1, armoured in grey.');
    assert.ok(sealed.puzzles.length > 0, 'a style pack world without written leads keeps the stock leads');
    assert.equal(result.inputHash, result.input.hash);
    assert.match(result.wordsHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(compiledRecord(result, AT), { inputHash: result.inputHash, wordsHash: result.wordsHash, ok: true, errors: [], at: AT });
});

test('a complete build for the player\'s own world compiles with no stock ally, facts or leads', () => {
    const build = completeBuild({ genre: 'open-table' });
    assert.deepEqual(buildSkeleton(build).ally, false);
    const result = compileBuild(build);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.missing, []);
    assert.equal(result.ok, true);
    assert.equal(checkWorld(result.world).ok, true);
    const sealed = result.world.sealed;
    assert.deepEqual(sealed.allies, []);
    assert.deepEqual(sealed.puzzles, []);
    assert.deepEqual(sealed.facts.map(fact => fact.text), CROWN.words.facts, 'the facts are the ones the build wrote');
    assert.deepEqual(sealed.cast.map(person => person.name), CROWN.words.cast.people.map(person => person.name));
    for (const entry of sealed.bestiary) assert.match(entry.look, /^Thorn-cloaked /, 'no stock foe description');
    for (const encounter of sealed.encounters) for (const enemy of encounter.enemies) assert.match(enemy.name, /^(Thornguard|Wolf Rider|Hill Troll) /);
    assert.equal(result.world.public.genreLabel, 'Open Table');

    // Written leads are kept for the player's own world too.
    const withLeads = setPart(build, 'puzzles', CROWN.words.puzzles, { by: MODEL });
    const leads = compileBuild(withLeads);
    assert.deepEqual(leads.errors, []);
    assert.equal(leads.world.sealed.puzzles.length, CROWN.words.puzzles.length);
    assert.equal(leads.world.sealed.puzzles[0].title, CROWN.words.puzzles[0].title);
});

test('the same build compiles to the same world every time', () => {
    const build = completeBuild();
    const first = compileBuild(build);
    const second = compileBuild(JSON.parse(JSON.stringify(build)));
    assert.equal(JSON.stringify(second.world), JSON.stringify(first.world));
    assert.equal(second.inputHash, first.inputHash);
    assert.equal(second.wordsHash, first.wordsHash);
    const own = completeBuild({ genre: 'open-table' });
    assert.equal(JSON.stringify(compileBuild(own).world), JSON.stringify(compileBuild(structuredClone(own)).world));
});

test('a build keeps up to 1,200 characters of the truth; other worlds keep the generated cap', () => {
    const sentence = 'The thistle crown was never stolen; the regent hid it to stop the vote, and the knights who hunt it serve him without knowing. ';
    const truth = sentence.repeat(9).trim();
    assert.ok(truth.length > 1000 && truth.length <= 1200, `fixture length ${truth.length}`);
    const build = setPart(completeBuild(), 'core', { ...completeBuild().parts.core.value, digest: truth }, { by: MODEL });
    assert.equal(build.parts.core.value.digest, truth, 'the build record keeps the whole truth');
    const result = compileBuild(build);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.world.sealed.digest, truth, 'the compiled world keeps it word for word');
    assert.equal(checkWorld(result.world).ok, true);

    // Longer than 1,200 is capped in the record.
    const longer = setPart(build, 'core', { ...build.parts.core.value, digest: `${truth} ${sentence.repeat(2)}` }, { by: MODEL });
    assert.equal(longer.parts.core.value.digest.length, 1200);

    // The same words through the bundled path keep the 600-character cap generated worlds use.
    const bundled = authoredWorld(result.input, result.words);
    assert.equal(bundled.ok, true, JSON.stringify(bundled.errors));
    assert.ok(bundled.world.sealed.digest.length <= 600, `bundled digest ${bundled.world.sealed.digest.length}`);
    assert.equal(bundled.world.checks.source, 'bundled');

    // Ordinary world generation reads the core reply exactly as before.
    const reply = { digest: truth, places: CROWN.words.core.places, acts: CROWN.words.core.acts };
    const skeleton = { locations: CROWN.words.core.places.map(name => ({ name, tags: [] })) };
    const generated = worldCoreModule.validate(reply, { skeleton });
    assert.equal(generated.ok, true, JSON.stringify(generated.errors));
    assert.ok(generated.value.digest.length <= 600);
    assert.equal(worldCoreModule.validate(reply, { skeleton, digestMax: 1200 }).value.digest, truth);
});

test('the skeleton depends only on the worldgen input, so stored words fit it on every later Begin', () => {
    // Settles the first inferred point of plan section 0.
    const build = completeBuild();
    const base = compileBuild(build);
    let reworded = setPart(build, 'cast', build.parts.cast.value.map((person, i) => ({ ...person, name: `Someone Else ${String.fromCharCode(65 + i)}`, secret: 'Keeps a different secret.' })), { by: MODEL });
    reworded = setPart(reworded, 'core', { ...build.parts.core.value, places: build.parts.core.value.places.map((name, i) => `Other Place ${String.fromCharCode(65 + i)}`), digest: 'A different truth entirely.' }, { by: MODEL });
    reworded = setPart(reworded, 'facts', build.parts.facts.value.map((fact, i) => `A rewritten fact number ${i + 1}.`), { by: MODEL });
    reworded = setPart(reworded, 'ally', { name: 'Dame Ottilie Strand', about: 'A different knight with a different past.' }, { by: MODEL });
    const other = compileBuild(reworded);
    assert.equal(other.ok, true, JSON.stringify(other.errors));
    assert.equal(other.inputHash, base.inputHash, 'the worldgen input does not include the words');
    assert.deepEqual(mechanics(other.world), mechanics(base.world));
    assert.deepEqual(buildSkeleton(reworded).encounters, buildSkeleton(build).encounters);
    assert.deepEqual(buildSkeleton(reworded).loot, buildSkeleton(build).loot);
    // A different seed is a different layout, and the input hash says so.
    const reseeded = compileBuild({ ...build, seed: 'another-seed' });
    assert.notEqual(reseeded.inputHash, base.inputHash);
});

test('every invalid part is reported by name', () => {
    const build = completeBuild();
    const value = part => structuredClone(build.parts[part].value);
    const breakers = {
        premise: () => ({ ...value('premise'), objective: '' }),
        core: () => ({ ...value('core'), acts: value('core').acts.slice(0, 2) }),
        cast: () => value('cast').slice(0, 5),
        places: () => value('places').map((place, i) => (i ? place : { ...place, actions: place.actions.slice(1) })),
        loot: () => value('loot').slice(1),
        calamities: () => value('calamities').slice(1),
        finale: () => value('finale').slice(1),
        endings: () => value('endings').slice(1),
        facts: () => value('facts').slice(1),
        ally: () => ({ ...value('ally'), about: '' }),
        encounters: () => value('encounters').map((encounter, i) => (i ? encounter : { ...encounter, foes: encounter.foes.slice(1) })),
        bestiary: () => value('bestiary').map((entry, i) => (i ? entry : { ...entry, look: '' })),
        puzzles: () => [{ ...CROWN.words.puzzles[0], pattern: 'nonsense' }],
    };
    for (const [part, broken] of Object.entries(breakers)) {
        const result = compileBuild(setPart(build, part, broken(), { by: MODEL }));
        assert.equal(result.ok, false, part);
        assert.equal(result.world, null, part);
        assert.deepEqual(result.invalid, [part], `${part}: ${JSON.stringify(result.errors)}`);
        for (const error of result.errors) assert.equal(error.part, part);
    }
    // Several at once are all named.
    let several = setPart(build, 'loot', breakers.loot(), { by: MODEL });
    several = setPart(several, 'facts', breakers.facts(), { by: MODEL });
    several = setPart(several, 'bestiary', breakers.bestiary(), { by: MODEL });
    assert.deepEqual(compileBuild(several).invalid.sort(), ['bestiary', 'facts', 'loot']);
});

test('error codes from the world checks map to their parts', () => {
    const cases = {
        'public.title:text': 'premise',
        'premise.genre:unknown': 'premise',
        digest: 'core',
        'core.acts:count': 'core',
        'location.saltmere-quay:text': 'core',
        'act.1.title:text': 'core',
        'act.2.beat:text': 'core',
        'act.3:push_on': 'core',
        'locations:disconnected': 'core',
        'cast:key': 'cast',
        'cast.ada:home': 'cast',
        'flag.ada_trusts_you:text': 'cast',
        'location.saltmere-quay.q-crowd:text': 'places',
        'location.saltmere-quay:affordances': 'places',
        'places.place.1:count': 'places',
        'act.1:loot': 'loot',
        'act.2.loot.oilskin:text': 'loot',
        'loot:duplicate:oilskin': 'loot',
        'calamity.cal-01:stake': 'calamities',
        'calamities.cards:count': 'calamities',
        'finale.fin-gear:text': 'finale',
        'ending.end-dawn:title': 'endings',
        'endings:win': 'endings',
        'fact.f1:text': 'facts',
        'facts:count': 'facts',
        'ally:about': 'ally',
        'ally.ally-x:joins': 'ally',
        'encounter.enc-1:enemies': 'encounters',
        'encounters.encounter.1:foes': 'encounters',
        'bestiary.foe.1:look': 'bestiary',
        'bestiary.b-wolf:weak': 'bestiary',
        'puzzles.0:pattern': 'puzzles',
        'puzzle.pz-1:holder': 'puzzles',
        schema: 'world',
    };
    for (const [code, part] of Object.entries(cases)) assert.equal(partForError(code), part, code);
});

test('a partial build lists its missing parts, names invalid ones and builds no world', () => {
    let build = completeBuild();
    build = setPart(build, 'endings', [], { by: MODEL });
    build = setPart(build, 'bestiary', [], { by: MODEL });
    build = setPart(build, 'facts', build.parts.facts.value.slice(2), { by: MODEL });
    const result = compileBuild(build);
    assert.equal(result.ok, false);
    assert.equal(result.world, null);
    assert.deepEqual(result.missing, ['endings', 'bestiary']);
    assert.deepEqual(result.invalid, ['facts']);
    assert.equal('endings' in result.words, false);
    assert.deepEqual(result.words.core, build.parts.core.value, 'authored parts travel word for word');

    const empty = newBuild({ id: ID, seed: 'seed', at: AT }).build;
    const nothing = compileBuild(empty);
    assert.equal(nothing.missing[0], 'premise');
    assert.equal(nothing.world, null);
    assert.equal(buildSkeleton(empty), null);
});

test('an older reader ignores the builds folder', async t => {
    // Settles the second inferred point of plan section 0: nothing that lists
    // the Boxes & Kitties folder today reads or touches builds/.
    const account = makeAccount(t, 'neconyan-bk-build-compile-');
    const made = await createBuild(account.root, { title: 'Kept' }, { at: AT });
    const before = fs.readFileSync(`${account.root}/builds/${made.id}/build.json`, 'utf8');
    const report = recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
    assert.deepEqual(report.actions, []);
    assert.deepEqual(report.register.campaigns, {});
    assert.deepEqual(listUserScenarios(account.root), []);
    assert.deepEqual(listDraftIds(account.root), []);
    assert.equal(fs.readFileSync(`${account.root}/builds/${made.id}/build.json`, 'utf8'), before);
    const scan = fs.readFileSync(new URL('../src/operations/maintenance-scan.js', import.meta.url), 'utf8');
    assert.match(scan, /'boxes-and-kitties'/, 'the maintenance scan skips the whole feature folder');
});

test('the plan: thinking steps, timeouts and deadlines', () => {
    assert.deepEqual(THINKING_MODULES, ['build-questions', 'build-core', 'build-review']);
    for (const moduleId of ['build-questions', 'build-core', 'build-review']) {
        assert.deepEqual(stepTiming(moduleId, { thinking: true }), { think: true, attemptTimeoutMs: 600_000, deadlineMs: 900_000 });
        assert.deepEqual(stepTiming(moduleId, { thinking: false }), { think: false, attemptTimeoutMs: 120_000, deadlineMs: 300_000 });
    }
    for (const moduleId of ['build-ask', 'build-revise', 'build-cast', 'build-opening', 'worldgen-core', 'narrate']) {
        assert.equal(stepThinks(moduleId, { thinking: true }), false, moduleId);
        assert.deepEqual(stepTiming(moduleId, { thinking: true }), { think: false, attemptTimeoutMs: 120_000, deadlineMs: 300_000 });
    }
    // A parallel group counts once, by its longest member, plus 60 s.
    const groups = [['build-questions'], ['build-core'], ['build-cast', 'build-loot'], ['build-places', 'build-facts']];
    assert.equal(jobDeadlineMs(groups, { thinking: true }), 900_000 + 900_000 + 300_000 + 300_000 + 60_000);
    assert.equal(jobDeadlineMs(groups, { thinking: false }), 4 * 300_000 + 60_000);
    assert.equal(jobStallTimeoutMs(groups, { thinking: true }), THINKING_STALL_MS);
    assert.equal(THINKING_STALL_MS, 660_000);
    assert.equal(jobStallTimeoutMs(groups, { thinking: false }), DEFAULT_STALL_MS);
    assert.equal(jobStallTimeoutMs([['build-cast'], ['build-ask']], { thinking: true }), 300_000);
});

test('the plan: every part has a job, a module and an order that respects its dependencies', () => {
    assert.deepEqual(Object.keys(PART_DEPENDENCIES).sort(), [...PART_IDS].sort());
    assert.deepEqual(Object.keys(PART_JOBS).sort(), [...PART_IDS].sort());
    for (const job of Object.values(PART_JOBS)) assert.ok(BUILDER_JOBS.includes(job));
    // Plan 1.4: who writes what.
    assert.equal(PART_JOBS.core, 'plot');
    for (const part of ['places', 'facts', 'bible']) assert.equal(PART_JOBS[part], 'world');
    for (const part of ['cast', 'ally']) assert.equal(PART_JOBS[part], 'cast');
    for (const part of ['calamities', 'encounters', 'bestiary', 'finale', 'endings', 'loot', 'puzzles']) assert.equal(PART_JOBS[part], 'plot');
    for (const part of ['opening', 'keepsakes']) assert.equal(PART_JOBS[part], 'opening');
    assert.equal(jobForModule('build-questions'), 'questions');
    assert.equal(jobForModule('build-ask'), 'questions');
    assert.equal(jobForModule('build-review'), 'review');
    assert.equal(jobForModule('build-revise', 'cast'), 'cast');
    assert.equal(jobForModule(PART_MODULES.encounters), 'plot');
    assert.equal(jobForModule('worldgen-core'), null);

    const groups = stepOrder(PART_IDS);
    assert.deepEqual(groups.flat().sort(), [...PART_IDS].sort());
    const at = new Map(groups.flatMap((group, index) => group.map(part => [part, index])));
    for (const part of PART_IDS) for (const dep of PART_DEPENDENCIES[part]) assert.ok(at.get(dep) < at.get(part), `${dep} before ${part}`);
    assert.deepEqual(groups[0], ['premise']);
    assert.deepEqual(stepOrder(['places', 'core']), [['core'], ['places']]);
    assert.deepEqual(dependentsOf(['encounters']), ['bestiary']);
    assert.ok(dependentsOf(['core']).includes('places') && dependentsOf(['core']).includes('bestiary'));
});

test('the plan: stale parts after an upstream change, and what Write the campaign fills', () => {
    let { build } = newBuild({ id: ID, seed: 'seed', at: AT });
    build = setPart(build, 'premise', { title: 'Salt Road', genre: 'open-table', objective: 'Get home.' });
    build = setPart(build, 'core', { digest: 'The truth.', places: ['A'], acts: [] }, { by: MODEL, basis: basisFor(build, 'core') });
    build = setPart(build, 'cast', [{ name: 'Mira', role: 'pilot', secret: 'x' }], { by: MODEL, basis: basisFor(build, 'cast') });
    build = setPart(build, 'bible', [{ title: 'Customs', kind: 'custom', text: 'Bow twice.' }], { by: MODEL, basis: basisFor(build, 'bible') });
    assert.deepEqual(staleParts(build), []);
    assert.equal(markStale(build), build);

    // The places were renamed after the cast was written.
    build = setPart(build, 'core', { ...build.parts.core.value, places: ['B'] });
    assert.deepEqual(staleParts(build), ['cast']);
    const marked = markStale(build);
    assert.equal(marked.parts.cast.status, 'stale');
    assert.deepEqual(marked.parts.cast.value, build.parts.cast.value, 'nothing is rewritten');
    assert.equal(marked.parts.core.status, 'edited');
    assert.equal(marked.parts.bible.status, 'drafted');

    // Write the campaign fills empty, unlocked parts only.
    const locked = setLock(build, 'facts', true);
    const toWrite = partsToWrite(locked);
    for (const part of ['premise', 'core', 'cast', 'bible', 'facts']) assert.equal(toWrite.includes(part), false, part);
    assert.ok(toWrite.includes('places') && toWrite.includes('opening'));
});
