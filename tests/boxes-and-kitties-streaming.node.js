import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    beginCampaign,
    cancelCampaignWork,
    choose,
    getCampaign,
    getCampaignStreamSnapshot,
    replayCampaignStream,
    subscribeCampaignStream,
    testing,
} from '../src/boxes-and-kitties/service.js';
import {
    BK_OUTPUT_FLOOR,
    createStepContext,
    runBkModelStep,
} from '../src/boxes-and-kitties/run-step.js';
import {
    createCampaignStreamHub,
    createStoryStreamParser,
    sanitiseStreamingPrefix,
} from '../src/boxes-and-kitties/story-stream.js';
import { readCheckpoint } from '../src/boxes-and-kitties/store/checkpoints.js';
import { featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { combinePieceLines } from '../src/boxes-and-kitties/modules/story-pieces.js';
import { liveChoiceText } from './boxes-and-kitties-live-choices-mock.js';

function makeTempAccount(t, prefix = 'neconyan-bk-stream-') {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function stepName(request) {
    return String(request.stepNamespace || '').replace(/:repair$/, '').split(':').at(-1);
}

test('sanitiseStreamingPrefix strips reasoning blocks, dangling tags, XML, and raw JSON', () => {
    assert.equal(sanitiseStreamingPrefix('<think>secret plan</think>The lantern flickers.'), 'The lantern flickers.');
    assert.equal(sanitiseStreamingPrefix('<thinking>still thinking without close'), '');
    assert.equal(sanitiseStreamingPrefix('The cellar door opens.<thi'), 'The cellar door opens.');
    assert.equal(sanitiseStreamingPrefix('Reasoning: plan first\nThe lantern swings over the steps.'), 'The lantern swings over the steps.');
    assert.equal(sanitiseStreamingPrefix('{"type":"json","leak":true}'), '');
    assert.equal(sanitiseStreamingPrefix('```json\n{"a":1}\n```'), '');
    assert.equal(sanitiseStreamingPrefix('Hello <b>lantern</b> world.'), 'Hello lantern world.');
});

test('createStoryStreamParser streams cumulative text, detects prefix resets, and enforces speakers', () => {
    const events = [];
    const parser = createStoryStreamParser({
        jobId: 'job_1',
        pieceIndex: 0,
        startBeatIndex: 0,
        holdLiveProse: false,
        speakers: new Set(['milo']),
        names: new Map([['milo', 'Milo']]),
        aliases: new Map(),
        silenced: new Set(),
        writeForPlayer: false,
        onEvent: event => events.push(event),
    });

    parser.push('<think>plan</think>The cellar smells of wet brick.');
    parser.push('<think>plan</think>The cellar smells of wet brick.\n@say milo: Keep your paws dry.');
    parser.push('<think>plan</think>The cellar smells of wet brick.\n@say milo: Keep your paws dry, Pip.');
    parser.flush();

    const chunks = events.filter(e => e.type === 'story-chunk');
    assert.ok(chunks.length >= 2);
    assert.ok(!chunks.some(e => e.delta.includes('<think>') || e.delta.includes('plan')));
    const starts = events.filter(e => e.type === 'beat-start');
    assert.equal(starts[0].kind, 'narrator');
    assert.equal(starts[1].kind, 'say');
    assert.equal(starts[1].speaker, 'milo');
    assert.equal(starts[1].speakerName, 'Milo');

    // Retraction triggers story-reset and restarts cleanly.
    const beforeReset = events.length;
    parser.push('Different opening line altogether.');
    assert.ok(events.slice(beforeReset).some(e => e.type === 'story-reset'));
});

test('createCampaignStreamHub assigns monotonic cursors, replays missed frames, and tracks liveStory snapshot', () => {
    const hub = createCampaignStreamHub({ maxReplay: 4 });
    const f1 = hub.publish('/tmp/a', 'c1', { type: 'story-start', jobId: 'j1', rulingSummary: 'Success' });
    const f2 = hub.publish('/tmp/a', 'c1', { type: 'beat-start', jobId: 'j1', beatIndex: 0, kind: 'narrator' });
    const f3 = hub.publish('/tmp/a', 'c1', { type: 'story-chunk', jobId: 'j1', beatIndex: 0, delta: 'Lantern light.' });

    assert.equal(f1.id, 1);
    assert.equal(f2.id, 2);
    assert.equal(f3.id, 3);

    const snap = hub.getSnapshot('/tmp/a', 'c1');
    assert.equal(snap.cursor, 3);
    assert.equal(snap.liveStory.rulingSummary, 'Success');
    assert.equal(snap.liveStory.beats.length, 1);
    assert.equal(snap.liveStory.beats[0].text, 'Lantern light.');

    const replay = hub.replaySince('/tmp/a', 'c1', 1);
    assert.equal(replay.missed, false);
    assert.deepEqual(replay.frames.map(f => f.id), [2, 3]);

    assert.equal(replay.boundary, false, 'beats of the story in progress replay as they are');

    // Clearing via state clears liveStory.
    hub.publish('/tmp/a', 'c1', { type: 'state', view: { ok: true } });
    assert.equal(hub.getSnapshot('/tmp/a', 'c1').liveStory, null);
});

test('a replay that crosses a state frame is flagged so the stream sends the current snapshot instead', () => {
    const hub = createCampaignStreamHub({ maxReplay: 32 });
    const publish = payload => hub.publish('/tmp/b', 'c2', payload).id;
    publish({ type: 'story-start', jobId: 'j1' });
    const afterFirstBeat = publish({ type: 'beat-start', jobId: 'j1', beatIndex: 0, tag: 'narrate' });
    publish({ type: 'story-chunk', jobId: 'j1', beatIndex: 0, delta: 'Old scene.' });
    publish({ type: 'story-prop', jobId: 'j1', prop: { id: 'old-lamp' } });
    // Mid-story frames alone still replay.
    assert.equal(hub.replaySince('/tmp/b', 'c2', afterFirstBeat).boundary, false);
    publish({ type: 'state', view: { state: { seq: 9, phase: 'awaiting-choice', status: 'active' } } });
    // Across completion.
    assert.equal(hub.replaySince('/tmp/b', 'c2', afterFirstBeat).boundary, true);
    publish({ type: 'state', view: { state: { seq: 10, phase: 'narrating', status: 'active' } } });
    publish({ type: 'story-start', jobId: 'j2' });
    publish({ type: 'beat-start', jobId: 'j2', beatIndex: 0, tag: 'narrate' });
    // Across two jobs: the live snapshot holds only the second job.
    assert.equal(hub.replaySince('/tmp/b', 'c2', afterFirstBeat).boundary, true);
    assert.equal(hub.getSnapshot('/tmp/b', 'c2').liveStory.jobId, 'j2');
    assert.equal(hub.getSnapshot('/tmp/b', 'c2').liveStory.prop, null);
    // A cursor from before a server restart is missed, not replayed.
    assert.equal(hub.replaySince('/tmp/b', 'c2', 999).truncated, true);
});

test('combinePieceLines merges two pieces and drops duplicated opening lines', () => {
    const combined = combinePieceLines(
        { lines: [{ tag: 'narrate', text: 'The latch snaps free under your claw.' }] },
        {
            lines: [
                { tag: 'narrate', text: 'The latch snaps free under your claw.' },
                { tag: 'narrate', text: 'Beyond the hinge, cold air rises from the cellar stairs.' },
            ],
        },
    );
    assert.equal(combined.lines.length, 2);
    assert.equal(combined.lines[1].text, 'Beyond the hinge, cold air rises from the cellar stairs.');
});

test('runBkModelStep passes stream=true with BK_OUTPUT_FLOOR and calls onStreamReset on retry', async () => {
    const seenRequests = [];
    const resets = [];
    let attempt = 0;
    const mod = {
        id: 'narration',
        maxTokens: 600,
        buildMessages: () => ({ messages: [{ role: 'user', content: 'Write.' }] }),
        parse: text => ({ text }),
        validate: parsed => (parsed.text.includes('GOOD')
            ? { ok: true, value: parsed }
            : { ok: false, errors: ['missing_good'] }),
        repairHint: () => 'Include GOOD.',
        fallback: () => ({ text: 'FALLBACK' }),
    };

    const binding = { kind: 'profile', profileId: 'p1', fingerprint: 'fp1' };
    const stepCtx = createStepContext({
        routes: {
            narration: [{ binding, role: 'storyteller', label: 'Primary' }],
        },
        limits: { context: 32768, maxTokens: 16384 },
    });

    const generate = async request => {
        const live = liveChoiceText(request);
        if (live !== null) return { text: live, model: 'mock' };
        seenRequests.push(request);
        attempt += 1;
        assert.equal(request.stream, true);
        assert.equal(typeof request.onStream, 'function');
        assert.ok(request.maxTokens >= BK_OUTPUT_FLOOR);
        if (attempt === 1) {
            request.onStream({ text: 'BAD draft line' });
            return { text: 'BAD draft line', model: 'mock' };
        }
        request.onStream({ text: 'GOOD final line' });
        return { text: 'GOOD final line', model: 'mock' };
    };

    const streamed = [];
    const result = await runBkModelStep(stepCtx, {
        module: mod,
        ctx: {},
        binding,
        namespace: 'test-stream',
        generate,
        stream: true,
        onStream: snapshot => streamed.push(snapshot.text),
        onStreamReset: reason => resets.push(reason),
    });

    assert.equal(result.source, 'repair');
    assert.equal(result.value.text, 'GOOD final line');
    assert.equal(seenRequests.length, 2);
    assert.ok(resets.length >= 1);
    assert.deepEqual(streamed, ['BAD draft line', 'GOOD final line']);
});

test('single-stream default emits live clean beats without editors and never leaks reasoning', async t => {
    const accountRoot = makeTempAccount(t);
    const receivedFrames = [];
    const calls = [];

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'stream-mock', fingerprint: 'fp-stream' },
        orchestration: 'off',
        streamStory: true,
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            calls.push(request);
            const step = stepName(request);
            if (step === 'scene-plan') {
                return { text: '- Lantern swings.\n- Cellar opens.', model: 'mock' };
            }
            const full = '<think>private chain of thought</think> The brass lantern dips as the cellar trapdoor lifts.\nCold stone smells of rain and old cedar while the shadows settle around your paws.';
            if (request.stream && typeof request.onStream === 'function') {
                request.onStream({ text: '<think>private chain' });
                request.onStream({ text: '<think>private chain of thought</think> The brass lantern dips' });
                request.onStream({ text: full });
            }
            return { text: full, model: 'mock' };
        },
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    assert.equal(begun.status, 201);
    const id = begun.body.campaignId;

    const stop = subscribeCampaignStream(accountRoot, id, frame => receivedFrames.push(frame));
    try {
        await testing.idle();
        const view = await getCampaign(accountRoot, id);
        assert.equal(view.state.phase, 'awaiting-choice');

        const startCount = receivedFrames.length;
        const chosen = await choose(accountRoot, id, {
            seq: view.state.seq,
            choiceId: view.state.choices.offered[0].id,
        });
        assert.equal(chosen.status, 202);
        await testing.idle();

        const turnFrames = receivedFrames.slice(startCount);
        const storyStart = turnFrames.find(f => f.type === 'story-start')?.data;
        const chunks = turnFrames.filter(f => f.type === 'story-chunk').map(f => f.data);
        assert.ok(storyStart, 'expected story-start frame');
        assert.equal(storyStart.provisional, true, 'single-stream with editors off should stream provisional beats live');
        assert.ok(chunks.length > 0, 'expected live story-chunk frames');
        assert.ok(!chunks.some(c => c.delta.includes('<think>') || c.delta.includes('private chain')), 'reasoning must never leak');
        assert.ok(turnFrames.every((f, idx) => idx === 0 || f.id > turnFrames[idx - 1].id), 'SSE frame cursors must be strictly increasing');

        const snap = getCampaignStreamSnapshot(accountRoot, id);
        assert.equal(snap.liveStory, null, 'liveStory should clear after state commit');
        const replay = replayCampaignStream(accountRoot, id, turnFrames[0].id);
        assert.equal(replay.missed, false);
        assert.ok(replay.frames.length > 0);
    } finally {
        stop();
    }
});

test('when Proofreader is active, provisional prose streams live and Proofreader updates beats surgically via beat-replace', async t => {
    const accountRoot = makeTempAccount(t);
    const frames = [];
    const narrationCalls = [];

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'editor-mock', fingerprint: 'fp-editor' },
        orchestration: 'careful',
        streamStory: true,
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            const step = stepName(request);
            narrationCalls.push({ step, stream: Boolean(request.stream) });
            if (step === 'scene-plan') {
                return { text: '- Unchecked beat.\n- Checked beat.', model: 'mock' };
            }
            if (step === 'proofread') {
                return {
                    text: '@narrate: Checked prose arrives cleanly after the Proofreader inspects every word and settles the lantern glow.',
                    model: 'mock',
                };
            }
            const rawDraft = '@narrate: Provisional live prose streams immediately before proofreading refines the lantern glow.';
            if (request.stream && typeof request.onStream === 'function') {
                request.onStream({ text: '@narrate:' });
                request.onStream({ text: '@narrate: Provisional live prose streams' });
                request.onStream({ text: rawDraft });
            }
            return { text: rawDraft, model: 'mock' };
        },
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    const id = begun.body.campaignId;
    await testing.idle();

    const view = await getCampaign(accountRoot, id);
    const stop = subscribeCampaignStream(accountRoot, id, frame => frames.push(frame));
    try {
        const chosen = await choose(accountRoot, id, {
            seq: view.state.seq,
            choiceId: view.state.choices.offered[0].id,
        });
        assert.equal(chosen.status, 202);
        await testing.idle();
    } finally {
        stop();
    }

    const startFrame = frames.find(f => f.type === 'story-start')?.data;
    assert.ok(startFrame, 'expected story-start frame');
    assert.equal(startFrame.provisional, true, 'provisional must stream live even when Proofreader runs');
    assert.equal(startFrame.holdingForReview, false, 'holdingForReview must be false so live bubbles stream immediately');
    assert.equal(startFrame.willEdit, true, 'willEdit should still reflect active editors');

    const progressLabels = frames
        .filter(f => f.type === 'progress')
        .map(f => f.data?.progress?.label ?? f.data?.label ?? '')
        .filter(Boolean);
    assert.ok(progressLabels.some(l => /Tightening|Proofread/i.test(l)), `expected proofreader progress label, got: ${progressLabels.join(', ')}`);

    const chunks = frames.filter(f => f.type === 'story-chunk').map(f => f.data);
    assert.ok(chunks.some(c => c.delta.includes('Provisional live prose') && typeof c.fullText === 'string'), 'provisional live chunks must stream with fullText');

    const replacements = frames.filter(f => f.type === 'beat-replace').map(f => f.data);
    assert.ok(replacements.some(r => r.text.includes('Checked prose arrives cleanly')), 'Proofreader edits must update live beats surgically via beat-replace');
    assert.equal(frames.filter(f => f.type === 'story-reset').length, 0, 'surgical beat-replace should avoid full story-reset');
});

test('story stream parser emits immediate beat-start, guards split punctuation headers, parses NPC asides and emits story-prop', () => {
    const events = [];
    const parser = createStoryStreamParser({
        speakers: ['moss', 'pip'],
        names: { moss: 'Marrow Moss', pip: 'Pip' },
        aliases: { marrow: 'moss' },
        deltaIntervalMs: 0,
        onEvent: evt => events.push(evt),
    });

    // Split tag with apostrophe / punctuation must NOT leak before colon
    parser.push('@say O\'Malley (curious');
    assert.equal(events.length, 0, 'incomplete header with apostrophe must not emit early');
    parser.reset();
    events.length = 0;

    // Immediate beat-start as soon as header completes before first body character
    parser.push('@aside moss (smug):');
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'beat-start');
    assert.equal(events[0].tag, 'aside');
    assert.equal(events[0].speaker, 'moss');
    assert.equal(events[0].expression, 'smug');
    assert.equal(events[0].speakerName, 'Marrow Moss');

    // Delta carries fullText; @prop emits story-prop
    parser.push('@aside moss (smug): Nobody checked the latch.\n@prop poster paper: Cellar Rules | Keep lanterns lit.');
    parser.flush();

    const chunks = events.filter(e => e.type === 'story-chunk');
    assert.ok(chunks.some(c => c.fullText === 'Nobody checked the latch.'));
    const propEvt = events.find(e => e.type === 'story-prop');
    assert.ok(propEvt?.prop, 'expected story-prop event on @prop line');
    assert.equal(propEvt.prop.title, 'Cellar Rules');

    // Surgical beat-replace when post-pass edits the beat
    events.length = 0;
    parser.emitFinalBeats([
        { tag: 'aside', speaker: 'moss', expression: 'smug', text: 'Nobody even checked the brass latch.' },
    ], { names: { moss: 'Marrow Moss' }, replace: true });
    assert.equal(events.filter(e => e.type === 'story-reset').length, 0);
    assert.equal(events.filter(e => e.type === 'beat-replace').length, 1);
    assert.equal(events[0].text, 'Nobody even checked the brass latch.');
    assert.equal(events[0].speaker, 'moss');
});

test('piece-by-piece storyCalls splits opening and turn narration and checkpoints piece boundaries', async t => {
    const accountRoot = makeTempAccount(t);
    const stepLog = [];
    let checkpointSeenAfterPiece1 = null;

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'pieces-mock', fingerprint: 'fp-pieces' },
        orchestration: 'off',
        streamStory: true,
        storyCalls: 'pieces',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            const step = stepName(request);
            stepLog.push({ step, maxTokens: request.maxTokens });
            assert.ok(request.maxTokens >= BK_OUTPUT_FLOOR, `step ${step} clamped below BK_OUTPUT_FLOOR`);
            if (step === 'scene-plan') {
                return { text: '- Step one lands.\n- Step two opens.', model: 'mock' };
            }
            if (step === 'opening-arrival') {
                return { text: ' Rain drums on the iron cellar grate while the lantern swings in your paw.', model: 'mock' };
            }
            if (step === 'opening-scene') {
                return { text: ' Below the steps, three chalk marks gleam beside a half-latched oak door.', model: 'mock' };
            }
            if (step === 'narration-reaction') {
                return { text: ' The iron bolt yields with a sharp click that echoes down the narrow stair.', model: 'mock' };
            }
            if (step === 'narration-continuation') {
                // Verify piece 1 was already checkpointed to disk before piece 2 finishes!
                const cp = readCheckpoint(featureRoot(accountRoot), activeId);
                if (cp?.acceptedParts) {
                    checkpointSeenAfterPiece1 = Object.keys(cp.acceptedParts);
                }
                return { text: ' Warm cedar air drifts out of the storeroom, carrying the scratch of small paws behind the crates.', model: 'mock' };
            }
            return { text: ' The lantern holds steady while the cellar waits.', model: 'mock' };
        },
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    const activeId = begun.body.campaignId;
    await testing.idle();

    assert.ok(stepLog.some(s => s.step === 'opening-arrival'), 'expected opening-arrival piece');
    assert.ok(stepLog.some(s => s.step === 'opening-scene'), 'expected opening-scene piece');

    const view = await getCampaign(accountRoot, activeId);
    const chosen = await choose(accountRoot, activeId, {
        seq: view.state.seq,
        choiceId: view.state.choices.offered[0].id,
    });
    assert.equal(chosen.status, 202);
    await testing.idle();

    assert.ok(stepLog.some(s => s.step === 'narration-reaction'), 'expected narration-reaction piece');
    assert.ok(stepLog.some(s => s.step === 'narration-continuation'), 'expected narration-continuation piece');
    assert.ok(
        Array.isArray(checkpointSeenAfterPiece1) && checkpointSeenAfterPiece1.some(k => k.includes('narration-reaction')),
        `expected piece 1 artifact in durable checkpoint before piece 2 ran, got: ${JSON.stringify(checkpointSeenAfterPiece1)}`,
    );

    const after = await getCampaign(accountRoot, activeId);
    const lastTurn = after.state.turns.at(-1);
    const combinedText = (lastTurn?.lines ?? []).map(l => l.text).join(' ');
    assert.ok(combinedText.includes('iron bolt yields'), 'piece 1 text missing from committed turn');
    assert.ok(combinedText.includes('Warm cedar air'), 'piece 2 text missing from committed turn');
});

test('cancelling and fencing a campaign aborts an active stream cleanly without committing partial prose', async t => {
    const accountRoot = makeTempAccount(t);
    let releaseStream;
    let streamStarted;
    const startedPromise = new Promise(resolve => { streamStarted = resolve; });

    testing.setNarrator({
        binding: { kind: 'profile', profileId: 'cancel-mock', fingerprint: 'fp-cancel' },
        orchestration: 'off',
        streamStory: true,
        storyCalls: 'single',
        generate: async request => {
            const live = liveChoiceText(request);
            if (live !== null) return { text: live, model: 'mock' };
            const step = stepName(request);
            if (step === 'opening') {
                return { text: ' The lantern glows over the dry cellar threshold as the night begins.', model: 'mock' };
            }
            if (step === 'scene-plan') {
                return { text: '- Action begins.\n- Action ends.', model: 'mock' };
            }
            if (request.stream && typeof request.onStream === 'function') {
                request.onStream({ text: ' Partial streamed line before cancel.' });
            }
            streamStarted();
            return await new Promise((resolve, reject) => {
                releaseStream = resolve;
                request.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            });
        },
    });

    const begun = await beginCampaign(accountRoot, {
        scenarioId: 'the-lantern-below',
        tier: 'alley-cat',
        length: 'short',
        character: { name: 'Pip', archetype: 'scout' },
        accept: true,
    });
    const id = begun.body.campaignId;
    await testing.idle();

    const before = await getCampaign(accountRoot, id);
    const turnsBefore = before.state.turns.length;
    await choose(accountRoot, id, {
        seq: before.state.seq,
        choiceId: before.state.choices.offered[0].id,
    });

    await startedPromise;
    const cancelRes = await cancelCampaignWork(accountRoot, id, { reason: 'user_delete', fence: true, join: true });
    assert.equal(cancelRes.settled, true);
    assert.equal(getCampaignStreamSnapshot(accountRoot, id).liveStory, null);

    const after = await getCampaign(accountRoot, id);
    assert.equal(after.state.turns.length, turnsBefore, 'aborted stream must not commit partial narration');
    if (releaseStream) releaseStream({ text: '' });
});
