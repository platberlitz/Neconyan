import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
    DIRECTOR_STYLES,
    PROSE_DEFAULTS,
    normaliseProseSettings,
} from '../src/boxes-and-kitties/prompts/banned-names.js';
import {
    SCENE_FOCUSES,
    STORY_DEFAULTS,
    STORY_LIMITS,
    STORY_SWITCHES,
    TONES,
    applyToneDefaultsToDraft,
    defaultToneInstruction,
    effectiveToneInstruction,
    hasActiveStoryDirections,
    isStoryPatchValid,
    isToneDefaultsPatchValid,
    normaliseStorySettings,
    normaliseToneInstructionDefaults,
    publicStoryCatalog,
    storyDirectionsBlock,
    storyEditorBlock,
    storyReplacementPatch,
} from '../src/boxes-and-kitties/prompts/story-controls.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { loadState, statePath } from '../src/boxes-and-kitties/store/state.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import { buildPolishUserMessage } from '../src/boxes-and-kitties/modules/prose-polish.js';
import { tropeRewriteModule } from '../src/boxes-and-kitties/modules/trope-guard.js';
import { appendBatch, buildBatch, genesisHash, hasOnlyTableChangesSince } from '../src/boxes-and-kitties/store/events.js';
import { newId } from '../src/boxes-and-kitties/store/paths.js';
import { writeCheckpoint, reconcileCheckpoint } from '../src/boxes-and-kitties/store/checkpoints.js';
import {
    beginCampaign,
    choose,
    getCampaign,
    getSettings,
    putSettings,
    rules,
    setTable,
    testing,
} from '../src/boxes-and-kitties/service.js';

function makeTempAccount(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-story-controls-'));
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

function makeFakeContext(story, extra = {}) {
    return {
        gm: { id: 'beau', name: 'Beau', traits: ['eager'], voice: 'Eager butler.' },
        world: { name: 'Harbour', tone: 'Mystery', palette: 'Fog' },
        persona: { name: 'Tester', background: 'Sleuth' },
        campaign: { difficulty: 'housecat', act: 1, turn: 2, writeForPlayer: false },
        ruling: { action: 'Inspect the pier', tier: 'success', rolled: 22, target: 60 },
        prose: PROSE_DEFAULTS,
        story,
        ...extra,
    };
}

function appendSimpleEvents(file, campaignId, list) {
    let head = { campaignId, seq: 0, hash: genesisHash(campaignId) };
    for (const item of list) {
        const batch = buildBatch({ head, events: [{ turn: item.turn ?? 0, type: item.type, data: item.data ?? {} }] });
        appendBatch(file, batch);
        head = { campaignId, seq: batch.seq, hash: batch.hash };
    }
    return head;
}

describe('Boxes & Kitties story & prose controls catalogue and clean labels', () => {
    it('ships the exact Option A focuses, 3 switches, and 9 tones with built-in instructions', () => {
        assert.deepEqual(
            SCENE_FOCUSES.map(f => [f.id, f.label]),
            [
                ['none', 'As written'],
                ['everydayMagic', 'Everyday magic'],
                ['quiet', 'Quiet moments'],
                ['keepsakes', 'Keepsakes'],
                ['bargains', 'Fairy-tale bargains'],
                ['farce', 'Straight-faced farce'],
            ],
        );
        assert.deepEqual(
            STORY_SWITCHES.map(s => [s.id, s.label]),
            [
                ['friction', 'Social friction'],
                ['warningSigns', 'Warning signs'],
                ['callbacks', 'Callbacks'],
            ],
        );
        assert.deepEqual(
            TONES.map(t => [t.id, t.label]),
            [
                ['comedy', 'Comedy'],
                ['angst', 'Angst'],
                ['romance', 'Slow-burn romance'],
                ['fluff', 'Fluff'],
                ['melodrama', 'Melodrama'],
                ['dryWit', 'Dry wit'],
                ['grit', 'Grit'],
                ['whimsy', 'Whimsy'],
                ['darkHumour', 'Dark humour'],
            ],
        );
        assert.equal(STORY_LIMITS.maxActiveTones, 2);
        assert.equal(STORY_LIMITS.toneInstructionChars, 320);
        assert.equal(STORY_LIMITS.toneNoteChars, 160);
        for (const tone of TONES) {
            assert.ok(tone.instruction.length > 20 && tone.instruction.length <= 320);
        }
        const catalog = publicStoryCatalog();
        assert.equal(catalog.focuses.length, 6);
        assert.equal(catalog.switches.length, 3);
        assert.equal(catalog.tones.length, 9);
        assert.deepEqual(rules().story, catalog);
    });

    it('renames directorStyle default to standard while remaining read-compatible with legacy saved values', () => {
        assert.deepEqual([...DIRECTOR_STYLES], ['standard', 'minimal']);
        assert.equal(PROSE_DEFAULTS.directorStyle, 'standard');
        assert.equal(normaliseProseSettings({ directorStyle: 'minimal' }).directorStyle, 'minimal');
        assert.equal(normaliseProseSettings({ directorStyle: 'standard' }).directorStyle, 'standard');
        assert.equal(normaliseProseSettings({ directorStyle: 'legacy-unknown' }).directorStyle, 'standard');
    });

    it('contains zero external preset brand names across shipped B&K code, CSS, and assistant help', () => {
        const forbidden = /\b(pura|ethereality)\b/i;
        const dirs = [
            'src/boxes-and-kitties',
            'public/scripts/boxes-and-kitties',
        ];
        const singleFiles = [
            'public/css/neconyan-boxes-and-kitties.css',
            'public/scripts/neconyan-assistant-knowledge/boxes-and-kitties.js',
        ];
        const walk = (dir, out = []) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full, out);
                else if (/\.(js|css|json)$/.test(entry.name)) out.push(full);
            }
            return out;
        };
        const files = [...dirs.flatMap(d => walk(d)), ...singleFiles];
        for (const file of files) {
            const text = fs.readFileSync(file, 'utf8');
            assert.equal(forbidden.test(text), false, `Forbidden preset name found in ${file}`);
        }
    });
});

describe('Story settings normalisation, validation, and tone cap rules', () => {
    it('starts all story toggles OFF by default and keeps NSFW and Gooner independent', () => {
        const d = normaliseStorySettings();
        assert.deepEqual(d, STORY_DEFAULTS);
        assert.equal(d.nsfwMode, false);
        assert.equal(d.goonerMode, false);
        assert.equal(d.focus, 'none');
        assert.deepEqual(d.switches, { friction: false, warningSigns: false, callbacks: false });
        assert.deepEqual(d.tones, []);
        assert.equal(hasActiveStoryDirections(d), false);

        const nsfwOnly = normaliseStorySettings({ nsfwMode: true });
        assert.equal(nsfwOnly.nsfwMode, true);
        assert.equal(nsfwOnly.goonerMode, false);

        const goonerOnly = normaliseStorySettings({ goonerMode: true });
        assert.equal(goonerOnly.nsfwMode, false);
        assert.equal(goonerOnly.goonerMode, true);

        const both = normaliseStorySettings({ nsfwMode: true, goonerMode: true });
        assert.equal(both.nsfwMode, true);
        assert.equal(both.goonerMode, true);
    });

    it('enforces max 2 active tones in order and keeps saved custom instructions when a tone is turned off', () => {
        const step1 = normaliseStorySettings({
            tones: ['comedy', 'romance', 'grit'],
            toneInstructions: { comedy: 'Sharp dry slapstick with clumsy props.' },
        });
        assert.deepEqual(step1.tones, ['comedy', 'romance']);
        assert.equal(effectiveToneInstruction(step1, 'comedy'), 'Sharp dry slapstick with clumsy props.');

        // Turning off Main promotes Second, and preserves comedy's custom instruction.
        const step2 = normaliseStorySettings({ tones: ['romance'] }, step1);
        assert.deepEqual(step2.tones, ['romance']);
        assert.equal(step2.toneInstructions.comedy, 'Sharp dry slapstick with clumsy props.');
        assert.equal(effectiveToneInstruction(step2, 'romance'), defaultToneInstruction('romance'));

        // Resetting a tone instruction via null clears the override cleanly.
        const step3 = normaliseStorySettings({ toneInstructions: { comedy: null } }, step2);
        assert.equal(step3.toneInstructions.comedy, undefined);
    });

    it('logs a complete story as a replacement so a removed tone survives the merge, while old partial patches still merge', () => {
        const prior = normaliseStorySettings({ toneInstructions: { comedy: 'Old comedy.', angst: 'Keep angst.' } });
        const next = normaliseStorySettings({ toneInstructions: { angst: 'Keep angst.' } });
        // A bare normalised map merges, so the old instruction comes back.
        assert.equal(normaliseStorySettings(next, prior).toneInstructions.comedy, 'Old comedy.');
        const patch = storyReplacementPatch(next);
        assert.equal(patch.toneInstructions.comedy, null);
        assert.equal(patch.toneInstructions.angst, 'Keep angst.');
        assert.deepEqual(Object.keys(patch.toneInstructions).sort(), TONES.map(t => t.id).sort());
        assert.deepEqual(normaliseStorySettings(patch, prior).toneInstructions, { angst: 'Keep angst.' });
        assert.equal(isStoryPatchValid(patch), true);
        assert.deepEqual(normaliseStorySettings({ tones: ['angst'] }, prior).toneInstructions, prior.toneInstructions);
    });

    it('validates closed story patches and closed tone default patches', () => {
        assert.equal(isStoryPatchValid({ nsfwMode: true, goonerMode: false, focus: 'farce' }), true);
        assert.equal(isStoryPatchValid({ focus: 'invalid-focus' }), false);
        assert.equal(isStoryPatchValid({ tones: ['comedy', 'angst', 'fluff'] }), false);
        assert.equal(isStoryPatchValid({ tones: ['comedy', 'comedy'] }), false);
        assert.equal(isStoryPatchValid({ unknownKey: true }), false);
        assert.equal(isStoryPatchValid({ switches: { unknownSwitch: true } }), false);
        assert.equal(isStoryPatchValid({ toneInstructions: { badTone: 'x' } }), false);

        assert.equal(isToneDefaultsPatchValid({ comedy: 'Keep jokes crisp.', angst: null }), true);
        assert.equal(isToneDefaultsPatchValid({ badTone: 'x' }), false);
        assert.equal(isToneDefaultsPatchValid({ comedy: 123 }), false);
        assert.equal(isToneDefaultsPatchValid('not-an-object'), false);

        const defaults = normaliseToneInstructionDefaults({ comedy: 'Keep jokes crisp.', angst: defaultToneInstruction('angst') });
        assert.deepEqual(defaults, { comedy: 'Keep jokes crisp.' });
        const draft = applyToneDefaultsToDraft(null, defaults);
        assert.equal(draft.nsfwMode, false);
        assert.equal(draft.goonerMode, false);
        assert.deepEqual(draft.tones, []);
        assert.equal(draft.toneInstructions.comedy, 'Keep jokes crisp.');
    });
});

describe('Prompt compilation, choice steering, death suppression, and editor harmony', () => {
    const sampleRuling = {
        action: 'Inspect the pier',
        outcome: 'SUCCESS',
        rolled: 22,
        target: 60,
        mustShow: ['You spot the hidden mark under the rope'],
    };

    it('adds 0 extra tokens when all story controls are OFF or when the player is dead', () => {
        const off = compilePrompt({
            moduleId: 'narration',
            task: 'Narrate the turn.',
            ruling: sampleRuling,
            story: STORY_DEFAULTS,
        });
        assert.equal(off.messages[0].content.includes('# Story directions'), false);

        const activeStory = normaliseStorySettings({
            nsfwMode: true,
            goonerMode: true,
            focus: 'farce',
            switches: { friction: true, warningSigns: true, callbacks: true },
            tones: ['comedy', 'darkHumour'],
            note: 'Keep the harbour bell ringing.',
        });
        const deadNarration = compilePrompt({
            moduleId: 'narration',
            task: 'Narrate the turn.',
            ruling: sampleRuling,
            story: activeStory,
            dead: true,
        });
        assert.equal(deadNarration.messages[0].content.includes('# Story directions'), false);

        const deadChoices = compilePrompt({
            moduleId: 'choices',
            task: 'Offer three choices.',
            ruling: sampleRuling,
            story: activeStory,
            dead: true,
        });
        assert.equal(deadChoices.messages[0].content.includes('# Story directions'), false);
        assert.equal(storyEditorBlock(activeStory, { dead: true, editor: 'proofreader' }), '');
    });

    it('steers both narration and turn choices for NSFW Mode, Gooner Mode, Focus, Switches, and Tones', () => {
        const nsfwOnly = normaliseStorySettings({ nsfwMode: true, goonerMode: false });
        const nsfwNarr = compilePrompt({ moduleId: 'narration', task: 'Narrate.', ruling: sampleRuling, story: nsfwOnly });
        assert.ok(nsfwNarr.messages[0].content.includes('NSFW Mode (conditional on intimacy):'));
        assert.equal(nsfwNarr.messages[0].content.includes('Gooner Mode'), false);
        const nsfwChoices = compilePrompt({ moduleId: 'choices', task: 'Offer choices.', ruling: sampleRuling, story: nsfwOnly });
        assert.ok(nsfwChoices.messages[0].content.includes('NSFW choices:'));
        assert.ok(nsfwChoices.messages[0].content.includes('intimate approach'));

        const goonerOnly = normaliseStorySettings({ nsfwMode: false, goonerMode: true });
        const goonerChoices = compilePrompt({ moduleId: 'choices', task: 'Offer choices.', ruling: sampleRuling, story: goonerOnly });
        assert.ok(goonerChoices.messages[0].content.includes('Erotic comedy choices:'));
        assert.ok(goonerChoices.messages[0].content.includes('grounded practical option'));

        const part1 = storyDirectionsBlock(goonerOnly, { mode: 'full', piece: 'part1' });
        const part2 = storyDirectionsBlock(goonerOnly, { mode: 'full', piece: 'part2' });
        assert.ok(part1.includes('Sound cues (Part 1 of 2):'));
        assert.ok(part2.includes('Sound cues (Part 2 of 2):'));

        // Note only appears when 1 or 2 tones are active.
        const noteWithoutTone = normaliseStorySettings({ note: 'Extra dry pacing.' });
        assert.equal(storyDirectionsBlock(noteWithoutTone, { mode: 'full' }), '');
        const noteWithTone = normaliseStorySettings({
            tones: ['comedy', 'whimsy'],
            toneInstructions: { comedy: 'Custom comedy rule.' },
            note: 'Extra dry pacing.',
        });
        const fullBlock = storyDirectionsBlock(noteWithTone, { mode: 'full' });
        assert.ok(fullBlock.includes('Main tone (Comedy): Custom comedy rule.'));
        assert.ok(fullBlock.includes('Second tone (Whimsy):'));
        assert.ok(fullBlock.includes('Tone note: Extra dry pacing.'));
    });

    it('injects story preservation directives into Proofreader, Dialogue Humaniser, and Trope Guard rewrites', () => {
        const story = normaliseStorySettings({ nsfwMode: true, goonerMode: true, tones: ['comedy'] });
        const ctx = makeFakeContext(story);
        const proofUser = buildPolishUserMessage('<gm>Test line.</gm>', ctx, 'proofreader');
        const dialUser = buildPolishUserMessage('<gm>Test line.</gm>', ctx, 'dialogue');
        assert.ok(proofUser.includes('# Active story directions (preserve while editing)'));
        assert.ok(proofUser.includes('NSFW Mode is ON'));
        assert.ok(proofUser.includes('Gooner Mode is ON'));
        assert.ok(dialUser.includes('# Active story directions (preserve in dialogue)'));

        const rewrite = tropeRewriteModule.buildMessages({
            draftText: '@narrate: Test line.',
            caught: ['chosen-one'],
            tropes: ['chosen-one'],
            report: { verdict: 'slipped', matches: [{ tag: 'chosen-one', reason: 'test' }], pivots: ['Try another beat'] },
            ctx,
        });
        assert.ok(rewrite.messages[1].content.includes('# Active story directions (preserve while editing)'));
    });

    it('fixes the battle two-piece selector in turn-job.js', () => {
        const src = fs.readFileSync('src/boxes-and-kitties/turn-job.js', 'utf8');
        assert.equal(src.includes('Array.isArray(close.report?.actions)'), false);
        assert.ok(src.includes('Array.isArray(block.actions)'));
    });
});

describe('Mid-turn table.changed concurrency safety & per-tone default persistence', () => {
    it('treats table.changed-only seq advances as safe for checkpoints and hasOnlyTableChangesSince', t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-story-events-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));

        const logFile = path.join(root, 'events.jsonl');
        appendSimpleEvents(logFile, 'cmp-1', [
            { type: 'campaign.begun', data: { ok: true } },
            { type: 'table.changed', data: { table: { story: { nsfwMode: true } } } },
            { type: 'table.changed', data: { table: { story: { goonerMode: true } } } },
        ]);

        assert.equal(hasOnlyTableChangesSince(logFile, 'cmp-1', 1, 1), true);
        assert.equal(hasOnlyTableChangesSince(logFile, 'cmp-1', 1, 3), true);
        assert.equal(hasOnlyTableChangesSince(logFile, 'cmp-1', 3, 1), false);

        const logFile2 = path.join(root, 'events-2.jsonl');
        appendSimpleEvents(logFile2, 'cmp-1', [
            { type: 'campaign.begun', data: { ok: true } },
            { type: 'table.changed', data: { table: { story: { nsfwMode: true } } } },
            { type: 'table.changed', data: { table: { story: { goonerMode: true } } } },
            { type: 'turn.narrated', turn: 1, data: { turn: 1 } },
        ]);
        assert.equal(hasOnlyTableChangesSince(logFile2, 'cmp-1', 1, 4), false);

        // Checkpoint reconciliation stays resumable across table.changed-only advances.
        const validCmpId = newId();
        const cmpDir = path.join(root, 'campaigns', validCmpId);
        fs.mkdirSync(cmpDir, { recursive: true });
        const cmpLog = path.join(cmpDir, 'events.jsonl');
        appendSimpleEvents(cmpLog, validCmpId, [
            { type: 'campaign.begun', data: { ok: true } },
            { type: 'table.changed', data: { table: { story: { nsfwMode: true } } } },
        ]);
        writeCheckpoint(root, validCmpId, {
            jobId: 'job-1',
            baseSeq: 1,
            kind: 'turn',
            turn: 1,
            inputHash: 'abc',
        });
        const rec = reconcileCheckpoint(root, validCmpId, {
            id: validCmpId,
            seq: 2,
            status: 'active',
            phase: 'narrating',
            pending: { jobId: 'job-1' },
            turns: [],
        });
        assert.equal(rec.action, 'resumable');
        assert.equal(rec.checkpoint.baseSeq, 1);
    });

    it('keeps tone edits campaign-only unless saved as default, and keeps mid-turn story toggles from aborting an active turn', async t => {
        const accountRoot = makeTempAccount(t);
        let releaseTurn1 = null;
        let turn1Started = null;
        const turn1StartedPromise = new Promise(resolve => { turn1Started = resolve; });
        const llmCalls = [];

        testing.setNarrator({
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'story-test' },
            orchestration: 'auto',
            async generate(request) {
                const live = liveChoiceText(request);
                if (live !== null) return { text: live, model: 'mock' };
                llmCalls.push(request);
                const ns = String(request.stepNamespace || '');
                if (ns.endsWith(':turn-1:narration')) {
                    turn1Started?.();
                    await new Promise(resolve => { releaseTurn1 = resolve; });
                }
                if (ns.endsWith(':scene-plan')) {
                    return { text: '- The lantern swings.\n- The action settles.\n- A new choice waits.', model: 'mock' };
                }
                if (ns.endsWith(':choices')) {
                    return {
                        text: JSON.stringify([
                            { label: 'Press forward', intent: 'Push into the damp corridor.', stat: 'wits', risk: 'steady' },
                            { label: 'Listen closely', intent: 'Pause at the iron grate.', stat: 'grace', risk: 'safe' },
                            { label: 'Force the latch', intent: 'Pry the rusted bolt open.', stat: 'grit', risk: 'bold' },
                        ]),
                        model: 'mock',
                    };
                }
                return {
                    text: 'The lantern flickers over the wet harbour stones as the moment settles cleanly.',
                    model: 'mock',
                };
            },
        });

        // Campaign A starts with default OFF story controls.
        const createdA = await beginCampaign(accountRoot, {
            scenarioId: 'the-lantern-below',
            tier: 'alley-cat',
            length: 'short',
            character: { name: 'Avery', archetype: 'scout' },
            accept: true,
        });
        assert.equal(createdA.status, 201);
        const idA = createdA.body.campaignId;
        await testing.idle();

        const loadedA0 = await getCampaign(accountRoot, idA);
        assert.equal(loadedA0.state.table.story.nsfwMode, false);
        assert.equal(loadedA0.state.table.story.goonerMode, false);
        assert.equal(loadedA0.state.table.story.focus, 'none');
        assert.deepEqual(loadedA0.state.table.story.tones, []);

        // Editing comedy tone instruction on Campaign A saves ONLY to Campaign A, NOT account defaults.
        const editedA = await setTable(accountRoot, idA, {
            seq: loadedA0.state.seq,
            story: {
                tones: ['comedy'],
                toneInstructions: { comedy: 'Campaign A bespoke slapstick.' },
            },
        });
        assert.equal(editedA.status, 200);
        assert.equal(editedA.body.state.table.story.toneInstructions.comedy, 'Campaign A bespoke slapstick.');
        const initialSettings = await getSettings(accountRoot);
        assert.deepEqual(initialSettings.values.toneInstructionDefaults, {});

        // Account settings saves per-tone defaults cleanly.
        const savedDefaults = await putSettings(accountRoot, {
            revision: initialSettings.revision,
            patch: { toneInstructionDefaults: { comedy: 'Account default dry comedy.' } },
        });
        assert.deepEqual(savedDefaults.values.toneInstructionDefaults, { comedy: 'Account default dry comedy.' });

        // Existing Campaign A keeps its own campaign instruction (never overwritten by later account default).
        const reloadedA = await getCampaign(accountRoot, idA);
        assert.equal(reloadedA.state.table.story.toneInstructions.comedy, 'Campaign A bespoke slapstick.');

        // New Campaign B inherits the saved tone default ONLY, while NSFW/Gooner/focus/switches/active tones start OFF.
        const createdB = await beginCampaign(accountRoot, {
            scenarioId: 'the-lantern-below',
            tier: 'alley-cat',
            length: 'short',
            character: { name: 'Rowan', archetype: 'scout' },
            accept: true,
        });
        assert.equal(createdB.status, 201);
        await testing.idle();
        const loadedB = await getCampaign(accountRoot, createdB.body.campaignId);
        assert.equal(loadedB.state.table.story.nsfwMode, false);
        assert.equal(loadedB.state.table.story.goonerMode, false);
        assert.equal(loadedB.state.table.story.focus, 'none');
        assert.deepEqual(loadedB.state.table.story.tones, []);
        assert.equal(loadedB.state.table.story.toneInstructions.comedy, 'Account default dry comedy.');

        // Mid-turn concurrency test: start turn 1 on Campaign A, toggle NSFW + Gooner + Focus WHILE turn 1 is in flight!
        const preTurn1 = await getCampaign(accountRoot, idA);
        const choice1 = preTurn1.state.choices.offered[0];
        assert.ok(choice1);

        const chosen1 = await choose(accountRoot, idA, {
            seq: preTurn1.state.seq,
            choiceId: choice1.id,
        });
        assert.equal(chosen1.status, 202);

        // Wait until turn 1's narration call is paused inside the provider.
        await turn1StartedPromise;

        // Toggle NSFW Mode, Gooner Mode, and Straight-faced farce MID-TURN!
        const midState = await getCampaign(accountRoot, idA);
        const midUpdate = await setTable(accountRoot, idA, {
            seq: midState.state.seq,
            story: { nsfwMode: true, goonerMode: true, focus: 'farce' },
        });
        assert.equal(midUpdate.status, 200);
        assert.equal(midUpdate.body.state.table.story.nsfwMode, true);
        assert.equal(midUpdate.body.state.table.story.goonerMode, true);
        assert.equal(midUpdate.body.state.table.story.focus, 'farce');

        // Release turn 1 and confirm it commits cleanly instead of aborting on the seq advance!
        releaseTurn1();
        await testing.idle();

        const afterTurn1 = await getCampaign(accountRoot, idA);
        assert.equal(afterTurn1.state.pending, null);
        assert.equal(afterTurn1.state.turns.length, 1);
        assert.equal(afterTurn1.state.table.story.nsfwMode, true);
        assert.equal(afterTurn1.state.table.story.goonerMode, true);
        assert.equal(afterTurn1.state.table.story.focus, 'farce');

        // Turn 2 picks up the newly toggled NSFW Mode + Gooner Mode + Focus in both narration AND choices prompts!
        const choice2 = afterTurn1.state.choices.offered[0];
        assert.ok(choice2);
        const chosen2 = await choose(accountRoot, idA, {
            seq: afterTurn1.state.seq,
            choiceId: choice2.id,
        });
        assert.equal(chosen2.status, 202);
        await testing.idle();

        const turn2Narr = llmCalls.find(c => String(c.stepNamespace || '').endsWith(':turn-2:narration'));
        assert.ok(turn2Narr, 'expected turn-2 narration call');
        const narrSys = turn2Narr.messages[0].content;
        assert.ok(narrSys.includes('NSFW Mode (combined with Gooner Mode):'));
        assert.ok(narrSys.includes('Gooner Mode (immediate genre shift):'));
        assert.ok(narrSys.includes('Scene focus (Straight-faced farce):'));
    });

    it('takes only the settings that were changed, refuses an out-of-date screen, and still takes a full set', async t => {
        const accountRoot = makeTempAccount(t);
        const { body: { campaignId: id } } = await beginCampaign(accountRoot, {
            scenarioId: 'the-lantern-below',
            tier: 'alley-cat',
            length: 'short',
            character: { name: 'Avery', archetype: 'scout' },
            accept: true,
        });
        await testing.idle();
        const read = async () => (await getCampaign(accountRoot, id)).state;
        const put = async (story, seq) => (await setTable(accountRoot, id, { seq: seq ?? (await read()).seq, story })).body.state.table.story;
        const full = {
            nsfwMode: true, goonerMode: true, focus: 'farce', switches: { friction: true, warningSigns: true, callbacks: false },
            tones: ['comedy', 'angst'], toneInstructions: { comedy: 'Custom comedy.', angst: 'Custom angst.' },
            note: 'more puns', targetWords: 500, minExchanges: 12, styledObjects: false, dialogueReplies: 'quick',
        };
        assert.deepEqual(await put(full), full);

        let expected = full;
        for (const [patch, change] of [
            [{ nsfwMode: false }],
            [{ focus: 'quiet' }],
            [{ switches: { callbacks: true } }, { switches: { ...full.switches, callbacks: true } }],
            [{ tones: ['angst'] }],
            [{ toneInstructions: { comedy: null } }, { toneInstructions: { angst: 'Custom angst.' } }],
            [{ toneInstructions: { grit: 'Mud.' } }, { toneInstructions: { angst: 'Custom angst.', grit: 'Mud.' } }],
            [{ note: '' }],
            [{ targetWords: null }],
            [{ minExchanges: 0 }],
            [{ styledObjects: true }],
            [{ dialogueReplies: 'written' }],
            [{}],
        ]) {
            const before = (await read()).seq;
            expected = { ...expected, ...(change ?? patch) };
            assert.deepEqual(await put(patch), expected, JSON.stringify(patch));
            await assert.rejects(put({ goonerMode: false }, before - 1), { code: 'stale_seq' });
        }

        const dir = campaignDir(featureRoot(accountRoot), id);
        fs.rmSync(statePath(dir), { force: true });
        assert.deepEqual(loadState(dir, id, { repair: false }).state.table.story, expected);
        // An older page still sends everything it holds.
        assert.deepEqual(await put({ ...full, toneInstructions: { ...Object.fromEntries(TONES.map(tone => [tone.id, null])), ...full.toneInstructions } }), full);
    });

    it('resets one edited tone through the service and log replay while a second custom tone survives', async t => {
        const accountRoot = makeTempAccount(t);
        testing.setNarrator({
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'story-reset' },
            orchestration: 'auto',
            async generate(request) {
                const live = liveChoiceText(request);
                if (live !== null) return { text: live, model: 'mock' };
                if (String(request.stepNamespace || '').endsWith(':choices')) {
                    return { text: JSON.stringify([
                        { label: 'Press forward', intent: 'Push into the damp corridor.', stat: 'wits', risk: 'steady' },
                        { label: 'Listen closely', intent: 'Pause at the iron grate.', stat: 'grace', risk: 'safe' },
                        { label: 'Force the latch', intent: 'Pry the rusted bolt open.', stat: 'grit', risk: 'bold' },
                    ]), model: 'mock' };
                }
                return { text: 'The lantern flickers over the wet harbour stones as the moment settles cleanly.', model: 'mock' };
            },
        });
        const created = await beginCampaign(accountRoot, {
            scenarioId: 'the-lantern-below',
            tier: 'alley-cat',
            length: 'short',
            character: { name: 'Avery', archetype: 'scout' },
            accept: true,
        });
        assert.equal(created.status, 201);
        const id = created.body.campaignId;
        await testing.idle();
        const start = await getCampaign(accountRoot, id);
        const edited = await setTable(accountRoot, id, {
            seq: start.state.seq,
            story: { tones: ['comedy', 'angst'], toneInstructions: { comedy: 'Custom comedy.', angst: 'Custom angst.' } },
        });
        assert.equal(edited.status, 200);

        // The browser sends the whole map, with null for each built-in tone.
        const wire = Object.fromEntries(TONES.map(tone => [tone.id, null]));
        const reset = await setTable(accountRoot, id, {
            seq: edited.body.state.seq,
            story: { ...edited.body.state.table.story, toneInstructions: { ...wire, angst: 'Custom angst.' } },
        });
        assert.equal(reset.status, 200);
        assert.deepEqual(reset.body.state.table.story.toneInstructions, { angst: 'Custom angst.' });
        assert.deepEqual((await getCampaign(accountRoot, id)).state.table.story.toneInstructions, { angst: 'Custom angst.' });

        // Rebuilt from the event log alone, as after a restart with no state cache.
        const dir = campaignDir(featureRoot(accountRoot), id);
        fs.rmSync(statePath(dir), { force: true });
        const replayed = loadState(dir, id, { repair: false });
        assert.equal(replayed.rebuilt, true);
        assert.deepEqual(replayed.state.table.story.toneInstructions, { angst: 'Custom angst.' });
        assert.equal(effectiveToneInstruction(replayed.state.table.story, 'comedy'), defaultToneInstruction('comedy'));

        // An older partial event (no tone map) still merges and keeps the custom tone.
        const older = reduce(replayed.state, {
            type: 'table.changed',
            seq: replayed.state.seq + 1,
            hash: 'older-event',
            data: { table: { story: { tones: ['angst'] } } },
        });
        assert.deepEqual(older.table.story.toneInstructions, { angst: 'Custom angst.' });
    });
});
