// What the server says to the player about a kamige has a key of its own, so that a page in another
// language can say it too, while names and a model's own words stay as they were written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import { buildFromKamige } from '../src/boxes-and-kitties/builder/kamige-compile.js';
import { STALE_BEFORE, acceptProposal, makeProposal, newBuild, partMoved, setPart, valueHash } from '../src/boxes-and-kitties/builder/model.js';
import { lateBefore } from '../src/boxes-and-kitties/builder/plan.js';
import { sampleCoverage } from '../src/boxes-and-kitties/builder/sample.js';
import { checkQuestions, kamigeCheckModule } from '../src/boxes-and-kitties/modules/build-kamige-check.js';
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
