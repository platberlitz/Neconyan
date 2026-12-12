import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { verifyNarration, findPersonaOverreachLines } from '../src/boxes-and-kitties/narration-verify.js';
import { narrativeModule, stripOverreachingPlayerLines } from '../src/boxes-and-kitties/modules/narrative.js';
import { J3_QUESTIONS, narrationQuestions, narrationState } from '../src/boxes-and-kitties/decision-sites.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { buildChronicle } from '../src/boxes-and-kitties/store/seal.js';
import { beginCampaign, choose, setTable, getCampaign, testing } from '../src/boxes-and-kitties/service.js';

function baseVerifyCtx(overrides = {}) {
    return {
        writeForPlayer: true,
        ruling: {
            action: 'Check the rusted latch',
            outcome: 'SUCCESS',
            mustShow: ['The latch gives way.'],
            summary: 'Check the rusted latch: SUCCESS.',
        },
        speakers: new Set(['npc-mira']),
        names: { 'npc-mira': 'Mira', pc: 'Pip' },
        persona: { name: 'Pip' },
        ...overrides,
    };
}

describe('Persona voice verification (Layer A & J3)', () => {
    it('flags persona-overreach when a player line smuggles a new action, and accepts colour-only speech', () => {
        const colour = [
            '@narrate: The rusted latch gives way with a wet click, spilling pale lantern light down the damp cellar steps toward the river gate.',
            '@say pc (pleased): "Finally. Hold the lamp steady, Mira."',
        ].join('\n');
        const clean = verifyNarration(colour, baseVerifyCtx());
        assert.equal(clean.ok, true, JSON.stringify(clean));
        assert.equal(clean.errors.includes('persona-overreach'), false);

        const overreach = [
            '@narrate: The rusted latch gives way with a wet click, spilling pale lantern light down the damp cellar steps toward the river gate.',
            '@say pc (determined): "I draw my blade and stab the guard before he can turn."',
        ].join('\n');
        const flagged = verifyNarration(overreach, baseVerifyCtx());
        assert.equal(flagged.ok, false);
        assert.equal(flagged.errors.includes('persona-overreach'), true);
    });

    it('strips overreaching player lines in narrativeModule.validate without an extra model call', () => {
        const mod = narrativeModule({
            id: 'narration',
            task: () => 'Narrate.',
        });
        const raw = [
            '@narrate: The rusted latch gives way with a sharp metallic snap, and cool mist curls up from the brick stairwell below the yard.',
            '@say pc (determined): "I draw my dagger and slash the ferryman across the arm!"',
        ].join('\n');
        const ctx = baseVerifyCtx();
        const parsed = mod.parse(raw, ctx);
        assert.equal(findPersonaOverreachLines(parsed, ctx).length, 1);
        const verdict = mod.validate(parsed, ctx);
        assert.equal(verdict.ok, true, `should recover cleanly via single-pass strip: ${JSON.stringify(verdict)}`);
        assert.ok(verdict.value, 'should return the stripped narration value');
        assert.equal(verdict.value.lines.some(line => line.tag === 'player'), false);
        assert.equal(verdict.value.lines.length, 1);

        const stripped = stripOverreachingPlayerLines(parsed, ctx);
        assert.ok(stripped);
        assert.equal(stripped.lines.length, 1);
        assert.equal(stripped.ok, true);
    });

    it('swaps agency for hard persona_action in J3 when writeForPlayer is on', () => {
        assert.equal(J3_QUESTIONS.persona_action.hard, true);
        assert.equal(J3_QUESTIONS.persona_action.fails, 'yes');
        assert.equal(J3_QUESTIONS.persona_action.minThreshold, 0.6);

        const offKeys = narrationQuestions({ writeForPlayer: false, ruling: { outcome: 'SUCCESS' } }).map(q => q.key);
        assert.ok(offKeys.includes('agency'));
        assert.ok(!offKeys.includes('persona_action'));

        const onKeys = narrationQuestions({ writeForPlayer: true, ruling: { outcome: 'SUCCESS' } }).map(q => q.key);
        assert.ok(onKeys.includes('persona_action'));
        assert.ok(!onKeys.includes('agency'));

        const stateText = narrationState({ writeForPlayer: true, ruling: { line: 'Check latch: SUCCESS.' } }, '@narrate: Done.');
        assert.ok(stateText.includes('PERSONA VOICE: on.'));
    });
});

describe('Chronicle personaVoice aggregation & mid-campaign toggle', () => {
    it('computes off, on, and mixed in chronicle.rulesMeta.personaVoice', () => {
        function makeCampaignWithTurns(flags) {
            const initial = createInitialState({
                sheet: { name: 'Pip', archetype: 'scout', health: 10, maxHealth: 10, stats: {} },
                world: { public: { title: 'T' }, sealed: {} },
                tierId: 'alley-cat',
                lengthId: 'short',
                writeForPlayer: flags[0] ?? false,
            });
            const records = [
                {
                    id: 'e-begun',
                    seq: 1,
                    at: '2026-12-12T00:00:00Z',
                    type: 'campaign.begun',
                    hash: 'h-1',
                    data: { state: initial },
                },
            ];
            for (let i = 0; i < flags.length; i++) {
                records.push({
                    id: `e-${i}`,
                    seq: i + 2,
                    at: '2026-12-12T00:00:00Z',
                    type: 'turn.narrated',
                    hash: `h-${i + 2}`,
                    data: {
                        turn: i + 1,
                        narration: 'The lantern swings.',
                        lines: [{ tag: 'narrate', text: 'The lantern swings.' }],
                        writeForPlayer: flags[i],
                    },
                });
            }
            return {
                campaign: { id: 'c-voice', title: 'T', frozen: {} },
                world: { public: { title: 'T' }, sealed: {} },
                records,
                seedReveal: 'seed-1',
            };
        }

        const offChronicle = buildChronicle(makeCampaignWithTurns([false, false]));
        const onChronicle = buildChronicle(makeCampaignWithTurns([true, true]));
        const mixedChronicle = buildChronicle(makeCampaignWithTurns([false, true]));

        assert.equal(offChronicle.rulesMeta.personaVoice, 'off');
        assert.equal(onChronicle.rulesMeta.personaVoice, 'on');
        assert.equal(mixedChronicle.rulesMeta.personaVoice, 'mixed');
    });

    let rootDir;
    beforeEach(() => {
        rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-persona-voice-'));
        testing.restart();
    });
    afterEach(() => {
        testing.restart();
        fs.rmSync(rootDir, { recursive: true, force: true });
    });

    it('defaults writeForPlayer to false, allows mid-campaign toggle via setTable, and records per-turn narration mode', async () => {
        const started = await beginCampaign(rootDir, {
            scenarioId: 'crown-of-thistles',
            tier: 'alley-cat',
            length: 'short',
            character: { name: 'Pip', archetype: 'scout' },
            accept: true,
        });
        assert.equal(started.status, 201, JSON.stringify(started.body));
        const id = started.body.campaignId;
        await testing.idle();

        const initial = (await getCampaign(rootDir, id)).state;
        assert.equal(initial.table.writeForPlayer, false);

        const firstChoice = initial.choices.offered[0].id;
        const turn1Res = await choose(rootDir, id, { seq: initial.seq, choiceId: firstChoice });
        assert.equal(turn1Res.status, 202, JSON.stringify(turn1Res.body));
        await testing.idle();
        const afterTurn1 = (await getCampaign(rootDir, id)).state;
        assert.equal(afterTurn1.turns[0].writeForPlayer, false);

        const toggledRes = await setTable(rootDir, id, { seq: afterTurn1.seq, writeForPlayer: true });
        assert.equal(toggledRes.status, 200, JSON.stringify(toggledRes.body));
        assert.equal(toggledRes.body.state.table.writeForPlayer, true);

        const secondChoice = toggledRes.body.state.choices.offered[0].id;
        const turn2Res = await choose(rootDir, id, { seq: toggledRes.body.state.seq, choiceId: secondChoice });
        assert.equal(turn2Res.status, 202, JSON.stringify(turn2Res.body));
        await testing.idle();
        const afterTurn2 = (await getCampaign(rootDir, id)).state;
        assert.equal(afterTurn2.table.writeForPlayer, true);
        assert.equal(afterTurn2.turns[0].writeForPlayer, false);
        assert.equal(afterTurn2.turns[1].writeForPlayer, true);
    });
});
