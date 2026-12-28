import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWorkroomPerson, workroomFace } from '../src/boxes-and-kitties/art/workroom-cast.js';
import { proofSeen } from '../src/boxes-and-kitties/art/story-art.js';
import { epilogueContext } from '../src/boxes-and-kitties/prompts/context.js';
import { bundledKamige, bundledScenarios } from '../src/boxes-and-kitties/scenarios.js';
import { evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { layOutWorkroomWorld, storyWords, STORY_GENDERS, workroomStoryGenders } from '../src/boxes-and-kitties/rules/story-gender.js';

test('all 27 Workroom combinations lay out pronouns independently without changing story choices', () => {
    const original = bundledKamige().entries['the-parcel-for-nobody'];
    const { chart, routes } = original.world.sealed.kamige;
    const subjects = { male: 'He is', female: 'She is', neutral: 'They are' };
    for (const miso of STORY_GENDERS) {
        for (const taro of STORY_GENDERS) {
            for (const nori of STORY_GENDERS) {
                const genders = workroomStoryGenders({ miso: 'neutral', taro: 'male', nori: 'male' }, { miso, taro, nori });
                const world = structuredClone(original.world);
                layOutWorkroomWorld(world, genders, original.workroomVoices);
                const kamige = world.sealed.kamige;
                assert.deepEqual(kamige.chart.scenes.map(scene => scene.id), chart.scenes.map(scene => scene.id));
                assert.deepEqual(kamige.routes.routes.map(route => route.id), routes.routes.map(route => route.id));
                assert.equal(storyWords('{Miso.They} {miso.is}; {taro.They} {taro.is}; {nori.They} {nori.is}', genders),
                    [miso, taro, nori].map(gender => subjects[gender]).join('; '));
                assert.doesNotMatch(JSON.stringify(world.sealed.kamige.talks), /\{(?:miso|taro|nori)\./);
            }
        }
    }
});

test('Doors has no fights and selects its four gentle endings from play', () => {
    const { entries } = bundledScenarios();
    const { world } = entries['doors-at-six'];
    const { sealed } = world;
    assert.deepEqual(sealed.encounters, []);
    for (const action of sealed.locations.flatMap(place => place.affordances).concat(sealed.finale)) {
        assert.ok(!['melee', 'ranged'].some(skill => action.skill === skill || action.skills?.includes(skill)), action.id);
    }
    const flags = { goal_won: true, miso_first_line: true, taro_page_two: true, nori_surprise_ready: true };
    const ending = (outcome, change = {}) => evaluateEnding({ turn: 25, flags, ...change }, world, { finale: { outcome } });
    assert.equal(ending(OUTCOMES.SUCCESS).title, 'Standing Room');
    assert.equal(ending(OUTCOMES.CRITICAL_SUCCESS, { flags: { ...flags, miso_first_line: false } }).title, 'Small but Warm');
    assert.equal(ending(OUTCOMES.PARTIAL_SUCCESS).title, 'On the Stairs');
    assert.equal(ending(OUTCOMES.FAILURE).title, 'Tea for Four');
    const tea = sealed.endings.find(entry => entry.id === 'end-defeat');
    const narration = epilogueContext({ world, state: { ending: ending(OUTCOMES.FAILURE) } });
    assert.ok(narration.ruling.mustShow.includes(tea.epilogueFacts.join('\n\n')));
    assert.equal(narration.bad, false);
    for (const change of [{ sheet: { health: { now: 0 } } }, { sheet: { resolve: { now: 0 } } }, { clocks: { doom: { now: 4, max: 4 } } }]) {
        const result = ending(null, change);
        assert.equal(result.title, 'Tea for Four');
        assert.equal(result.class, 'defeat');
        assert.doesNotMatch(result.cause, /kill|wound|death/);
        assert.equal(proofSeen({ ...change, noFights: true, ending: result }, 'ending:end-defeat'), true);
    }
});

test('every Workroom face uses the chosen bundled assistant when art packs are off', () => {
    for (const person of ['miso', 'taro', 'nori']) {
        for (const gender of STORY_GENDERS) {
            const face = workroomFace({ npcId: person }, { [person]: gender }, new Set());
            const prefix = `api/characters/assistants/${person}-${gender}/expressions/`;
            assert.equal(face.url, `${prefix}neutral`);
            assert.equal(face.expressions.flustered, `${prefix}embarrassment`);
            assert.equal(face.expressions.worried, `${prefix}nervousness`);
            assert.equal(Object.keys(face.expressions).length, 12);
        }
    }
    assert.equal(isWorkroomPerson({ npcId: 'ottoline-brannigan' }, {}), true);
    assert.equal(workroomFace({ npcId: 'ottoline-brannigan' }, {}, new Set()), null);
    assert.equal(workroomFace({ npcId: 'miso' }, undefined, new Set()), null);
});
