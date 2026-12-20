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
