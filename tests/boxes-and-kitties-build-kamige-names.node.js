// Renaming a person or a place in a kamige build (milestone V10).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { compileBuild } from '../src/boxes-and-kitties/builder/compile.js';
import { playPlan } from '../src/boxes-and-kitties/builder/begin.js';
import { conditionsOf } from '../src/boxes-and-kitties/builder/kamige-conditions.js';
import { kamigeReason } from '../src/boxes-and-kitties/builder/kamige-reasons.js';
import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { labelsOf, namesOf, renamesBetween, withRenames } from '../src/boxes-and-kitties/builder/kamige-names.js';
import { newBuild } from '../src/boxes-and-kitties/builder/model.js';
import { checkQuestions, exactFindings } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import { GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';

const STORIES = ['kneading-you', 'twelve-for-supper'];
const buildOf = id => newBuild({ id: ID, seed: 'seed', at: AT, ...buildFromKamige(JSON.parse(fs.readFileSync(new URL(`../default/content/boxes-and-kitties/kamige/${id}.json`, import.meta.url), 'utf8'))) }).build;
const named = names => names.map((name, index) => ({ id: `${name}-${index}`, name }));

const NEW_NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Echo', 'Zeta'];

describe('The names in a kamige build', () => {
    for (const id of STORIES) {
        it(`gives the people and places of ${id} the ids their story has`, () => {
            const build = buildOf(id);
            const { sealed } = compileBuild(build).world;
            const { people, places, actions } = namesOf(build);
            assert.deepEqual(actions.map(action => action.id), sealed.locations.flatMap(place => place.affordances.map(action => action.id)));
            assert.deepEqual(people.map(person => person.id), sealed.cast.slice(0, people.length).map(person => person.id));
            assert.deepEqual(places.map(place => place.id), sealed.locations.map(place => place.id));
        });

        it(`still compiles ${id} after everybody and every place has a new name`, () => {
            const before = buildOf(id);
            const changed = structuredClone(before);
            // Somebody never met is known only through a fact that names them, so the facts take the new names too.
            changed.parts.cast.value.forEach((person, index) => {
                const words = person.name.split(/[^\p{L}]+/u).filter(word => word.length > 3);
                person.name = `${NEW_NAMES[index]} New`;
                for (const fact of changed.parts.facts.value.filter(entry => entry.text)) {
                    fact.text = fact.text.replace(/\p{L}+/gu, word => (words.includes(word) ? NEW_NAMES[index] : word));
                }
            });
            changed.parts.core.value.places = changed.parts.core.value.places.map((_, index) => `New Place ${'ABCDEF'[index]}`);
            assert.equal(compileBuild(changed).ok, false, 'a new name alone breaks the story');
            const result = compileBuild(withRenames(changed, before));
            assert.deepEqual([result.ok, result.errors], [true, []]);
        });
    }

    it('keeps a scene on its action when the action gets another skill or place name', () => {
        const before = buildOf('kneading-you');
        const checked = build => build.parts.scenes.value.scenes.flatMap(scene => scene.checked ?? []);
        const textsOf = build => checked(build).map(id => namesOf(build).actions.find(action => action.id === id)?.name);
        assert.ok(checked(before).length);
        const changed = structuredClone(before);
        const [first] = checked(before);
        const slot = changed.parts.places.value.findIndex(place => place.actions.some(action => action.text === textsOf(before)[0]));
        const action = changed.parts.places.value[slot].actions.find(entry => entry.text === textsOf(before)[0]);
        action.skill = action.skill === 'lore' ? 'notice' : 'lore';
        changed.parts.core.value.places[slot] = 'A Very Long Place Name Indeed';
        const followed = withRenames(changed, before);
        assert.notEqual(checked(followed)[0], first);
        assert.deepEqual(textsOf(followed), textsOf(before));
    });

    it('follows a new name, a new order and somebody taken out', () => {
        const old = named(['Ada', 'Bo', 'Cy']);
        assert.deepEqual(renamesBetween(old, [{ id: 'ada-0', name: 'Ada' }, { id: 'dot', name: 'Dot' }, { id: 'cy-2', name: 'Cy' }]), { 'Ada-0': 'ada-0', 'Bo-1': 'dot', 'Cy-2': 'cy-2' });
        assert.deepEqual(renamesBetween(old, [old[2], old[0], old[1]]), {}, 'only a new order');
        assert.deepEqual(renamesBetween(old, [old[0], old[2]]), {}, 'the others stay who they were');
    });

    it('says what to do when a new name leaves a question without its answer', () => {
        const before = buildOf('twelve-for-supper');
        const changed = structuredClone(before);
        changed.parts.cast.value.find(person => person.name === 'Rumia Rudd').name = 'Echo New';
        const { ok, errors } = compileBuild(withRenames(changed, before));
        assert.equal(ok, false);
        const [reason] = errors.map(({ code }) => kamigeReason(code));
        assert.deepEqual([reason.part, /twelfth-chair.*A person counts once the player has met them, or once a fact the player holds names them\./.test(reason.text)], ['testimonies', true]);
        assert.match(kamigeReason('cast.person.4:banned-name(Hale)').text, /does not use the name 'Hale'/);
    });

    it('calls a line by its words, as the page does', () => {
        const build = buildOf('twelve-for-supper');
        const line = Object.values(build.parts.talks.value).flat().find(entry => entry.label);
        const { text } = kamigeReason(`line.${line.id}:speaker-absent:somebody`, labelsOf(build));
        assert.ok(text.startsWith(`The line '${line.label}' is said by somebody`), text);
        assert.ok(!text.includes(line.id));
    });

    it('calls a route by the name the page shows', () => {
        const build = buildOf('twelve-for-supper');
        const [route, other] = build.parts.routes.value.routes.filter(entry => entry.npc !== 'solo');
        const person = namesOf(build).people.find(entry => entry.id === route.npc).name;
        const said = id => kamigeReason(`route.${id}:no-good-ending`, labelsOf(build)).text;
        delete route.title;
        assert.match(said(route.id), new RegExp(`^The route '${person}' has no good ending`));
        other.title = 'The long way home';
        assert.match(said(other.id), /^The route 'The long way home' has/);
        const alone = build.parts.routes.value.routes.find(entry => entry.npc === 'solo');
        delete alone.title;
        assert.match(said(alone.id), /^The route 'Your own way' has/);
        assert.match(said('nobody-knows'), /^The route 'nobody-knows' has/);
    });

    it('says which kind of ending is missing, and leads to the endings', () => {
        for (const [code, words] of [
            ['endings:win', /^None of the endings is a good one\./],
            ['endings:loss', /^None of the endings is a bad one\./],
            ['route.kit:no-good-ending', /^The route 'kit' has no good ending\./],
            ['route.kit:only-good-endings', /^The route 'kit' has only good endings\./],
        ]) {
            const { part, text } = kamigeReason(code);
            assert.equal(part, 'endings', code);
            assert.match(text, words);
        }
        const build = buildOf('kneading-you');
        for (const ending of build.parts.endings.value) ending.class = 'victory';
        const { ok, errors } = compileBuild(build);
        assert.equal(ok, false);
        assert.ok(errors.every(({ code }) => kamigeReason(code).part === 'endings'), JSON.stringify(errors));
    });
});

describe('Somebody whose route has a title of its own', () => {
    const TITLE = 'The Lantern Road';
    const WHO = {
        'a written person': () => ({}),
        'an invited person': () => ({ id: 'guest-miruku', name: 'Miruku', cast: { invited: [{ id: 'guest-miruku', name: 'Miruku', role: 'starter' }] } }),
        'a Game Master in the story': () => ({ id: GM_AVATAR_ID, name: 'Kuro', cast: { gm: { name: 'butler-card', displayName: 'Kuro' } } }),
    };

    for (const [who, whose] of Object.entries(WHO)) {
        it(`is called by name wherever ${who} is meant, and the route by its title`, () => {
            const build = buildOf('twelve-for-supper');
            const [first] = namesOf(build).people;
            const { id = first.id, name = first.name, cast = {} } = whose();
            if (cast.gm) build.setup = { ...build.setup, gm: 'beau', gmInStory: true };
            build.brief.kamige.bonded = [id];
            build.parts.routes.value.routes = [{ id, npc: id, title: TITLE }];
            build.parts.bonds.value.people = { [id]: { clues: { warm: 'Ask about the lamps.' } } };
            const scene = build.parts.scenes.value.scenes.find(entry => !entry.testimony);
            scene.present = [id];
            scene.when = { all: [{ meter: 'trust', npc: id, op: '>=', value: 3 }, { stage: true, npc: id, op: '>=', value: 'warm' }, { route: id }] };
            build.parts.talks.value = { [scene.id]: [{ id: 'ask-lamps', npc: id, kind: 'ask', label: 'Ask about the lamps', gist: 'They were lit.' }] };
            build.parts.script.value.scenes = { [scene.id]: { lines: [{ speaker: id, text: 'They were lit.' }] } };

            const labels = labelsOf(build, cast.gm, cast.invited);
            for (const code of [`bonded.${id}:repeated`, `people.${id}:likes`]) {
                const { text } = kamigeReason(code, labels);
                assert.ok(text.includes(`'${name}'`) && !text.includes(TITLE), text);
            }
            assert.match(kamigeReason(`testimony.h:person-unknown:${id}`, labels).text, new RegExp(`asks for '${name}'`));
            for (const code of [`route.${id}:no-good-ending`, `route.${id}:repeated`, `loops.opens.${id}:unknown`]) {
                assert.ok(kamigeReason(code, labels).text.includes(`'${TITLE}'`), code);
            }

            const said = conditionsOf(build, cast)[JSON.stringify(scene.when)];
            assert.match(said, new RegExp(`with ${name} is at least 3, the stage with ${name} is .* and the route is '${TITLE}'$`));

            const questions = checkQuestions(build, cast).flat();
            assert.equal(JSON.stringify(questions).includes(TITLE), false);
            assert.ok(questions.find(question => question.part === 'bonds').where.startsWith(`${name}, `));
            const { show } = questions.find(question => question.at === scene.id);
            assert.deepEqual([show.peoplePresent, show.talkLines[0].speaker, show.parts[0].lines], [[name], name, [`${name}: They were lit.`]]);
        });
    }

    it('is named in what the check finds and in what Play refuses', () => {
        // Chapters the game lays out give a route the id of its person.
        const build = JSON.parse(JSON.stringify(buildOf('twelve-for-supper')).replaceAll('"bryony"', '"bryony-sallow"'));
        const route = build.parts.routes.value.routes.find(entry => entry.id === entry.npc);
        const { name } = namesOf(build).people.find(person => person.id === route.npc);
        route.title = TITLE;
        build.parts.bonds.value.people[route.npc].likes = ['no-such-tag'];
        const about = exactFindings(build).map(finding => finding.issue).filter(text => text.startsWith('Bonds has something'));
        assert.deepEqual(about, [`Bonds has something about '${name}' that the game cannot use. Check their likes, their stages and their heart events.`]);
        assert.throws(() => playPlan(build), error => error.message.includes(`'${name}'`) && !error.message.includes(TITLE));
    });

    it('never lends the title to somebody who is no longer there', () => {
        const build = buildOf('twelve-for-supper');
        build.parts.routes.value.routes = [{ id: 'npc-9', npc: 'npc-9', title: TITLE }];
        const labels = labelsOf(build);
        assert.equal(kamigeReason('bonded.npc-9:person-unknown', labels).text.includes(TITLE), false);
        assert.ok(kamigeReason('route.npc-9:repeated', labels).text.includes(TITLE));
    });
});
