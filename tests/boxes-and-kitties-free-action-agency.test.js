import { guardFreeActionDeterministic } from '../src/boxes-and-kitties/rules/free-action-guard.js';
import { adjudicateFreeActionDeterministic, combineGuardAndAdjudication } from '../src/boxes-and-kitties/rules/free-action-adjudicator.js';
import { freeActionAdjudicateModule } from '../src/boxes-and-kitties/modules/free-action-adjudicate.js';

describe('free-action agency vs godmoding', () => {
    test('treats telling an ally to act, quoted commands, and asking an NPC for a secret as clean attempts', () => {
        for (const text of [
            'I tell Mecha-Kris to lunge forward and put his whole weight to it',
            '"Lunge forward, Mecha-Kris!"',
            'I ask Cassandra to reveal the secret',
            'I try to persuade the guard to open the gate',
        ]) {
            const guard = guardFreeActionDeterministic(text, {});
            expect(guard.verdict).toBe('clean');
            const fallback = adjudicateFreeActionDeterministic(text, {});
            expect(fallback.classification).not.toBe('callout');
        }
    });

    test('catches asserting another character suddenly reveals a secret or forces compliance', () => {
        const godmode = guardFreeActionDeterministic('Cassandra suddenly tells me the secret', {});
        expect(godmode.verdict).toBe('suspicious');
        expect(godmode.category).toBe('outcome_dictation');

        const mixed = guardFreeActionDeterministic('I persuade the guard and he immediately surrenders', {});
        expect(mixed.verdict).toBe('blatant');
        expect(mixed.category).toBe('outcome_dictation');

        // Without an LLM clearing it, suspicious godmoding becomes a call-out.
        const combined = combineGuardAndAdjudication({
            rawText: 'Cassandra suddenly tells me the secret',
            tier1: godmode,
            llmAdjudication: null,
        });
        expect(combined.classification).toBe('callout');
        expect(combined.callout.category).toBe('outcome_dictation');
    });

    test('classifier false-positive outcome_dictation does not punish a valid attempt cleared as a check', () => {
        const rawText = 'I tell Mecha-Kris to lunge forward and put his whole weight to it';
        const combined = combineGuardAndAdjudication({
            rawText,
            j13Verdict: { flags: { outcome_dictation: true, creative_tactic: false }, reason: 'Mentions NPC' },
            llmAdjudication: { classification: 'check', skill: 'melee', band: 'standard', risk: 'standard' },
        });
        expect(combined.classification).toBe('check');
        expect(combined.callout).toBeNull();
    });

    test('failed classifier on a clean attempt falls back to a normal check, never a call-out penalty', () => {
        const rawText = 'I tell Mecha-Kris to lunge forward and put his whole weight to it';
        const combined = combineGuardAndAdjudication({
            rawText,
            j13Verdict: null,
            llmAdjudication: null,
        });
        expect(combined.classification).not.toBe('callout');
        expect(combined.callout).toBeNull();
    });

    test('adjudicator prompt explicitly distinguishes commands/requests from outcome dictation', () => {
        const built = freeActionAdjudicateModule.buildMessages({
            rawText: 'I tell Mecha-Kris to lunge forward and put his whole weight to it',
            state: { turn: 1, act: 1, mode: 'exploration', sheet: { inventory: [] } },
            world: { public: { title: 'Test', premise: 'Test' }, sealed: { cast: [] } },
        });
        const text = built.messages.map(m => String(m.content || '')).join('\n');
        expect(text).toContain('I tell Mecha-Kris to lunge forward and put his whole weight to it');
        expect(text).toContain('Cassandra suddenly tells me the secret');
        expect(text).toMatch(/NPC agency/i);
    });
});
