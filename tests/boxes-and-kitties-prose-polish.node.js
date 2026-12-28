import test from 'node:test';
import assert from 'node:assert/strict';

import {
    POLISH_STEP_LABELS,
    dialogueHumaniserModule,
    formatTaggedLines,
    polishArtifact,
    proofreaderModule,
    resolvePolishPasses,
} from '../src/boxes-and-kitties/modules/prose-polish.js';
import narrationModule from '../src/boxes-and-kitties/modules/narration.js';
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';

function baseCtx(overrides = {}) {
    return {
        moduleId: 'narration',
        kind: 'turn',
        orchestration: 'careful',
        prose: { polishMode: 'auto' },
        ruling: { outcome: 'fail', harms: ['bruised ribs'], died: [] },
        outcome: 'fail',
        bad: true,
        deadNames: ['Old Silas'],
        speakers: { ada: { id: 'ada', name: 'Ada Marsh' } },
        names: { ada: 'Ada Marsh' },
        writeForPlayer: false,
        ...overrides,
    };
}

function baseArtifact(lines) {
    const resolvedLines = lines || [
        { tag: 'narrate', text: 'Your boot slips on the wet quay stone and your ribs slam hard into the bollard.' },
        { tag: 'say', speaker: 'ada', expression: 'worried', text: 'Are you sure you want to climb down there in this tide?' },
    ];
    return {
        source: 'model',
        value: {
            lines: resolvedLines,
            plain: resolvedLines.map(line => line.text).join('\n\n'),
        },
        errors: [],
        advisories: [],
        model: 'mock',
        usage: null,
    };
}

test('resolvePolishPasses follows Swift Off / Careful Proofreader On defaults and explicit modes', () => {
    const withSay = baseArtifact().value.lines;
    const narrateOnly = [{ tag: 'narrate', text: 'Rain drums across the slate.' }];
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'auto' }, orchestration: 'swift', lines: withSay }), []);
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'auto' }, orchestration: 'careful', lines: withSay }), ['proofreader']);
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'off' }, orchestration: 'careful', lines: withSay }), []);
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'proofreader' }, orchestration: 'swift', lines: withSay }), ['proofreader']);
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'dialogue' }, orchestration: 'swift', lines: withSay }), ['dialogue']);
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'dialogue' }, orchestration: 'swift', lines: narrateOnly }), []);
    assert.deepEqual(resolvePolishPasses({ prose: { polishMode: 'both' }, orchestration: 'swift', lines: withSay }), ['proofreader', 'dialogue']);
});

test('Proofreader and Dialogue Humaniser prompts contain zero em-dashes and keep tagged format instructions', () => {
    const draftText = formatTaggedLines(baseArtifact().value.lines);
    const proofBuilt = proofreaderModule.buildMessages({ ...baseCtx(), draftText });
    const dialogueBuilt = dialogueHumaniserModule.buildMessages({ ...baseCtx(), draftText });
    for (const msg of [...proofBuilt.messages, ...dialogueBuilt.messages]) {
        assert.ok(!msg.content.includes('\u2014'), 'no em-dash in polish prompt');
    }
    assert.match(proofBuilt.messages[0].content, /Preserve function, replace wording/i);
    assert.match(dialogueBuilt.messages[0].content, /NEVER delete a @say line/i);
});

test('Proofreader tightens prose, reports live step progress, and preserves dialogue lines', async () => {
    const steps = [];
    const jobContext = createStepContext({
        onStep: info => steps.push(info),
    });
    const generate = async request => {
        if (request.stepNamespace.endsWith(':proofread')) {
            return {
                text: [
                    '@narrate: Your boot slides off the wet quay stone and your ribs take the iron bollard square.',
                    '@say ada (worried): You really mean to go down those rungs while the tide is still coming in?',
                ].join('\n'),
                model: 'mock',
            };
        }
        return { text: '', model: 'mock' };
    };
    const out = await polishArtifact(jobContext, {
        artifact: baseArtifact(),
        ctx: baseCtx({ prose: { polishMode: 'proofreader' } }),
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate,
        namespace: 'bk:test:turn-1',
        orchestration: 'swift',
    });
    assert.equal(out.source, 'model');
    assert.equal(out.value.lines.length, 2);
    assert.equal(out.value.lines[1].speaker, 'ada');
    assert.match(out.value.lines[0].text, /iron bollard square/);
    assert.equal(steps[0].step, 'proofread');
    assert.equal(steps[0].label, POLISH_STEP_LABELS.proofread);
});

test('a cue-only spoken line never requires a story repair or blocks proofreading', async () => {
    const jobContext = createStepContext();
    const ctx = baseCtx({ prose: { polishMode: 'proofreader' } });
    const binding = { kind: 'profile', profileId: 'mock', fingerprint: 'f' };
    const namespace = 'bk:test:cue';
    const narration = '@narrate: Your boot slips on the wet quay stone, and your ribs slam hard into the iron bollard. You lean against it while the ache settles. The gate scrapes open against the wet gravel and the light from the warehouse spills across the quay.';
    const artifact = await runBkModelStep(jobContext, {
        module: narrationModule, ctx, binding, namespace,
        generate: async () => ({
            text: `${narration}\n@say ada: The door is open.\n@say ada: Well?`,
            model: 'mock',
        }),
    });
    assert.equal(artifact.source, 'model');
    assert.deepEqual(artifact.value.lines.filter(line => line.tag === 'say').map(line => line.text), ['The door is open.']);
    const result = await polishArtifact(jobContext, {
        artifact, ctx, binding, namespace,
        generate: async () => ({
            text: `${narration}\n@say ada: The door is open.\n@say ada: Well?`,
            model: 'mock',
        }),
    });
    assert.deepEqual(result.polishes, [{ pass: 'proofreader', status: 'applied' }]);
    assert.equal(jobContext.usage.requests, 2);
    assert.equal(jobContext.usage.repairs, 0);
});

test('Proofreader rewrite that softens a failed roll is rejected by Layer A and falls back to the verified draft', async () => {
    const original = baseArtifact();
    const generate = async () => ({
        text: [
            '@narrate: You slip for a second, yet you manage to escape unharmed and catch yourself easily.',
            '@say ada (calm): Looks like it works after all.',
        ].join('\n'),
        model: 'mock',
    });
    const out = await polishArtifact(createStepContext(), {
        artifact: original,
        ctx: baseCtx({ prose: { polishMode: 'proofreader' } }),
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate,
        namespace: 'bk:test:turn-2',
        orchestration: 'careful',
    });
    assert.equal(out.value.plain, original.value.plain);
    assert.deepEqual(out.value.lines, original.value.lines);
});

test('Proofreader or Dialogue Humaniser rewrite that drops a spoken dialogue line is rejected', async () => {
    const original = baseArtifact();
    const generate = async () => ({
        text: '@narrate: Your boot slips on the wet quay stone and your ribs slam hard into the bollard.',
        model: 'mock',
    });
    const out = await polishArtifact(createStepContext(), {
        artifact: original,
        ctx: baseCtx({ prose: { polishMode: 'both' } }),
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate,
        namespace: 'bk:test:turn-3',
        orchestration: 'careful',
    });
    assert.equal(out.value.lines.length, 2);
    assert.equal(out.value.lines[1].speaker, 'ada');
});

test('Dialogue Humaniser skips when there are no spoken lines and runs after Proofreader when polishMode is both', async () => {
    const calls = [];
    const steps = [];
    const jobContext = createStepContext({ onStep: info => steps.push(info) });
    const generate = async request => {
        calls.push(request.stepNamespace);
        if (request.stepNamespace.endsWith(':proofread')) {
            return {
                text: [
                    '@narrate: Your boot slips on the wet stone and your ribs slam into the iron bollard.',
                    '@say ada (worried): Are you certain you want to go down there?',
                ].join('\n'),
                model: 'mock',
            };
        }
        return {
            text: [
                '@narrate: Your boot slips on the wet stone and your ribs slam into the iron bollard.',
                '@say ada (worried): Down those rungs? With the water already halfway up the ladder?',
            ].join('\n'),
            model: 'mock',
        };
    };

    const withDialogue = await polishArtifact(jobContext, {
        artifact: baseArtifact(),
        ctx: baseCtx({ prose: { polishMode: 'both' } }),
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate,
        namespace: 'bk:test:turn-4',
        orchestration: 'swift',
    });
    assert.deepEqual(calls, ['bk:test:turn-4:proofread', 'bk:test:turn-4:humanise']);
    assert.deepEqual(steps.filter(s => s.phase === 'polishing').map(s => s.step), ['proofread', 'humanise']);
    assert.match(withDialogue.value.lines[1].text, /halfway up the ladder/);

    calls.length = 0;
    const narrateOnly = baseArtifact([{ tag: 'narrate', text: 'Rain drums hard across the quay.' }]);
    await polishArtifact(createStepContext(), {
        artifact: narrateOnly,
        ctx: baseCtx({ prose: { polishMode: 'dialogue' } }),
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate,
        namespace: 'bk:test:turn-5',
        orchestration: 'swift',
    });
    assert.deepEqual(calls, [], 'Dialogue Humaniser skips turns with no spoken @say lines');
});

test('Proofreader serialises player lines as @say pc, lists pc in speakers, and rejects speaker reassignment', async () => {
    const playerArtifact = baseArtifact([
        { tag: 'narrate', text: 'Your boot slips on the wet quay stone and your ribs slam hard into the bollard.' },
        { tag: 'player', speaker: 'pc', expression: 'wince', text: 'Still standing, barely.' },
        { tag: 'say', speaker: 'ada', expression: 'worried', text: 'Hold the rail while the wave passes.' },
    ]);
    const formatted = formatTaggedLines(playerArtifact.value.lines);
    assert.match(formatted, /@say pc \(wince\): Still standing, barely\./);
    assert.ok(!formatted.includes('@player:'), 'never serialises player lines as @player:');

    const ctx = baseCtx({
        prose: { polishMode: 'proofreader' },
        persona: { name: 'Lady Sera' },
        speakers: { ada: { alive: true }, pc: { alive: true } },
        names: { ada: 'Ada Marsh', pc: 'Lady Sera' },
        writeForPlayer: true,
    });
    const built = proofreaderModule.buildMessages({ ...ctx, draftText: formatted });
    assert.match(built.messages[1].content, /- pc: Lady Sera \(player character\)/);

    // Model attempts to convert @say pc into @narrate (= Beau). Must be rejected!
    const reassigned = await polishArtifact(createStepContext(), {
        artifact: playerArtifact,
        ctx,
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async () => ({
            text: [
                '@narrate: Your boot slips on the wet quay stone and your ribs slam hard into the bollard.',
                '@narrate: Still standing, barely.',
                '@say ada (worried): Hold the rail while the wave passes.',
            ].join('\n'),
            model: 'mock',
        }),
        namespace: 'bk:test:turn-reassign',
        orchestration: 'careful',
    });
    assert.equal(reassigned.value.lines[1].tag, 'player');
    assert.equal(reassigned.value.lines[1].speaker, 'pc');
    assert.equal(reassigned.polishes[0].status, 'kept-draft');
});

test('Proofreader preserves NPC aside speakers and rejects polish-reassigned-aside', async () => {
    const asideArtifact = baseArtifact([
        { tag: 'narrate', text: 'Your boot slips on the wet quay stone and your ribs slam hard into the bollard.' },
        { tag: 'aside', speaker: 'ada', expression: 'worried', text: 'She is already eyeing the dry rope coil.' },
        { tag: 'say', speaker: 'ada', expression: 'worried', text: 'Hold the rail while the wave passes.' },
    ]);
    const formatted = formatTaggedLines(asideArtifact.value.lines);
    assert.match(formatted, /@aside ada \(worried\): She is already eyeing the dry rope coil\./);

    const ctx = baseCtx({
        prose: { polishMode: 'proofreader' },
        speakers: { ada: { alive: true } },
        names: { ada: 'Ada Marsh' },
    });

    // Reassigning an NPC aside to a GM aside must be rejected!
    const reassigned = await polishArtifact(createStepContext(), {
        artifact: asideArtifact,
        ctx,
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async () => ({
            text: [
                '@narrate: Your boot slips on the wet quay stone and your ribs slam hard into the bollard.',
                '@aside: She is already eyeing the dry rope coil.',
                '@say ada (worried): Hold the rail while the wave passes.',
            ].join('\n'),
            model: 'mock',
        }),
        namespace: 'bk:test:turn-aside-reassign',
        orchestration: 'careful',
    });
    assert.equal(reassigned.value.lines[1].tag, 'aside');
    assert.equal(reassigned.value.lines[1].speaker, 'ada');
    assert.equal(reassigned.polishes[0].status, 'kept-draft');
});

test('Dialogue Humaniser keeps narration, asides, player lines and the order verbatim, taking only spoken edits', async () => {
    const draftLines = [
        { tag: 'narrate', text: 'Your boot slips on the wet quay stone and your ribs slam hard into the bollard.' },
        { tag: 'aside', speaker: 'ada', expression: 'worried', text: 'She is already eyeing the dry rope coil.' },
        { tag: 'say', speaker: 'ada', expression: 'worried', text: 'Are you sure you want to climb down there in this tide?' },
        { tag: 'narrate', text: 'The lantern gutters as the wave pulls back.' },
    ];
    const ctx = baseCtx({ prose: { polishMode: 'dialogue' }, speakers: { ada: { alive: true } }, names: { ada: 'Ada Marsh' } });
    const polish = text => polishArtifact(createStepContext(), {
        artifact: baseArtifact(draftLines),
        ctx,
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async () => ({ text, model: 'mock' }),
        namespace: `bk:test:humanise-${text.length}`,
        orchestration: 'swift',
    });

    const edited = await polish([
        '@narrate: Your boot slips on the wet quay stone and your ribs slam hard into the bollard.',
        '@aside ada (worried): She is already eyeing the dry rope coil.',
        '@say ada (worried): You really climbing down in this tide?',
        '@narrate: The lantern gutters as the wave pulls back.',
    ].join('\n'));
    assert.equal(edited.polishes[0].status, 'applied');
    assert.equal(edited.value.lines[2].text, 'You really climbing down in this tide?');
    assert.deepEqual(edited.value.lines.filter(line => line.tag !== 'say'), draftLines.filter(line => line.tag !== 'say'));

    const rewrites = [
        // Same counts and speakers, but a rewritten narration sentence.
        ['@narrate: You trip on the quay and hit the bollard.', '@aside ada (worried): She is already eyeing the dry rope coil.', '@say ada (worried): You really climbing down?', '@narrate: The lantern gutters as the wave pulls back.'],
        // A rewritten aside.
        ['@narrate: Your boot slips on the wet quay stone and your ribs slam hard into the bollard.', '@aside ada (worried): She has a new plan involving a rowing boat.', '@say ada (worried): You really climbing down?', '@narrate: The lantern gutters as the wave pulls back.'],
        // Narration moved around a spoken line.
        ['@narrate: Your boot slips on the wet quay stone and your ribs slam hard into the bollard.', '@aside ada (worried): She is already eyeing the dry rope coil.', '@narrate: The lantern gutters as the wave pulls back.', '@say ada (worried): You really climbing down?'],
    ];
    for (const [index, lines] of rewrites.entries()) {
        const out = await polish(lines.join('\n'));
        assert.equal(out.polishes[0].status, index < 2 ? 'applied' : 'kept-draft', out.polishes[0].reason);
        if (index < 2) assert.equal(out.value.lines[2].text, 'You really climbing down?', 'the spoken edit still lands');
        assert.deepEqual(out.value.lines.filter(line => line.tag !== 'say'), draftLines.filter(line => line.tag !== 'say'), lines.join(' | '));
        assert.deepEqual(out.value.lines.map(line => line.tag), draftLines.map(line => line.tag), 'the order never moves');
    }
});

test('Dialogue Humaniser keeps the epitaph and the stage prop from the accepted draft', async () => {
    const draftLines = [
        { tag: 'narrate', text: 'The tide takes the last of the lantern light from the harbour wall.' },
        { tag: 'say', speaker: 'ada', expression: 'worried', text: 'We did what we could, and the sea did the rest of it.' },
    ];
    const artifact = baseArtifact(draftLines);
    artifact.value.epitaph = 'Pip kept the harbour honest.';
    artifact.value.prop = { kind: 'note', text: 'A soaked map of the quay.' };
    const out = await polishArtifact(createStepContext(), {
        artifact,
        ctx: baseCtx({ prose: { polishMode: 'dialogue' }, speakers: { ada: { alive: true } }, names: { ada: 'Ada Marsh' }, ruling: null }),
        binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
        generate: async () => ({
            text: '@narrate: The tide takes the last of the lantern light from the harbour wall.\n@say ada (worried): We did what we could. The sea did the rest.\n@epitaph: Pip owned the harbour.',
            model: 'mock',
        }),
        namespace: 'bk:test:humanise-epitaph',
        orchestration: 'swift',
        epilogue: true,
    });
    assert.equal(out.polishes[0].status, 'applied', out.polishes[0].reason);
    assert.equal(out.value.lines[1].text, 'We did what we could. The sea did the rest.');
    assert.equal(out.value.epitaph, 'Pip kept the harbour honest.');
    assert.deepEqual(out.value.prop, { kind: 'note', text: 'A soaked map of the quay.' });
});
