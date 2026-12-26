// What the server says to the player about a kamige has a key of its own, so that a page in another
// language can say it too, while names and a model's own words stay as they were written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { assertBeginCast, castMissingMessage, crowdedError, leftOutError, lostCastError, unreadableCastError } from '../src/boxes-and-kitties/builder/kamige-cast.js';
import { STALE_BEFORE, acceptProposal, makeProposal, newBuild, partMoved, setPart, valueHash } from '../src/boxes-and-kitties/builder/model.js';
import { lateBefore } from '../src/boxes-and-kitties/builder/plan.js';
import { sampleCoverage } from '../src/boxes-and-kitties/builder/sample.js';
import { checkQuestions, kamigeCheckModule } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
import { GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { localizeString } from '../public/scripts/ui-localization.js';
import { AT, ID } from './boxes-and-kitties-build-fixture.js';

const read = file => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
const EN = read('../public/locales/neconyan/en.json');
const story = () => {
    const { build, errors } = newBuild({ id: ID, seed: 'seed', at: AT, ...buildFromKamige(read('../default/content/boxes-and-kitties/kamige/twelve-for-supper.json')) });
    assert.deepEqual(errors, []);
    return build;
};

describe('A finding of the check', () => {
    const question = { key: 'q1', part: 'testimonies', where: 'The lamp', issue: 'The statement and what breaks it can both be true.', suggestion: 'Change the false statement so that the evidence shows it cannot be true.' };
    const found = reply => kamigeCheckModule.validate({ answers: { q1: { answer: 'yes', ...reply } } }, { questions: [question] }).value.findings[0];

    it('marks the sentences the game wrote itself, behind the player\'s own title', () => {
        assert.deepEqual(found({}), {
            part: 'testimonies', issue: `The lamp: ${question.issue}`, suggestion: `The lamp: ${question.suggestion}`,
            fixed: { issue: question.issue, suggestion: question.suggestion },
        });
    });

    it('never marks a model\'s words', () => {
        assert.deepEqual(found({ why: 'It went out twice.', suggestion: 'Say it did not.' }), { part: 'testimonies', issue: 'The lamp: It went out twice.', suggestion: 'The lamp: Say it did not.' });
        assert.deepEqual(found({ why: 'It went out twice.' }).fixed, { suggestion: question.suggestion });
    });

    it('has a key for every sentence it can fall back on', () => {
        const questions = checkQuestions(story()).flat();
        assert.ok(questions.length);
        for (const text of questions.flatMap(entry => [entry.issue, entry.suggestion])) assert.ok(Object.hasOwn(EN, text), text);
    });
});

it('Every line under a sample scene is one text with a key', () => {
    const build = story();
    const said = new Set();
    for (const script of ['ahead', 'live']) {
        build.brief.kamige = { ...build.brief.kamige, script };
        for (const standIn of [true, false]) said.add(sampleCoverage(build, standIn));
    }
    assert.equal(said.size, 4);
    for (const text of said) assert.ok(Object.hasOwn(EN, text), text);
});

describe('An outdated suggestion', () => {
    const other = value => value.map((fact, at) => (at ? fact : { ...fact, text: 'Something else happened.' }));
    const suggest = (build, before) => makeProposal(build, { id: 'p-1', part: 'facts', after: build.parts.facts.value, coverage: 'Words.', by: { kind: 'model', label: 'Mock' }, at: AT, late: true, before });
    const refusal = build => {
        try { acceptProposal(build, 'p-1'); } catch (error) { return error.message; }
        return '';
    };
    const MOVED = 'Something this suggestion was written from has changed. Check the suggestion, then use it again.';
    const CHANGED = 'You changed this part while it was being written. Check the suggestion, then use it again.';

    it('blames the player only when the part itself changed', () => {
        const build = story();
        const moved = suggest(build, STALE_BEFORE);
        assert.equal(partMoved(moved, moved.proposals[0]), false);
        assert.equal(refusal(moved), MOVED);
        const changed = setPart(suggest(build, valueHash(build.parts.facts.value)), 'facts', other(build.parts.facts.value));
        assert.equal(partMoved(changed, changed.proposals[0]), true);
        assert.equal(refusal(changed), CHANGED);
        for (const text of [MOVED, CHANGED]) assert.ok(Object.hasOwn(EN, text), text);
    });

    it('remembers which of the two it was', () => {
        assert.equal(lateBefore('a', 'a', {}), 'a');
        assert.equal(lateBefore('a', 'b', { moved: true, touched: true }), 'a', 'the part itself changed');
        assert.equal(lateBefore('a', 'a', { moved: true, touched: true }), STALE_BEFORE);
        const locked = lateBefore('a', 'a', { touched: true });
        assert.ok(locked !== 'a' && locked !== STALE_BEFORE, 'a part that was locked meanwhile stays outdated');
    });
});

describe('What is said about an invited character who is missing', () => {
    // Every key in another language, so a line that was not translated shows.
    const marked = Object.fromEntries(Object.keys(EN).map(key => [key, `\u00a4${key}`]));
    const people = [{ id: 'a', key: 'mira.png', name: 'Mira', role: 'guest' }, { id: 'b', key: 'jade.png', name: 'Jade', role: null }];
    const translated = (message, names) => {
        for (const line of message.split('\n')) assert.ok(localizeString(line, marked).startsWith('\u00a4'), line);
        for (const name of names) assert.ok(message.split('\n').some(line => localizeString(line, marked).includes(name)), name);
    };
    const refusal = act => {
        try { act(); } catch (error) { return error.message; }
        return assert.fail('nothing was refused');
    };

    for (const reason of [undefined, 'card', 'unreadable', 'replaced', 'unsure', 'several']) {
        it(`has whole sentences about one, about several and about nobody by name: ${reason ?? 'gone'}`, () => {
            const problems = people.map(person => ({ ...person, reason }));
            translated(castMissingMessage(problems.slice(0, 1)), ['Mira']);
            translated(castMissingMessage(problems), ['Mira', 'Jade']);
            translated(castMissingMessage(problems.map(person => ({ ...person, name: null }))), ['mira.png', 'jade.png']);
            const sealed = castMissingMessage(problems, { sealed: true });
            translated(sealed, []);
            assert.doesNotMatch(sealed, /mira|jade/i);
        });
    }

    it('has one for a file that does not say who is who, and never shows an id', () => {
        const message = castMissingMessage([{ id: 'c-0123456789abcdef0123', name: null, role: null, reason: 'unsaid' }]);
        assert.match(message, /^The file this kamige came from does not say which/);
        assert.doesNotMatch(message, /c-0123|invite them again/);
        translated(message, []);
    });

    it('has them for a story that cannot begin', () => {
        translated(lostCastError().message, []);
        const selection = { id: 's', items: people };
        const needed = people.map(person => ({ ...person, needed: true }));
        for (const many of [1, 2]) {
            const some = needed.slice(0, many);
            for (const setup of [{ selection: null, manifest: null }, { selection, manifest: { members: [] } }]) {
                translated(refusal(() => assertBeginCast(some, setup)), some.map(person => person.name));
                const sealed = refusal(() => assertBeginCast(some, { ...setup, sealed: true }));
                translated(sealed, []);
                assert.doesNotMatch(sealed, /mira|jade/i);
            }
        }
    });

    it('has them for somebody taken out, a card that cannot be read, two faults at once and a full story', async () => {
        const ids = ['c-0123456789abcdef0123', 'c-0123456789abcdef0124'];
        const saved = people.map((person, n) => ({ ...person, id: ids[n], away: 'left' }));
        for (const many of [1, 2]) {
            const build = { ...story(), setup: { castSelection: { id: 's', people: saved.slice(0, many) } } };
            build.brief = { ...build.brief, kamige: { bonded: ids.slice(0, many) } };
            translated((await leftOutError(build, [])).message, people.slice(0, many).map(person => person.name));
            const sealed = (await leftOutError({ ...build, sealed: true }, [])).message;
            translated(sealed, []);
            assert.doesNotMatch(sealed, /mira|jade/i);
        }
        translated((await unreadableCastError(people, [], null)).message, []);
        translated(castMissingMessage([{ ...people[0], reason: 'card' }, { ...people[1], reason: 'replaced' }], { sealed: true }), []);
        const crowd = [{}, {}, {}];
        for (const bonded of [[], ['npc-gm-avatar']]) translated(crowdedError({ ...story(), brief: { kamige: { bonded } } }, crowd).message, []);
    });
});

describe('The question whether a statement and its evidence can both be true', () => {
    const asked = (build, people) => checkQuestions(build, people).flat().find(question => question.part === 'testimonies');
    const heard = npc => {
        const build = story();
        build.parts.testimonies.value.testimonies[0].npc = npc;
        return build;
    };

    it('says who speaks, by the name the player sees', () => {
        const build = story();
        const { npc, contradictions: [entry], statements } = build.parts.testimonies.value.testimonies[0];
        const person = build.parts.cast.value.find(one => one.name.toLowerCase().replace(/[^a-z]+/g, '-') === npc);
        assert.equal(asked(build).show.speaker, person.name);
        assert.equal(asked(build).show.statement, statements.find(one => one.id === entry.statement).text);
        // A route has the id of its person, and its title is not a name.
        build.parts.routes.value.routes = [{ id: npc, npc, title: 'The Lantern Route' }];
        assert.equal(asked(build).show.speaker, person.name);

        const invited = [{ id: 'guest-miruku', name: 'Miruku', role: 'guest' }];
        assert.equal(asked(heard('guest-miruku'), { invited }).show.speaker, 'Miruku');
        for (const gmInStory of [true, false]) {
            const led = heard(GM_AVATAR_ID);
            led.setup = { ...led.setup, gm: 'beau', gmInStory };
            assert.equal(asked(led, { gm: { name: 'butler-card', displayName: 'Kuro' } }).show.speaker, 'Kuro');
            assert.ok(asked(led).show.speaker.length > 1);
        }
        // Somebody nobody has named yet is never shown by an id.
        assert.equal(asked(heard('npc-9')).show.speaker, 'the witness');
    });

    it('says what a yes and what a no mean', () => {
        const { ask } = asked(story());
        assert.match(ask, /"I" in the statement is the speaker/);
        assert.match(ask, /Can both be true\?/);
        assert.match(ask, /When they can both be true, that is the trouble and the answer is yes/);
        assert.match(ask, /when they cannot both be true, nothing is wrong and the answer is no/);
    });

    it('keeps the speaker out of what the game itself writes into a finding', () => {
        const build = heard('guest-miruku');
        const { show: _show, ...rest } = asked(build, { invited: [{ id: 'guest-miruku', name: 'Miruku' }] });
        assert.doesNotMatch(JSON.stringify(rest), /Miruku/);
    });
});
