/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseProseSettings, PROSE_DEFAULTS } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { groundedProseInlineBlock, resolveProsePlan } from '../src/boxes-and-kitties/prompts/prose-craft.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { resolvePolishPasses } from '../src/boxes-and-kitties/modules/prose-polish.js';

function baseInput(prose, moduleId = 'narration') {
    return {
        moduleId,
        task: 'Write the next scene beat.',
        rules: 'Follow the settled outcome.',
        ruling: { line: 'Success.', outcome: 'SUCCESS', action: 'Check the dock.', battle: 'Round 1 settled.' },
        gm: { id: 'beau', displayName: 'Beau', persona: 'Polite cat butler.' },
        persona: { name: 'Pip', role: 'scout' },
        prose,
        world: { public: { title: 'Test', premise: 'A quiet quay.' } },
        state: {
            turn: 2,
            act: 1,
            mode: 'exploration',
            party: { active: ['pc'], reserve: [], members: { pc: { id: 'pc', name: 'Pip' } } },
            scene: { location: 'quay', summary: 'Foggy dock.' },
            turns: [],
        },
        orchestration: 'swift',
        budget: 16000,
    };
}

test('Grounded Prose inline defaults off (incl. old campaigns) and stays independent of Proofreader across all 4 combinations', () => {
    assert.equal(PROSE_DEFAULTS.groundedInline, false);
    assert.equal(normaliseProseSettings({}).groundedInline, false);
    assert.equal(normaliseProseSettings(null).groundedInline, false);
    assert.equal(normaliseProseSettings({ groundedInline: 'true' }).groundedInline, false);
    assert.equal(normaliseProseSettings({ groundedInline: true }).groundedInline, true);

    const combos = [
        { groundedInline: false, polishMode: 'off', wantInline: false, wantProof: false },
        { groundedInline: true, polishMode: 'off', wantInline: true, wantProof: false },
        { groundedInline: false, polishMode: 'proofreader', wantInline: false, wantProof: true },
        { groundedInline: true, polishMode: 'proofreader', wantInline: true, wantProof: true },
    ];

    for (const c of combos) {
        const prose = normaliseProseSettings({
            groundedRules: 'off',
            groundedInline: c.groundedInline,
            polishMode: c.polishMode,
        });
        const plan = resolveProsePlan({ prose, inputBudget: 16000, orchestration: 'swift' });
        assert.equal(plan.groundedInline, c.wantInline);
        assert.equal(plan.groundedOn, false);

        for (const moduleId of ['opening', 'narration', 'battle-narration']) {
            const compiled = compilePrompt(baseInput(prose, moduleId));
            const text = compiled.messages.map(m => String(m.content || '')).join('\n');
            const inlineText = groundedProseInlineBlock(true);
            assert.equal(text.includes('# Grounded prose (inline)'), c.wantInline, `${moduleId} inline=${c.groundedInline} polish=${c.polishMode}`);
            if (c.wantInline) assert.ok(text.includes(inlineText));
        }

        const modes = resolvePolishPasses({ prose, orchestration: 'swift', lines: [{ type: 'narrate', text: 'A quiet dock.' }] });
        assert.equal(modes.includes('proofreader'), c.wantProof, `proof flag=${c.groundedInline} polish=${c.polishMode}`);
    }
});
