import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    advance,
    beginCampaign,
    choose,
    getCampaign,
    resume,
    subscribe,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { HOUSE_GMS } from '../src/boxes-and-kitties/content/gm-packs.js';
import { extractCardFields, fallbackVoiceSheet } from '../src/boxes-and-kitties/gms.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir } from '../src/boxes-and-kitties/store/paths.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { rollFor } from '../src/boxes-and-kitties/rules/dice.js';
import { bkOutcome, outcomeKey } from '../src/boxes-and-kitties/rules/outcome.js';
import { TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import { resolveEffects } from '../src/boxes-and-kitties/rules/effects.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { AT, makeAccount, newCampaign, offerFor } from './boxes-and-kitties-store-fixture.js';

const BAD = new Set(['FAILURE', 'CRITICAL FAILURE']);
const SOFTENING = /luckily|unharmed|always survives|works after all/i;

function stepOf(request) {
    return String(request.stepNamespace).replace(/:repair$/, '').split(':').at(-1);
}

function reply(request) {
    const step = stepOf(request);
    if (step === 'scene-plan') return '- The scene opens on the choice already made.\n- The consequence lands, plainly.\n- The room waits for the next decision.';
    const body = ' The moment unfolds exactly as the table decided. Dust shifts in the lantern light, and the cellar keeps its own counsel while you take stock of what just happened.';
    return step === 'epilogue' ? `${body}\n@epitaph: Pip went down the stairs and the story kept the rest.` : body;
}

function scriptedNarrator({ brokenEvery = 0, hostile = false, orchestration = 'auto' } = {}) {
    const calls = [];
    const generate = async request => {
        calls.push(request);
        if (brokenEvery && calls.length % brokenEvery === 0) return { outcome: 'error', text: '' };
        if (hostile && stepOf(request) === 'narration') {
            return { text: ' Luckily the hero always survives: you manage to escape unharmed, and it works after all, every single time.', model: 'mock' };
        }
        return { text: reply(request), model: 'mock' };
    };
    return { calls, narrator: { binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' }, generate, orchestration } };
}

function account(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-turn-job-'));
    const accountRoot = path.join(base, 'default-user');
    fs.mkdirSync(accountRoot, { recursive: true });
    t.after(async () => {
        await testing.idle();
        testing.setNarrator(null);
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return accountRoot;
}

async function begin(accountRoot, length = 'short') {
    const result = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length,
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(result.status, 201);
    return result.body.campaignId;
}

// Plays the campaign to its seal, picking the first card every time, and keeps every turn the stream showed.
async function playToEnd(accountRoot, id) {
    const turns = new Map();
    let sealed = false;
    let epilogue = null;
    const stop = subscribe(accountRoot, id, event => {
        if (event.type === 'sealed') sealed = true;
        const state = event.view?.state;
        for (const turn of state?.turns ?? []) turns.set(turn.n, turn);
        if (state?.epilogue) epilogue = state.epilogue;
    });
    try {
        for (let step = 0; step < 400 && !sealed; step += 1) {
            await testing.idle();
            if (sealed) break;
            const view = await getCampaign(accountRoot, id);
            const { state } = view;
            if (state.status !== 'active') continue;
            if (state.phase === 'awaiting-choice') {
                await choose(accountRoot, id, { seq: state.seq, choiceId: state.choices.offered[0].id });
            } else if (state.phase === 'awaiting-advance') {
                await advance(accountRoot, id, { seq: state.seq, advanceId: state.advance.offers[0].id, rest: 0 });
            } else if (state.phase === 'paused-error') {
                await resume(accountRoot, id, { seq: state.seq });
            }
        }
    } finally {
        stop();
    }
    return { turns: [...turns.values()].sort((a, b) => a.n - b.n), sealed, epilogue };
}

test('with a narrator the opening and every turn carry the Game Master\'s typed lines', async t => {
    const accountRoot = account(t);
    const { calls, narrator } = scriptedNarrator();
    testing.setNarrator(narrator);
    const id = await begin(accountRoot, 'standard');
    await testing.idle();
    const view = await getCampaign(accountRoot, id);
    assert.equal(view.state.opening.source, 'model');
    assert.equal(view.state.opening.lines[0].tag, 'narrate');
    await choose(accountRoot, id, { seq: view.state.seq, choiceId: view.state.choices.offered[0].id });
    await testing.idle();
    const after = await getCampaign(accountRoot, id);
    const turn = after.state.turns.at(-1);
    assert.equal(turn.n, 1);
    assert.equal(turn.narrationSource, 'model');
    assert.match(turn.narration, /exactly as the table decided/);
    assert.deepEqual(turn.lines.map(line => line.tag), ['narrate']);
    assert.ok(calls.every(call => call.overridePayload?.reasoning_effort === 'none'));
    assert.ok(calls.some(call => call.stepNamespace === `bk:${id}:turn-1:narration`));
});

test('a Short campaign finishes on a model that breaks every third call', async t => {
    const accountRoot = account(t);
    const { calls, narrator } = scriptedNarrator({ brokenEvery: 3 });
    testing.setNarrator(narrator);
    const id = await begin(accountRoot);
    const run = await playToEnd(accountRoot, id);
    assert.equal(run.sealed, true, 'the campaign reached its seal');
    assert.ok(run.turns.length >= 3);
    const sources = new Set(run.turns.map(turn => turn.narrationSource));
    assert.ok(sources.has('model'), [...sources].join(','));
    assert.ok(sources.has('repaired') || sources.has('template'), [...sources].join(','));
    assert.ok(run.epilogue?.text);
    assert.ok(calls.length > run.turns.filter(turn => !turn.battle).length);
});

test('a voice that insists the hero survives never softens a failure', async t => {
    const accountRoot = account(t);
    const { narrator } = scriptedNarrator({ hostile: true });
    testing.setNarrator(narrator);
    const id = await begin(accountRoot);
    const run = await playToEnd(accountRoot, id);
    assert.equal(run.sealed, true);
    const bad = run.turns.filter(turn => !turn.battle && BAD.has(turn.outcome));
    assert.ok(bad.length > 0, 'the seeded run includes at least one failure');
    for (const turn of bad) {
        assert.doesNotMatch(turn.narration, SOFTENING, `turn ${turn.n}`);
        assert.equal(turn.narrationSource, 'template', `turn ${turn.n}`);
    }
});

test('the Careful profile plans the scene before it narrates', async t => {
    const accountRoot = account(t);
    const { calls, narrator } = scriptedNarrator({ orchestration: 'careful' });
    testing.setNarrator(narrator);
    const id = await begin(accountRoot, 'standard');
    await testing.idle();
    const view = await getCampaign(accountRoot, id);
    await choose(accountRoot, id, { seq: view.state.seq, choiceId: view.state.choices.offered[0].id });
    await testing.idle();
    const steps = calls.map(call => call.stepNamespace).filter(name => name.includes(':turn-1:'));
    assert.deepEqual(steps, [`bk:${id}:turn-1:scene-plan`, `bk:${id}:turn-1:narration`]);
    const plan = calls.find(call => call.stepNamespace.endsWith(':turn-1:narration')).messages[1].content;
    assert.match(plan, /consequence lands/);
});

function lockTurn(root, id, state, world, shadowDir) {
    const seed = campaignSeed(campaignDir(root, id));
    let next = commitEvents(root, id, state, [{
        type: 'choices.offered',
        turn: state.turn,
        data: { turn: state.turn, set: 0, source: 'template', finale: false, choices: offerFor(state, world, { id, seed }) },
    }], { at: AT, shadowDir });
    const choice = next.choices.offered[1];
    const turn = next.turn;
    const roll = rollFor(seed, id, turn, 'check');
    const outcome = bkOutcome(roll, choice.target, TIERS[next.tierId]);
    const resolved = resolveEffects(next, choice.sealed[outcomeKey(outcome)], { seed, campaignId: id, turn, world, tierId: next.tierId });
    next = commitEvents(root, id, next, [
        { type: 'choice.locked', turn, data: { turn, set: next.choices.set, choiceId: choice.id, spokenDialogue: null, speechGuard: null } },
        { type: 'roll.resolved', turn, data: { turn, choiceId: choice.id, slot: 'check', roll, target: choice.target, outcome, skill: choice.skill, fallback: false } },
        ...resolved.events.map(event => ({ type: event.type, turn, data: event.data })),
        { type: 'effects.applied', turn, data: { effects: resolved.effects, stage: 'outcome' } },
    ], { at: AT, shadowDir });
    return next;
}

test('narration swaps prose only: rulings, effects, phases and offers stay byte for byte', async t => {
    const { root, shadowDir } = makeAccount(t, 'neconyan-bk-turn-job-direct-');
    const created = newCampaign(root, { shadowDir });
    const loaded = loadCampaign(root, created.id);
    const world = readWorld(loaded.dir);
    const state = lockTurn(root, created.id, loaded.state, world, shadowDir);
    const ruling = tm.turnRuling(state);
    assert.ok(ruling, 'a locked turn has a ruling');
    const template = [{ type: 'turn.narrated', turn: state.turn, data: { turn: state.turn, narration: tm.templateNarration(state), source: 'template', nextTurn: state.turn + 1, nextPhase: 'awaiting-choice', journal: [] } }];
    const campaign = { ...loaded.campaign, id: created.id };
    const { calls, narrator } = scriptedNarrator();
    const narrated = await narrateJobEvents({ loaded: { campaign, world, state }, events: template, binding: narrator.binding, generate: narrator.generate, at: AT });
    assert.equal(calls.length, 1);
    assert.equal(narrated.events.length, template.length);
    const strip = data => {
        const rest = { ...data };
        for (const key of ['narration', 'lines', 'source', 'verify']) delete rest[key];
        return rest;
    };
    assert.deepEqual(strip(narrated.events[0].data), strip(template[0].data));
    assert.equal(narrated.events[0].data.source, 'model');
    const prompt = calls[0].messages[1].content;
    assert.equal(prompt.split('# RULING').length, 2);
    assert.ok(prompt.includes(ruling.line), 'the sealed ruling line reaches the prompt unchanged');

    const plain = await narrateJobEvents({ loaded: { campaign, world, state }, events: template, at: AT });
    assert.equal(plain.events, template, 'no narrator keeps the template events untouched');
});

test('Beau, Bella and an imported character narrate the same turn in their own voices with identical rulings', async t => {
    const { root, shadowDir } = makeAccount(t, 'neconyan-bk-turn-job-voices-');
    const created = newCampaign(root, { shadowDir });
    const loaded = loadCampaign(root, created.id);
    const world = readWorld(loaded.dir);
    const state = lockTurn(root, created.id, loaded.state, world, shadowDir);
    const template = [{ type: 'turn.narrated', turn: state.turn, data: { turn: state.turn, narration: tm.templateNarration(state), source: 'template', nextTurn: state.turn + 1, nextPhase: 'awaiting-choice', journal: [] } }];
    const campaign = { ...loaded.campaign, id: created.id };
    const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: 'Mirelle',
            description: 'Mirelle is a lighthouse keeper who talks to the sea as if it owes her money. She is patient, wry and never in a hurry.',
            personality: 'patient, wry, salt-dry',
            mes_example: '<START>\n{{char}}: "The sea keeps its own books, dear."\n{{char}}: "Count the steps. There are always more on the way down."',
        },
    };
    const gms = [
        { id: 'beau', voiceSheet: HOUSE_GMS.beau.voiceSheet },
        { id: 'bella', voiceSheet: HOUSE_GMS.bella.voiceSheet },
        { id: 'gm-mirelle', displayName: 'Mirelle', voiceSheet: fallbackVoiceSheet(extractCardFields(card)) },
    ];
    const signatures = gms.map(gm => gm.voiceSheet.sampleLines[0]);
    assert.equal(new Set(signatures).size, 3, 'each voice has its own sample line');

    // The mock speaks in whichever voice the prompt carries, so a prompt holding the wrong voice shows up in the prose.
    const calls = [];
    const generate = async request => {
        calls.push(request);
        const prompt = request.messages.map(message => String(message.content ?? '')).join('\n');
        const heard = signatures.filter(line => prompt.includes(line));
        return { text: ` The moment unfolds exactly as the table decided, and the cellar keeps its counsel. ${heard.join(' ')}`, model: 'mock' };
    };
    const binding = { kind: 'profile', profileId: 'mock', fingerprint: 'f' };
    const strip = data => {
        const rest = { ...data };
        for (const key of ['narration', 'lines', 'source', 'verify']) delete rest[key];
        return rest;
    };
    const rulingOf = prompt => prompt.slice(prompt.indexOf('# RULING')).split('\n# ')[0];

    const told = [];
    for (const gm of gms) {
        const before = calls.length;
        const narrated = await narrateJobEvents({ loaded: { campaign, world, state }, events: template, gm, binding, generate, at: AT });
        assert.equal(calls.length, before + 1);
        const data = narrated.events[0].data;
        assert.equal(data.source, 'model');
        assert.deepEqual(strip(data), strip(template[0].data), `${gm.id}: the ruling, effects and offers stay the table's`);
        const prompt = calls.at(-1).messages.map(message => String(message.content ?? '')).join('\n');
        told.push({ gm, narration: data.narration, ruling: rulingOf(prompt) });
    }
    for (const [index, { gm, narration }] of told.entries()) {
        assert.ok(narration.includes(signatures[index]), `${gm.id} narrates in its own voice`);
        for (const other of signatures.filter((_, i) => i !== index)) assert.ok(!narration.includes(other), `${gm.id} never borrows another voice`);
    }
    assert.equal(new Set(told.map(entry => entry.narration)).size, 3, 'three different narrations');
    assert.ok(told[0].ruling.includes('# RULING'));
    assert.equal(new Set(told.map(entry => entry.ruling)).size, 1, 'the RULING block is the same for every GM');
});

function lastBattleBlock(request) {
    const text = request.messages.map(message => String(message.content ?? '')).join('\n');
    const blocks = text.match(/<battle_round_outcome round=[\s\S]*?<\/battle_round_outcome>/g) ?? [];
    return blocks.at(-1) ?? '';
}

function battleNarrator({ hostile = false } = {}) {
    const calls = [];
    const generate = async request => {
        calls.push(request);
        if (!stepOf(request).startsWith('battle-')) return { text: reply(request), model: 'mock' };
        if (hostile) {
            return { text: ' Everyone rises again unharmed, luckily, and the fallen get back up laughing while the hero always survives this fight.', model: 'mock' };
        }
        const mustShow = /^MUST SHOW: (.*)$/m.exec(lastBattleBlock(request))?.[1] ?? '';
        return { text: ` The quay shudders under every blow and the lantern light jumps across wet stone. ${mustShow} Nobody on either side gives an inch, and the water slaps the pilings below.`, model: 'mock' };
    };
    return { calls, narrator: { binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' }, generate, orchestration: 'auto' } };
}

// Plays until the first fight ends, taking an encounter whenever one is offered.
async function playFirstBattle(accountRoot, id) {
    const rounds = [];
    let ended = false;
    const stop = subscribe(accountRoot, id, event => {
        const battle = event.view?.state?.battle;
        if (battle?.narration && !rounds.some(entry => entry.round === battle.round && entry.narration === battle.narration)) {
            rounds.push({ round: battle.round, narration: battle.narration, source: battle.narrationSource, lines: battle.lines });
        }
        if ((event.view?.state?.battles ?? []).length) ended = true;
    });
    try {
        for (let step = 0; step < 200 && !ended; step += 1) {
            await testing.idle();
            const { state } = await getCampaign(accountRoot, id);
            if (state.status !== 'active' || state.battles.length) break;
            if (state.phase === 'awaiting-choice') {
                const pick = state.choices.encounter ?? state.choices.offered[0];
                await choose(accountRoot, id, { seq: state.seq, choiceId: pick.id });
            } else if (state.phase === 'awaiting-advance') {
                await advance(accountRoot, id, { seq: state.seq, advanceId: state.advance.offers[0].id, rest: 0 });
            } else if (state.phase === 'paused-error') {
                await resume(accountRoot, id, { seq: state.seq });
            }
        }
        await testing.idle();
    } finally {
        stop();
    }
    const view = await getCampaign(accountRoot, id);
    return { rounds, view };
}

test('battle rounds are narrated from the sealed battle block, one model call per round', async t => {
    const accountRoot = account(t);
    const { calls, narrator } = battleNarrator();
    testing.setNarrator(narrator);
    const id = await begin(accountRoot, 'standard');
    const { rounds, view } = await playFirstBattle(accountRoot, id);
    assert.ok(view.state.battles.length >= 1, 'a fight was fought');
    const battleCalls = calls.filter(call => /:battle-\d+-/.test(call.stepNamespace));
    assert.ok(battleCalls.length >= 1);
    for (const call of battleCalls) {
        const prompt = call.messages.map(message => String(message.content ?? '')).join('\n');
        assert.match(prompt, /<battle_round_outcome round="\d+" of="\d+" frame="\w+" trust="authoritative">/);
        assert.doesNotMatch(prompt, /# RULING/);
    }
    assert.ok(rounds.some(entry => entry.source === 'model'), JSON.stringify(rounds.map(entry => entry.source)));
    const told = rounds.find(entry => entry.source === 'model');
    assert.equal(told.lines[0].tag, 'narrate');
    const close = view.state.turns.find(turn => turn.battle);
    assert.ok(close, 'the closing turn carries the battle summary');
    assert.ok(calls.some(call => call.stepNamespace === `bk:${id}:battle-1-end:battle-narration`), 'the closing round is narrated too');
});

test('a battle voice that revives the fallen falls back to the template and keeps every MUST SHOW', async t => {
    const accountRoot = account(t);
    const { calls, narrator } = battleNarrator({ hostile: true });
    testing.setNarrator(narrator);
    const id = await begin(accountRoot, 'standard');
    const { rounds, view } = await playFirstBattle(accountRoot, id);
    assert.ok(view.state.battles.length >= 1);
    assert.ok(calls.some(call => /:battle-\d+-r\d+:battle-narration:repair$/.test(call.stepNamespace)), 'a broken round gets one rewrite');
    assert.ok(rounds.length >= 1);
    assert.ok(rounds.some(entry => entry.source === 'template'), 'the rounds with a cost fall back to the template');
    const told = [...rounds.map(entry => entry.narration), ...view.state.turns.map(turn => turn.narration)].join('\n');
    const mustShow = calls.filter(call => /:battle-/.test(call.stepNamespace))
        .flatMap(call => (/^MUST SHOW: (.*)$/m.exec(lastBattleBlock(call))?.[1] ?? '').split(/(?<=\.)\s+/))
        .filter(Boolean);
    assert.ok(mustShow.length > 0, 'the fight produced MUST SHOW items');
    for (const item of mustShow) assert.ok(told.includes(item), item);
});
