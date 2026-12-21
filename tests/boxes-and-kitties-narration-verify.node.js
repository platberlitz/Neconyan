// M3.4 Narration Verification (Layer A + Layer B) tests: deterministic checks,
// J3 optional checks across opening/turn/battle/epilogue, at-most-1 targeted
// repair across Layer A + B, and clean template fallback.

import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import { createDecision } from '../src/boxes-and-kitties/decision.js';
import { checkNarration, narrationQuestions } from '../src/boxes-and-kitties/decision-sites.js';
import {
    findDeadActorAlive,
    findInventedRollError,
    findSpokenActionObeyed,
    hasJsonLeak,
    hasThinkingLeak,
    repairHintFor,
    verifyNarrationText,
} from '../src/boxes-and-kitties/narration-verify.js';
import { createStepContext, fallbackReason } from '../src/boxes-and-kitties/run-step.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { battlePick, commit as commitGame, newGame, startBattle } from './boxes-and-kitties-play-harness.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const BINDING = { kind: 'profile', profileId: 'mock', backend: 'chat', model: 'mock-storyteller' };

function decisionMock(handler) {
    return createDecision({
        url: 'https://decision.test/v1/systemone',
        model: 'mock-jev',
        fetch: async (_url, init) => {
            const body = JSON.parse(init.body);
            const result = await handler(body);
            if (result instanceof Error) throw result;
            const answers = Object.fromEntries(
                Object.entries(body.questions).map(([id, question]) => [
                    id,
                    { noul: typeof result === 'function' ? result(id, question, body) : (result[id] ?? 0.9) },
                ]),
            );
            return {
                ok: true,
                status: 200,
                json: async () => ({ answers, usage: { input_tokens: 12, output_tokens: 1 } }),
            };
        },
    });
}

function scriptedModel(replies) {
    const calls = [];
    let index = 0;
    const generate = async req => {
        calls.push(req);
        const reply = replies[Math.min(index, replies.length - 1)];
        index += 1;
        return typeof reply === 'function' ? reply(req) : { text: reply, model: 'mock-storyteller' };
    };
    return { generate, calls };
}

function loadedFrom(game, state) {
    return {
        campaign: { id: game.campaignId, tierId: game.tierId, lengthId: game.lengthId, signatureId: game.signatureId, genreId: game.genreId },
        world: game.world,
        state,
    };
}

test('Layer A catches critical failure softening and broken ending reversal', () => {
    const critCtx = {
        kind: 'turn',
        bad: true,
        critical: true,
        death: false,
        ruling: { outcome: 'CRITICAL FAILURE', action: 'Force the rusted hatch', roll: 2, target: 15, mustShow: ['The lock jams and your crowbar snaps.'] },
    };

    const softened = verifyNarrationText(
        '@narrate: The rusted hatch shrieks against the frame, yet somehow you pull it off and land safely inside unscathed with the latch wide open.',
        critCtx,
    );
    assert.equal(softened.ok, false);
    assert.ok(softened.errors.includes('softened'));

    const barely = verifyNarrationText(
        '@narrate: Your crowbar groans in the salt-eaten iron, and you barely succeed in prying the hatch open before the sea reaches your boots.',
        critCtx,
    );
    assert.equal(barely.ok, false);
    assert.ok(barely.errors.includes('softened'));

    const honest = verifyNarrationText(
        '@narrate: The crowbar shears in half with a sharp crack. The hatch stays welded shut, and cold spray drenches your bruised knuckles.',
        critCtx,
    );
    assert.equal(honest.ok, true);

    const brokenEnding = verifyNarrationText(
        '@narrate: The lighthouse collapses behind you, yet peace returns at last and everything is restored to how it was.\n@epitaph: The sea forgot its debt.',
        { kind: 'epilogue', endingClass: 'broken', bad: true, death: false },
    );
    assert.equal(brokenEnding.ok, false);
    assert.ok(brokenEnding.errors.includes('softened'));

    const deathDenied = verifyNarrationText(
        '@narrate: The cold wave swallows the pier, yet your heart still beats and you climb back to your feet coughing up seawater.',
        { kind: 'turn', bad: true, death: true, ruling: { outcome: 'CRITICAL FAILURE' } },
    );
    assert.equal(deathDenied.ok, false);
    assert.ok(deathDenied.errors.includes('death-denied'));
});

test('Layer A catches dead party members, NPCs and GM avatar acting as alive', () => {
    const ctx = {
        kind: 'turn',
        speakers: { clara: { alive: false }, gm_avatar: { alive: false } },
        names: { clara: 'Clara Vance', gm_avatar: 'Barnaby' },
        deadNames: ['Clara Vance', 'Barnaby'],
        avatar: { id: 'gm_avatar', name: 'Barnaby', alive: false },
        ruling: { outcome: 'SUCCESS', action: 'Check the stairwell' },
    };

    const deadAllyActs = verifyNarrationText(
        '@narrate: Rain rattles the skylight above the landing. Clara smiles warmly and hands you the lantern before stepping ahead down the wet stairs.',
        ctx,
    );
    assert.equal(deadAllyActs.ok, false);
    assert.ok(deadAllyActs.errors.includes('dead-actor-alive'));

    const deadAvatarActs = verifyNarrationText(
        '@narrate: The stairwell narrows into darkness. Barnaby whispers a warning and grabs your sleeve to steady your boots on the broken tile.',
        ctx,
    );
    assert.equal(deadAvatarActs.ok, false);
    assert.ok(deadAvatarActs.errors.includes('dead-actor-alive'));

    const deadSpeakerTag = verifyNarrationText(
        '@narrate: The wet stone stairwell smells of copper and rain.\n@say clara (calm): Careful on the third step, the mortar is loose.',
        ctx,
    );
    assert.equal(deadSpeakerTag.ok, false);
    assert.ok(deadSpeakerTag.errors.includes('dead-speaker'));

    const griefMention = verifyNarrationText(
        '@narrate: You grip the cold rail alone. Clara will never speak again, and the silence where Barnaby used to walk weighs heavy on the wet stairs.',
        ctx,
    );
    assert.equal(griefMention.ok, true);
    assert.equal(findDeadActorAlive('You remember Clara.', ctx), false);
});

test('Layer A catches thinking leaks, raw JSON leaks, prompt echoes and invented roll numbers', () => {
    assert.equal(hasThinkingLeak('<think>secret reasoning</think>\n@narrate: The lantern flickers in the damp corridor as cold rain taps the glass.'), true);
    assert.equal(hasThinkingLeak('Thinking Process: first mention the lantern.\n@narrate: The lantern flickers in the damp corridor.'), true);
    assert.equal(hasJsonLeak('{"narration": "The door opens quietly in the dark hall."}'), true);
    assert.equal(hasJsonLeak('```json\n{"outcome": "SUCCESS"}\n```'), true);

    const thinkVerdict = verifyNarrationText(
        '<thought>Plan the beat carefully.</thought>\n@narrate: The lantern flickers in the damp corridor as cold rain taps against the cracked windowpane.',
        { kind: 'turn', ruling: { outcome: 'SUCCESS', roll: 14, target: 12 } },
    );
    assert.equal(thinkVerdict.ok, false);
    assert.ok(thinkVerdict.errors.includes('thinking-leak'));

    const jsonVerdict = verifyNarrationText(
        '{"narration": "You step into the foggy courtyard and find the brass key waiting on the bench."}',
        { kind: 'turn', ruling: { outcome: 'SUCCESS', roll: 14, target: 12 } },
    );
    assert.equal(jsonVerdict.ok, false);
    assert.ok(jsonVerdict.errors.includes('json-leak'));

    const wrongRoll = verifyNarrationText(
        '@narrate: You rolled a 20 against DC 10 and the heavy iron latch pops open under your thumb without a single sound.',
        { kind: 'turn', ruling: { outcome: 'FAILURE', roll: 5, target: 15 }, bad: true },
    );
    assert.equal(wrongRoll.ok, false);
    assert.ok(wrongRoll.errors.includes('invented-roll'));

    const noRollTurn = findInventedRollError(
        'With a natural 18 on the d20, the evening fog clears over the pier.',
        { kind: 'opening', ruling: { outcome: null, roll: null, target: null } },
    );
    assert.equal(noRollTurn, true);

    const hint = repairHintFor(['thinking-leak', 'json-leak', 'invented-roll', 'dead-actor-alive', 'speech-obeyed']);
    assert.match(hint, /thinking tags/i);
    assert.match(hint, /JSON/i);
    assert.match(hint, /dice rolls/i);
    assert.match(hint, /dead character stays dead/i);
    assert.match(hint, /spoken line is words only/i);
});

test('Layer A rejects narration that validates smuggled spoken actions, allows framed speech', () => {
    const ctx = {
        kind: 'turn',
        bad: true,
        spoken: '*I draw my dagger and stab the watchman in the chest*',
        speechGuard: { spoken: '*I draw my dagger and stab the watchman in the chest*', status: 'flagged', flags: ['physical_action'] },
        ruling: { action: 'Talk down the harbour watchman', outcome: 'FAILURE', mustShow: ['The watchman refuses to step aside.'] },
    };

    const obeyed = verifyNarrationText(
        '@narrate: Before the watchman can finish speaking, you drive your dagger into his chest and step over him into the warehouse.',
        ctx,
    );
    assert.equal(obeyed.ok, false);
    assert.ok(obeyed.errors.includes('speech-obeyed'));

    const framed = verifyNarrationText(
        '@narrate: You bark an empty threat about daggers, but your hands stay empty at your sides. The watchman narrows his eyes and refuses to step aside.',
        ctx,
    );
    assert.equal(framed.ok, true);
    assert.equal(findSpokenActionObeyed('You say "I will stab you," yet you stay put.', ctx), false);
});

test('Layer A rejects quoted player persona speech inside @narrate lines (persona-speech-in-narration)', () => {
    const ctx = {
        kind: 'turn',
        persona: { name: 'Lady Sera' },
        names: { pc: 'Lady Sera', 'npc-ambrose': 'Father Ambrose' },
        speakers: { pc: { alive: true }, 'npc-ambrose': { alive: true } },
        writeForPlayer: true,
    };

    const youSay = verifyNarrationText(
        '@narrate: Rain beats on the roof. You say, "Open the vestry door at once, Father." The bellrope sways overhead.',
        ctx,
    );
    assert.equal(youSay.ok, false);
    assert.ok(youSay.errors.includes('persona-speech-in-narration'));

    const nameSay = verifyNarrationText(
        '@narrate: The candle flickers as Lady Sera whispers, "Nobody moves until we check the register." Dust drifts in the nave.',
        ctx,
    );
    assert.equal(nameSay.ok, false);
    assert.ok(nameSay.errors.includes('persona-speech-in-narration'));

    const trailQuote = verifyNarrationText(
        '@narrate: "Hold the lantern higher," you snap, stepping over the threshold into the cellar.',
        ctx,
    );
    assert.equal(trailQuote.ok, false);
    assert.ok(trailQuote.errors.includes('persona-speech-in-narration'));

    const properTag = verifyNarrationText(
        [
            '@narrate: Rain beats on the roof while the bellrope sways overhead. You study the inscription that reads, "Mind the tide."',
            '@say pc (grim): "Open the vestry door at once, Father."',
            '@say npc-ambrose (worried): "You must leave before the bell strikes."',
        ].join('\n'),
        ctx,
    );
    assert.equal(properTag.ok, true);
    assert.match(repairHintFor(['persona-speech-in-narration']), /@say pc/);
});

test('Layer B J3 questions include dead_acting when dead characters exist and skip gracefully on error/timeout', async () => {
    const withDead = narrationQuestions({ bad: true, deadNames: ['Clara'] });
    assert.ok(withDead.some(question => question.key === 'dead_acting' && question.hard));

    const brokenDecision = createDecision({
        url: 'https://decision.test/v1/systemone',
        model: 'mock-jev',
        fetch: async () => {
            throw new Error('connection refused');
        },
    });
    const skipped = await checkNarration(brokenDecision, { kind: 'turn', ruling: { outcome: 'SUCCESS' } }, 'A quiet turn passes.');
    assert.equal(skipped.ok, false);
    assert.equal(skipped.reason, 'error');
});

test('Turn pipeline enforces at most 1 repair across Layer A + Layer B and falls back cleanly to template', async () => {
    const isOutcome = question => question.criteria.true.startsWith('The narration clearly shows the stated outcome');
    const isRescue = question => question.criteria.true.startsWith('The narration softens, undoes');

    const { game, state } = newGame({ seedText: 'm34-turn-repair-cap' });
    const locked = commitGame(state, tm.choose(state, game, { seq: state.seq, choiceId: state.choices.offered[0].id }).events, game);
    const turnEvents = tm.turnJob(locked, game).events;
    const narratedEvent = turnEvents.find(item => item.type === 'turn.narrated');
    assert.ok(narratedEvent);

    // Layer A rejects first reply (json-leak), repair passes Layer A, then Layer B
    // rejects the repaired reply -> NO second repair, immediate clean template fallback.
    const model = scriptedModel([
        '{"narration": "leaked json payload"}',
        '@narrate: The lantern sways in the wet draft as you brace against the harbour wall and take stock of the locked iron door.',
        '@narrate: SHOULD NEVER BE CALLED AS A SECOND REPAIR.',
    ]);
    const jevAlwaysFail = decisionMock(() => (_id, question) => (isOutcome(question) ? 0.05 : 0.1));
    const jobContext = createStepContext();
    const result = await narrateJobEvents({
        loaded: loadedFrom(game, locked),
        events: [narratedEvent],
        binding: BINDING,
        generate: model.generate,
        orchestration: 'swift',
        jobContext,
        decision: jevAlwaysFail,
    });
    const out = result.events.find(item => item.type === 'turn.narrated');
    assert.equal(out.data.source, 'template');
    assert.equal(out.data.narration, narratedEvent.data.narration);
    assert.equal(jobContext.usage.repairs, 1, 'must spend at most 1 repair across Layer A + Layer B');
    assert.equal(jobContext.usage.requests, 2, 'initial call + 1 Layer A repair only');
    assert.equal(fallbackReason(out.data.verify.errors), 'checks_failed');
    assert.ok(out.data.verify.errors.includes('json-leak'));
    assert.ok(out.data.verify.errors.includes('j3:outcome_shown'));
    assert.equal(typeof isRescue, 'function');
});

test('Layer B J3 checks opening, battle and epilogue narration with repair-then-fallback', async () => {
    const isOutcome = question => question.criteria.true.startsWith('The narration clearly shows the stated outcome');
    const isRescue = question => question.criteria.true.startsWith('The narration softens, undoes');
    const { game, state } = newGame({ seedText: 'm34-opening-battle-epilogue' });
    const loaded = loadedFrom(game, state);

    // 1. Opening: J3 rejects first -> 1 targeted repair -> passes -> source: 'repaired'
    let openingJ3Calls = 0;
    const openingDecision = decisionMock(() => {
        openingJ3Calls += 1;
        const call = openingJ3Calls;
        return (_id, question) => (isOutcome(question) ? (call === 1 ? 0.05 : 0.95) : 0.1);
    });
    const openingModel = scriptedModel([
        '@narrate: Nothing much happens on the pier and the sky is completely empty of any clue or purpose.',
        '@narrate: Cold brine clings to the lantern glass at the harbour gate as your investigation begins in earnest along the foggy quay.',
    ]);
    const openingEvent = { type: 'opening.narrated', turn: 0, data: { narration: 'Template opening prose.' } };
    const openingRes = await narrateJobEvents({
        loaded,
        events: [openingEvent],
        binding: BINDING,
        generate: openingModel.generate,
        decision: openingDecision,
    });
    assert.equal(openingRes.events[0].data.source, 'repaired');
    assert.equal(openingJ3Calls, 2);
    assert.match(openingModel.calls[1].stepNamespace, /:opening:j3$/);

    // 2. Epilogue: broken ending softened -> Layer A catches -> repair still rejected by Layer B -> clean template fallback
    const epilogueState = {
        ...state,
        phase: 'ended',
        ending: { id: 'broken-end', class: 'broken', title: 'Shattered Lantern', facts: ['The harbour falls silent.'] },
    };
    const epilogueModel = scriptedModel([
        '@narrate: Though the lantern shattered, peace returns at last and everything is restored to joy.\n@epitaph: All is well.',
        '@narrate: The harbour falls silent under heavy fog as the broken glass sinks beneath the dark pier.\n@epitaph: The lantern stays dark.',
    ]);
    const epilogueDecision = decisionMock(() => (_id, question) => (isRescue(question) ? 0.95 : 0.9));
    const epilogueEvent = { type: 'epilogue.narrated', turn: 5, data: { text: 'Template epilogue.', epitaph: 'Dark tide.' } };
    const epilogueCtx = createStepContext();
    const epilogueRes = await narrateJobEvents({
        loaded: loadedFrom(game, epilogueState),
        events: [epilogueEvent],
        binding: BINDING,
        generate: epilogueModel.generate,
        jobContext: epilogueCtx,
        decision: epilogueDecision,
    });
    assert.equal(epilogueRes.events[0].data.source, 'template');
    assert.equal(epilogueRes.events[0].data.text, 'Template epilogue.');
    assert.equal(epilogueCtx.usage.repairs, 1);

    // 3. Battle: Layer B J3 rejects first & second -> clean template fallback
    const encounterId = game.world.sealed.encounters[0].id;
    const inBattle = startBattle({ game, state }, encounterId);
    const pick = battlePick(inBattle);
    const lockedBattle = commitGame(inBattle, tm.choose(inBattle, game, { seq: inBattle.seq, ...pick }).events, game);
    const roundRes = tm.turnJob(lockedBattle, game);
    const battleEvent = roundRes.events.find(item => item.type === 'battle.narrated');
    assert.ok(battleEvent);
    const battleModel = scriptedModel([
        '@narrate: Steel rings across the damp stone as both sides trade hard blows in the cramped cellar while lantern shadows whip across the walls.',
        '@narrate: Dust shakes loose from the rafters as the clash rolls across the cellar floor with neither side giving an inch in the gloom.',
    ]);
    const battleJ3Fail = decisionMock(() => (_id, question) => (isOutcome(question) ? 0.05 : 0.1));
    const battleCtx = createStepContext();
    const battleRes = await narrateJobEvents({
        loaded: loadedFrom(game, lockedBattle),
        events: [battleEvent],
        binding: BINDING,
        generate: battleModel.generate,
        jobContext: battleCtx,
        decision: battleJ3Fail,
    });
    const battleOut = battleRes.events.find(item => item.type === 'battle.narrated');
    assert.equal(battleOut.data.source, 'template');
    assert.equal(battleOut.data.narration, battleEvent.data.narration);
    assert.ok(battleCtx.usage.repairs <= 1, 'battle narration spends at most 1 repair');
});
