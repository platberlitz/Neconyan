// Skip: what counts as read, and what a scene written as you play says in short.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { joinReading, readMarks, readingOf, sceneRead } from '../src/boxes-and-kitties/rules/reading.js';
import { skippableLines } from '../src/boxes-and-kitties/rules/kamige.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { getCampaign, skipScene } from '../src/boxes-and-kitties/service.js';
import { addReading } from '../src/boxes-and-kitties/store/reading.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { kamigeSealed, kamigeWorld, newKamige, press, toNextScene } from './boxes-and-kitties-kamige-fixture.js';
import { player, start } from './boxes-and-kitties-kamige-reader.js';
import { beginStored } from './boxes-and-kitties-kamige-stored.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';

const readOf = play => readingOf(play.log, play.game.world, reduce);
const skip = play => tm.skip(play.state, play.game, { seq: play.state.seq });
const refused = code => error => error.code === code;

/** The fixture's world with its first scene changed. */
function worldWith(change) {
    const world = kamigeWorld();
    const kamige = structuredClone(kamigeSealed());
    change(kamige.chart.scenes[0], kamige.talks.c1s1, kamige);
    return { ...world, sealed: { ...world.sealed, kamige } };
}

describe('Skip in a scene written as you play', () => {
    it('hears what the scene needs in one paragraph and stops at the question', () => {
        const play = newKamige();
        const { events } = skip(play);
        play.state = play.step(play.state, events);
        const told = play.state.turns.at(-1);
        assert.equal(told.narration, 'They tell you what matters in c1s1.');
        assert.equal(told.narrationSource, 'summary');
        assert.deepEqual(play.state.kamige.scene.done, ['c1s1-must']);
        assert.ok(play.state.flags.journal_read ?? play.state.flags.includes?.('journal_read'), 'what the line gives is given');
        assert.equal(play.state.kamige.scene.closed ?? false, false);
        assert.deepEqual(play.state.kamige.chose, {}, 'nothing is chosen for the player');
        assert.ok(play.state.choices.offered.some(card => card.decision), 'the question is on the table');
        assert.equal(events.some(entry => entry.type === 'roll.resolved'), false);
        assert.throws(() => skip(play), refused('nothing_to_skip'));
    });

    it('keeps the authored order and stops before a line that is rolled for', () => {
        const line = (id, extra) => ({ id, npc: 'martin', kind: 'ask', label: id, gist: `Gist of ${id}.`, effects: [], ...extra });
        const world = worldWith((scene, talks) => {
            scene.required = ['one', 'two', 'three', 'four'];
            talks.splice(0, talks.length, line('one'), line('two', { npc: 'ada' }), line('three', { check: { stat: 'reason', risk: 'risky' } }), line('four'));
        });
        const { state } = newKamige({ world });
        assert.deepEqual(skippableLines(state, world).map(entry => entry.id), ['one', 'two']);
    });

    it('gives what the line itself gives, not one whose name ends the same', () => {
        for (const giver of ['hello', 'say-hello']) {
            const world = worldWith((scene, talks) => {
                const [{ npc, effects }] = talks.splice(0, talks.length);
                scene.required = ['hello'];
                for (const id of ['say-hello', 'hello']) {
                    talks.push({ id, npc, kind: 'ask', label: id, gist: `Gist of ${id}.`, effects: id === giver ? effects : [] });
                }
            });
            const play = newKamige({ world });
            play.state = play.step(play.state, skip(play).events);
            assert.deepEqual(play.state.kamige.scene.done, ['hello']);
            assert.equal(JSON.stringify(play.state.flags).includes('journal_read'), giver === 'hello', giver);
        }
    });

    for (const kind of ['free-time', 'route-lock', 'finale']) {
        it(`leaves a ${kind} scene alone`, () => {
            const play = newKamige();
            const world = worldWith(scene => { scene.kind = kind; });
            assert.deepEqual(skippableLines(play.state, world), []);
        });
    }

    it('leaves an open conversation, an open hearing and a written-ahead story alone', () => {
        const { state, game: { world } } = newKamige();
        assert.equal(skippableLines(state, world).length, 1);
        assert.deepEqual(skippableLines({ ...state, adventure: { ...state.adventure, talk: { npc: 'ada' } } }, world), []);
        assert.deepEqual(skippableLines({ ...state, kamige: { ...state.kamige, testimony: { id: 'x' } } }, world), []);
        assert.deepEqual(skippableLines({ ...state, kamige: { ...state.kamige, script: 'ahead' } }, world), []);
    });

    it('counts a scene as read only when its conditions read the same as before', () => {
        const world = worldWith((scene, talks) => { talks[1].when = { flag: 'came_back' }; });
        const first = newKamige({ world });
        toNextScene(first);
        const scenes = readOf(first);
        const { state } = newKamige({ world });
        assert.equal(sceneRead(scenes, state, world, 'c1s1'), true);
        const flags = Array.isArray(state.flags) ? [...state.flags, 'came_back'] : { ...state.flags, came_back: true };
        assert.equal(sceneRead(scenes, { ...state, flags }, world, 'c1s1'), false);
        assert.equal(sceneRead(scenes, state, worldWith((scene, talks) => { talks[1].when = { flag: 'came_back' }; scene.title = 'New words'; }), 'c1s1'), false);
        assert.equal(sceneRead(scenes, state, world, 'c1s2a'), false);
    });

    it('plays an old record again byte for byte, skipped scenes included', () => {
        const play = newKamige();
        play.state = play.step(play.state, skip(play).events);
        const again = play.log.reduce((state, entry, index) => reduce(state, { ...entry, seq: entry.seq ?? index + 1 }), null);
        assert.deepEqual(again.kamige.scene.done, play.state.kamige.scene.done);
    });
});

describe('Reading written lines again', () => {
    it('marks the lines of closed scenes and answered pages, never the page still open', () => {
        const play = start('kneading-you');
        const { world } = play.game;
        const scene = play.state.kamige.scene.id;
        const opening = play.state.opening.lines;
        assert.deepEqual(readMarks(readOf(play), world, [scene], opening), opening.map(() => false), 'shown, but not gone past');
        const next = player(world);
        press(play, next([...play.state.choices.offered, ...play.state.choices.talks], play.state));
        assert.deepEqual(readMarks(readOf(play), world, [scene], opening), opening.map(() => true));
        const other = [{ ...opening[0], text: `${opening[0].text} And more.` }];
        assert.deepEqual(readMarks(readOf(play), world, [scene], other), [false], 'other words are new');
        assert.deepEqual(readMarks(readOf(play), world, [], opening), opening.map(() => false), 'only within its scene');
    });

    it('never forgets, but starts again when the wording changed', () => {
        const old = { s: { v: 'a', lines: ['1'], states: ['x'] } };
        assert.deepEqual(joinReading(old, { s: { v: 'a', lines: ['2'], states: [] } }).s.lines, ['1', '2']);
        assert.deepEqual(joinReading(old, { s: { v: 'b', lines: ['2'], states: [] } }).s, { v: 'b', lines: ['2'], states: [] });
        assert.deepEqual(joinReading(old, {}), old);
    });

    it('skips through the server only what this player has read', async t => {
        const account = makeAccount(t);
        const world = kamigeWorld();
        const first = beginStored(account, 'a-live-story', { world });
        const again = beginStored(account, 'a-live-story', { world });
        const send = async seq => skipScene(account.accountRoot, again.id, { seq });
        await assert.rejects(send(again.state.seq), refused('nothing_to_skip'));
        toNextScene(first);
        addReading(account.root, first.id, first.dir);
        const before = await getCampaign(account.accountRoot, again.id);
        assert.deepEqual(before.reading, { lines: [], scene: true });
        assert.equal(JSON.stringify(before).includes('"states"'), false, 'the record itself is not sent');
        await assert.rejects(send(before.state.seq - 1), refused('stale_seq'));
        const { status, body } = await send(before.state.seq);
        assert.equal(status, 200);
        assert.equal(body.state.phase, 'awaiting-choice');
        assert.equal((await getCampaign(account.accountRoot, again.id)).reading.scene, false);
        const written = beginStored(account, 'kneading-you');
        await assert.rejects(skipScene(account.accountRoot, written.id, { seq: written.state.seq }), refused('nothing_to_skip'));
    });
});
