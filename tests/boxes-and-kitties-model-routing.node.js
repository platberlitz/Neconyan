import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
import { after, describe, it } from 'node:test';

import {
    MAX_FALLBACKS,
    expandRoleChoices,
    resolveRoleCandidates,
    roleForModuleId,
    validateChoice,
    validateDecisionFallbacks,
    validateEditorRole,
    validateFallbackList,
} from '../src/boxes-and-kitties/model-routing.js';
import {
    BK_OUTPUT_FLOOR,
    contextFitsBudget,
    createStepContext,
    outputBudget,
    runBkModelStep,
    runBkRewrite,
} from '../src/boxes-and-kitties/run-step.js';
import { askDecision, createDecision, decisionPresetOptions, inspectDecisionOptions, resolveDecisionChain } from '../src/boxes-and-kitties/decision.js';
import { beginCampaign, createDraft, getSettings, putSettings, rememberDirectories, suggestCharacter, testing } from '../src/boxes-and-kitties/service.js';

const tempDirs = [];
function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

after(() => {
    for (const dir of tempDirs) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function stubModule(id, { maxTokens = 400 } = {}) {
    return {
        id,
        maxTokens,
        buildMessages: () => ({
            messages: [
                { role: 'system', content: 'Return JSON {"ok": true, "text": "..."}.' },
                { role: 'user', content: 'Write the scene.' },
            ],
        }),
        parse: text => JSON.parse(text),
        validate: value => (value && typeof value.text === 'string' && value.text.length > 0
            ? { ok: true, value }
            : { ok: false, errors: ['missing_text'] }),
        repairHint: errors => `Fix: ${errors.join(', ')}`,
        fallback: () => ({ ok: false, text: 'fallback template prose' }),
    };
}

function candidate(id, { context = 65536, configured = 4096, unavailableReason = null } = {}) {
    return {
        role: 'story',
        choice: id === 'active' ? { kind: 'active' } : { kind: 'profile', profileId: id },
        profileId: id === 'active' ? null : id,
        label: id,
        binding: unavailableReason ? null : (id === 'active' ? { kind: 'active', backend: 'chat' } : { kind: 'profile', profileId: id, backend: 'chat' }),
        limits: { configured, context },
        isFallback: false,
        unavailableReason,
    };
}

describe('Boxes & Kitties Wave 1B: model-routing schema & validation', () => {
    it('validates choices, rejects unknown keys, bad profile IDs, cycles and >2 fallbacks', () => {
        assert.equal(validateChoice({ kind: 'active' }).ok, true);
        assert.equal(validateChoice({ kind: 'profile', profileId: 'prof-1_a' }).ok, true);
        assert.equal(validateChoice({ kind: 'profile', profileId: '../bad' }).ok, false);
        assert.equal(validateChoice({ kind: 'active', extra: 1 }).ok, false);
        assert.equal(validateChoice({ kind: 'none' }, { allowNone: false }).ok, false);
        assert.equal(validateChoice({ kind: 'none' }, { allowNone: true }).ok, true);

        assert.equal(MAX_FALLBACKS, 2);
        const tooMany = validateFallbackList([
            { kind: 'profile', profileId: 'p1' },
            { kind: 'profile', profileId: 'p2' },
            { kind: 'profile', profileId: 'p3' },
        ]);
        assert.equal(tooMany.ok, false);

        const dup = validateFallbackList(
            [{ kind: 'profile', profileId: 'p1' }, { kind: 'profile', profileId: 'p1' }],
        );
        assert.equal(dup.ok, false);

        const dupPrimary = validateFallbackList(
            [{ kind: 'profile', profileId: 'p1' }],
            { primary: { kind: 'profile', profileId: 'p1' } },
        );
        assert.equal(dupPrimary.ok, false);

        const dupActiveResolved = validateFallbackList(
            [{ kind: 'profile', profileId: 'active-prof' }],
            { primary: { kind: 'active' }, activeSelectedProfileId: 'active-prof' },
        );
        assert.equal(dupActiveResolved.ok, false);

        const goodEditor = validateEditorRole({
            primary: { kind: 'profile', profileId: 'proof-1' },
            fallbacks: [{ kind: 'active' }],
        });
        assert.equal(goodEditor.ok, true);

        const badEditorKey = validateEditorRole({
            primary: { kind: 'story' },
            fallbacks: [],
            rogue: true,
        });
        assert.equal(badEditorKey.ok, false);

        const badDecisionOff = validateDecisionFallbacks([{ source: 'off' }]);
        assert.equal(badDecisionOff.ok, false);
    });

    it('suppresses all roles when narrator is offline (kind: none) even with saved backups', () => {
        const settings = {
            narrator: { kind: 'none' },
            narratorFallbacks: [{ kind: 'profile', profileId: 'p-backup' }],
            proofreader: { primary: { kind: 'profile', profileId: 'p-proof' }, fallbacks: [{ kind: 'active' }] },
            humaniser: { primary: { kind: 'profile', profileId: 'p-human' }, fallbacks: [{ kind: 'active' }] },
        };
        assert.equal(expandRoleChoices('story', settings).offline, true);
        assert.deepEqual(expandRoleChoices('story', settings).choices, []);
        assert.equal(expandRoleChoices('proofreader', settings).offline, true);
        assert.deepEqual(expandRoleChoices('proofreader', settings).choices, []);
        assert.equal(expandRoleChoices('humaniser', settings).offline, true);
        assert.deepEqual(expandRoleChoices('humaniser', settings).choices, []);
    });

    it('maps module IDs strictly to story and specialist roles', () => {
        assert.equal(roleForModuleId('proofread'), 'proofreader');
        assert.equal(roleForModuleId('humanise'), 'humaniser');
        assert.equal(roleForModuleId('free-action-adjudicate'), 'adjudicator');
        assert.equal(roleForModuleId('scene-plan'), 'turnChecks');
        assert.equal(roleForModuleId('scene-extract'), 'turnChecks');
        assert.equal(roleForModuleId('choices'), 'turnChecks');
        assert.equal(roleForModuleId('worldgen'), 'preparation');
        for (const part of ['core', 'cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'encounters', 'bestiary']) {
            assert.equal(roleForModuleId(`worldgen-${part}`), 'preparation', part);
        }
        assert.equal(roleForModuleId('surprise'), 'preparation');
        assert.equal(roleForModuleId('gm-voice'), 'preparation');
        assert.equal(roleForModuleId('pc-suggest'), 'preparation');
        assert.equal(roleForModuleId('pc-card'), 'preparation');
        assert.equal(roleForModuleId('power-draft'), 'preparation');
        assert.equal(roleForModuleId('trope-check'), 'tropeGuardRoute');
        assert.equal(roleForModuleId('trope-rewrite'), 'tropeGuardRoute');
        assert.equal(roleForModuleId('turn-prose'), 'story');
        assert.equal(roleForModuleId('opening'), 'story');
        assert.equal(roleForModuleId('narration'), 'story');
    });

    it('rejects duplicate decision fallbacks matching primary presetId or each other', () => {
        const dupPrimary = validateDecisionFallbacks(
            [{ source: 'preset', presetId: 'nanogpt-jev-latest' }],
            { primaryDecision: { source: 'preset', presetId: 'nanogpt-jev-latest' } },
        );
        assert.equal(dupPrimary.ok, false);
        assert.equal(dupPrimary.code, 'duplicate_fallback');

        const dupList = validateDecisionFallbacks([
            { source: 'preset', presetId: 'openrouter-jev-latest' },
            { source: 'preset', presetId: 'openrouter-jev-latest' },
        ]);
        assert.equal(dupList.ok, false);
        assert.equal(dupList.code, 'duplicate_fallback');

        const distinct = validateDecisionFallbacks(
            [{ source: 'preset', presetId: 'openrouter-jev-latest' }, { source: 'mewmory' }],
            { primaryDecision: { source: 'preset', presetId: 'nanogpt-jev-latest' } },
        );
        assert.equal(distinct.ok, true);
    });
});

describe('Boxes & Kitties Wave 1B: runBkModelStep & runBkRewrite fallbacks + 16384 floor', () => {
    it('enforces BK_OUTPUT_FLOOR = 16384 on primary, rewrite, repair and fallback calls', async () => {
        assert.equal(BK_OUTPUT_FLOOR, 16384);
        assert.equal(outputBudget({ configured: 2048, context: 8192 }, 300), 16384);
        assert.equal(outputBudget({ configured: 32768, context: 131072 }, 300), 32768);
        assert.equal(contextFitsBudget({ context: 8192 }, [{ role: 'user', content: 'hi' }], BK_OUTPUT_FLOOR).fits, false);

        const seenBudgets = [];
        const notices = [];
        const job = createStepContext({
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [
                        candidate('tiny-ctx', { context: 8192, configured: 2048 }),
                        candidate('broken-primary', { context: 65536, configured: 4096 }),
                        candidate('healthy-fb', { context: 65536, configured: 4096 }),
                    ],
                },
            },
            onRouteNotice: notice => notices.push(notice),
        });

        const result = await runBkModelStep(job, {
            module: stubModule('turn-prose', { maxTokens: 500 }),
            ctx: {},
            namespace: 'turn-1',
            generate: async req => {
                seenBudgets.push({ id: req.binding.profileId, maxTokens: req.maxTokens });
                if (req.binding.profileId === 'broken-primary') {
                    throw new Error('503 upstream failed');
                }
                return { text: '{"ok":true,"text":"The lantern flared."}', model: 'fallback-model' };
            },
        });

        assert.equal(result.source, 'model');
        assert.equal(result.value.text, 'The lantern flared.');
        // tiny-ctx was skipped cleanly with context_too_small before calling provider!
        assert.deepEqual(seenBudgets.map(s => s.id), ['broken-primary', 'healthy-fb']);
        for (const call of seenBudgets) {
            assert.ok(call.maxTokens >= 16384, `expected >= 16384, got ${call.maxTokens}`);
        }
        assert.equal(result.route.usedFallback, true);
        assert.equal(result.route.attempt, 3);
        assert.equal(result.route.profileId, 'healthy-fb');
        assert.equal(notices.length, 1);
        assert.equal(notices[0].role, 'story');
        assert.equal(notices[0].usedFallback, true);
        assert.equal(notices[0].label, 'healthy-fb');
    });

    it('isolates Proofreader and Dialogue humaniser roles and advances immediately when allowRetry is false', async () => {
        const calls = [];
        const job = createStepContext({
            routes: {
                story: { role: 'story', offline: false, candidates: [candidate('story-prof')] },
                proofreader: {
                    role: 'proofreader',
                    offline: false,
                    candidates: [candidate('proof-1'), candidate('proof-2')],
                },
                humaniser: {
                    role: 'humaniser',
                    offline: false,
                    candidates: [candidate('human-1')],
                },
            },
        });

        const proofRes = await runBkModelStep(job, {
            module: stubModule('proofread', { maxTokens: 1200 }),
            ctx: {},
            namespace: 'turn-2',
            allowRetry: false,
            generate: async req => {
                calls.push({ id: req.binding.profileId, maxTokens: req.maxTokens });
                if (req.binding.profileId === 'proof-1') return { text: '<think>still thinking</think>' };
                return { text: '{"ok":true,"text":"Polished line."}', model: 'proof-2-model' };
            },
        });

        const humanRes = await runBkModelStep(job, {
            module: stubModule('humanise', { maxTokens: 1200 }),
            ctx: {},
            namespace: 'turn-2',
            allowRetry: false,
            generate: async req => {
                calls.push({ id: req.binding.profileId, maxTokens: req.maxTokens });
                return { text: '{"ok":true,"text":"Natural dialogue."}', model: 'human-1-model' };
            },
        });

        assert.equal(proofRes.source, 'model');
        assert.equal(proofRes.value.text, 'Polished line.');
        assert.equal(proofRes.route.role, 'proofreader');
        assert.equal(proofRes.route.profileId, 'proof-2');
        assert.equal(humanRes.source, 'model');
        assert.equal(humanRes.route.role, 'humaniser');
        assert.equal(humanRes.route.profileId, 'human-1');
        // Never touched story-prof; proof-1 was not retried before advancing to proof-2!
        assert.deepEqual(calls.map(c => c.id), ['proof-1', 'proof-2', 'human-1']);
        assert.ok(calls.every(c => c.maxTokens >= 16384));
    });

    it('returns clean deterministic fallback without looping when all fallbacks fail', async () => {
        const calls = [];
        const job = createStepContext({
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [
                        candidate('missing-p', { unavailableReason: 'profile_unavailable' }),
                        candidate('fail-1'),
                        candidate('fail-2'),
                    ],
                },
            },
        });

        const res = await runBkModelStep(job, {
            module: stubModule('turn-prose'),
            ctx: {},
            namespace: 'turn-3',
            allowRetry: false,
            generate: async req => {
                calls.push(req.binding.profileId);
                throw new Error('500 down');
            },
        });

        assert.equal(res.source, 'fallback');
        assert.equal(res.value.text, 'fallback template prose');
        assert.deepEqual(calls, ['fail-1', 'fail-2']);
        assert.equal(res.route.attempts.length, 3);
    });

    it('advances on per-attempt timeout and NEVER advances on caller abort or PROVIDER_OUTCOME_UNKNOWN', async () => {
        // 1. Per-attempt timeout advances to fallback #2
        const timeoutJob = createStepContext({
            attemptTimeoutMs: 40,
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [candidate('slow-1'), candidate('fast-2')],
                },
            },
        });
        const timeoutRes = await runBkModelStep(timeoutJob, {
            module: stubModule('opening'),
            ctx: {},
            namespace: 'to-1',
            generate: async req => {
                if (req.binding.profileId === 'slow-1') {
                    await new Promise((_res, rej) => {
                        req.signal?.addEventListener('abort', () => rej(req.signal.reason || new Error('aborted')), { once: true });
                    });
                }
                return { text: '{"ok":true,"text":"Fast fallback won."}', model: 'fast-2' };
            },
        });
        assert.equal(timeoutRes.source, 'model');
        assert.equal(timeoutRes.route.profileId, 'fast-2');

        // 2. Caller abort stops immediately without calling fallback
        const ac = new AbortController();
        const abortCalls = [];
        const abortJob = createStepContext({
            signal: ac.signal,
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [candidate('p1'), candidate('p2')],
                },
            },
        });
        await assert.rejects(
            () => runBkModelStep(abortJob, {
                module: stubModule('opening'),
                ctx: {},
                namespace: 'ab-1',
                generate: async req => {
                    abortCalls.push(req.binding.profileId);
                    ac.abort('cancelled');
                    const err = new Error('aborted');
                    err.name = 'AbortError';
                    throw err;
                },
            }),
            err => err?.name === 'AbortError',
        );
        assert.deepEqual(abortCalls, ['p1']);

        // 3. PROVIDER_OUTCOME_UNKNOWN stops immediately without launching fallback
        const unknownCalls = [];
        const unknownJob = createStepContext({
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [candidate('p1'), candidate('p2')],
                },
            },
        });
        const unknownRes = await runBkModelStep(unknownJob, {
            module: stubModule('opening'),
            ctx: {},
            namespace: 'unk-1',
            generate: async req => {
                unknownCalls.push(req.binding.profileId);
                return { outcome: 'PROVIDER_OUTCOME_UNKNOWN', text: '' };
            },
        });
        assert.equal(unknownRes.source, 'fallback');
        assert.deepEqual(unknownCalls, ['p1']);
        assert.ok(unknownRes.errors.includes('provider_outcome_unknown'));
    });

    it('routes runBkRewrite through bounded fallbacks with >= 16384 token floor', async () => {
        const seen = [];
        const job = createStepContext({
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [candidate('rw-1'), candidate('rw-2')],
                },
            },
        });
        const res = await runBkRewrite(job, {
            module: stubModule('turn-prose', { maxTokens: 300 }),
            ctx: {},
            namespace: 'rw-ns',
            previous: '{"ok":true,"text":"stale"}',
            hint: 'Keep it grounded.',
            generate: async req => {
                seen.push({ id: req.binding.profileId, maxTokens: req.maxTokens });
                if (req.binding.profileId === 'rw-1') throw new Error('provider fail');
                return { text: '{"ok":true,"text":"Grounded rewrite."}', model: 'rw-2-model' };
            },
        });
        assert.equal(res.source, 'repair');
        assert.equal(res.value.text, 'Grounded rewrite.');
        assert.equal(res.route.usedFallback, true);
        assert.equal(res.route.profileId, 'rw-2');
        assert.deepEqual(seen.map(s => s.id), ['rw-1', 'rw-2']);
        assert.ok(seen.every(s => s.maxTokens >= 16384));
    });
});

describe('Boxes & Kitties Wave 1B: Decision fallbacks', () => {
    it('never calls fallback on valid "no" answer, and advances on primary failure', async () => {
        const q = [{ key: 'k0', instructions: 'Did the door lock?', true: 'Yes.', false: 'No.' }];

        // Valid "no" (noul score 0.1 < 0.5) must NOT call fallback
        const noUrls = [];
        const noFallback = createDecision({
            url: 'http://127.0.0.1:18081/v1/systemone',
            model: 'typesafe/jev-1.14',
            threshold: 0.5,
            cache: null,
            fetch: async url => {
                noUrls.push(url);
                return { ok: true, status: 200, json: async () => ({ answers: { q_0: { noul: 0.9 } } }) };
            },
        });
        const noPrimary = createDecision({
            url: 'http://127.0.0.1:18080/v1/systemone',
            model: 'typesafe/jev-1.14',
            threshold: 0.5,
            cache: null,
            fallbacks: [noFallback],
            fetch: async url => {
                noUrls.push(url);
                return { ok: true, status: 200, json: async () => ({ answers: { q_0: { noul: 0.1 } } }) };
            },
        });
        const noAnswer = await askDecision('J3', { decision: noPrimary, state: 'STATE', questions: q });
        assert.equal(noAnswer.ok, true);
        assert.equal(noAnswer.answers.k0.yes, false);
        assert.equal(noUrls.length, 1);

        // Primary failure (503) advances cleanly to fallback and emits notice
        const failUrls = [];
        const notices = [];
        const okFallback = createDecision({
            url: 'http://127.0.0.1:18081/v1/systemone',
            model: 'typesafe/jev-1.14',
            threshold: 0.5,
            cache: null,
            fetch: async url => {
                failUrls.push(url);
                return { ok: true, status: 200, json: async () => ({ answers: { q_0: { noul: 0.92 } } }) };
            },
        });
        const badPrimary = createDecision({
            url: 'http://127.0.0.1:18080/v1/systemone',
            model: 'typesafe/jev-1.14',
            threshold: 0.5,
            cache: null,
            fallbacks: [okFallback],
            onRouteNotice: notice => notices.push(notice),
            fetch: async url => {
                failUrls.push(url);
                return { ok: false, status: 503, json: async () => ({}) };
            },
        });
        const fbAnswer = await askDecision('J3', { decision: badPrimary, state: 'STATE', questions: q });
        assert.equal(fbAnswer.ok, true);
        assert.equal(fbAnswer.answers.k0.yes, true);
        assert.equal(fbAnswer.usedFallback, true);
        assert.equal(failUrls.length, 2);
        assert.equal(notices.length, 1);
        assert.equal(notices[0].role, 'decision');
    });

    it('suppresses decision fallbacks when primary decision source is off', async () => {
        const res = await resolveDecisionChain(
            null,
            { source: 'off' },
            [{ source: 'custom', endpoint: 'http://127.0.0.1:18081/v1/systemone', model: 'typesafe/jev-1.14' }],
        );
        assert.equal(res.decision, null);
        assert.equal(res.reason, 'off');
    });
});

describe('Boxes & Kitties Wave 1B: Settings persistence & service validation', () => {
    it('saves and validates role profiles, fallbacks, streamStory and storyCalls', async () => {
        const root = makeTempDir('bk-wave1b-');
        rememberDirectories(root, { root });

        const initial = await getSettings(root);
        assert.equal(initial.values.streamStory, true);
        assert.equal(initial.values.storyCalls, 'single');
        assert.deepEqual(initial.values.narratorFallbacks, []);
        assert.deepEqual(initial.values.proofreader, { primary: { kind: 'story' }, fallbacks: [] });
        assert.deepEqual(initial.values.humaniser, { primary: { kind: 'story' }, fallbacks: [] });

        const saved = await putSettings(root, {
            revision: initial.revision,
            patch: {
                narrator: { kind: 'profile', profileId: 'story-main' },
                narratorFallbacks: [{ kind: 'profile', profileId: 'story-fb1' }, { kind: 'active' }],
                proofreader: {
                    primary: { kind: 'profile', profileId: 'proof-main' },
                    fallbacks: [{ kind: 'profile', profileId: 'proof-fb1' }],
                },
                humaniser: {
                    primary: { kind: 'profile', profileId: 'human-main' },
                    fallbacks: [],
                },
                streamStory: false,
                storyCalls: 'pieces',
            },
        });
        assert.equal(saved.values.streamStory, false);
        assert.equal(saved.values.storyCalls, 'pieces');
        assert.equal(saved.values.proofreader.primary.profileId, 'proof-main');
        assert.equal(saved.values.humaniser.primary.profileId, 'human-main');
        assert.equal(saved.values.narratorFallbacks.length, 2);

        // Reject duplicate narrator fallback matching primary narrator
        await assert.rejects(
            () => putSettings(root, {
                revision: saved.revision,
                patch: {
                    narratorFallbacks: [{ kind: 'profile', profileId: 'story-main' }],
                },
            }),
            err => err?.status === 400 && err?.code === 'duplicate_fallback',
        );

        // Wave 1C: persist per-role adjudicator, turnChecks, preparation, tropeGuardRoute + decision preset & fallback
        const v5Saved = await putSettings(root, {
            revision: saved.revision,
            patch: {
                adjudicator: {
                    primary: { kind: 'profile', profileId: 'adj-main' },
                    fallbacks: [{ kind: 'profile', profileId: 'adj-fb1' }],
                },
                turnChecks: {
                    primary: { kind: 'profile', profileId: 'checks-main' },
                    fallbacks: [],
                },
                preparation: {
                    primary: { kind: 'profile', profileId: 'prep-main' },
                    fallbacks: [],
                },
                tropeGuardRoute: {
                    primary: { kind: 'profile', profileId: 'trope-main' },
                    fallbacks: [],
                },
                decision: {
                    source: 'preset',
                    presetId: 'nanogpt-jev-latest',
                    threshold: 0.65,
                    profileId: 'jev-prof',
                },
                decisionFallbacks: [
                    { source: 'preset', presetId: 'openrouter-jev-latest' },
                ],
            },
        });
        assert.equal(v5Saved.values.adjudicator.primary.profileId, 'adj-main');
        assert.equal(v5Saved.values.adjudicator.fallbacks[0].profileId, 'adj-fb1');
        assert.equal(v5Saved.values.turnChecks.primary.profileId, 'checks-main');
        assert.equal(v5Saved.values.preparation.primary.profileId, 'prep-main');
        assert.equal(v5Saved.values.tropeGuardRoute.primary.profileId, 'trope-main');
        assert.equal(v5Saved.values.decision.presetId, 'nanogpt-jev-latest');
        assert.equal(v5Saved.values.decision.threshold, 0.65);
        assert.equal(v5Saved.values.decision.profileId, 'jev-prof');
        assert.equal(v5Saved.values.decisionFallbacks[0].presetId, 'openrouter-jev-latest');
        assert.ok(v5Saved.decisionStatus && typeof v5Saved.decisionStatus.presetCount === 'number');
        assert.equal(v5Saved.decisionStatus.presetCount, 37);

        // Reject duplicate decision fallback matching primary decision preset (with same profileId)
        await assert.rejects(
            () => putSettings(root, {
                revision: v5Saved.revision,
                patch: {
                    decisionFallbacks: [{ source: 'preset', presetId: 'nanogpt-jev-latest', profileId: 'jev-prof' }],
                },
            }),
            err => err?.status === 400 && err?.code === 'duplicate_fallback',
        );
    });

    it('exposes all 37 curated Decision presets with provider metadata and secret-free inspection', async () => {
        const presets = decisionPresetOptions();
        assert.equal(presets.length, 37);
        const families = new Set(presets.map(p => p.family));
        assert.ok(families.has('Nano-GPT'), 'expected Nano-GPT family');
        assert.ok(families.has('Hosted System One'), 'expected Hosted System One family');
        assert.ok(families.has('Self-hosted / Open-weights'), 'expected Self-hosted / Open-weights family');
        for (const preset of presets) {
            assert.deepEqual(Object.keys(preset).sort(), ['family', 'id', 'label']);
            assert.equal(typeof preset.id, 'string');
            assert.equal(typeof preset.label, 'string');
            assert.equal('endpoint' in preset, false, 'preset options must never leak endpoints');
        }
        const status = await inspectDecisionOptions(null, { source: 'off' });
        assert.equal(status.presetCount, 37);
        assert.equal(status.active.ready, false);
        assert.equal(status.active.reason, 'off');
    });

    it('routes free-action-adjudicate through the adjudicator role with >= 16384 output floor', async () => {
        const seen = [];
        const job = createStepContext({
            routes: {
                story: { role: 'story', offline: false, candidates: [candidate('story-main')] },
                adjudicator: {
                    role: 'adjudicator',
                    offline: false,
                    candidates: [candidate('adj-primary', { configured: 512 }), candidate('adj-backup', { configured: 1024 })],
                },
            },
        });
        const res = await runBkModelStep(job, {
            module: stubModule('free-action-adjudicate', { maxTokens: 400 }),
            ctx: {},
            namespace: 'adj-1',
            allowRetry: false,
            generate: async req => {
                seen.push({ id: req.binding.profileId, maxTokens: req.maxTokens });
                if (req.binding.profileId === 'adj-primary') throw new Error('503');
                return { text: '{"ok":true,"text":"Roll Athletics."}', model: 'adj-backup-model' };
            },
        });
        assert.equal(res.source, 'model');
        assert.equal(res.route.role, 'adjudicator');
        assert.equal(res.route.profileId, 'adj-backup');
        assert.deepEqual(seen.map(s => s.id), ['adj-primary', 'adj-backup']);
        assert.ok(seen.every(s => s.maxTokens >= 16384));
    });
});

describe('Boxes & Kitties Wave 3B: every model call follows its own role', () => {
    const PROFILES = ['main', 'prep', 'alt', 'judge'];
    const stepOf = request => String(request.stepNamespace).replace(/:(?:repair|fb\d+)$/, '').replace(/:fb\d+:repair$/, '').split(':').at(-1);

    function recorder({ fail = {}, material = {}, captureFail = {} } = {}) {
        const calls = [];
        const modules = {
            profiles: {
                captureGenerationBinding(_directories, selection) {
                    const id = selection.kind === 'profile' ? selection.profileId : 'current';
                    if (captureFail[id]) throw new Error(captureFail[id]);
                    const backend = material[id]?.backend ?? 'chat';
                    return { kind: selection.kind, profileId: selection.kind === 'profile' ? id : null, backend, fingerprint: `fp-${id}` };
                },
                resolveGenerationProfile: (_directories, binding) => material[binding?.profileId ?? 'current'] ?? { backend: 'chat', preset: {}, active: { openai_max_tokens: 300 } },
                getChatProfileContextLimit: () => 200000,
            },
            service: {
                runChatProfile: async request => {
                    const profile = request.binding?.profileId ?? 'current';
                    calls.push({ profile, step: stepOf(request), maxTokens: request.maxTokens });
                    if (fail[profile]) throw Object.assign(new Error(`Upstream overloaded on ${profile}`), { providerStatus: 503 });
                    return { text: ' The lantern swings and the quay waits for your move.', model: profile };
                },
            },
            version: { getSettingsRevision: () => 7 },
        };
        return { calls, modules };
    }

    async function routed(t, generation, { patch = {}, extra = {} } = {}) {
        const base = makeTempDir('neconyan-bk-routes-');
        const accountRoot = path.join(base, 'default-user');
        const avatars = path.join(accountRoot, 'User Avatars');
        fs.mkdirSync(avatars, { recursive: true });
        fs.writeFileSync(path.join(avatars, 'wren.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
        fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify({
            main_api: 'openai',
            active_generation: { api: 'openai', source: 'openai', model: 'mock-active' },
            extension_settings: { connectionManager: { selectedProfile: 'main', profiles: PROFILES.map(id => ({ id, name: id })) } },
            power_user: { personas: { 'wren.png': 'Wren Hollow' }, persona_descriptions: { 'wren.png': { description: 'Wren reads old maps by candlelight and duels at dawn.' } } },
            ...extra,
        }));
        const directories = { root: accountRoot, avatars };
        rememberDirectories(accountRoot, directories);
        testing.setGenerationModules(generation.modules);
        t.after(async () => {
            await testing.idle();
            testing.setGenerationModules(null);
            testing.restart();
        });
        const settings = await getSettings(accountRoot);
        await putSettings(accountRoot, { revision: settings.revision, patch });
        return { accountRoot, directories };
    }

    const prepSteps = call => call.step === 'surprise' || call.step === 'pc-suggest' || call.step.startsWith('worldgen-');

    it('sends Surprise, every world part and character suggestions to Preparation, and its fallback when it fails', async t => {
        const generation = recorder({ fail: { prep: true } });
        const { accountRoot, directories } = await routed(t, generation, {
            patch: {
                narrator: { kind: 'profile', profileId: 'main' },
                preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [{ kind: 'profile', profileId: 'alt' }] },
            },
        });
        const made = await createDraft(accountRoot, { surprise: { genres: [], gm: false, tier: false, ironcat: false } });
        assert.equal(made.status, 201, JSON.stringify(made.body));
        await testing.idle();
        const suggested = await suggestCharacter(accountRoot, directories, { personaId: 'wren.png', noteIds: [] });
        const prep = generation.calls.filter(prepSteps);
        const steps = new Set(prep.map(call => call.step));
        for (const step of ['surprise', 'worldgen-core', 'worldgen-cast', 'worldgen-places', 'worldgen-endings', 'pc-suggest']) {
            assert.ok(steps.has(step), `${step} was asked: ${[...steps].join(', ')}`);
        }
        assert.ok(prep.every(call => call.profile === 'prep' || call.profile === 'alt'), JSON.stringify(prep));
        assert.ok(!generation.calls.some(call => prepSteps(call) && call.profile === 'main'), 'the Storyteller never prepared');
        for (const step of steps) {
            const order = prep.filter(call => call.step === step).map(call => call.profile);
            assert.equal(order[0], 'prep', `${step} tried Preparation first`);
            assert.ok(order.includes('alt'), `${step} fell over to the fallback: ${order.join(', ')}`);
        }
        assert.ok(prep.every(call => call.maxTokens >= 16384));
        assert.ok(['model', 'code'].includes(suggested.source));
    });

    it('a stock suggestion says what the provider answered', async t => {
        const generation = recorder({ fail: { prep: true, alt: true } });
        const { accountRoot, directories } = await routed(t, generation, {
            patch: { preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [{ kind: 'profile', profileId: 'alt' }] } },
        });
        const suggested = await suggestCharacter(accountRoot, directories, { personaId: 'wren.png', noteIds: [] });
        assert.equal(suggested.source, 'code');
        assert.equal(suggested.reason, 'model_error');
        assert.equal(suggested.detail, 'HTTP 503: Upstream overloaded on alt');
    });

    it('a working specialist serves its own tasks when the main connection is missing, and Offline still stops it', async t => {
        const generation = recorder();
        const { accountRoot } = await routed(t, generation, {
            patch: {
                narrator: { kind: 'profile', profileId: 'gone' },
                preparation: { primary: { kind: 'profile', profileId: 'prep' }, fallbacks: [] },
            },
        });
        await createDraft(accountRoot, { surprise: { genres: [], gm: false, tier: false, ironcat: false } });
        await testing.idle();
        const prep = generation.calls.filter(prepSteps);
        assert.ok(prep.length > 0, 'Preparation still worked without a Storyteller');
        assert.ok(prep.every(call => call.profile === 'prep'));

        const settings = await getSettings(accountRoot);
        await putSettings(accountRoot, { revision: settings.revision, patch: { narrator: { kind: 'none' } } });
        const before = generation.calls.length;
        await createDraft(accountRoot, { surprise: { genres: [], gm: false, tier: false, ironcat: false } });
        await testing.idle();
        assert.equal(generation.calls.length, before, 'Offline makes no requests at all');
    });

    it('tries a saved fallback even when Current points at it but cannot be read', () => {
        const values = { narrator: { kind: 'active' }, narratorFallbacks: [{ kind: 'profile', profileId: 'backup' }] };
        const accountSettings = { extension_settings: { connectionManager: { selectedProfile: 'backup' } } };
        const broken = resolveRoleCandidates('story', {
            values,
            accountSettings,
            isConfigured: () => true,
            capture: choice => {
                if (choice.kind === 'active') throw new Error('Save the current active provider before generating a reply.');
                return { kind: 'profile', profileId: choice.profileId, backend: 'chat', fingerprint: 'fp-backup' };
            },
        });
        assert.deepEqual(broken.candidates.map(entry => [entry.choice.kind, Boolean(entry.binding)]), [['active', false], ['profile', true]]);

        const working = resolveRoleCandidates('story', {
            values,
            accountSettings,
            isConfigured: () => true,
            capture: choice => ({ kind: choice.kind, profileId: choice.profileId ?? null, backend: 'chat', fingerprint: 'fp-backup' }),
        });
        assert.equal(working.candidates.length, 1, 'a working Current already covers the same profile');
    });

    it('keeps a higher configured text or legacy reply length and never asks for less than 16,384', async t => {
        for (const [backend, root, expected] of [
            ['text', { amount_gen: 32768 }, 32768],
            ['kobold', { amount_gen: 20000 }, 20000],
            ['chat', { amount_gen: 50000 }, 16384],
        ]) {
            const generation = recorder({ material: { current: { backend, preset: {}, active: backend === 'chat' ? { openai_max_tokens: 300 } : {} } } });
            const { accountRoot } = await routed(t, generation, { patch: { narrator: { kind: 'active' }, narratorFallbacks: [] }, extra: root });
            const begun = await beginCampaign(accountRoot, { scenarioId: 'the-lantern-below', tier: 'alley-cat', length: 'standard', character: { name: 'Pip', archetype: 'scout' }, accept: true });
            assert.equal(begun.status, 201);
            await testing.idle();
            const opening = generation.calls.find(call => call.step === 'opening');
            assert.ok(opening, `${backend}: the opening was asked`);
            assert.equal(opening.maxTokens, expected, backend);
            testing.setGenerationModules(null);
            testing.restart();
        }
    });
});
