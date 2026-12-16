import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    CONCURRENCY_PROFILES,
    DEFAULT_CONCURRENCY_PROFILE,
    createSlotLimiter,
    normaliseConcurrency,
    resolveConcurrency,
    runParallelSteps,
    withProviderScope,
} from '../src/boxes-and-kitties/concurrency.js';
import { createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import { createJobRunner } from '../src/boxes-and-kitties/jobs.js';
import { narrateJobEvents } from '../src/boxes-and-kitties/turn-job.js';
import { runWorldgen } from '../src/boxes-and-kitties/worldgen/run.js';
import turnNarrationModule from '../src/boxes-and-kitties/modules/narration.js';
import { getSettings, putSettings } from '../src/boxes-and-kitties/service.js';
import { HOUSE_GMS } from '../src/boxes-and-kitties/content/gm-packs.js';
import { acceptJob, setJobState } from '../src/jobs/store.js';
import { providerStep } from '../src/jobs/artifacts.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { makeAccount } from './boxes-and-kitties-store-fixture.js';
import { commit as commitGame, newGame } from './boxes-and-kitties-play-harness.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function tempDir(prefix = 'bk-concurrency-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function pendingTurn(seedText = 'conc-smoke') {
    const { game, state } = newGame({ seedText });
    const locked = commitGame(state, tm.choose(state, game, { seq: state.seq, choiceId: state.choices.offered[0].id }).events, game);
    const template = tm.turnJob(locked, game).events;
    assert.deepEqual(template.map(item => item.type), ['turn.narrated', 'choices.offered']);
    return {
        game,
        state: locked,
        template,
        loaded: { campaign: { id: game.campaignId, frozen: {} }, world: game.world, state: locked },
    };
}

const PLAN_LINES = [
    ' Pip crosses the wet boards.',
    '- The office door gives.',
    '- Ada looks up from her desk.',
    'location: harbour-office',
    'npcExpressions: ada=worried',
    'mood: tense',
    'journal: Pip reached the harbour office.',
].join('\n');

const CHOICE_LINES = [
    '1 | sneak | difficult | high | harm, exposure | progress | Slip along the rafters above the harbour office',
    '2 | persuade | normal | medium | relationship | ally | Ask Ada Marsh for safe passage | ada',
    '3 | lore | easy | low | time | info | Read the old tide tables pinned to the wall',
].join('\n');

function makeTrackedGenerate({ delayMs = 25, strictSingleSlot = false, replyFor = null } = {}) {
    let inFlight = 0;
    let maxObserved = 0;
    let overlapErrors = 0;
    const calls = [];
    const generate = async req => {
        inFlight += 1;
        if (inFlight > maxObserved) maxObserved = inFlight;
        if (strictSingleSlot && inFlight > 1) {
            overlapErrors += 1;
            inFlight -= 1;
            throw Object.assign(new Error('HTTP 429 single-slot busy'), { status: 429 });
        }
        calls.push({
            stepNamespace: req.stepNamespace,
            maxTokens: req.maxTokens,
            hasJobContext: 'jobContext' in req,
            providerScope: req.jobContext?.providerScope ?? null,
        });
        try {
            await delay(delayMs);
            req.signal?.throwIfAborted?.();
            if (replyFor) return { text: await replyFor(req, calls.length) };
            const ns = String(req.stepNamespace || '');
            if (ns.endsWith(':scene-plan')) return { text: PLAN_LINES };
            if (ns.endsWith(':scene-extract')) return { text: 'sceneTitle: The Harbour Office\nlocation: harbour-office\ntimeAdvance: minutes\nmood: tense' };
            if (ns.endsWith(':choices')) return { text: CHOICE_LINES };
            if (ns.endsWith(':world-core')) {
                return { text: 'title: Salt and Lanterns\nsynopsis: A fog-bound harbour hides a missing watch.\npremise: Find the ferryman before the tide turns.\nsafety: Keep it tense and grounded.' };
            }
            if (ns.endsWith(':world-cast')) {
                return { text: '1 | ada | Ada Rook | harbour clerk | careful | worried | Keeps the quay keys | harbour-office' };
            }
            if (ns.endsWith(':world-places')) {
                return { text: '1 | quay | The Quay | Wet planks and salt mist | harbour-office\n2 | harbour-office | Harbour Office | Lantern light behind glass | quay' };
            }
            if (ns.endsWith(':world-clues')) {
                return { text: '1 | brass-tag | Brass Tag | Stamped with pier four | quay | wit' };
            }
            if (ns.endsWith(':world-bestiary')) {
                return { text: '1 | dock-rat | Dock Hound | Lean stray with salt-grey fur | 3 | 1 | noisy | quay' };
            }
            if (ns.endsWith(':world-factions')) {
                return { text: '1 | ferry-guild | Ferry Guild | Pilots of the narrows | wary | Controls the night bell' };
            }
            if (ns.endsWith(':world-clocks')) {
                return { text: '1 | high-tide | High Tide | 4 | Water climbs the stairs' };
            }
            if (ns.endsWith(':world-endings')) {
                return { text: '1 | triumph | Dawn Crossing | The ferry clears the bar.\n2 | defeat | Cold Pier | The bell tolls over an empty slip.' };
            }
            return {
                text: ' The quay creaks under your boots as the plan unfolds just as the table decided, and the harbour mist swirls past the lantern.',
            };
        } finally {
            inFlight -= 1;
        }
    };
    return {
        generate,
        calls,
        stats: () => ({ inFlight, maxObserved, overlapErrors }),
    };
}

describe('Boxes & Kitties concurrency & providerScope (M3.5)', () => {
    it('normalises and resolves concurrency profiles cleanly', () => {
        assert.deepEqual(CONCURRENCY_PROFILES, ['parallel', 'single-slot']);
        assert.equal(DEFAULT_CONCURRENCY_PROFILE, 'parallel');
        assert.equal(normaliseConcurrency('single-slot'), 'single-slot');
        assert.equal(normaliseConcurrency('parallel'), 'parallel');
        assert.equal(normaliseConcurrency('weird'), 'parallel');

        assert.deepEqual(resolveConcurrency('single-slot', { scope: 'turn' }), {
            profile: 'single-slot',
            limit: 1,
            parallel: false,
        });
        assert.deepEqual(resolveConcurrency('parallel', { scope: 'turn' }), {
            profile: 'parallel',
            limit: 3,
            parallel: true,
        });
        assert.deepEqual(resolveConcurrency('parallel', { scope: 'worldgen' }), {
            profile: 'parallel',
            limit: 4,
            parallel: true,
        });
    });

    it('runs independent steps faster in parallel on a multi-slot mock and strictly serially on a single-slot mock', async () => {
        const taskCount = 4;
        const stepDelayMs = 45;

        const parallelLimiter = createSlotLimiter(4);
        let parallelActive = 0;
        let parallelMax = 0;
        const t0 = Date.now();
        const parallelOut = await runParallelSteps(
            createStepContext({ directories: { root: '/tmp/bk-c1' }, concurrency: 'parallel', limiter: parallelLimiter }),
            Array.from({ length: taskCount }, (_, index) => ({
                key: `step-${index}`,
                stepNamespace: `bk:batch:step-${index}`,
                run: async () => {
                    parallelActive += 1;
                    if (parallelActive > parallelMax) parallelMax = parallelActive;
                    await delay(stepDelayMs);
                    parallelActive -= 1;
                    return index * 10;
                },
            })),
            { scope: 'worldgen' },
        );
        const parallelElapsed = Date.now() - t0;

        assert.equal(parallelOut.results.every(entry => entry.ok), true);
        assert.deepEqual(parallelOut.results.map(entry => entry.value), [0, 10, 20, 30]);
        assert.ok(parallelMax >= 2, `expected parallel overlap >= 2, got ${parallelMax}`);

        let serialActive = 0;
        let serialMax = 0;
        let serialOverlap = 0;
        const t1 = Date.now();
        const serialOut = await runParallelSteps(
            createStepContext({ directories: { root: '/tmp/bk-c2' }, concurrency: 'single-slot' }),
            Array.from({ length: taskCount }, (_, index) => ({
                key: `step-${index}`,
                stepNamespace: `bk:serial:step-${index}`,
                run: async () => {
                    serialActive += 1;
                    if (serialActive > serialMax) serialMax = serialActive;
                    if (serialActive > 1) serialOverlap += 1;
                    await delay(stepDelayMs);
                    serialActive -= 1;
                    return index * 10;
                },
            })),
            { scope: 'worldgen' },
        );
        const serialElapsed = Date.now() - t1;

        assert.equal(serialOut.results.every(entry => entry.ok), true);
        assert.equal(serialMax, 1);
        assert.equal(serialOverlap, 0);
        assert.ok(parallelElapsed < serialElapsed, `expected parallel (${parallelElapsed}ms) < serial (${serialElapsed}ms)`);
    });

    it('isolates durable-job providerScope namespaces across parallel calls (P3-01) and rejects duplicate namespaces', async () => {
        const root = tempDir('bk-p301-');
        try {
            const directories = { root };
            const accepted = acceptJob(directories, {
                owner: 'boxes-and-kitties',
                type: 'bk.turn',
                submissionKey: 'p301-test-1',
                intent: { campaignId: 'camp-1', turn: 1 },
            });
            setJobState(directories, accepted.job.id, 'running');
            const durableJob = { directories, job: accepted.job, signal: new AbortController().signal };
            const ctx = createStepContext({ directories, concurrency: 'parallel', durableJob });

            const scoped = withProviderScope(ctx);
            assert.ok(scoped.providerScope, 'expected createProviderScope token for durable job');

            const scopesSeen = new Set();
            const namespacesSeen = [];
            const { results } = await runParallelSteps(scoped, [
                {
                    key: 'narration',
                    stepNamespace: 'bk:turn-1:narration',
                    run: async taskContext => {
                        assert.equal(taskContext.providerScope, scoped.providerScope);
                        scopesSeen.add(taskContext.providerScope);
                        namespacesSeen.push(taskContext.stepNamespace);
                        return await providerStep(
                            { directories, job: accepted.job, signal: taskContext.signal, providerScope: taskContext.providerScope },
                            taskContext.stepNamespace,
                            async () => {
                                await delay(30);
                                return { text: 'narration-ok' };
                            },
                        );
                    },
                },
                {
                    key: 'choices',
                    stepNamespace: 'bk:turn-1:choices',
                    run: async taskContext => {
                        assert.equal(taskContext.providerScope, scoped.providerScope);
                        scopesSeen.add(taskContext.providerScope);
                        namespacesSeen.push(taskContext.stepNamespace);
                        return await providerStep(
                            { directories, job: accepted.job, signal: taskContext.signal, providerScope: taskContext.providerScope },
                            taskContext.stepNamespace,
                            async () => {
                                await delay(30);
                                return { text: 'choices-ok' };
                            },
                        );
                    },
                },
            ], { scope: 'turn' });

            const errors = results.filter(entry => !entry.ok).map(entry => `${entry.key}: ${entry.error?.message}`);
            assert.equal(results.every(entry => entry.ok), true, errors.join('; '));
            assert.equal(scopesSeen.size, 1, 'all parallel steps must share one providerScope');
            assert.deepEqual(new Set(namespacesSeen), new Set(['bk:turn-1:narration', 'bk:turn-1:choices']));

            await assert.rejects(
                () => runParallelSteps(scoped, [
                    { key: 'a', stepNamespace: 'bk:dup:step', run: async () => 'a' },
                    { key: 'b', stepNamespace: 'bk:dup:step', run: async () => 'b' },
                ]),
                /Duplicate stepNamespace/,
            );

            // Plain non-durable step context keeps jobContext omitted on generate() requests.
            const plainCalls = [];
            const plainCtx = createStepContext({ directories: { root }, concurrency: 'parallel' });
            await runBkModelStep(plainCtx, {
                module: turnNarrationModule,
                ctx: {
                    campaign: { id: 'c', title: 'T', tone: 'warm' },
                    world: { title: 'W', locations: [] },
                    persona: { name: 'Wren' },
                    gm: HOUSE_GMS.bella,
                    ruling: { action: 'Open the latch', line: 'Wren opens it.', outcome: 'success', roll: 5, target: 4, mustShow: ['Wren opens it.'] },
                    names: { pc: 'Wren' },
                    speakers: [],
                    speakerAliases: {},
                    template: 'Wren opens the latch.',
                },
                binding: { kind: 'active' },
                namespace: 'bk:plain',
                generate: async req => {
                    plainCalls.push(req);
                    return { text: '@narrate: Wren eases the brass latch open and finds dry twine curled neatly inside.' };
                },
            });
            assert.equal(plainCalls.length, 1);
            assert.equal('jobContext' in plainCalls[0], false);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('isolates sibling failures and timeouts without hanging or aborting healthy siblings (P3-02)', async () => {
        const { results } = await runParallelSteps(
            createStepContext({ directories: { root: '/tmp/bk-p302' }, concurrency: 'parallel' }),
            [
                {
                    key: 'healthy',
                    stepNamespace: 'bk:p302:healthy',
                    run: async () => {
                        await delay(25);
                        return 'done';
                    },
                },
                {
                    key: 'boom',
                    stepNamespace: 'bk:p302:boom',
                    run: async () => {
                        await delay(10);
                        throw new Error('simulated sibling crash');
                    },
                },
                {
                    key: 'slow',
                    stepNamespace: 'bk:p302:slow',
                    timeoutMs: 20,
                    run: async ({ signal }) => {
                        await new Promise((resolve, reject) => {
                            const timer = setTimeout(resolve, 500);
                            signal.addEventListener('abort', () => {
                                clearTimeout(timer);
                                reject(signal.reason || new Error('aborted'));
                            }, { once: true });
                        });
                        return 'late';
                    },
                },
            ],
            { scope: 'turn' },
        );

        assert.equal(results[0].ok, true);
        assert.equal(results[0].value, 'done');
        assert.equal(results[1].ok, false);
        assert.match(results[1].error.message, /simulated sibling crash/);
        assert.equal(results[2].ok, false);
        assert.equal(results[2].timedOut, true);

        // Fail-fast mode cancels siblings cleanly when abortSiblingsOnError is true.
        let siblingAborted = false;
        const { results: fastResults } = await runParallelSteps(
            createStepContext({ directories: { root: '/tmp/bk-p302-fast' }, concurrency: 'parallel' }),
            [
                {
                    key: 'fail-first',
                    stepNamespace: 'bk:p302-fast:a',
                    run: async () => {
                        await delay(10);
                        throw new Error('fatal');
                    },
                },
                {
                    key: 'waiter',
                    stepNamespace: 'bk:p302-fast:b',
                    run: async ({ signal }) => {
                        await new Promise((resolve, reject) => {
                            const timer = setTimeout(resolve, 400);
                            signal.addEventListener('abort', () => {
                                siblingAborted = true;
                                clearTimeout(timer);
                                reject(signal.reason || new Error('aborted'));
                            }, { once: true });
                        });
                    },
                },
            ],
            { scope: 'turn', abortSiblingsOnError: true },
        );
        assert.equal(fastResults[0].ok, false);
        assert.equal(fastResults[1].ok, false);
        assert.equal(siblingAborted, true);
    });

    it('parallelises careful turn narration + choices in parallel mode, serialises in single-slot, and never duplicates rolls on sibling failure', async t => {
        const account = makeAccount(t, 'bk-turn-conc-');
        const { game, template, loaded } = pendingTurn();
        const baseTurnCount = template.filter(e => e.type === 'turn.narrated').length;
        assert.equal(baseTurnCount, 1);

        // Parallel careful turn: narration and choices run concurrently after scene-plan.
        const multi = makeTrackedGenerate({ delayMs: 40 });
        const parallelOut = await narrateJobEvents({
            loaded,
            events: template,
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
            generate: multi.generate,
            orchestration: 'careful',
            jobContext: createStepContext({ directories: { root: account.root }, concurrency: 'parallel' }),
            at: game.at,
            game,
        });
        assert.ok(multi.stats().maxObserved >= 2, `expected parallel overlap in careful turn, got ${multi.stats().maxObserved}`);
        assert.equal(parallelOut.events.filter(e => e.type === 'turn.narrated').length, 1);
        assert.equal(parallelOut.events.find(e => e.type === 'turn.narrated')?.data?.source, 'model');
        assert.ok(parallelOut.events.find(e => e.type === 'choices.offered')?.data?.choices?.length >= 2);

        // Single-slot careful turn: strict 1-in-flight serialization, 0 HTTP 429 overlap errors.
        const single = makeTrackedGenerate({ delayMs: 20, strictSingleSlot: true });
        const singleOut = await narrateJobEvents({
            loaded,
            events: template,
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
            generate: single.generate,
            orchestration: 'careful',
            jobContext: createStepContext({ directories: { root: account.root }, concurrency: 'single-slot' }),
            at: game.at,
            game,
        });
        assert.equal(single.stats().maxObserved, 1);
        assert.equal(single.stats().overlapErrors, 0);
        assert.equal(singleOut.events.filter(e => e.type === 'turn.narrated').length, 1);
        assert.equal(singleOut.events.find(e => e.type === 'turn.narrated')?.data?.source, 'model');

        // Sibling failure isolation: choices call crashes while narration succeeds cleanly without duplicating turns or corrupting state.
        const partialFail = makeTrackedGenerate({
            delayMs: 25,
            replyFor: async req => {
                if (req.stepNamespace.endsWith(':scene-plan')) return PLAN_LINES;
                if (req.stepNamespace.endsWith(':choices')) throw new Error('choices provider crash');
                return ' The quay creaks under your boots as the plan unfolds just as the table decided, and the fog coils around the posts.';
            },
        });
        const isolatedOut = await narrateJobEvents({
            loaded,
            events: template,
            binding: { kind: 'profile', profileId: 'mock', fingerprint: 'f' },
            generate: partialFail.generate,
            orchestration: 'careful',
            jobContext: createStepContext({ directories: { root: account.root }, concurrency: 'parallel' }),
            at: game.at,
            game,
        });
        assert.equal(isolatedOut.events.filter(e => e.type === 'turn.narrated').length, 1);
        assert.equal(isolatedOut.events.find(e => e.type === 'turn.narrated')?.data?.source, 'model');
        const offeredEvent = isolatedOut.events.find(e => e.type === 'choices.offered');
        assert.ok(offeredEvent?.data?.choices?.length >= 2, 'choices must fall back to deterministic code cards');
        const committed = commitGame(loaded.state, isolatedOut.events, game);
        assert.equal(committed.turns.length, loaded.state.turns.length + 1);
    });

    it('respects parallel vs single-slot concurrency during worldgen fan-out and persists concurrency in service settings', async t => {
        const account = makeAccount(t, 'bk-wg-conc-');
        const multi = makeTrackedGenerate({ delayMs: 25 });
        await runWorldgen(
            createStepContext({ directories: { root: account.root }, concurrency: 'parallel' }),
            {
                input: { genreId: 'cosmic-horror', vibe: 'foggy docks', hook: 'Missing ferryman', lengthId: 'standard' },
                binding: { kind: 'active' },
                generate: multi.generate,
            },
        );
        assert.ok(multi.stats().maxObserved >= 2, `expected worldgen fan-out overlap >= 2, got ${multi.stats().maxObserved}`);

        const single = makeTrackedGenerate({ delayMs: 15, strictSingleSlot: true });
        await runWorldgen(
            createStepContext({ directories: { root: account.root }, concurrency: 'single-slot' }),
            {
                input: { genreId: 'cosmic-horror', vibe: 'foggy docks', hook: 'Missing ferryman', lengthId: 'standard' },
                binding: { kind: 'active' },
                generate: single.generate,
            },
        );
        assert.equal(single.stats().maxObserved, 1);
        assert.equal(single.stats().overlapErrors, 0);

        // Service settings validation and persistence.
        const initial = await getSettings(account.accountRoot);
        assert.equal(initial.values.concurrency, 'parallel');

        const updated = await putSettings(account.accountRoot, { revision: initial.revision, patch: { concurrency: 'single-slot' } });
        assert.equal(updated.values.concurrency, 'single-slot');
        assert.equal((await getSettings(account.accountRoot)).values.concurrency, 'single-slot');

        await assert.rejects(
            () => putSettings(account.accountRoot, { revision: updated.revision, patch: { concurrency: 'turbo' } }),
            err => err?.code === 'bad_concurrency',
        );
    });

    it('gives every accepted job its own id, even for one campaign id in two account roots or a retried attempt', async () => {
        const gates = new Map();
        const runner = createJobRunner({
            execute: job => new Promise((resolve, reject) => {
                gates.set(job.id, resolve);
                job.signal.addEventListener('abort', () => reject(job.signal.reason), { once: true });
            }),
        });
        const campaignId = 'abcdefghijklmnopqrst';
        const one = runner.accept({ key: `/one:${campaignId}`, kind: 'turn', root: '/one', id: campaignId });
        const two = runner.accept({ key: `/two:${campaignId}`, kind: 'turn', root: '/two', id: campaignId });
        assert.notEqual(one.id, two.id);
        assert.match(one.id, /^bkjob_/);
        assert.equal(one.campaignId, campaignId);
        assert.equal(two.campaignId, campaignId);
        assert.equal(runner.get(one.id), one);
        assert.equal(runner.get(two.id), two);
        await new Promise(resolve => setImmediate(resolve));

        // Cancelling one root leaves the same campaign id in the other root running.
        await runner.cancelCampaign(`/one:${campaignId}`, { reason: 'test', join: true });
        assert.equal(runner.isLive(one.id), false);
        assert.equal(runner.isLive(two.id), true);

        // A retry while the first attempt is still settling gets its own job, and the old one never detaches it.
        const key = `/two:${campaignId}:opening`;
        const first = runner.accept({ key, kind: 'opening', root: '/two', id: campaignId });
        await new Promise(resolve => setImmediate(resolve));
        runner.abort(key, 'skipped');
        const retry = runner.accept({ key, kind: 'opening', root: '/two', id: campaignId });
        assert.notEqual(retry.id, first.id);
        await new Promise(resolve => setImmediate(resolve));
        await first._settled;
        assert.equal(runner.liveFor(key)?.id, retry.id);
        gates.get(retry.id)();
        gates.get(two.id)();
        await runner.idle();
        assert.equal(runner.liveFor(key), null);
    });

    it('keeps only a bounded history of settled jobs', async () => {
        const runner = createJobRunner({ execute: async () => {} });
        for (let i = 0; i < 260; i += 1) {
            runner.accept({ key: `k${i}`, kind: 'worldgen', root: '/r', draftId: `d${i}` });
            if (i % 20 === 19) await runner.idle();
        }
        await runner.idle();
        assert.ok(runner.size() <= 200, `kept ${runner.size()} settled jobs`);
    });
});
