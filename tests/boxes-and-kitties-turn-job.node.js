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
    reroll,
    resume,
    skipNarration,
    subscribe,
    testing,
} from '../src/boxes-and-kitties/service.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { LiveChoiceError } from '../src/boxes-and-kitties/live-offer.js';
import { templateNotice } from '../src/boxes-and-kitties/service.js';
import { createStepContext } from '../src/boxes-and-kitties/run-step.js';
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
import { commit as commitGame, newGame } from './boxes-and-kitties-play-harness.js';

const BAD = new Set(['FAILURE', 'CRITICAL FAILURE']);
const SOFTENING = /luckily|unharmed|always survives|works after all/i;

function stepOf(request) {
    return String(request.stepNamespace).replace(/:repair$/, '').split(':').at(-1);
}

function reply(request) {
    const ns = String(request.stepNamespace ?? '');
    const step = stepOf(request);
    const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
    if (step === 'scene-plan') return '- The scene opens on the choice already made.\n- The consequence lands, plainly.\n- The room waits for the next decision.';
    if (step === 'opening') return ' Saltmere Quay glistens under the harbour fog as Tam Wren steadies his boathook beside you. The wet timber creaks while you take stock of the darkened quay.';
    if (ns.includes('bk-reword:')) {
        const count = (promptText.match(/^\d+\s+\|/gm) ?? []).length || 2;
        return Array.from({ length: count }, (_, i) => `${i + 1} | Commit to a freshly phrased tactic ${i + 1} for this moment`).join('\n');
    }
    if (ns.includes(':talk:')) {
        return JSON.stringify([
            { id: 'new', kind: 'ask', text: 'Ask what shifted along the quay before the bell rang', gist: 'They glance toward the pier before answering.' },
            { id: 'new', kind: 'banter', text: 'Offer a dry joke about the salt fog soaking every lantern', gist: 'They crack a brief smile and shake out their sleeve.' },
            { id: 'new', kind: 'react', text: 'Hold steady and gauge their posture before pushing further', gist: 'They meet your eye calmly across the fog.' },
            { id: 'new', kind: 'follow', text: 'Ask who else was down by the sluice gate tonight', gist: 'They mention a hurried figure heading toward the steps.' },
        ]);
    }
    if (step === 'choices' || ns.includes(':offer:') || ns.includes(':scene:')) {
        return '1 | stealth | difficult | high | harm, exposure | progress | Slip along the wet pilings beneath the harbour quay\n2 | notice | easy | low | time | info | Study the lantern reflections for signs of a lookout\n3 | lore | standard | medium | exposure | info | Match the stamped dock crates against the customs register\n4 | tinker | standard | medium | time | loot | Test the rusted iron latch beside the cellar stairs';
    }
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
            // A turn the hostile voice cannot tell waits for the player, who settles it as the plain report.
            if (state.phase === 'awaiting-choice') {
                await choose(accountRoot, id, { seq: state.seq, choiceId: state.choices.offered[0].id });
            } else if (state.phase === 'awaiting-advance') {
                await advance(accountRoot, id, { seq: state.seq, advanceId: state.advance.offers[0].id, rest: 0 });
            } else if (state.phase === 'paused-error' && view.storyteller?.notice?.reason === 'checks_failed') {
                await skipNarration(accountRoot, id);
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
    assert.ok(calls.every(call => call.overridePayload?.reasoning_effort === undefined && call.rawOptions?.reasoningEffort === undefined), 'no reasoning override on any call');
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
    assert.ok(calls.length >= 6, 'broken calls fired and were recovered through retries');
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
    assert.deepEqual(steps, [`bk:${id}:turn-1:scene-plan`, `bk:${id}:turn-1:narration`, `bk:${id}:turn-1:proofread`]);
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
    let sealed = false;
    let lastView = null;
    const stop = subscribe(accountRoot, id, event => {
        if (event.type === 'sealed') sealed = true;
        if (event.view) lastView = event.view;
        const battle = event.view?.state?.battle;
        if (battle?.narration && !rounds.some(entry => entry.round === battle.round && entry.narration === battle.narration)) {
            rounds.push({ round: battle.round, narration: battle.narration, source: battle.narrationSource, lines: battle.lines });
        }
        if ((event.view?.state?.battles ?? []).length) ended = true;
    });
    try {
        for (let step = 0; step < 200 && !ended && !sealed; step += 1) {
            await testing.idle();
            if (ended || sealed) break;
            let view;
            try {
                view = await getCampaign(accountRoot, id);
            } catch (error) {
                if (error?.code === 'campaign_sealed') {
                    sealed = true;
                    break;
                }
                throw error;
            }
            lastView = view;
            const { state } = view;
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
    if (sealed && lastView) return { rounds, view: lastView };
    try {
        const view = await getCampaign(accountRoot, id);
        return { rounds, view };
    } catch (error) {
        if (error?.code === 'campaign_sealed' && lastView) return { rounds, view: lastView };
        throw error;
    }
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

// A narrated turn that goes on to an ordinary set, built by the turn machine alone.
function pendingTurn(seedText = 'smoke') {
    const { game, state } = newGame({ seedText });
    const locked = commitGame(state, tm.choose(state, game, { seq: state.seq, choiceId: state.choices.offered[0].id }).events, game);
    const template = tm.turnJob(locked, game).events;
    assert.deepEqual(template.map(item => item.type), ['turn.narrated', 'choices.offered']);
    return { game, state: locked, template, loaded: { campaign: { id: game.campaignId, frozen: {} }, world: game.world, state: locked } };
}

const CHOICE_LINES = [
    ' sneak | difficult | high | harm, exposure | progress | Slip along the rafters above the harbour office',
    '2 | persuade | normal | medium | relationship | ally | Ask Ada Marsh for safe passage | ada',
    '3 | lore | easy | low | time | info | Read the old tide tables pinned to the wall',
    '4 | fly | hard | low | harm | progress | Fly over the roofs to the lighthouse',
    '5 | notice | standard | low | time | info | Check the quay pilings for a hidden mooring line',
    '6 | tinker | easy | low | time | loot | Pry open the weatherproof brass latch on the winch',
].join('\n');
const SCENE_LINES = 'sceneTitle: The Harbour Office\nlocation: harbour-office\ntimeAdvance: minutes\nmood: tense\ntimeOfDay: dusk\njournal: Pip crossed the boards and nobody noticed.\nhealth: 99';
const PLAN_LINES = ' Pip crosses the wet boards.\n- The office door gives.\n- Ada looks up from her desk.\nlocation: harbour-office\nnpcExpressions: ada=worried\nmood: tense\njournal: Pip reached the harbour office.';

function wiringModel({ broken = [] } = {}) {
    const calls = [];
    const generate = async request => {
        calls.push(request);
        const step = stepOf(request);
        if (broken.includes(step)) return { text: 'I would rather tell a story about the sea instead.', model: 'mock' };
        const ns = String(request.stepNamespace ?? '');
        const promptText = (request.messages ?? []).map(m => String(m.content ?? '')).join('\n');
        if (ns.includes('bk-reword:')) {
            const count = (promptText.match(/^\d+\s+\|/gm) ?? []).length || 2;
            return { text: Array.from({ length: count }, (_, i) => `${i + 1} | Take a freshly worded move ${i + 1} for this beat`).join('\n'), model: 'mock' };
        }
        if (ns.includes(':talk:')) {
            return {
                text: JSON.stringify([
                    { id: 'new', kind: 'ask', text: 'Ask what happened near the harbour office before dusk', gist: 'They point toward the fog-wrapped pier.' },
                    { id: 'new', kind: 'banter', text: 'Share a dry remark about the salt mist clinging to every lantern', gist: 'They let out a short laugh.' },
                    { id: 'new', kind: 'react', text: 'Pause and study their reaction before pressing on', gist: 'They keep their expression measured.' },
                    { id: 'new', kind: 'follow', text: 'Ask who last checked the winch house lock tonight', gist: 'They recall footsteps heading up the steps.' },
                ]),
                model: 'mock',
            };
        }
        if (step === 'scene-extract') return { text: SCENE_LINES, model: 'mock' };
        if (step === 'choices' || ns.includes(':offer:') || ns.includes(':scene:')) return { text: CHOICE_LINES, model: 'mock' };
        if (step === 'scene-plan') return { text: PLAN_LINES, model: 'mock' };
        return { text: ' The quay creaks under your boots as the plan unfolds exactly as the table decided, and the gulls watch you go.', model: 'mock' };
    };
    return { calls, binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' }, generate };
}

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function watchSteps() {
    const steps = [];
    const waiting = [];
    const onStep = step => {
        steps.push(step);
        for (let i = waiting.length - 1; i >= 0; i -= 1) {
            if (!waiting[i].predicate(step, steps)) continue;
            const [entry] = waiting.splice(i, 1);
            entry.resolve(step);
        }
    };
    const untilStep = (predicate, message) => {
        if (predicate(steps.at(-1), steps)) return Promise.resolve(steps.at(-1));
        return new Promise((resolve, reject) => {
            const entry = {
                predicate,
                resolve: step => {
                    clearTimeout(entry.timer);
                    resolve(step);
                },
            };
            entry.timer = setTimeout(() => {
                const at = waiting.indexOf(entry);
                if (at >= 0) waiting.splice(at, 1);
                reject(new Error(message));
            }, 5000);
            waiting.push(entry);
        });
    };
    return { steps, onStep, untilStep };
}

function swiftCodeMove(loaded, template) {
    return {
        loaded,
        events: [
            template[0],
            { type: 'scene.updated', turn: template[1].turn, data: { scene: { location: 'tide-caves', title: 'The Tide Caves', npcsPresent: [], stage: 1, act: 1, artCue: null } } },
            template[1],
        ],
    };
}

function withoutProse(data) {
    const rest = { ...data };
    for (const key of ['narration', 'lines', 'source', 'verify', 'journal']) delete rest[key];
    return rest;
}

test('Swift: narration, then the scene report and the model-written cards, sealed by code', async () => {
    const { game, template, loaded } = pendingTurn();
    const model = wiringModel();
    const out = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, game, at: game.at });
    const id = game.campaignId;
    assert.deepEqual(model.calls.map(call => call.stepNamespace), [`bk:${id}:turn-1:narration`, `bk:${id}:turn-1:scene-extract`, `bk:${id}:offer-2-0:choices`]);
    assert.ok(model.calls.every(call => call.overridePayload?.reasoning_effort === undefined && call.rawOptions?.reasoningEffort === undefined), 'no reasoning override on any call');
    assert.deepEqual(out.events.map(item => item.type), ['turn.narrated', 'scene.updated', 'choices.offered']);
    const [narrated, scene, offered] = out.events;
    assert.deepEqual(withoutProse(narrated.data), withoutProse(template[0].data), 'the ruling side of the turn is untouched');
    assert.deepEqual(narrated.data.journal, ['Pip crossed the boards and nobody noticed.']);
    assert.deepEqual(scene.data.scene, { title: 'The Harbour Office', location: 'harbour-office', npcsPresent: ['ada'], timeAdvance: 'minutes', artCue: { mood: 'tense', timeOfDay: 'dusk' } });
    assert.equal(offered.data.source, 'model');
    assert.deepEqual(offered.data.choices.map(choice => choice.source), ['model', 'model', 'model', 'model']);
    assert.deepEqual(offered.data.choices.map(choice => choice.id), ['t2s0c0', 't2s0c1', 't2s0c2', 't2s0c3']);
    assert.equal(offered.data.choices[1].npc, 'ada');
    assert.ok(!offered.data.choices.some(choice => /fly/i.test(choice.text)), 'a skill outside the tables is dropped, never guessed');
    const after = commitGame(loaded.state, out.events, game);
    assert.equal(after.scene.location, 'harbour-office');
    assert.equal(after.choices.source, 'model');
    assert.deepEqual(after.sheet, loaded.state.sheet);
    assert.deepEqual(after.clocks, loaded.state.clocks);
    assert.deepEqual(after.flags, loaded.state.flags);
});

test('parallel Swift progress keeps the scene notes until they finish, then shows the slower choices', async () => {
    const { game, template, loaded } = pendingTurn('progress-parallel-swift');
    const { events } = swiftCodeMove(loaded, template);
    const extractStarted = deferred();
    const choicesStarted = deferred();
    const extractRelease = deferred();
    const choicesRelease = deferred();
    const watch = watchSteps();
    const artifacts = [];
    const model = wiringModel();
    const generate = async request => {
        const step = stepOf(request);
        if (step === 'scene-extract') {
            extractStarted.resolve();
            await extractRelease.promise;
            return { text: SCENE_LINES, model: 'mock' };
        }
        if (step === 'choices') {
            choicesStarted.resolve();
            await choicesRelease.promise;
            return { text: CHOICE_LINES, model: 'mock' };
        }
        return model.generate(request);
    };
    const jobContext = createStepContext({
        concurrency: 'parallel',
        onStep: watch.onStep,
        onArtifact: key => artifacts.push(key),
    });
    const pending = narrateJobEvents({ loaded, events, binding: model.binding, generate, game, at: game.at, jobContext });
    await Promise.all([extractStarted.promise, choicesStarted.promise]);
    assert.equal(watch.steps.at(-1)?.step, 'scene-extract');
    assert.equal(watch.steps.at(-1)?.phase, 'calling');
    assert.ok(watch.steps.map(step => step.step).lastIndexOf('scene-extract') > watch.steps.map(step => step.step).lastIndexOf('choices'), 'the competing automatic choices label waits');
    extractRelease.resolve();
    await watch.untilStep(step => step?.step === 'choices' && step?.phase === 'calling', 'slower choices progress appears after the notes finish');
    choicesRelease.resolve();
    const out = await pending;
    assert.deepEqual(out.events.map(item => item.type), ['turn.narrated', 'scene.updated', 'choices.offered']);
    assert.equal(out.events[2].data.source, 'model');
    assert.ok(artifacts.some(key => key.includes(':scene-extract')));
    assert.ok(artifacts.some(key => key.includes(':choices')));
    assert.equal(watch.steps.some(step => step.phase === 'retrying'), false);
});

test('parallel choices retry progress shows at once and stays while a slower notes call finishes', async () => {
    const { game, template, loaded } = pendingTurn('progress-parallel-retry');
    const { events } = swiftCodeMove(loaded, template);
    const extractStarted = deferred();
    const extractSaved = deferred();
    const extractRelease = deferred();
    const repairStarted = deferred();
    const repairRelease = deferred();
    const watch = watchSteps();
    const model = wiringModel();
    const generate = async request => {
        const step = stepOf(request);
        if (step === 'scene-extract') {
            extractStarted.resolve();
            await extractRelease.promise;
            return { text: SCENE_LINES, model: 'mock' };
        }
        if (step === 'choices') {
            if (request.stepNamespace.endsWith(':repair')) {
                repairStarted.resolve();
                await repairRelease.promise;
                return { text: CHOICE_LINES, model: 'mock' };
            }
            return { text: '{}', model: 'mock' };
        }
        return model.generate(request);
    };
    const jobContext = createStepContext({
        concurrency: 'parallel',
        onStep: watch.onStep,
        onArtifact: key => {
            if (key.includes(':scene-extract')) extractSaved.resolve();
        },
    });
    const pending = narrateJobEvents({ loaded, events, binding: model.binding, generate, game, at: game.at, jobContext });
    await Promise.all([extractStarted.promise, repairStarted.promise]);
    assert.equal(watch.steps.at(-1)?.step, 'choices');
    assert.equal(watch.steps.at(-1)?.phase, 'retrying');
    assert.equal(watch.steps.at(-1).attempt, 1);
    extractRelease.resolve();
    await extractSaved.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(watch.steps.at(-1).phase, 'retrying', 'finishing the notes call does not hide the choices retry');
    repairRelease.resolve();
    const out = await pending;
    assert.deepEqual(out.events.map(item => item.type), ['turn.narrated', 'scene.updated', 'choices.offered']);
    assert.match(out.events[2].data.choices[0].text, /Slip along the rafters above the harbour office/);
});

test('parallel Careful narration keeps its label until it finishes, then shows the slower choices', async () => {
    const { game, template, loaded } = pendingTurn('progress-parallel-careful');
    const narrationStarted = deferred();
    const choicesStarted = deferred();
    const narrationRelease = deferred();
    const choicesRelease = deferred();
    const watch = watchSteps();
    const model = wiringModel();
    const generate = async request => {
        const step = stepOf(request);
        if (step === 'narration') {
            narrationStarted.resolve();
            await narrationRelease.promise;
            return { text: ' The quay creaks under your boots as the plan unfolds exactly as the table decided, and the gulls watch you go.', model: 'mock' };
        }
        if (step === 'choices') {
            choicesStarted.resolve();
            await choicesRelease.promise;
            return { text: CHOICE_LINES, model: 'mock' };
        }
        return model.generate(request);
    };
    const jobContext = createStepContext({ concurrency: 'parallel', onStep: watch.onStep });
    const pending = narrateJobEvents({ loaded, events: template, binding: model.binding, generate, orchestration: 'careful', game, at: game.at, jobContext });
    await Promise.all([narrationStarted.promise, choicesStarted.promise]);
    assert.equal(watch.steps.at(-1)?.step, 'narration');
    assert.equal(watch.steps.at(-1)?.phase, 'calling');
    assert.ok(watch.steps.map(step => step.step).lastIndexOf('narration') > watch.steps.map(step => step.step).lastIndexOf('choices'));
    narrationRelease.resolve();
    await watch.untilStep(step => step?.step === 'choices' && step?.phase === 'calling', 'slower choices progress appears after narration finishes');
    choicesRelease.resolve();
    const out = await pending;
    assert.deepEqual(out.events.map(item => item.type), ['turn.narrated', 'scene.updated', 'choices.offered']);
    assert.equal(out.events[1].data.source, 'model');
    assert.equal(out.events[2].data.source, 'model');
});

test('serial single-slot turns still report the choices label and call progress', async () => {
    const { game, template, loaded } = pendingTurn('progress-serial');
    const model = wiringModel();
    const watch = watchSteps();
    const jobContext = createStepContext({ concurrency: 'single-slot', onStep: watch.onStep });
    const out = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, orchestration: 'careful', game, at: game.at, jobContext });
    assert.deepEqual(out.events.map(item => item.type), ['turn.narrated', 'scene.updated', 'choices.offered']);
    assert.equal(out.events[1].data.source, 'model');
    assert.equal(out.events[2].data.source, 'model');
    const choiceSteps = watch.steps.filter(step => step.step === 'choices');
    assert.equal(choiceSteps[0].phase, 'choices');
    assert.equal(choiceSteps[0].label, 'Weighing your next moves');
    assert.equal(choiceSteps[1].phase, 'calling');
    assert.ok(choiceSteps.length >= 2);
});

test('a second pass after a mid-narration event re-seals its cards', async () => {
    const { game, template, loaded } = pendingTurn();
    const model = wiringModel();
    const jobContext = createStepContext();
    const first = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, game, at: game.at, jobContext });
    // An event lands while the story is written: the sheet the cards were sealed against is gone.
    const changed = structuredClone(loaded.state);
    for (const skill of ['sneak', 'persuade', 'lore']) changed.sheet.skills[skill] = (changed.sheet.skills[skill] ?? 0) + 10;
    const again = tm.turnJob(changed, game).events;
    const loadedAgain = { ...loaded, state: changed };
    const second = await narrateJobEvents({ loaded: loadedAgain, events: again, binding: model.binding, generate: model.generate, game, at: game.at, jobContext });
    const fresh = await narrateJobEvents({ loaded: loadedAgain, events: again, binding: model.binding, generate: model.generate, game, at: game.at, jobContext: createStepContext() });
    const targets = out => out.events.find(item => item.type === 'choices.offered').data.choices.map(choice => choice.target);
    assert.notDeepEqual(targets(fresh), targets(first), 'the change moves the targets');
    assert.deepEqual(targets(second), targets(fresh), 'the second pass seals against the state it commits onto');
    assert.deepEqual(second.events.find(item => item.type === 'choices.offered').data.choices.map(choice => choice.sealed),
        fresh.events.find(item => item.type === 'choices.offered').data.choices.map(choice => choice.sealed));
});

test('Careful: the plan carries the scene report, then narration, then the cards', async () => {
    const { game, template, loaded } = pendingTurn();
    const model = wiringModel();
    const out = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, orchestration: 'careful', game, at: game.at });
    const id = game.campaignId;
    assert.deepEqual(model.calls.map(call => call.stepNamespace), [`bk:${id}:turn-1:scene-plan`, `bk:${id}:turn-1:narration`, `bk:${id}:offer-2-0:choices`, `bk:${id}:turn-1:proofread`]);
    assert.match(model.calls[0].messages.at(-1).content, /Exits: harbour-office/);
    assert.equal(model.calls[0].messages.at(-1).role, 'user');
    assert.match(model.calls[1].messages[1].content, /The office door gives/);
    const [narrated, scene, offered] = out.events;
    assert.deepEqual(narrated.data.journal, ['Pip reached the harbour office.']);
    assert.deepEqual(scene.data.scene, { location: 'harbour-office', npcsPresent: ['ada'], npcExpressions: { ada: 'worried' }, artCue: { mood: 'tense' } });
    assert.equal(offered.data.source, 'model');
});

test('a model that cannot write cards fails explicitly after one repair instead of silently using stock cards', async () => {
    const { game, template, loaded } = pendingTurn();
    const model = wiringModel({ broken: ['scene-extract', 'choices'] });
    await assert.rejects(
        () => narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, game, at: game.at }),
        error => error instanceof LiveChoiceError && error.code === 'choices_unavailable',
    );
    assert.ok(model.calls.some(call => call.stepNamespace.endsWith(':choices:repair')), 'one repair is tried');
    assert.ok(model.calls.some(call => call.stepNamespace.endsWith(':scene-extract:repair')));
});

test('without a model or without the game, the offer stays the code-made one', async () => {
    const { game, template, loaded } = pendingTurn();
    const plain = await narrateJobEvents({ loaded, events: template, game, at: game.at });
    assert.equal(plain.events, template);
    const model = wiringModel();
    const noGame = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, at: game.at });
    assert.ok(!model.calls.some(call => call.stepNamespace.endsWith(':choices')));
    assert.deepEqual(noGame.events.at(-1), template[1]);
});

test('finale and battle offers are reworded live while keeping sealed mechanics; a code-made scene move keeps its place and cast', async () => {
    const { game, template, loaded } = pendingTurn();
    for (const patch of [{ finale: true }, { source: 'battle', battleDeck: { set: 0, situationalBurned: [] } }]) {
        const events = [template[0], { ...template[1], data: { ...template[1].data, ...patch } }];
        const model = wiringModel();
        const out = await narrateJobEvents({ loaded, events, binding: model.binding, generate: model.generate, game, at: game.at });
        assert.ok(model.calls.some(call => call.stepNamespace.includes('bk-reword:')), 'finale and battle cards are reworded online');
        const offered = out.events.at(-1).data;
        assert.equal(offered.live?.source, 'model');
        assert.deepEqual(offered.choices.map(c => c.id), events[1].data.choices.map(c => c.id), 'sealed ids stay intact');
        assert.deepEqual(offered.choices.map(c => c.target), events[1].data.choices.map(c => c.target), 'sealed targets stay intact');
        assert.notDeepEqual(offered.choices.map(c => c.text), events[1].data.choices.map(c => c.text), 'visible wording is freshly rewritten');
    }
    const move = { type: 'scene.updated', turn: template[1].turn, data: { scene: { location: 'tide-caves', title: 'The Tide Caves', npcsPresent: [], stage: 1, act: 1, artCue: null } } };
    const model = wiringModel();
    const out = await narrateJobEvents({ loaded, events: [template[0], move, template[1]], binding: model.binding, generate: model.generate, game, at: game.at });
    assert.deepEqual(out.events.map(item => item.type), ['turn.narrated', 'scene.updated', 'choices.offered']);
    assert.deepEqual(out.events[1].data.scene, { location: 'tide-caves', title: 'The Tide Caves', npcsPresent: [], stage: 1, act: 1, artCue: { mood: 'tense', timeOfDay: 'dusk' }, timeAdvance: 'minutes' });
    assert.ok(!out.events[2].data.choices.some(choice => choice.npc === 'ada'), 'cards are checked against the scene the code moved to');
});

test('a stalled editor after valid narration gives way before the job deadline and keeps the narration', async () => {
    const { game, template, loaded } = pendingTurn();
    const model = wiringModel();
    const hang = model.generate;
    const generate = request => (stepOf(request) === 'proofread' ? new Promise(() => {}) : hang(request));
    const controller = new AbortController();
    const started = Date.now();
    const jobContext = createStepContext({ signal: controller.signal, deadlineAt: started + 600, attemptTimeoutMs: 60_000 });
    const jobTimer = setTimeout(() => controller.abort(new Error('job deadline')), 600);
    try {
        const out = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate, orchestration: 'careful', game, at: game.at, jobContext });
        assert.ok(Date.now() - started < 600, 'finished inside the job deadline');
        assert.equal(controller.signal.aborted, false);
        const narrated = out.events[0].data;
        assert.equal(narrated.source, 'model', 'the valid primary narration is committed');
        assert.match(narrated.narration, /gulls watch you go/);
        assert.ok(narrated.verify.advisories.some(note => /proofreader pass skipped/i.test(note)), narrated.verify.advisories.join(' | '));
    } finally {
        clearTimeout(jobTimer);
    }
});

test('a two-piece story that keeps one model piece reports the failed piece and its reason, in either order', async () => {
    for (const failed of ['narration-continuation', 'narration-reaction']) {
        const { game, template, loaded } = pendingTurn(`pieces-${failed}`);
        const model = wiringModel();
        const generate = request => (stepOf(request) === failed
            ? Promise.reject(Object.assign(new Error('Upstream overloaded'), { providerStatus: 503 }))
            : model.generate(request));
        const out = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate, storyCalls: 'pieces', game, at: game.at });
        const narrated = out.events[0].data;
        assert.notEqual(narrated.source, 'template', 'the good piece survives');
        assert.equal(narrated.verify.partial.stage, failed);
        assert.equal(narrated.verify.partial.detail, 'HTTP 503: Upstream overloaded');
        assert.deepEqual(templateNotice(out.events), { step: 'turn', reason: 'model_error', partial: failed, detail: 'HTTP 503: Upstream overloaded' });
    }
    const { game, template, loaded } = pendingTurn('pieces-clean');
    const model = wiringModel();
    const clean = await narrateJobEvents({ loaded, events: template, binding: model.binding, generate: model.generate, storyCalls: 'pieces', game, at: game.at });
    assert.equal(clean.events[0].data.verify.partial, undefined);
    assert.equal(templateNotice(clean.events), null, 'a fully model-written story carries no notice');
});

function pendingReroll(seedText = 'reroll-wiring') {
    const { game, state } = newGame({ seedText, tier: 'alley-cat' });
    const offered0 = state.choices.offered;
    const spent = tm.reroll(state, game, { seq: state.seq });
    assert.deepEqual(spent.events.map(item => item.type), ['choices.reroll-spent']);
    const rerolling = commitGame(state, spent.events, game);
    const template = tm.rerollJob(rerolling, game).events;
    const loaded = {
        campaign: { id: game.campaignId, frozen: {} },
        world: game.world,
        state: rerolling,
        persona: { name: 'Kris', role: 'Harbour scout', pronouns: 'he/him', description: 'Sharp eyes and steady nerves on wet stone.' },
    };
    return { game, offered0, rerolling, template, loaded };
}

function freshChoiceLinesFor(burnedIntents) {
    const burned = new Set(burnedIntents ?? []);
    const candidates = [
        ['tinker', 'standard', 'medium', 'time', 'progress', 'Inspect the brass sluice valve beside the harbour steps'],
        ['lore', 'difficult', 'high', 'exposure', 'progress', 'Trace the tide-warden marks etched beneath the quay arch'],
        ['athletics', 'standard', 'medium', 'harm', 'progress', 'Vault across the slick mooring beams toward the bellhouse'],
        ['stealth', 'difficult', 'high', 'exposure', 'progress', 'Slip beneath the timber pilings while the lanterns swing away'],
        ['notice', 'easy', 'low', 'time', 'info', 'Watch the harbour mist for ripples near the sunken bell'],
        ['survival', 'easy', 'low', 'time', 'loot', 'Haul the waterlogged coil of rope free from the bollards'],
        ['tinker', 'easy', 'low', 'time', 'info', 'Test the rusted latch on the harbour tally box'],
        ['lore', 'easy', 'low', 'time', 'info', 'Compare the painted dock markers against the salt line'],
        ['athletics', 'easy', 'low', 'time', 'loot', 'Retrieve a dry lantern wick tucked under the boat shed'],
        ['notice', 'standard', 'medium', 'exposure', 'info', 'Track the wet bootprints leading past the winch house'],
        ['stealth', 'easy', 'low', 'time', 'info', 'Listen from the shadow of the canvas tarpaulin by the pier'],
    ];
    const picked = [];
    const usedSkills = new Set();
    let progressCount = 0;
    for (const row of candidates) {
        const key = `${row[0]}|${row[4]}`;
        if (burned.has(key) || usedSkills.has(row[0])) continue;
        if (row[4] === 'progress' && progressCount >= 2) continue;
        usedSkills.add(row[0]);
        if (row[4] === 'progress') progressCount += 1;
        picked.push(row);
        if (picked.length === 4) break;
    }
    return picked.map((row, idx) => `${idx + 1} | ${row.join(' | ')}`).join('\n');
}

test('exploration reroll job invokes the choices model with rejected options, seals model cards, and avoids spurious scene diffs', async () => {
    const { game, offered0, rerolling, template, loaded } = pendingReroll('reroll-model-ok');
    // Attach talks/leads/encounter on the code-made reroll offer to verify they are preserved intact.
    const templateWithExtras = [{
        ...template[0],
        data: {
            ...template[0].data,
            talks: [{ id: 'talk-ada', npcId: 'ada', label: 'Talk to Ada Marsh' }],
            leads: [{ id: 'lead-bell', title: 'Sunken bell' }],
            encounter: { id: 'enc-fog', title: 'Harbour fog' },
        },
    }];
    const burnedIntents = rerolling.choices.burned.flatMap(entry => entry.intents);
    const freshLines = freshChoiceLinesFor(burnedIntents);
    const calls = [];
    const generate = async request => {
        calls.push(request);
        return { text: freshLines, model: 'mock' };
    };
    const binding = { kind: 'profile', profileId: 'mock', fingerprint: 'f' };
    const steps = [];
    const jobContext = createStepContext({ onStep: step => steps.push(step) });
    const out = await narrateJobEvents({ loaded, events: templateWithExtras, binding, generate, game, at: game.at, jobContext });
    assert.deepEqual(calls.map(call => call.stepNamespace), [`bk:${game.campaignId}:offer-${rerolling.turn}-1:choices`]);
    assert.deepEqual(steps.map(step => `${step.step}:${step.phase}`), ['choices:choices', 'choices:calling']);
    assert.equal(steps[0].label, 'Weighing your next moves');
    const promptText = calls[0].messages.map(m => m.content).join('\n');
    assert.match(promptText, /already turned these down this turn/i);
    assert.match(promptText, /just rerolled past these options on this turn/i);
    for (const oldChoice of offered0) {
        assert.ok(promptText.includes(oldChoice.text), `reroll prompt includes rejected choice "${oldChoice.text}"`);
    }
    assert.deepEqual(out.events.map(item => item.type), ['choices.offered'], 'reroll emits no spurious scene.updated diff');
    const offered = out.events[0].data;
    assert.equal(offered.source, 'model');
    assert.equal(offered.set, 1);
    assert.ok(offered.choices.every(choice => choice.source === 'model'));
    assert.deepEqual(offered.talks, templateWithExtras[0].data.talks, 'preserves talks');
    assert.deepEqual(offered.leads, templateWithExtras[0].data.leads, 'preserves leads');
    assert.deepEqual(offered.encounter, templateWithExtras[0].data.encounter, 'preserves encounter');
    const after = commitGame(rerolling, out.events, game);
    assert.equal(after.phase, 'awaiting-choice');
    assert.equal(after.choices.source, 'model');
    assert.equal(after.choices.set, 1);
});

test('reroll keeps burned-intent template choices offline, and fails explicitly when online choice generation fails', async () => {
    const { game, template, loaded } = pendingReroll('reroll-fallback');
    const offline = await narrateJobEvents({ loaded, events: template, game, at: game.at });
    assert.deepEqual(offline.events, template);
    assert.equal(offline.events[0].data.source, 'template');

    const broken = wiringModel({ broken: ['choices'] });
    await assert.rejects(
        () => narrateJobEvents({ loaded, events: template, binding: broken.binding, generate: broken.generate, game, at: game.at }),
        error => error instanceof LiveChoiceError && error.code === 'choices_unavailable',
    );
    assert.ok(broken.calls.some(call => call.stepNamespace.endsWith(':choices:repair')), 'tries repair once before failing');
});

test('battle and finale reroll offers are reworded live online while preserving sealed mechanics', async () => {
    const { game, template, loaded } = pendingReroll('reroll-excluded');
    for (const patch of [
        { finale: true },
        { source: 'battle', battleDeck: { set: 1, situationalBurned: [] } },
    ]) {
        const events = [{ ...template[0], data: { ...template[0].data, ...patch } }];
        const model = wiringModel();
        const out = await narrateJobEvents({ loaded, events, binding: model.binding, generate: model.generate, game, at: game.at });
        assert.ok(model.calls.some(call => call.stepNamespace.includes('bk-reword:')));
        assert.equal(out.events[0].data.live?.source, 'model');
        assert.deepEqual(out.events[0].data.choices.map(c => c.id), events[0].data.choices.map(c => c.id));
    }
});

test('service reroll runs the choices model end-to-end, falls back cleanly when offline, and never traps on timeout', async t => {
    const accountRoot = account(t);
    const id = await begin(accountRoot, 'short');
    const initial = await getCampaign(accountRoot, id);
    const initialOffered = initial.state.choices.offered;
    const burnedIntents = initialOffered.map(choice => `${choice.skill}|${[...choice.reward].sort().join('+')}`);
    const freshLines = freshChoiceLinesFor(burnedIntents);
    const calls = [];
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async request => {
            calls.push(request);
            if (stepOf(request) === 'choices') return { text: freshLines, model: 'mock' };
            return { text: reply(request), model: 'mock' };
        },
        orchestration: 'swift',
    });
    const res = await reroll(accountRoot, id, { seq: initial.state.seq });
    assert.equal(res.status, 202);
    await testing.idle();
    const after = await getCampaign(accountRoot, id);
    assert.equal(after.state.phase, 'awaiting-choice');
    assert.equal(after.state.choices.set, 1);
    assert.equal(after.state.choices.source, 'model');
    assert.ok(after.state.choices.offered.some(choice => choice.source === 'model'));
    assert.ok(calls.some(call => call.stepNamespace === `bk:${id}:offer-${initial.state.turn}-1:choices`));
    const choicePrompt = calls.find(call => call.stepNamespace.endsWith(':choices')).messages.map(m => m.content).join('\n');
    for (const oldChoice of initialOffered) {
        assert.ok(choicePrompt.includes(oldChoice.text));
    }

    // Play one turn so reroll resets, then test AbortError/timeout fallback on the next reroll.
    await choose(accountRoot, id, { seq: after.state.seq, choiceId: after.state.choices.offered[0].id });
    await testing.idle();
    const turn2 = await getCampaign(accountRoot, id);
    assert.equal(turn2.state.phase, 'awaiting-choice');
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async () => {
            const err = new Error('Timed out waiting for choices');
            err.name = 'AbortError';
            throw err;
        },
        orchestration: 'swift',
    });
    const timedOutRes = await reroll(accountRoot, id, { seq: turn2.state.seq });
    assert.equal(timedOutRes.status, 202);
    await testing.idle();
    const paused = await getCampaign(accountRoot, id);
    assert.equal(paused.state.phase, 'paused-error', 'reroll timeout pauses honestly instead of silently substituting stock choices');
    assert.equal(paused.storyteller?.notice?.step, 'choices');
    assert.equal(paused.storyteller?.notice?.retry, true);
    assert.equal(paused.storyteller?.notice?.reason, 'timeout');
    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async request => {
            if (stepOf(request) === 'choices') return { text: freshChoiceLinesFor(turn2.state.choices.offered.map(c => `${c.skill}|${[...c.reward].sort().join('+')}`)), model: 'mock' };
            return { text: reply(request), model: 'mock' };
        },
        orchestration: 'swift',
    });
    const retried = await resume(accountRoot, id, { seq: paused.state.seq });
    assert.equal(retried.status, 202);
    await testing.idle();
    const recovered = await getCampaign(accountRoot, id);
    assert.equal(recovered.state.phase, 'awaiting-choice', 'retrying the paused reroll completes cleanly');
    assert.equal(recovered.state.choices.set, 1);
    assert.equal(recovered.state.choices.source, 'model');
});
