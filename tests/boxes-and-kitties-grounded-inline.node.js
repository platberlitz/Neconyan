/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseProseSettings, PROSE_DEFAULTS } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { groundedProseInlineBlock, proseCraftBlock, resolveProsePlan } from '../src/boxes-and-kitties/prompts/prose-craft.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { proseFor } from '../src/boxes-and-kitties/prompts/context.js';
import { resolvePolishPasses } from '../src/boxes-and-kitties/modules/prose-polish.js';
import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';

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

test('Grounded Prose inline defaults off (incl. old campaigns) and stays independent of Proofreader across all 5 writing surfaces', () => {
    assert.equal(PROSE_DEFAULTS.groundedInline, false);
    assert.equal(normaliseProseSettings({}).groundedInline, false);
    assert.equal(normaliseProseSettings(null).groundedInline, false);
    assert.equal(normaliseProseSettings({ groundedInline: 'true' }).groundedInline, false);
    assert.equal(normaliseProseSettings({ groundedInline: true }).groundedInline, true);

    // Global account default applies when campaign did not explicitly set groundedInline.
    assert.equal(proseFor({ table: {} }, { prose: { groundedInline: true } }).groundedInline, true);
    assert.equal(proseFor({ table: { prose: { groundedInline: false } } }, { prose: { groundedInline: true } }).groundedInline, false);

    const combos = [
        { groundedInline: false, polishMode: 'off', wantInline: false, wantProof: false, wantDialogue: false },
        { groundedInline: true, polishMode: 'off', wantInline: true, wantProof: false, wantDialogue: false },
        { groundedInline: false, polishMode: 'proofreader', wantInline: false, wantProof: true, wantDialogue: false },
        { groundedInline: true, polishMode: 'proofreader', wantInline: true, wantProof: true, wantDialogue: false },
        { groundedInline: true, polishMode: 'both', wantInline: true, wantProof: true, wantDialogue: true },
    ];

    const inlineText = groundedProseInlineBlock(true);
    for (const c of combos) {
        const prose = normaliseProseSettings({
            groundedRules: 'off',
            groundedInline: c.groundedInline,
            polishMode: c.polishMode,
        });
        const plan = resolveProsePlan({ prose, inputBudget: 16000, orchestration: 'swift' });
        assert.equal(plan.groundedInline, c.wantInline);
        assert.equal(plan.groundedOn, false);

        for (const moduleId of ['opening', 'narration', 'battle-narration', 'epilogue']) {
            const compiled = compilePrompt(baseInput(prose, moduleId));
            const text = compiled.messages.map(m => String(m.content || '')).join('\n');
            assert.equal(text.includes('# Grounded prose (inline)'), c.wantInline, `${moduleId} inline=${c.groundedInline} polish=${c.polishMode}`);
            if (c.wantInline) assert.ok(text.includes(inlineText));
        }

        // Written Talk dialogue replies carry inline grounded instructions too.
        const talkPrompt = dialogueReplyModule.buildMessages({
            npc: { name: 'Ada Marsh', role: 'Harbourmaster' },
            gist: 'She leaves the manifest open on the dock.',
            groundedInline: c.groundedInline,
        });
        const talkText = talkPrompt.messages.map(m => String(m.content || '')).join('\n');
        assert.equal(talkText.includes('# Grounded prose (inline)'), c.wantInline);

        const passes = resolvePolishPasses({
            prose,
            orchestration: 'swift',
            lines: [{ tag: 'say', speaker: 'ada', text: 'Leave it.' }],
        });
        assert.equal(passes.includes('proofreader'), c.wantProof, `proof flag=${c.groundedInline} polish=${c.polishMode}`);
        assert.equal(passes.includes('dialogue'), c.wantDialogue, `dialogue flag=${c.groundedInline} polish=${c.polishMode}`);
    }
});

test('first-pass dialogue guidance sounds natural with Dialogue Humaniser OFF and preserves varied spoken replies', () => {
    for (const tier of ['compact', 'full']) {
        const block = proseCraftBlock({ tier });
        assert.match(block, /unequal lengths/i);
        assert.match(block, /contractions/i);
        assert.match(block, /formal/i);
        assert.doesNotMatch(block, /Answer only what was asked/i);
    }
    const talkPrompt = dialogueReplyModule.buildMessages({
        npc: { name: 'Ada Marsh', role: 'Harbourmaster' },
        gist: 'She lets you check the manifest.',
        groundedInline: false,
    });
    const sys = talkPrompt.messages[0].content;
    assert.match(sys, /contractions/i);
    assert.match(sys, /Keep formal or distinct voices intact/i);

    // Representative natural dialogue (contractions, fragments, ordinary idioms) validates cleanly,
    // while actual game-stat leaks stay blocked.
    for (const natural of [
        '(wary) Fine. I have no patience for this, so have a look before the tide turns.',
        '(calm) Do not lose patience with me yet; roll up your sleeves and check the manifest.',
        '(grave) A sense of doom hangs over the pier tonight.',
    ]) {
        const parsed = dialogueReplyModule.parse(natural);
        assert.equal(dialogueReplyModule.validate(parsed, { gist: 'She lets you check the manifest.', secrets: ['killer'] }).ok, true, natural);
    }
    for (const leak of [
        '(worried) You only have 2 patience left.',
        '(smug) You rolled a 24 on that check.',
        '(grim) That adds 3 doom points.',
    ]) {
        const parsed = dialogueReplyModule.parse(leak);
        assert.equal(dialogueReplyModule.validate(parsed, { gist: 'She warns you.' }).ok, false, leak);
    }
});
