import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { buildFromKamige, kamigeWritten } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { kamigeFrame } from '../src/boxes-and-kitties/builder/kamige-frame.js';
import { playPlan } from '../src/boxes-and-kitties/builder/begin.js';
import { withMeters } from '../src/boxes-and-kitties/builder/kamige-meters.js';
import { namesOf } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { emptyPartValue, newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { KAMIGE_TABLES } from '../src/boxes-and-kitties/rules/tables/kamige-v1.js';
import { crowdedPoints } from '../src/boxes-and-kitties/worldgen/kamige.js';
import { localizeString } from '../public/scripts/ui-localization.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';

// A kamige whose chapters are laid out must stay playable while its meters come, go and change,
// at every length. No model is called.

const STORY = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json', import.meta.url), 'utf8'));
const HEART = { id: 'heart', name: 'Heart', icon: 'heart', role: 'closeness' };
const TRUST = { id: 'trust', name: 'Trust', icon: 'shield', role: 'safety' };
const SPARK = { id: 'meter-1', name: 'Spark', icon: 'star', role: 'closeness' };
const DREAD = { id: 'dread', name: 'Dread', icon: 'eye' };
const SETS = { both: [HEART, TRUST], heart: [HEART], trust: [TRUST], 'renamed and trust': [{ ...HEART, name: 'Warmth' }, TRUST], 'another and trust': [SPARK, TRUST], another: [SPARK] };
const LENGTHS = ['short', 'standard', 'long', 'epic'];
const KINDS = { romance: { focus: 'romance' }, mystery: { focus: 'mystery', bonds: true }, both: { focus: 'both' }, plain: { focus: 'mystery', bonds: false } };
const BONDED = Object.keys(KINDS).filter(kind => kind !== 'plain');
const TAGS = { likes: ['honest', 'gentle', 'playful', 'curious'], dislikes: ['pushy', 'blunt', 'secretive', 'reckless'] };

// Every key marked, so a notice that finds its key shows the marks.
const MARKED = Object.fromEntries(Object.keys(JSON.parse(fs.readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'))).map(key => [key, `[${key}]`]));
const translates = notices => notices.forEach(text => assert.equal(localizeString(text, MARKED), `[${text}]`));

/** Every blank gets words of its own, so that two texts that change places are noticed. */
function worded(value, path = '') {
    if (Array.isArray(value)) return value.map((entry, at) => worded(entry, `${path} ${at}`));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, worded(entry, `${path} ${name}`)]));
    return value === '' ? `Say it here:${path}` : value;
}

const readingsOf = build => build.parts.scenes.value.scenes;

/** A kamige laid out on these meters with every word written; `kind` lines are ones somebody added by hand. */
function laidOut({ length, kind, people = 2, meters, byHand = 0 }) {
    const { parts, brief, ...rest } = buildFromKamige(STORY);
    const { build } = newBuild({ id: ID, seed: 'fixture-seed', at: AT, ...rest, parts, brief: { ...brief, kamige: { ...KINDS[kind], meters } } });
    const set = (part, value) => void (build.parts[part] = { ...build.parts[part], value, status: 'edited' });
    build.parts.premise.value.length = length;
    for (const part of ['scenes', 'talks', 'script', 'testimonies', 'bonds', 'routes', 'endings', 'loops']) build.parts[part] = { ...build.parts[part], value: emptyPartValue(part, 'kamige'), status: 'empty' };
    build.brief.kamige.bonded = namesOf(build).people.slice(0, people).map(person => person.id);
    const frame = kamigeFrame(build);
    for (const [part, value] of Object.entries(frame.parts)) set(part, worded(value));
    Object.assign(build.brief.kamige, frame.brief);
    const plain = kind === 'plain';
    if (!plain) set('bonds', { people: Object.fromEntries(frame.brief.bonded.map(id => [id, TAGS])) });
    const npc = plain ? namesOf(build).people[0].id : frame.brief.bonded[0];
    const meter = plain ? meters?.[0].id ?? 'dread' : meters.find(entry => entry.role).id;
    const scenes = readingsOf(build);
    const talks = {};
    if (kind !== 'romance') {
        const fact = build.parts.facts.value.find(entry => entry.id).id;
        const heard = scenes.find(scene => scene.act === 2 && scene.kind === 'story');
        Object.assign(scenes[0], { present: [npc], required: ['ask-first'] });
        Object.assign(heard, { present: [npc], kind: 'testimony', testimony: 'hearing-1' });
        talks[scenes[0].id] = [{ id: 'ask-first', npc, kind: 'ask', label: 'Ask what happened last night', gist: 'The answer comes too fast.', effects: [{ type: 'fact.reveal', id: fact }] }];
        set('testimonies', { deductions: [], testimonies: [{
            id: 'hearing-1', npc, scene: heard.id, title: 'What was seen', pattern: 'lie', rewards: [],
            statements: ['Nobody was there.', 'I was asleep.', 'The door was shut.'].map((text, n) => ({ id: `statement-${n + 1}`, text, press: { gist: 'The same again.' } })),
            contradictions: [{ statement: 'statement-1', evidence: { fact }, effects: [], next: 'solved', reveal: 'A long silence.', hints: ['Think back.', 'Somebody was there.', 'Show it.'] }],
            routes: {
                skill: { text: 'Press the point until it gives', skills: ['persuade'], band: 'easy', risk: 'low', stakes: ['nerve'] },
                costly: { text: 'Let it go for tonight', says: 'Another day, then.', effects: [plain ? { type: 'meter.add', meter, amount: 1 } : { type: 'meter.add', meter, npc, amount: -1 }] },
            },
        }] });
    }
    for (const scene of scenes.filter(entry => entry.act === 1 && entry.kind === 'story' && entry.present.includes(npc)).slice(0, byHand)) {
        (talks[scene.id] ??= []).push({ id: `kind-${scene.id}`, npc, kind: 'tell', label: 'Say something kind to them', gist: 'They look away and smile.', effects: [{ type: 'meter.add', meter, npc, amount: 1 }] });
    }
    set('talks', talks);
    return build;
}

const withSet = (build, meters) => withMeters({ ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, meters } } }, build);
const faults = build => {
    const { missing, errors } = compileBuild(build);
    return [...missing, ...errors.map(error => error.code)];
};
/** Every text with the place it stands in, told by ids where there are any. */
const wordsOf = (value, place) => {
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, entry]) => {
        const here = `${place} > ${Array.isArray(value) ? entry?.id ?? entry?.route ?? key : key}`;
        if (typeof entry !== 'string') return wordsOf(entry, here);
        return ['title', 'goal', 'prompt', 'label', 'gist', 'says', 'text', 'reveal', 'epilogue'].includes(key) ? [[here, entry]] : [];
    });
};
const allWords = build => Object.fromEntries(['scenes', 'talks', 'testimonies', 'routes', 'endings'].flatMap(part => wordsOf(build.parts[part].value, part)));

describe('The meters of a kamige whose chapters are laid out', () => {
    for (const length of LENGTHS) {
        for (const kind of BONDED) {
            it(`stays playable through every change of its bond meters: ${length}, ${kind}`, () => {
                for (let people = 2; people <= KAMIGE_TABLES.routesWithPerson[length]; people++) {
                    for (const from of ['both', 'heart', 'trust']) {
                        const build = laidOut({ length, kind, people, meters: SETS[from] });
                        assert.deepEqual(faults(build), [], `${people} people on ${from}`);
                        for (const [first, meters] of Object.entries(SETS)) {
                            const once = withSet(build, meters);
                            assert.deepEqual(faults(once), [], `${people} people, ${from} to ${first}`);
                            const back = withSet(once, SETS[from]);
                            assert.deepEqual(faults(back), [], `${people} people, ${from} to ${first} and back`);
                            assert.deepEqual(allWords(back), allWords(build), `${people} people, ${from} to ${first}: every word stays`);
                        }
                    }
                }
            });
        }

        it(`stays playable when somebody pays points of their own: ${length}`, () => {
            const build = laidOut({ length, kind: 'romance', meters: SETS.both, byHand: 3 });
            assert.deepEqual(faults(build), []);
            const one = withSet(build, SETS.heart);
            assert.deepEqual(faults(one), []);
            const two = withSet(one, SETS.both);
            assert.deepEqual(faults(two), []);
            assert.deepEqual(allWords(two), allWords(build));
        });

        it(`finds its way back from having no bond meter: ${length}`, () => {
            const people = KAMIGE_TABLES.routesWithPerson[length];
            const build = laidOut({ length, kind: 'both', people, meters: SETS.both });
            const { options } = readingsOf(build).find(scene => scene.kind === 'route-lock').decisions[0];
            for (const [n, option] of options.entries()) option.label = `Answer number ${n + 1} to the question`;
            const none = withSet(build, [DREAD]);
            const { ask } = none.parts.routes.value.lock;
            for (const [n, option] of ask.options.entries()) if (!option.label) option.label = `Written later, for route ${n + 1}`;
            assert.deepEqual(faults(none).filter(code => !code.endsWith('never-moves')), [], 'the hearing costs the story meter now');
            const back = withSet(none, SETS.both);
            assert.deepEqual(faults(back), []);
            const again = withSet(back, [DREAD]);
            assert.deepEqual(again.parts.routes.value.lock.ask.options, ask.options, 'no answer is lost on the way');
        });
    }

    it('takes where somebody starts along to the meter of the same role', () => {
        const build = laidOut({ length: 'short', kind: 'romance', meters: SETS.both });
        const [npc] = build.brief.kamige.bonded;
        build.parts.bonds.value.people[npc] = { ...TAGS, start: { heart: 1, trust: 1 } };
        assert.deepEqual(faults(build), []);
        const other = withSet(build, SETS['another and trust']);
        assert.deepEqual(other.parts.bonds.value.people[npc].start, { 'meter-1': 1, trust: 1 });
        const one = withSet(build, SETS.heart);
        assert.deepEqual(one.parts.bonds.value.people[npc].start, { heart: 1 });
        assert.deepEqual([...faults(other), ...faults(one)], []);
    });

    it('leaves everything alone while the meters stay as they are', () => {
        const build = laidOut({ length: 'long', kind: 'both', meters: SETS.both, byHand: 2 });
        assert.deepEqual(withMeters(build, build).parts, build.parts);
    });
});

const withBonds = (build, bonds) => withMeters({ ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, bonds } } }, build);
const priceOf = build => build.parts.testimonies.value.testimonies[0].routes.costly.effects;
/** What Play answers: nothing, or the lines it lists. */
const refusals = build => {
    try {
        playPlan(build);
        return [];
    } catch (error) {
        return error.details?.problems ?? error.extra?.problems ?? error.problems ?? [{ text: error.message }];
    }
};
const OFF = { part: 'brief', id: 'bonds', text: 'Bonds are off, but the chapters still hold routes for people to bond with. Turn bonds on again, or clear the chapters on the Scenes tab and lay them out again. A version is saved first.' };
const ON = { part: 'scenes', text: 'The chapters were laid out without bonds. Clear them on the Scenes tab, then lay them out again. A version is saved first.' };

describe('Bonds switched after the chapters are laid out', () => {
    for (const length of ['short', 'epic']) {
        for (const [name, meters] of Object.entries({ 'on the two meters it starts with': SETS.both, 'on one meter': SETS.heart, 'with a story meter too': [HEART, TRUST, { id: 'rumour', name: 'Rumour', icon: 'eye' }] })) {
            it(`gives a mystery with bonds back as it was: ${length}, ${name}`, () => {
                const build = laidOut({ length, kind: 'mystery', meters });
                if (meters.length === 3) readingsOf(build)[0].decisions[0].options.at(-1).effects = [{ type: 'meter.add', meter: 'rumour', amount: 1 }];
                assert.deepEqual(refusals(build), []);
                const off = withBonds(build, false);
                assert.deepEqual(refusals(off), [OFF]);
                assert.deepEqual(priceOf(off), [{ type: 'meter.add', meter: meters[2]?.id ?? 'dread', amount: 1 }], 'the hearing still costs something');
                assert.deepEqual(allWords(off), allWords(build));
                const later = withMeters({ ...off, title: 'Saved once more' }, off);
                assert.deepEqual(later.parts, off.parts);
                const on = withBonds(later, true);
                assert.deepEqual(refusals(on), []);
                assert.deepEqual(on.brief.kamige.meters.map(meter => meter.id), meters.map(meter => meter.id));
                assert.deepEqual(allWords(on), allWords(build));
                for (const part of ['scenes', 'talks', 'routes', 'endings', 'bonds']) assert.deepEqual(on.parts[part].value, build.parts[part].value, part);
            });
        }

        for (const [name, meters] of Object.entries({ 'on the meter it starts with': undefined, 'on a meter of its own': [{ id: 'suspicion', name: 'Suspicion', icon: 'eye' }] })) {
            it(`leaves a plain mystery as playable as it was: ${length}, ${name}`, () => {
                const build = laidOut({ length, kind: 'plain', meters });
                readingsOf(build)[0].decisions[0].options.at(-1).effects = [{ type: 'meter.add', meter: meters?.[0].id ?? 'dread', amount: 1 }];
                assert.deepEqual(refusals(build), []);
                const on = withBonds(build, true);
                assert.deepEqual(refusals(on), [ON]);
                assert.equal(priceOf(on).length, 1);
                const off = withBonds(on, false);
                assert.deepEqual(refusals(off), []);
                for (const part of ['scenes', 'talks', 'testimonies', 'endings']) assert.deepEqual(off.parts[part].value, build.parts[part].value, part);
            });
        }

        it(`lets the price follow when one story meter takes the place of another: ${length}`, () => {
            const build = laidOut({ length, kind: 'plain', meters: [DREAD] });
            priceOf(build)[0].amount = 2;
            readingsOf(build)[0].decisions[0].options.at(-1).effects = [{ type: 'meter.add', meter: 'dread', amount: 1 }];
            const rumour = { id: 'rumour', name: 'Rumour', icon: 'eye' };
            const swapped = withSet(build, [rumour]);
            assert.deepEqual(refusals(swapped), []);
            assert.deepEqual(priceOf(swapped), [{ type: 'meter.add', meter: 'rumour', amount: 2 }]);
            const steps = withSet(withSet(build, [DREAD, rumour]), [rumour]);
            assert.deepEqual(refusals(steps), []);
            assert.deepEqual(priceOf(steps), [{ type: 'meter.add', meter: 'rumour', amount: 2 }]);
        });
    }

    it('says that a price is missing when the way out is written', () => {
        const build = laidOut({ length: 'short', kind: 'plain' });
        priceOf(build).length = 0;
        const texts = refusals(build).map(problem => problem.text);
        assert.ok(texts.some(text => text.includes('costs nothing yet')), texts.join(' '));
        assert.ok(!texts.some(text => /Write one/.test(text)), texts.join(' '));
    });
});

/** The build after a change of its Brief, and what the change said about itself. */
const changed = (build, kamige) => {
    const notices = [];
    return { build: withMeters({ ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, ...kamige } } }, build, notices), notices };
};
const payingLines = (build, scenes, amount, count) => {
    const { bonded, meters } = build.brief.kamige;
    for (const scene of scenes) {
        const here = bonded.filter(id => scene.present.includes(id));
        if (!here.length) continue;
        build.parts.talks.value[scene.id] = Array.from({ length: count }, (_, n) => ({
            id: `${scene.id}-own-${n}`, npc: here[n % here.length], kind: 'tell', label: `Say kind thing number ${n}`, gist: 'They smile.',
            effects: [{ type: 'meter.add', meter: meters[n % meters.length].id, npc: here[n % here.length], amount }],
        }));
    }
};
/** Every answer and line that can pay points, by where it stands. */
const payers = build => new Map([
    ...readingsOf(build).flatMap(scene => scene.decisions.flatMap(decision => decision.options.map(option => [`${decision.id}:${option.id}`, option]))),
    ...Object.values(build.parts.talks.value).flat().map(line => [line.id, line]),
]);
const paysOf = entry => (entry.effects ?? []).reduce((sum, effect) => sum + (effect.type === 'meter.add' ? effect.amount : 0), 0);
const total = build => [...payers(build).values()].reduce((sum, entry) => sum + paysOf(entry), 0);

describe('What a change of meters does unasked', () => {
    it('says how many points it took off, also when they were too many before', () => {
        const build = laidOut({ length: 'short', kind: 'romance', meters: SETS.both });
        const [scene] = readingsOf(build);
        scene.title = 'The long wait';
        payingLines(build, [scene], 2, 4);
        assert.ok(faults(build).some(code => code.includes('points')), 'too much before the change');
        const after = changed(build, { meters: SETS['another and trust'] });
        assert.deepEqual(faults(after.build), []);
        const lost = total(build) - total(after.build);
        assert.ok(lost > 1);
        assert.equal(after.notices.length, 1);
        assert.ok(after.notices[0].includes(`${lost} points were taken off in 'The long wait'`), after.notices[0]);
        translates(after.notices);
        assert.deepEqual(changed(after.build, { meters: SETS.both }).notices, [], 'nothing is left to take off');
    });

    it('takes nothing off that could have stayed', () => {
        const build = laidOut({ length: 'epic', kind: 'romance', people: 5, meters: SETS.both });
        payingLines(build, readingsOf(build).filter(scene => scene.act < 3), 2, 10);
        const { build: after, notices } = changed(build, { meters: SETS['another and trust'] });
        assert.deepEqual(faults(after), []);
        assert.equal(notices.length, 1);
        assert.match(notices[0], / points were taken off in \d+ scenes, such as '/);
        translates(notices);
        const { written } = kamigeWritten(after);
        const now = payers({ parts: { scenes: { value: written.chart }, talks: { value: written.talks } } });
        let lowered = 0;
        for (const [place, entry] of payers(build)) {
            const paying = now.get(place);
            if (paysOf(paying) >= paysOf(entry)) continue;
            lowered++;
            const kept = paying.effects;
            for (const effect of entry.effects) {
                const meter = effect.meter === 'heart' ? 'meter-1' : effect.meter;
                paying.effects = [...kept, { ...effect, meter, amount: 1 }];
                assert.ok(crowdedPoints(written, 'epic'), `a point could have stayed on ${place}`);
            }
            paying.effects = kept;
        }
        assert.ok(lowered > 20);
    });

    it('keeps the stage that was chosen while the player is asked instead', () => {
        const build = laidOut({ length: 'standard', kind: 'romance', meters: SETS.both });
        const lockOf = entry => entry.parts.routes.value.lock;
        lockOf(build).stage = 'close';
        const none = withSet(build, [DREAD]);
        assert.equal(lockOf(none).mode, 'chosen');
        assert.ok(!faults(none).some(code => code.includes('stage')), faults(none).join(' '));
        assert.equal(lockOf(withSet(none, SETS.both)).stage, 'close');
        const asked = mode => entry => withMeters({ ...entry, parts: { ...entry.parts, routes: { ...entry.parts.routes, value: { ...entry.parts.routes.value, lock: { ...lockOf(entry), mode } } } } }, entry);
        const chosen = asked('chosen')(build);
        assert.ok(lockOf(chosen).ask);
        assert.deepEqual(faults(chosen), []);
        assert.equal(lockOf(asked('earned')(chosen)).stage, 'close');
    });

    it('asks a story meter for the price before it asks somebody else, and says when it does that', () => {
        const build = laidOut({ length: 'short', kind: 'both', meters: SETS.both });
        const [first, second] = build.brief.kamige.bonded;
        const third = namesOf(build).people.find(person => !build.brief.kamige.bonded.includes(person.id)).id;
        const [hearing] = build.parts.testimonies.value.testimonies;
        Object.assign(hearing, { npc: third, title: 'What was seen' });
        priceOf(build)[0].npc = first;
        const others = changed(build, { bonded: [second] });
        assert.deepEqual(priceOf(others.build), [{ type: 'meter.add', meter: 'trust', npc: second, amount: -1 }]);
        assert.equal(others.notices.length, 1);
        assert.match(others.notices[0], /^The costly way in 'What was seen' now takes points of Trust from /);
        build.brief.kamige.meters = [HEART, TRUST, DREAD];
        const story = changed(build, { bonded: [second] });
        assert.deepEqual(priceOf(story.build), [{ type: 'meter.add', meter: 'dread', amount: 1 }]);
        assert.deepEqual(story.notices, []);
    });

    it('says by name who pays now, whatever their route is called', () => {
        for (const guest of [null, { id: 'guest-miruku', name: 'Miruku', role: 'starter' }]) {
            const build = laidOut({ length: 'short', kind: 'both', meters: SETS.both });
            const [first, second] = build.brief.kamige.bonded;
            const { people } = namesOf(build);
            const payer = guest ?? people.find(person => person.id === second);
            build.parts.testimonies.value.testimonies[0].npc = people.find(person => !build.brief.kamige.bonded.includes(person.id)).id;
            priceOf(build)[0].npc = first;
            build.parts.routes.value.routes.push({ id: payer.id, npc: payer.id, title: 'The Lantern Road' });
            const notices = [];
            const next = { ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, bonded: [payer.id] } } };
            withMeters(next, build, notices, () => ({ gm: null, invited: guest ? [guest] : [] }));
            assert.equal(notices.length, 1);
            assert.ok(notices[0].includes(` from ${payer.name}, because`), notices[0]);
        }
    });

    it('never shows an id for a hearing or a person whose name is not known', () => {
        const build = laidOut({ length: 'short', kind: 'both', meters: SETS.both });
        const [hearing] = build.parts.testimonies.value.testimonies;
        const { people } = namesOf(build);
        const [first] = build.brief.kamige.bonded;
        Object.assign(hearing, { npc: people.find(person => !build.brief.kamige.bonded.includes(person.id)).id, title: '' });
        priceOf(build)[0].npc = first;
        const scene = build.parts.scenes.value.scenes.find(one => one.id === hearing.scene);
        // Whatever is no name has to change with the language, so nothing of it may stand in a gap of the sentence.
        const shouted = Object.fromEntries(Object.keys(MARKED).map(key => [key, key.toUpperCase()]));
        const second = build.brief.kamige.bonded[1];
        const { name } = people.find(person => person.id === second);
        for (const [title, called] of [['The Cellar Stairs', '\'The Cellar Stairs\''], ['', 'a testimony without a title']]) {
            scene.title = title;
            for (const [npc, who] of [['guest-0123456789ab', 'somebody who is no longer invited'], [second, name]]) {
                const { notices } = changed(build, { bonded: [npc] });
                assert.equal(notices.length, 1);
                const told = `The costly way in ${called} now takes points of Trust from ${who}, because the person in that hearing is nobody to bond with. You can change the price on the Puzzles tab.`;
                assert.equal(notices[0], told);
                const names = [title, 'Trust', npc === second ? name : ''].filter(Boolean);
                assert.equal(localizeString(told, shouted), names.reduce((text, one) => text.replace(one.toUpperCase(), one), told.toUpperCase()));
            }
        }
    });

    it('saves a half-written story whose points cannot be counted', () => {
        const story = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/kamige/kneading-you.json', import.meta.url), 'utf8'));
        const { build } = newBuild({ id: ID, seed: 'seed', at: AT, ...buildFromKamige(story) });
        build.parts.routes.value.routes = [null];
        const next = structuredClone(build);
        next.brief.kamige.meters = [TRUST];
        const notices = [];
        const saved = withMeters(next, build, notices);
        assert.deepEqual(saved.brief.kamige.meters.map(meter => meter.id), ['trust']);
        assert.equal(saved.parts.scenes.value.scenes.length, build.parts.scenes.value.scenes.length);
        assert.deepEqual(notices, []);
    });
});

describe('Bonds turned on while there is no room for their meters', () => {
    const named = (id, name) => ({ id, name, icon: 'star', scope: 'story' });
    const brief = (build, kamige) => ({ ...build, brief: { ...build.brief, kamige: { ...build.brief.kamige, ...kamige } } });
    const start = laidOut({ length: 'short', kind: 'mystery', meters: SETS.both });
    const off = withMeters(brief(start, { bonds: false }), start);

    for (const [count, how] of [[3, 'one'], [4, 'two']]) {
        it(`keeps all ${count} meters, leaves bonds off and says what to take out`, () => {
            const own = ['Dread', 'Fog', 'Rumour', 'Salt'].slice(0, count).map((name, at) => named(`own-${at}`, name));
            const full = withMeters(brief(off, { meters: own }), off);
            for (const change of [{ bonds: true }, { focus: 'romance' }]) {
                const notices = [];
                const after = withMeters(brief(full, change), full, notices);
                assert.deepEqual(after.brief.kamige, full.brief.kamige);
                assert.deepEqual(notices, [
                    `Bonds stay off until you take out ${how} of these meters: ${own.map(meter => `'${meter.name}'`).join(', ')}.`,
                    'Bonds bring back these meters: \'Heart\', \'Trust\'. A kamige holds four meters at most.',
                ]);
                translates(notices);
            }
            const roomy = withMeters(brief(full, { meters: own.slice(0, 2) }), full);
            const notices = [];
            const on = withMeters(brief(roomy, { bonds: true }), roomy, notices);
            assert.deepEqual(on.brief.kamige.meters.map(meter => meter.name), ['Heart', 'Trust', 'Dread', 'Fog']);
            assert.deepEqual(notices, []);
        });
    }
});
