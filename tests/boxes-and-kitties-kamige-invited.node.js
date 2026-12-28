// A main character invited from the library into a kamige written ahead: they
// come along and can be talked to, and the written story stays as it was.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { createCastSelection, readCampaignCast } from '../src/boxes-and-kitties/store/cast.js';
import { startServer } from './boxes-and-kitties-build-run-fixture.js';
import { nextCard, playKamige } from './boxes-and-kitties-kamige-fixture.js';
import { begin, next, ok, settledState } from './boxes-and-kitties-kamige-server.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';

const STORY = bundledKamige().entries['kneading-you'];
const REPLY = 'The flour gets everywhere, does it not?';

const invite = async (server, role) => {
    const { id, revision, manifestHash } = await createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role }] });
    return { castSelection: { id, revision, manifestHash } };
};

const miraCard = state => (state.choices?.talks ?? []).find(card => /Mira/.test(card.text));

const choose = async (server, id, state, choiceId, more = {}) => {
    await ok(server, 'POST', `/campaigns/${id}/choose`, { seq: state.seq, choiceId, ...more });
    return await settledState(server, id);
};

/** What the written story shows, without the invited person's own card. */
const written = ({ kamige, choices }) => ({
    scene: kamige.scene?.title, meters: kamige.meters, bonds: kamige.bonds, route: kamige.route ?? null,
    offered: (choices?.offered ?? []).map(card => card.text),
    talks: (choices?.talks ?? []).filter(card => !/Mira/.test(card.text)).map(card => card.text),
});

/** Chapter one, step by step, with nobody ever talking to Mira unless `aside` does. */
async function chapterOne(server, id, aside) {
    let state = await settledState(server, id);
    const seen = [];
    for (let steps = 0; state.act === 1 && state.phase !== 'awaiting-advance'; steps++) {
        assert.ok(steps < 120, `chapter one ends, stuck in ${state.kamige.scene?.title}`);
        if (aside && miraCard(state)) {
            const talk = aside;
            aside = null;
            const before = written(state);
            state = await talk(state);
            assert.deepEqual(written(state), before, 'the talk leaves the written story as it was');
        }
        seen.push(written(state));
        if (state.kamige.deduction) {
            const { scenes } = STORY.world.sealed.kamige.chart;
            const at = scenes.find(scene => scene.title === state.kamige.scene.title);
            const { answer } = STORY.world.sealed.kamige.deductions.find(entry => entry.id === at.deduction);
            const [kind, value] = Object.entries(answer)[0];
            await ok(server, 'POST', `/campaigns/${id}/present`, { seq: state.seq, requestId: `right-${at.id}`, evidence: { [kind]: value } });
            state = await settledState(server, id);
            continue;
        }
        const talks = (state.choices?.talks ?? []).filter(card => !/Mira/.test(card.text));
        // The turn number may differ after an aside, so the people are asked in the order they stand.
        const card = next({ ...state, turn: 0, choices: { ...state.choices, talks } });
        assert.ok(card, `something to press in ${state.kamige.scene.title}`);
        state = await choose(server, id, state, card.id);
    }
    assert.equal(aside ?? null, null, 'Mira could be talked to in chapter one');
    return seen;
}

describe('A main character invited into Kneading You', () => {
    for (const connected of [true, false]) {
        it(`comes along, can be talked to and changes nothing written, ${connected ? 'with a model' : 'with no model connected'}`, async t => {
            const server = await startServer(t);
            if (!connected) fs.writeFileSync(path.join(server.accountRoot, 'settings.json'), JSON.stringify({ main_api: 'openai' }));
            server.model.answers.set(null, `@say: ${REPLY}`);
            const alone = await chapterOne(server, await begin(server, STORY));

            const id = await begin(server, STORY, await invite(server, 'starter'));
            const said = [];
            const together = await chapterOne(server, id, async state => {
                state = await choose(server, id, state, miraCard(state).id);
                for (let lines = 0; lines < 2; lines++) {
                    const line = state.choices.offered.find(card => card.kind !== 'leave' && card.line?.topic !== 'leave');
                    assert.ok(line, 'there is something to say to her');
                    state = await choose(server, id, state, line.id);
                    const { topic, source, text } = state.adventure.talk.reply;
                    said.push([topic, source, text]);
                }
                assert.deepEqual(said, connected
                    ? [['ask-here', 'model', REPLY], ['banter-cats', 'model', REPLY]]
                    : [['ask-here', 'gist', 'Mira goes over what the two of you have seen so far.'],
                        ['banter-cats', 'gist', 'Mira gives you a long look. \'That depends entirely on the cat.\'']]);
                const leave = state.choices.offered.find(card => card.kind === 'leave' || card.line?.topic === 'leave');
                return await choose(server, id, state, leave.id);
            });
            assert.deepEqual(together, alone);
        });
    }

    it('leaves every scene, answer, meter, route and ending as written when she is talked to in each chapter', async t => {
        const server = await startServer(t);
        const endings = new Set();
        for (const answer of [0, 1, 2]) {
            const told = [];
            for (const invited of [false, true]) {
                const id = await begin(server, STORY, invited ? await invite(server, 'starter') : {});
                await settledState(server, id);
                const play = openRun(server, id);
                play.game.cast = readCampaignCast(play.dir);
                const asked = new Set();
                let hers = null;
                playKamige(play, (cards, state) => {
                    if (hers && state.adventure.talk?.npc === hers) return cards.find(card => card.kind === 'leave' || card.line?.topic === 'leave');
                    const mira = offeredTalks(state, play.game).find(card => /Mira/.test(card.text));
                    if (mira && !asked.has(state.act)) {
                        asked.add(state.act);
                        hers = mira.npc;
                        return mira;
                    }
                    return nextCard(state, play.world, answers => answers[answer % answers.length]);
                }, { solve: true });
                assert.equal(asked.size > 1, invited, 'she is talked to in more than one chapter, when she is there');
                const { past, scene, chose, meters, bonded, bonds, route } = play.state.kamige;
                told.push({ past, scene, chose, meters, bonded, bonds, route, facts: play.state.revealedFacts, ending: { ...play.state.ending, turn: null, cause: null } });
            }
            // Each talk takes a turn of its own, so only the count of turns may move.
            assert.deepEqual(told[1], told[0]);
            endings.add(JSON.stringify([told[0].route, told[0].ending?.id]));
        }
        assert.ok(endings.size > 1, `more than one way through the story: ${[...endings]}`);
    });

    it('has no card for a guest', async t => {
        const server = await startServer(t);
        const id = await begin(server, STORY, await invite(server, 'guest'));
        assert.equal(miraCard(await settledState(server, id)), undefined);
    });
});
