/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-lang-bans-'));
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));

const {
    DEFAULT_BANNED_NAMES,
    EXTENDED_LLM_BANNED_NAMES,
    effectiveBannedLexicon,
    normaliseStoryLanguage,
    storyLanguageDirective,
} = await import('../src/boxes-and-kitties/prompts/banned-names.js');
const { compilePrompt } = await import('../src/boxes-and-kitties/prompts/compiler.js');
const { dialogueReplyModule } = await import('../src/boxes-and-kitties/modules/dialogue-reply.js');
const { getSettings, putSettings } = await import('../src/boxes-and-kitties/service.js');

function baseInput(prose, extra = {}) {
    return {
        moduleId: 'narration',
        task: 'Write the next scene beat.',
        rules: 'Follow the settled outcome.',
        ruling: { line: 'Success.', outcome: 'SUCCESS', action: 'Check the dock.' },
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
        ...extra,
    };
}

test('story language defaults to British English, supports American English and Unicode custom, and persists globally with account isolation', async () => {
    assert.deepEqual(normaliseStoryLanguage(null), { mode: 'en-gb', custom: '' });
    assert.match(storyLanguageDirective({ mode: 'en-gb' }), /British English/);
    assert.match(storyLanguageDirective({ mode: 'en-us' }), /American English/);
    assert.match(storyLanguageDirective({ mode: 'custom', custom: 'Português brasileiro' }), /Português brasileiro/);

    const us = compilePrompt(baseInput({}, { storyLanguage: { mode: 'en-us' } }));
    assert.match(us.messages.map(m => m.content).join('\n'), /American English/);
    const custom = compilePrompt(baseInput({}, { storyLanguage: { mode: 'custom', custom: 'Español rioplatense' } }));
    assert.match(custom.messages.map(m => m.content).join('\n'), /Español rioplatense/);

    // Written Talk replies honour selected language without contradicting British English.
    const talkUs = dialogueReplyModule.buildMessages({ name: 'Ada', role: 'harbourmaster', line: 'Hello', gist: 'She nods.', storyLanguage: { mode: 'en-us' } });
    assert.match(talkUs.messages[0].content, /American English/);
    assert.doesNotMatch(talkUs.messages[0].content, /British English/);

    const acctA = path.join(dataRoot, 'lang-a');
    const acctB = path.join(dataRoot, 'lang-b');
    fs.mkdirSync(acctA, { recursive: true });
    fs.mkdirSync(acctB, { recursive: true });

    const initA = await getSettings(acctA);
    assert.deepEqual(initA.values.storyLanguage, { mode: 'en-gb', custom: '' });

    // Blank custom is refused cleanly.
    await assert.rejects(
        () => putSettings(acctA, { revision: initA.revision, patch: { storyLanguage: { mode: 'custom', custom: '   ' } } }),
        err => err?.status === 400 && err?.code === 'bad_story_language',
    );

    const savedA = await putSettings(acctA, {
        revision: initA.revision,
        patch: { storyLanguage: { mode: 'custom', custom: '日本語 (丁寧語)' }, globalAllowNames: ['Kira', 'Mara'] },
    });
    assert.deepEqual(savedA.values.storyLanguage, { mode: 'custom', custom: '日本語 (丁寧語)' });
    assert.deepEqual(savedA.values.globalAllowNames, ['Kira', 'Mara']);

    // Account B stays completely isolated.
    const initB = await getSettings(acctB);
    assert.deepEqual(initB.values.storyLanguage, { mode: 'en-gb', custom: '' });
    assert.deepEqual(initB.values.globalAllowNames, []);

    // Global removed default names disappear from active banned lexicon while keeping the other 88 intact.
    assert.equal(DEFAULT_BANNED_NAMES.length + EXTENDED_LLM_BANNED_NAMES.length, 90);
    const lex = effectiveBannedLexicon({}, [], savedA.values.globalAllowNames);
    assert.equal(lex.names.includes('Kira'), false);
    assert.equal(lex.names.includes('Mara'), false);
    assert.equal(lex.names.includes('Orion'), true);
    assert.equal(lex.names.length, 88);

    // Custom editable Grounded Prose (inline) replaces built-in wording completely and is omitted when OFF.
    const customGrounded = compilePrompt(baseInput({
        groundedRules: 'off',
        groundedInline: true,
        groundedInlineText: 'CUSTOM GROUNDED RULE: keep every gesture grounded in rain and brass.',
    }));
    const customText = customGrounded.messages.map(m => m.content).join('\n');
    assert.match(customText, /CUSTOM GROUNDED RULE: keep every gesture grounded in rain and brass\./);
    assert.doesNotMatch(customText, /Lead with direct physical action, posture, grip/);
    const offGrounded = compilePrompt(baseInput({
        groundedRules: 'off',
        groundedInline: false,
        groundedInlineText: 'CUSTOM GROUNDED RULE: keep every gesture grounded in rain and brass.',
    }));
    assert.doesNotMatch(offGrounded.messages.map(m => m.content).join('\n'), /CUSTOM GROUNDED RULE/);
});

test('global allowlist supports all 90 names without 50-name truncation, and Proofreader/Humaniser/summary/puzzle-draft follow storyLanguage', async () => {
    const { ALL_BANNED_NAMES, findBannedNameHits } = await import('../src/boxes-and-kitties/prompts/banned-names.js');
    const { proseFor } = await import('../src/boxes-and-kitties/prompts/context.js');
    const { buildPolishUserMessage } = await import('../src/boxes-and-kitties/modules/prose-polish.js');
    const storySummaryModule = (await import('../src/boxes-and-kitties/modules/story-summary.js')).default;
    const { puzzleDraftModule } = await import('../src/boxes-and-kitties/modules/puzzle-draft.js');
    const { GROUNDED_INLINE_TEXT_MAX } = await import('../src/boxes-and-kitties/prompts/prose-craft.js');

    assert.equal(ALL_BANNED_NAMES.length, 90);
    // Allow 75 names globally (past the old 50-name campaign cap).
    const allowed75 = ALL_BANNED_NAMES.slice(0, 75);
    const merged = proseFor({ table: { prose: {} } }, { globalAllowNames: allowed75, storyLanguage: { mode: 'en-us', custom: '' } });
    assert.equal(merged.globalAllowNames.length, 75);
    const lex75 = effectiveBannedLexicon(merged, []);
    assert.equal(lex75.names.length, 15);
    assert.equal(findBannedNameHits(`She greeted ${allowed75[74]}.`, { prose: merged }).length, 0);
    assert.equal(findBannedNameHits(`She greeted ${ALL_BANNED_NAMES[89]}.`, { prose: merged }).length, 1);

    // Proofreader and Dialogue Humaniser carry the selected language directive.
    for (const editor of ['proofreader', 'dialogue']) {
        const polishMsg = buildPolishUserMessage(
            'He walked toward the harbor.',
            { storyLanguage: { mode: 'en-us', custom: '' } },
            editor,
        );
        assert.match(polishMsg, /American English/);
        assert.doesNotMatch(polishMsg, /British English/);
    }

    // Summary and puzzle draft carry storyLanguage without British conflicts.
    const sumMsgs = storySummaryModule.buildMessages({
        existing: 'Prev.',
        turns: [{ turn: 1, title: 'Dock', prose: 'The boat arrived.' }],
        storyLanguage: { mode: 'custom', custom: 'Português brasileiro' },
        budget: 16000,
    }).messages.map(m => m.content).join('\n');
    assert.match(sumMsgs, /Português brasileiro/);
    assert.doesNotMatch(sumMsgs, /British spelling/);

    const puzMsgs = puzzleDraftModule.buildMessages({
        plan: {
            act: 1,
            places: [{ id: 'quay', name: 'Quay' }],
            patterns: ['lock'],
            pattern: 'lock',
            holders: [],
            holder: null,
        },
        world: { public: { title: 'Test', premise: 'A quiet quay.' }, sealed: { places: [{ id: 'quay', name: 'Quay' }], cast: [] } },
        storyLanguage: { mode: 'en-us', custom: '' },
    }).messages.map(m => m.content).join('\n');
    assert.match(puzMsgs, /American English/);
    assert.doesNotMatch(puzMsgs, /British English/);

    // Over-limit groundedInlineText is explicitly rejected instead of silently clipped.
    const acctC = path.join(dataRoot, 'lang-c');
    fs.mkdirSync(acctC, { recursive: true });
    const initC = await getSettings(acctC);
    await assert.rejects(
        () => putSettings(acctC, {
            revision: initC.revision,
            patch: { prose: { groundedInlineText: 'x'.repeat(GROUNDED_INLINE_TEXT_MAX + 1) } },
        }),
        err => err?.status === 400 && err?.code === 'bad_prose',
    );
});
