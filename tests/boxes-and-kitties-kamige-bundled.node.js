import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    BUNDLED_KAMIGE_IDS, BUNDLED_SCENARIO_IDS, KAMIGE_DIR, bundledKamige, bundledScenarios, loadBundledKamige, loadKamigeFile, readKamigeFile,
} from '../src/boxes-and-kitties/scenarios.js';
import { BUNDLED_GENRE_IDS, GENRES, KAMIGE_GENRE_IDS, genreFor, genreSummaries, hasGenre, validateGenre } from '../src/boxes-and-kitties/genres.js';
import { ALL_BANNED_NAMES } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { stockPowers } from '../src/boxes-and-kitties/rules/powers.js';
import { chartEnding } from '../src/boxes-and-kitties/worldgen/kamige.js';

const GOOD = new Set(['triumph', 'victory']);
const entry = id => {
    const found = loadKamigeFile(path.join(KAMIGE_DIR, `${id}.json`), id);
    assert.deepEqual(found.errors, [], id);
    return found;
};

// Which skill each action rolls. The words and the skill must fit each other, and only a reader can judge that.
const ACTION_SKILLS = {
    'kneading-you': [
        ['tinker', 'Take the back off the oven and mend the lower element before the dough gives up'],
        ['persuade', 'Talk the foreman into lending you the tram depot\'s canteen oven'],
        ['notice', 'Work out which tray has gone wrong from the smell alone'],
        ['athletics', 'Carry six full trays up the cellar steps in one go'],
        ['persuade', 'Win over a customer who says the old loaf was better'],
        ['survival', 'Clear the ice off the points with a kettle and a bread peel'],
        ['persuade', 'Cheer up a queue that has been waiting since the last tram'],
        ['notice', 'Spot which passenger has gone without supper'],
        ['athletics', 'Lift a pram over the snow at the step'],
        ['lore', 'Read the old timetable for a tram nobody remembers'],
        ['tinker', 'Keep the old canteen oven hot enough to bake the last nine dozen in time'],
        ['persuade', 'Talk the foreman into sending the first tram straight to the Market office'],
        ['notice', 'Find the right key on a ring of forty'],
        ['athletics', 'Push the old carriage clear of the doors'],
        ['notice', 'Hear which motor is about to give up'],
        ['athletics', 'Catch a runaway hat before the harbour has it'],
        ['persuade', 'Get the ferry crew to tell you what the town really thinks'],
        ['notice', 'Notice whose light is still on across the water'],
        ['athletics', 'Haul the flour delivery up the slipway by hand'],
        ['lore', 'Name every boat in the harbour without looking twice'],
        ['lore', 'Find the clause about the lease in the steward\'s rule book'],
        ['persuade', 'Talk Edwin Tansy into a better pitch for the stall'],
        ['notice', 'Notice who has been asking about the shop'],
        ['athletics', 'Set up the trestles before the doors open'],
        ['defence', 'Keep your nerve while the steward tastes the loaf in silence'],
        ['tinker', 'Mend the kettle with a spoon and some patience'],
        ['lore', 'Balance the books on a table that will not balance'],
        ['notice', 'Find where Philippa hid the spare key'],
        ['athletics', 'Shift the wardrobe that blocks the good window'],
        ['persuade', 'Tempt Crumpet down from the top shelf'],
        ['defence', 'Let the steward taste the loaf and say nothing at all until he has finished'],
        ['lore', 'Lay out the shop accounts and show him where the bread went that was never paid for'],
        ['persuade', 'Ask the people in the queue to say what the shop has been to them'],
        ['athletics', 'Carry the last hot trays through the crowd before they lose their heat'],
        ['persuade', 'Stand up and tell the whole Market what you mean the shop to be'],
    ],
    'twelve-for-supper': [
        ['notice', 'Work out what the iron weight on the scales has been used for'],
        ['stealth', 'Get the back door open without making a sound'],
        ['deceive', 'Talk your way behind the counter for a minute'],
        ['notice', 'Find the page torn out of the order book'],
        ['persuade', 'Keep your voice steady while the lamp gutters'],
        ['lore', 'Read the old safety notice on the well'],
        ['athletics', 'Climb down far enough to see the waterline'],
        ['persuade', 'Persuade a neighbour to say what the water tastes of'],
        ['notice', 'Notice who will not walk past the well'],
        ['athletics', 'Carry a flower panel across the green in the wind'],
        ['notice', 'Count the knives before anybody sits down'],
        ['stealth', 'Slip into the kitchen while grace is being said'],
        ['persuade', 'Get Mrs Thistlewood talking about older suppers'],
        ['athletics', 'Move the heavy table far enough to look beneath it'],
        ['defence', 'Sit through the silence without looking away'],
        ['notice', 'Tell which of the graves was dug last'],
        ['athletics', 'Shift the stone that blocks the vestry door'],
        ['intimidate', 'Ask Kit a question he has to answer'],
        ['survival', 'Follow bootprints in the clay before the rain has them'],
        ['defence', 'Stand by the yews until your nerve comes back'],
        ['survival', 'Follow the tyre marks as far as they go'],
        ['athletics', 'Get over the locked gate in the dark'],
        ['persuade', 'Flag down the milk lorry and ask what it passed'],
        ['notice', 'Read the signpost by the light of one match'],
        ['defence', 'Walk past the last house without running'],
        ['notice', 'Find what has been pushed under the floorboard'],
        ['tinker', 'Wedge the door so that it holds until morning'],
        ['notice', 'Work out who slept here before you'],
        ['persuade', 'Talk Mrs Thistlewood out of locking you in'],
        ['survival', 'Stay awake through the warm smell of cordial'],
        ['persuade', 'Stand up before the first course and say her name'],
        ['persuade', 'Keep Dr Peake talking until the whole table is listening'],
        ['lore', 'Lay what you have found on the cloth, one thing at a time'],
        ['defence', 'Get between the carving knife and the person beside you'],
        ['intimidate', 'Knock on the table twelve times and wait'],
    ],
};

describe('Bundled kamige', () => {
    it('checks just the chosen story when building out before the gallery has loaded', t => {
        const storyDir = path.resolve(KAMIGE_DIR);
        const chosen = path.join(KAMIGE_DIR, 'kneading-you.json');
        const readFileSync = fs.readFileSync;
        const reads = [];
        const read = t.mock.method(fs, 'readFileSync', (file, ...args) => {
            if (typeof file === 'string' && path.dirname(file) === storyDir) reads.push(file);
            return readFileSync(file, ...args);
        });
        try {
            assert.equal(readKamigeFile('not-a-bundled-story'), null);
            assert.equal(readKamigeFile('kneading-you').scenario.id, 'kneading-you');
            assert.ok(reads.includes(chosen));
            assert.ok(reads.every(file => file === chosen));
            reads.length = 0;
            assert.deepEqual(bundledKamige().rejected, []);
            assert.deepEqual(reads.sort(), BUNDLED_KAMIGE_IDS.filter(id => id !== 'kneading-you').map(id => path.join(KAMIGE_DIR, `${id}.json`)).sort());
        } finally {
            read.mock.restore();
        }
    });

    it('all pass every check and every route reaches its endings', () => {
        assert.deepEqual([...BUNDLED_KAMIGE_IDS], ['kneading-you', 'twelve-for-supper', 'noon-at-midnight', 'the-parcel-for-nobody']);
        assert.deepEqual(loadBundledKamige(KAMIGE_DIR).rejected, []);
        const scenes = { 'kneading-you': 30, 'twelve-for-supper': 20, 'noon-at-midnight': 30, 'the-parcel-for-nobody': 30 };
        const routes = {
            'kneading-you': ['billie', 'noor', 'own', 'toby'],
            'twelve-for-supper': ['bryony', 'kit', 'own'],
            'noon-at-midnight': ['kovacs', 'own', 'route-mecha-kris', 'soraia'],
            'the-parcel-for-nobody': ['four-mugs', 'miso', 'nori', 'taro'],
        };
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

    it('never uses the banned record word in anything a player can read', () => {
        // Spelled in halves: the boundaries test refuses the whole word in these files too.
        const banned = new RegExp(['led', 'ger'].join(''), 'i');
        const words = (value, at = '') => (typeof value === 'string'
            ? [[at, value]]
            : Object.entries(value ?? {}).flatMap(([key, inner]) => words(inner, `${at}.${key}`)));
        for (const id of BUNDLED_KAMIGE_IDS) {
            const raw = JSON.parse(fs.readFileSync(path.join(KAMIGE_DIR, `${id}.json`), 'utf8'));
            assert.deepEqual(words(raw).filter(([, text]) => banned.test(text)), [], id);
        }
    });

    it('names who is there at each finale, the person followed first', () => {
        const present = id => Object.fromEntries(entry(id).world.sealed.kamige.chart.scenes.filter(scene => scene.kind === 'finale').map(scene => [scene.route, scene.present]));
        const [peake, agnes, edwin, noor] = ['dr-orrin-peake', 'mrs-agnes-thistlewood', 'edwin-tansy', 'noor-castellan'];
        assert.deepEqual(present('twelve-for-supper'), { bryony: ['bryony-sallow', peake, agnes], kit: ['kit-arkwright', peake, agnes], own: [agnes, peake] });
        assert.deepEqual(present('kneading-you'), { toby: ['tobias-toby-penhallow', noor, edwin], billie: ['billie-oduya', noor, edwin], noor: [noor, edwin], own: [edwin] });
    });

    it('gives Kneading You a romance genre of its own, which campaigns do not list', () => {
        const { scenario } = entry('kneading-you');
        assert.equal(scenario.genre, 'romance');
        assert.equal(scenario.content.intensity, 'mild');
        const romance = genreFor('romance');
        assert.equal(romance.id, 'romance');
        assert.equal(romance.label, 'Romance');
        assert.deepEqual(romance.content.allowed, ['mild']);
        assert.equal(hasGenre('romance'), true);
        assert.deepEqual(validateGenre(structuredClone(romance), { fileId: 'romance' }), { ok: true, errors: [] });
        const words = new Set(romance.namingBank.people.flatMap(name => [name, ...name.split(' ')]).map(name => name.toLowerCase()));
        assert.deepEqual([...ALL_BANNED_NAMES].filter(name => words.has(name.toLowerCase())), []);
        assert.notDeepEqual(stockPowers('romance'), stockPowers('no-such-genre'));

        assert.deepEqual([...KAMIGE_GENRE_IDS], ['romance']);
        assert.equal(BUNDLED_GENRE_IDS.length, 16);
        assert.equal(BUNDLED_GENRE_IDS.includes('romance'), false);
        assert.equal(Object.hasOwn(GENRES, 'romance'), false);
        assert.equal(genreSummaries().some(summary => summary.id === 'romance'), false);
    });

    it('starts nobody hostile and leaves no stock ally behind', () => {
        for (const { scenario, world } of Object.values(bundledKamige().entries)) {
            for (const person of world.sealed.cast) {
                assert.equal(person.disposition, 'neutral', `${scenario.id}: ${person.id}`);
                assert.equal(person.recruitable, undefined, `${scenario.id}: ${person.id}`);
            }
        }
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

    it('rolls the skill each action is written for', () => {
        for (const [id, table] of Object.entries(ACTION_SKILLS)) {
            const { sealed } = bundledKamige().entries[id].world;
            const actions = [...sealed.locations.flatMap(location => location.affordances), ...sealed.finale];
            assert.equal(actions.length, 35);
            assert.deepEqual(actions.map(action => [action.skill, action.text]), table);
            for (const action of sealed.finale) assert.deepEqual(action.skills, [action.skill]);
            for (const action of sealed.locations.flatMap(location => location.affordances)) {
                assert.ok(action.id.replace(/-\d+$/, '').endsWith(`-${action.skill}`), action.id);
                for (const key of ['npc', 'flagOnSuccess', 'flagOnFailure']) assert.equal(action[key], undefined, `${action.id} keeps nothing of the stock line`);
            }
        }
        const { sealed } = bundledKamige().entries['kneading-you'].world;
        const oven = sealed.kamige.chart.scenes.find(scene => scene.checked?.length);
        const offered = sealed.locations.flatMap(location => location.affordances).filter(action => oven.checked.includes(action.id));
        assert.deepEqual(offered.map(action => action.skill), ['tinker', 'persuade']);
        // The dough is at the depot by the time the cards come up, so neither may offer to mend an oven or borrow one.
        assert.equal(oven.place, 'tram-depot');
        for (const { text } of offered) assert.doesNotMatch(text, /mend|borrow|lend/i);
    });

    it('says which choice decides the story on the scene that settles it', () => {
        for (const { world } of Object.values(bundledKamige().entries)) {
            const { chart, routes } = world.sealed.kamige;
            const said = chart.scenes.filter(scene => scene.goal.includes('This choice decides whose story you follow.'));
            assert.deepEqual(said.map(scene => scene.id), [routes.lock.scene]);
        }
    });

    it('refuses an action that names no skill, or one the game does not have', t => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-kamige-'));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const file = path.join(dir, 'kneading-you.json');
        const errorsAfter = edit => {
            const raw = JSON.parse(fs.readFileSync(path.join(KAMIGE_DIR, 'kneading-you.json'), 'utf8'));
            edit(raw.words);
            fs.writeFileSync(file, JSON.stringify(raw));
            return loadKamigeFile(file, 'kneading-you').errors;
        };
        assert.deepEqual(errorsAfter(words => { words.places.places[1].actions[2] = 'Watch the points'; }), ['places.1.2:skill']);
        assert.deepEqual(errorsAfter(words => { words.finale.actions[3].skill = 'baking'; }), ['finale.3:skill']);
    });

    it('says for everybody bonded what they want, what they guard and what might move them', () => {
        for (const id of BUNDLED_KAMIGE_IDS) {
            const { kamige } = entry(id).world.sealed;
            for (const npc of kamige.bonded) {
                const { words, clues } = kamige.people[npc];
                const stages = ['noticed', 'acquaintance', 'familiar', 'friendly', 'close'];
                if (id === 'noon-at-midnight' && npc === 'mecha-kris') stages.push('confidant', 'intimate', 'devoted');
                assert.ok(words.want && words.guard, `${id}: ${npc}`);
                assert.deepEqual(Object.keys(clues), stages, `${id}: ${npc}`);
                for (const stage of stages) assert.ok(clues[stage].trim(), `${id}: ${npc} at ${stage}`);
            }
        }
    });

    it('offers in Kneading You an answer each person likes before the lock', () => {
        const { kamige } = entry('kneading-you').world.sealed;
        const lock = kamige.chart.scenes.findIndex(scene => scene.kind === 'route-lock');
        const shown = new Set(kamige.chart.scenes.slice(0, lock).flatMap(scene => scene.decisions).flatMap(decision => decision.options).flatMap(option => option.tags ?? []));
        for (const npc of kamige.bonded) assert.ok(kamige.people[npc].likes.some(like => shown.has(like)), npc);
    });

    it('quotes speech with single quotes everywhere', () => {
        const curly = (value, at) => (typeof value === 'string'
            ? (/[\u201c\u201d]/.test(value) ? [at] : [])
            : Object.entries(value ?? {}).flatMap(([key, entry]) => curly(entry, `${at}.${key}`)));
        for (const [id, entry] of Object.entries(bundledKamige().entries)) {
            assert.deepEqual([...curly(entry.world, `${id}.world`), ...curly(entry.scenario, `${id}.scenario`), ...curly(entry.card, `${id}.card`)], []);
        }
    });

    it('tells everybody what the outline needs known in chapter one', () => {
        // Only the lines a scene opens with: an answer or a question is not heard by every player.
        const opening = (id, scene) => bundledKamige().entries[id].world.sealed.kamige.scripts.scenes[scene].lines.map(line => line.text).join('\n');
        assert.match(opening('kneading-you', 'before-the-bread'), /Noor.*back for another at four/, 'the four o\'clock customer');
        const tram = opening('kneading-you', 'last-tram-first-loaf');
        assert.match(tram, /where we usually turn round and go home/);
        assert.match(tram, /They got on during the way up to be sure of a seat, because nothing else runs back down tonight/);
        assert.match(opening('twelve-for-supper', 'the-bus-does-not-wait'), /her left hand dragged across it/);
        assert.match(opening('twelve-for-supper', 'twelve-chairs'), /Kit has pushed his away, and drinks from a flask/);

        const whole = id => JSON.stringify(bundledKamige().entries[id].world.sealed.kamige);
        assert.match(whole('twelve-for-supper'), /The pipes all run from the well/);
        assert.doesNotMatch(whole('kneading-you'), /At my own stop|before her tram/, 'Billie has no stop yet, and Noor takes no tram');
    });
});
