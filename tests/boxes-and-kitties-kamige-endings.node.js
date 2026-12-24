// What a written-ahead kamige says when it ends: its own approved words, whole,
// and never a model's or the house template's.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { kamigeBeginEvents } from '../src/boxes-and-kitties/rules/kamige.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { templateNotice } from '../src/boxes-and-kitties/service.js';
import { commitEvents } from '../src/boxes-and-kitties/store/campaign-store.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';
import { readArchive } from '../src/boxes-and-kitties/store/seal.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { newKamige, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { ENDINGS, othersThan, player, start, worldOf } from './boxes-and-kitties-kamige-reader.js';
import { AT, makeAccount, newCampaign } from './boxes-and-kitties-store-fixture.js';

const KAMIGE_DIR = new URL('../default/content/boxes-and-kitties/kamige/', import.meta.url);
const fileOf = id => JSON.parse(fs.readFileSync(new URL(`${id}.json`, KAMIGE_DIR), 'utf8'));

/** The last job of a finished game, with a model that must not be asked, or with none. */
async function lastWords(play, connected) {
    const { events } = await narrateJobEvents({
        loaded: { campaign: { id: play.game.campaignId, frozen: {} }, world: play.game.world, state: play.state },
        events: tm.epilogueJob(play.state, play.game).events,
        ...(connected ? {
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
            generate: async request => { throw new Error(`a model was asked for ${request.stepNamespace}`); },
        } : {}),
        game: play.game,
        at: AT,
    });
    const of = type => events.find(entry => entry.type === type)?.data;
    return { events, turn: of('turn.narrated'), epilogue: of('epilogue.narrated') };
}

describe('The endings of a written kamige', () => {
    for (const [id, endings] of Object.entries(ENDINGS)) {
        it(`has a reader for every ending of ${id}`, () => {
            assert.deepEqual(Object.keys(endings).sort(), fileOf(id).kamige.endings.map(ending => ending.id).sort());
        });

        for (const [ending, { npc, prefer = [], avoid, carried }] of Object.entries(endings)) {
            it(`ends '${ending}' in its approved words, with or without a model`, async () => {
                const world = worldOf(id);
                const approved = fileOf(id).kamige.endings.find(entry => entry.id === ending).epilogueFacts;
                const play = playKamige(start(id, { carried }), player(world, { npc, prefer: avoid ? othersThan(world, avoid) : prefer }), { solve: true, tell: false });
                assert.equal(play.state.ending.id, ending);
                for (const connected of [true, false]) {
                    const { events, turn, epilogue } = await lastWords(play, connected);
                    assert.deepEqual(epilogue.text.split('\n\n'), approved);
                    assert.deepEqual([epilogue.source, turn.source], ['script', 'script']);
                    assert.equal(templateNotice(events), null, 'nothing is said about a connection');
                }
            });
        }
    }

    it('keeps the words after an answer that ends the story', async () => {
        const world = structuredClone(worldOf('kneading-you'));
        const scene = world.sealed.kamige.chart.scenes[0];
        const [decision] = scene.decisions;
        decision.options[0].effects = [{ type: 'doom', value: 99 }];
        const play = newKamige({ world, lengthId: 'standard', tierId: 'housecat' });
        const reader = player(world, { prefer: [`${decision.id}:${decision.options[0].id}`] });
        while (play.state.status === 'active') press(play, reader([], play.state));
        const { turn } = await lastWords(play, true);
        assert.deepEqual(turn.lines.map(line => line.text), world.sealed.kamige.scripts.scenes[scene.id].after[`${decision.id}:${decision.options[0].id}`].map(line => line.text));
    });

    it('says the same after a restart that comes before the last words', t => {
        const account = makeAccount(t);
        const world = worldOf('kneading-you');
        const created = newCampaign(account.root, { world, lengthId: 'standard', shadowDir: account.shadowDir });
        const enabled = [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
        enabled.push(...kamigeBeginEvents(applyPreview(created.state, enabled, AT), { world, lengthId: 'standard', at: AT }));
        const ended = { type: 'ending.triggered', turn: 0, data: { class: 'triumph', id: 'both-names-on-the-door', title: 'Both Names on the Door', cause: 'Ended the story', turn: 0, at: AT } };
        commitEvents(account.root, created.id, created.state, [...enabled, ended], { at: AT, shadowDir: account.shadowDir });
        recoverAccount(account.root, { at: AT, shadowDir: account.shadowDir });
        const { epilogue } = readArchive(account.root, created.id).chronicle;
        assert.deepEqual(epilogue.text.split('\n\n'), fileOf('kneading-you').kamige.endings[0].epilogueFacts);
        assert.equal(epilogue.source, 'script');
    });
});
