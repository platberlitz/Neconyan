// Finished tellings of the bundled kamige, written straight into an account folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { evaluateEnding } from '../src/boxes-and-kitties/rules/endings.js';
import { commitEvents } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { addReading } from '../src/boxes-and-kitties/store/reading.js';
import { sealCampaign } from '../src/boxes-and-kitties/store/seal.js';
import { cardsOf, playKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { ENDINGS, othersThan, player } from './boxes-and-kitties-kamige-reader.js';
import { openRun } from './boxes-and-kitties-kamige-stored.js';

let clock = Date.parse('2026-12-24T10:00:00.000Z');
export const later = () => new Date(clock += 60000).toISOString();
export const requestId = () => `request-${clock += 1}`;

/** The open game, played on by hand in the same account. */
export function open(root, id) {
    const run = openRun({ root }, id);
    run.game.at = later();
    const keep = (from, events) => commitEvents(root, id, from, events, { at: run.game.at, campaign: run.campaign });
    // A new telling has dice of its own. This reader rests between choices, so that no bad roll
    // stops a story whose ending is being tested. An empty meter still ends it.
    run.step = (from, events) => {
        const next = keep(from, events);
        if (next.status !== 'active' || next.phase !== 'awaiting-choice') return next;
        const { health, resolve } = next.sheet;
        const effects = Object.entries({ health, resolve })
            .filter(([, meter]) => meter.now > 0 && meter.now < meter.max)
            .map(([type, meter]) => ({ type, value: meter.max - meter.now, source: 'rest' }));
        return effects.length ? keep(next, [{ type: 'effects.applied', turn: next.turn, data: { effects, stage: 'outcome' } }]) : next;
    };
    return run;
}

/** Plays an open game to the ending of that name, as the reader of `ENDINGS` does. */
export function finish(root, id, story, ending) {
    const run = open(root, id);
    const { npc, prefer = [], avoid } = ENDINGS[story.scenario.id][ending];
    playKamige(run, player(run.world, { npc, prefer: avoid ? othersThan(run.world, avoid) : prefer }), { solve: true });
    assert.equal(run.state.ending.id, ending);
    addReading(root, id, campaignDir(root, id));
    sealCampaign(root, id, { at: later() });
    return run.state;
}

/** Stops an open game early by an empty meter. */
export function stop(root, id, how) {
    const run = open(root, id);
    // Nobody can lose a meter before the first choice, and Play again starts from what stood before it.
    press(run, cardsOf(run.state)[0]);
    run.state = run.step(run.state, [{ type: 'effects.applied', turn: run.state.turn, data: { effects: [{ type: how, value: -99, source: 'nerve' }], stage: 'outcome' } }]);
    const { events } = evaluateStop(run.state, run.game);
    run.state = run.step(run.state, events);
    addReading(root, id, campaignDir(root, id));
    sealCampaign(root, id, { at: later() });
    return run.state;
}

function evaluateStop(state, game) {
    const found = evaluateEnding(state, game.world);
    return { events: [{ type: 'ending.triggered', turn: state.turn, data: { ...found, turn: state.turn, at: game.at } }] };
}

/** Plays all but the last card of a telling, and returns that card for the page to press. */
export function playToLastCard(root, id, story, ending) {
    const { npc, prefer = [], avoid } = ENDINGS[story.scenario.id][ending];
    const pick = world => player(world, { npc, prefer: avoid ? othersThan(world, avoid) : prefer });
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-telling-'));
    let last = null;
    try {
        fs.cpSync(campaignDir(root, id), campaignDir(copy, id), { recursive: true });
        const trial = open(copy, id);
        const answer = pick(trial.world);
        playKamige(trial, (...asked) => (last = answer(...asked)), { solve: true, tell: false });
        assert.equal(trial.state.ending.id, ending);
        const run = open(root, id);
        let left = trial.steps;
        playKamige(run, pick(run.world), { solve: true, until: () => left-- <= 1 });
    } finally {
        fs.rmSync(copy, { recursive: true, force: true });
    }
    return last;
}
