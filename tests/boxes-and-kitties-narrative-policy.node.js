import test from 'node:test';
import assert from 'node:assert/strict';

import narrationModule from '../src/boxes-and-kitties/modules/narration.js';
import {
    PERSONA_MODES,
    countExchanges,
    countWords,
    lengthPhrase,
    narrativePolicy,
    parseLimitsFor,
    personaModeOf,
    policyInstruction,
    shortfallErrors,
    shortfallOf,
} from '../src/boxes-and-kitties/narrative-policy.js';
import { NARRATION_CEILING_CHARS, NARRATION_LIMITS, parseNarration } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { STORY_DEFAULTS, isStoryPatchValid, normaliseStorySettings } from '../src/boxes-and-kitties/prompts/story-controls.js';
import { BK_OUTPUT_FLOOR, createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import { PLAIN_VOICE } from '../src/boxes-and-kitties/prompts/voice.js';
import { rulesPromptTerms } from '../src/boxes-and-kitties/prompts/rules-core.js';

const PROFILE = { kind: 'profile', profileId: 'mock', fingerprint: 'f' };
const SPEAKERS = { beau: { name: 'Beau', alive: true }, mina: { name: 'Mina', alive: true } };
const OPENING = ' The cellar door gives with a dry crack, and lamplight spills across the flagstones where the old receipts lie in damp heaps.';
const BEAU = [
    'You opened it, so you own whatever is waiting down there.',
    'Then tell me why the receipts are dated next week.',
    'Because somebody here plans to be paid for a death.',
    'You keep saying somebody when you mean the harbourmaster.',
    'I mean whoever signed in that careful green ink.',
];
const MINA = [
    'I own the lamp, darling, not the cellar.',
    'Somebody expects to be paid before the tide turns.',
    'Or for keeping one quiet, which costs more.',
    'I mean the man who left his gloves on the stair.',
    'Green ink belongs to the chapel, not the harbour.',
];

function exchanges(count, { pc = 0 } = {}) {
    const lines = [];
    for (let i = 0; i < count; i += 1) {
        lines.push(`@say beau (neutral): "${BEAU[i % BEAU.length]} (${i + 1})"`);
        lines.push(`@say mina (worried): "${MINA[i % MINA.length]} (${i + 1})"`);
        if (i < pc) lines.push(`@say pc (neutral): "I hold the lamp higher and ask about line ${i + 1} of the receipt."`);
    }
    return lines.join('\n');
}

function reply(count, options) {
    return `${OPENING}\n${exchanges(count, options)}\n@narrate: Water ticks somewhere behind the shelves while both of them wait for you.`;
}

function scripted(replies) {
    const calls = [];
    const generate = async request => {
        calls.push(request);
        const next = replies.shift();
        if (next === undefined) return { outcome: 'no-reply', text: '' };
        return { text: next, model: 'mock-model' };
    };
    return { calls, generate };
}

function narrationCtx(overrides = {}) {
    return {
        kind: 'turn',
        campaign: { id: 'bk_policy', frozen: { ...rulesPromptTerms(), genre: 'cosmic-horror' } },
        world: { public: { title: 'The Lantern Below', pitch: 'A cellar under a lighthouse.', setting: 'A cold coast.' } },
        history: { summary: '', recent: [], scene: 'Location: the cellar door.' },
        persona: { name: 'Pip', role: 'Scout' },
        gm: { id: 'house-gm', voiceSheet: PLAIN_VOICE },
        ruling: { action: 'Force the door', line: 'Force the door (Might): SUCCESS', outcome: 'SUCCESS', mustShow: ['The door opens.'], sheet: '' },
        speakers: SPEAKERS,
        names: { beau: 'Beau', mina: 'Mina' },
        bad: false,
        critical: false,
        death: false,
        template: { text: 'Force the door. It opens.' },
        ...overrides,
    };
}

test('20 back-and-forths mean 20 full exchanges and at least 40 spoken lines', () => {
    const policy = narrativePolicy({ kind: 'turn', story: { targetWords: 300, minExchanges: 20 } });
    assert.equal(policy.custom, true);
    assert.equal(policy.minExchanges, 20);
    // A dialogue floor raises a conflicting word target: 20 exchanges x 20 words.
    assert.equal(policy.targetWords, 400);
    assert.deepEqual([...policy.wordRange], [320, 480]);
    // Length is asked for in the prompt; the parser only keeps a runaway guard.
    assert.equal(policy.maxChars, NARRATION_CEILING_CHARS);
    assert.equal(policy.maxLines, NARRATION_CEILING_CHARS);
    const text = policyInstruction(policy);
    assert.match(text, /Write about 400 words\./);
    assert.match(text, /at least 20 complete exchanges/);
    assert.match(text, /at least 40 @say lines/);
    assert.match(text, /still carrying the settled result\.$/);
    // How the page ends is the shared rule's job (prompts/no-handover.js), so this line says nothing about it.
    assert.doesNotMatch(text, /last line|hand the moment/);
    assert.doesNotMatch(text, /next choice/);
    assert.ok(Object.isFrozen(policy));
});

test('every pace shares the runaway guard instead of a per-length character cut', () => {
    const standard = narrativePolicy({ kind: 'turn', story: STORY_DEFAULTS });
    assert.equal(standard.custom, false);
    assert.equal(standard.targetWords, null);
    assert.equal(standard.maxChars, NARRATION_LIMITS.maxChars);
    assert.equal(standard.maxLines, NARRATION_CEILING_CHARS);
    assert.equal(lengthPhrase(standard), 'about 120 to 200 words');
    assert.equal(policyInstruction(standard), '');
    const huge = narrativePolicy({ kind: 'turn', story: { targetWords: 1600, minExchanges: 30 } });
    assert.equal(huge.targetWords, 1600);
    assert.equal(huge.maxChars, NARRATION_CEILING_CHARS);
    const concise = narrativePolicy({ kind: 'opening', story: { targetWords: 100 } });
    assert.equal(lengthPhrase(concise), 'about 100 words');
    assert.equal(concise.maxChars, NARRATION_CEILING_CHARS);
    // Battle rounds and the epilogue keep their own pace.
    assert.equal(narrativePolicy({ kind: 'battle', story: { targetWords: 800, minExchanges: 20 } }).custom, false);
    assert.equal(narrativePolicy({ kind: 'epilogue', story: { targetWords: 800 } }).custom, false);
    // Story pieces split the turn in half.
    const piece = narrativePolicy({ kind: 'turn', story: { targetWords: 500, minExchanges: 12 }, piece: 'part1' });
    assert.equal(piece.targetWords, 250);
    assert.equal(piece.minExchanges, 6);
});

test('Write for me reads legacy booleans and only Off removes player lines', () => {
    assert.deepEqual([...PERSONA_MODES], ['off', 'brief', 'full']);
    assert.equal(personaModeOf({ writeForPlayer: true }), 'brief');
    assert.equal(personaModeOf({ writeForPlayer: false }), 'off');
    assert.equal(personaModeOf({}), 'off');
    assert.equal(personaModeOf(null), 'off');
    assert.equal(personaModeOf({ personaMode: 'full', writeForPlayer: false }), 'full');
    assert.equal(personaModeOf({ personaMode: 'loud', writeForPlayer: true }), 'brief');
    const off = narrativePolicy({ personaMode: 'off' });
    const brief = narrativePolicy({ personaMode: 'brief' });
    const full = narrativePolicy({ personaMode: 'full', story: { minExchanges: 12 } });
    assert.equal(off.playerLineLimit, 0);
    assert.equal(brief.playerLineLimit, NARRATION_LIMITS.playerLinesPerTurn);
    assert.equal(brief.playerLineChars, NARRATION_LIMITS.playerLineChars);
    assert.equal(full.playerLineLimit, NARRATION_LIMITS.playerLinesPerTurn);
    assert.equal(full.playerLineChars, NARRATION_LIMITS.playerLineChars);
    assert.equal(full.allowInteriority, true);
    assert.match(policyInstruction(full), /co-protagonist/);
    assert.match(policyInstruction(full), /never invent a roll, a success, an attack result, a cost/);
    // The epilogue has no next choice, so Full speaks there as Brief.
    assert.equal(narrativePolicy({ kind: 'epilogue', personaMode: 'full' }).personaMode, 'brief');
    assert.deepEqual(parseLimitsFor({ kind: 'turn', writeForPlayer: true }), {
        maxChars: NARRATION_LIMITS.maxChars,
        maxLines: NARRATION_CEILING_CHARS,
        playerLinesPerTurn: NARRATION_LIMITS.playerLinesPerTurn,
        playerLineChars: NARRATION_LIMITS.playerLineChars,
    });
});

test('exchanges count disjoint pairs after merging a speaker\'s run of lines', () => {
    const say = speaker => ({ tag: 'say', speaker, text: 'Yes.' });
    assert.equal(countExchanges([say('a'), say('b'), say('a'), say('b')]), 2);
    assert.equal(countExchanges([say('a'), say('a'), say('b')]), 1);
    assert.equal(countExchanges([say('a'), { tag: 'narrate', text: 'A pause.' }, say('a')]), 0);
    assert.equal(countExchanges([say('a'), { tag: 'player', speaker: 'pc', text: 'No.' }, say('a')]), 1);
    assert.equal(countWords([{ tag: 'narrate', text: 'It\'s three words' }, say('a')]), 4);
    const policy = narrativePolicy({ story: { targetWords: 500, minExchanges: 4 } });
    const short = shortfallOf([say('a'), say('b')], policy);
    assert.deepEqual(short, { words: 2, targetWords: 500, exchanges: 1, minExchanges: 4 });
    assert.deepEqual(shortfallErrors(short), ['short-turn', 'few-exchanges']);
    assert.equal(shortfallOf([say('a')], narrativePolicy({})), null);
});

test('story settings keep turn length and reject fractions, strings and out-of-range values', () => {
    assert.equal(STORY_DEFAULTS.targetWords, null);
    assert.equal(STORY_DEFAULTS.minExchanges, 0);
    const kept = normaliseStorySettings({ targetWords: 500, minExchanges: 20 });
    assert.equal(kept.targetWords, 500);
    assert.equal(kept.minExchanges, 20);
    const patched = normaliseStorySettings({ minExchanges: 12 }, kept);
    assert.equal(patched.targetWords, 500);
    assert.equal(patched.minExchanges, 12);
    assert.equal(normaliseStorySettings({ targetWords: null }, kept).targetWords, null);
    assert.equal(isStoryPatchValid({ targetWords: 500, minExchanges: 20 }), true);
    assert.equal(isStoryPatchValid({ targetWords: null, minExchanges: 0 }), true);
    for (const bad of [{ targetWords: 500.5 }, { targetWords: '500' }, { targetWords: 79 }, { targetWords: 1601 }, { minExchanges: 31 }, { minExchanges: -1 }, { minExchanges: 2.5 }, { minExchanges: '20' }]) {
        assert.equal(isStoryPatchValid(bad), false, JSON.stringify(bad));
    }
});

test('the parser keeps every beat of a long reply instead of the old 1800 character cut', () => {
    const text = `@narrate:${reply(30, { pc: 8 })}`;
    assert.ok(text.length > 1800);
    const brief = parseNarration(text, { speakers: SPEAKERS, names: { beau: 'Beau', mina: 'Mina' }, writeForPlayer: true });
    assert.equal(brief.flags.includes('too-long'), false);
    assert.equal(brief.flags.includes('pc-over-limit'), false);
    assert.equal(brief.lines.filter(line => line.tag === 'player').length, 8);
    const policy = narrativePolicy({ kind: 'turn', story: { minExchanges: 30 }, personaMode: 'full' });
    const full = parseNarration(text, {
        speakers: SPEAKERS,
        names: { beau: 'Beau', mina: 'Mina' },
        writeForPlayer: true,
        maxChars: policy.maxChars,
        maxLines: policy.maxLines,
        playerLinesPerTurn: policy.playerLineLimit,
        playerLineChars: policy.playerLineChars,
    });
    assert.equal(full.flags.includes('too-long'), false);
    assert.equal(full.flags.includes('pc-over-limit'), false);
    assert.equal(full.lines.filter(line => line.tag === 'player').length, 8);
    assert.ok(full.lines.length >= 70, `expected 70+ beats, got ${full.lines.length}`);
    assert.ok(countExchanges(full.lines) >= 30);
    const capped = parseNarration(text, { speakers: SPEAKERS, writeForPlayer: true, maxChars: policy.maxChars, maxLines: 10, playerLinesPerTurn: 8 });
    assert.equal(capped.lines.length, 10);
    assert.ok(capped.flags.includes('too-many-lines'));
});

test('a 20-exchange turn asks for the dialogue floor and parses every beat', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([reply(20)]);
    const ctx = narrationCtx({ story: { ...STORY_DEFAULTS, targetWords: 300, minExchanges: 20 } });
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx, binding: PROFILE, namespace: 'bk:p:turn-1', generate });
    assert.equal(artifact.source, 'model');
    assert.equal(artifact.shortfall, undefined);
    assert.ok(artifact.value.lines.filter(line => line.tag === 'say').length >= 40);
    assert.ok(countExchanges(artifact.value.lines) >= 20);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].maxTokens >= BK_OUTPUT_FLOOR);
    assert.equal(calls[0].messages.at(-1).role, 'user');
    const prompt = calls[0].messages.map(message => message.content).join('\n');
    assert.match(prompt, /about 400 words/);
    assert.match(prompt, /at least 20 complete exchanges/);
    assert.match(prompt, /at least 40 @say lines/);
});

test('a short turn gets one targeted repair, then the fuller valid draft is kept with its shortfall', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([reply(2), reply(5)]);
    const ctx = narrationCtx({ story: { ...STORY_DEFAULTS, minExchanges: 20 } });
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx, binding: PROFILE, namespace: 'bk:p:turn-2', generate });
    assert.equal(calls.length, 2);
    assert.equal(job.usage.repairs, 1);
    assert.equal(job.usage.fallbacks, 0);
    assert.equal(calls[1].messages.at(-1).role, 'user');
    assert.match(calls[1].messages.at(-1).content, /more spoken back-and-forth/);
    assert.ok(calls[1].maxTokens >= BK_OUTPUT_FLOOR);
    assert.equal(artifact.source, 'repair');
    assert.equal(countExchanges(artifact.value.lines), 5);
    assert.deepEqual({ exchanges: artifact.shortfall.exchanges, minExchanges: artifact.shortfall.minExchanges }, { exchanges: 5, minExchanges: 20 });
    assert.ok(artifact.advisories.includes('few-exchanges'));
});

test('a repair that comes back shorter still keeps the first, fuller draft', async () => {
    const job = createStepContext();
    const { calls, generate } = scripted([reply(6), reply(1)]);
    const ctx = narrationCtx({ story: { ...STORY_DEFAULTS, minExchanges: 12 } });
    const artifact = await runBkModelStep(job, { module: narrationModule, ctx, binding: PROFILE, namespace: 'bk:p:turn-3', generate });
    assert.equal(calls.length, 2);
    assert.equal(artifact.source, 'model');
    assert.equal(artifact.shortfall.exchanges, 6);
    assert.equal(job.usage.fallbacks, 0);
});

test('Full character puts the co-protagonist brief in the prompt and Off keeps the player\'s words open', () => {
    const full = narrationModule.buildMessages(narrationCtx({ writeForPlayer: true, personaMode: 'full' }));
    const fullText = full.messages.map(message => message.content).join('\n');
    assert.match(fullText, /co-protagonist/);
    assert.match(fullText, /Write for me is Full character/);
    assert.doesNotMatch(fullText, /at most two such lines/i);
    const brief = narrationModule.buildMessages(narrationCtx({ writeForPlayer: true, personaMode: 'brief' }));
    const briefText = brief.messages.map(message => message.content).join('\n');
    assert.doesNotMatch(briefText, /co-protagonist/);
    const off = narrationModule.buildMessages(narrationCtx());
    assert.doesNotMatch(off.messages.map(message => message.content).join('\n'), /co-protagonist|Persona voice is on/);
    assert.equal(narrationModule.policy(narrationCtx({ writeForPlayer: true })).personaMode, 'brief');
});
