import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createSlotLimiter } from '../src/boxes-and-kitties/concurrency.js';
import { createJobRunner } from '../src/boxes-and-kitties/jobs.js';
import { BK_OUTPUT_FLOOR, createStepContext, runBkModelStep } from '../src/boxes-and-kitties/run-step.js';
import {
    beginCampaign,
    choose,
    getCampaign,
    setTable,
    skipNarration,
    testing,
} from '../src/boxes-and-kitties/service.js';
import {
    checkpointInputHash,
    clearCheckpoint,
    listCheckpointIds,
    patchCheckpoint,
    readCheckpoint,
    reconcileCheckpoint,
    writeCheckpoint,
} from '../src/boxes-and-kitties/store/checkpoints.js';
import { checkpointPath, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { recoverAccount } from '../src/boxes-and-kitties/store/recover.js';

function tempRoot(prefix = 'bk-wave1c-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    return {
        dir,
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

function fakeModule(id = 'beat') {
    return {
        id,
        maxTokens: 1024,
        buildMessages: () => ({ messages: [{ role: 'user', content: 'Narrate.' }] }),
        parse: text => ({ prose: text }),
        validate: parsed => ({ ok: true, value: parsed }),
        repairHint: () => 'Fix format.',
        fallback: () => ({ prose: 'Deterministic fallback.' }),
    };
}

describe('Boxes & Kitties Wave 1C: cancellable campaign work & durable checkpoints', () => {
    it('cancelCampaign aborts and joins all live jobs & abortables for one campaign without touching unrelated campaigns', async () => {
        let aStarted = false;
        let aCleaned = false;
        let bFinished = false;
        let aSignalAborted = false;
        let bSignalAborted = false;

        let resolveAStart;
        const aReady = new Promise(resolve => { resolveAStart = resolve; });
        let releaseB;
        const bGate = new Promise(resolve => { releaseB = resolve; });

        const runner = createJobRunner({
            execute: async job => {
                if (job.idTag === 'A') {
                    aStarted = true;
                    resolveAStart();
                    try {
                        await new Promise((_resolve, reject) => {
                            job.signal.addEventListener('abort', () => {
                                aSignalAborted = true;
                                reject(job.signal.reason || new Error('aborted'));
                            }, { once: true });
                        });
                    } finally {
                        aCleaned = true;
                    }
                } else {
                    await bGate;
                    bSignalAborted = job.signal.aborted;
                    bFinished = true;
                }
            },
        });

        const keyA = '/tmp/root:campA';
        const keyB = '/tmp/root:campB';
        runner.accept({ key: keyA, kind: 'turn', campaignKey: keyA, idTag: 'A' });
        runner.accept({ key: keyB, kind: 'turn', campaignKey: keyB, idTag: 'B' });

        // Also register an extra abortable (e.g. prefetch/free-action) under campaign A.
        const extraController = new AbortController();
        let extraAborted = false;
        const extraDone = new Promise(resolve => {
            extraController.signal.addEventListener('abort', () => {
                extraAborted = true;
                resolve();
            }, { once: true });
        });
        runner.registerAbortable(keyA, extraController, extraDone);

        await aReady;
        assert.equal(aStarted, true);
        assert.equal(runner.liveForCampaign(keyA).length, 1);
        assert.equal(runner.liveForCampaign(keyB).length, 1);

        const cancelRes = await runner.cancelCampaign(keyA, { reason: 'user_delete', fence: true, join: true });
        assert.equal(cancelRes.settled, true);
        assert.equal(cancelRes.timedOut, false);
        assert.equal(aSignalAborted, true);
        assert.equal(aCleaned, true);
        assert.equal(extraAborted, true);
        assert.equal(runner.liveForCampaign(keyA).length, 0);
        assert.equal(runner.isCampaignFenced(keyA), true);

        // Fenced campaign refuses new jobs.
        const refused = runner.accept({ key: `${keyA}:new`, kind: 'turn', campaignKey: keyA });
        assert.equal(refused, null);

        // Unrelated campaign B is untouched and completes cleanly.
        assert.equal(runner.isCampaignFenced(keyB), false);
        assert.equal(runner.liveForCampaign(keyB).length, 1);
        releaseB();
        await runner.idle();
        assert.equal(bFinished, true);
        assert.equal(bSignalAborted, false);
    });

    it('aborting a step releases concurrency limiter slots and never launches fallback profiles', async () => {
        const limiter = createSlotLimiter(1);
        const controller = new AbortController();
        const called = [];

        const stepCtx = createStepContext({
            signal: controller.signal,
            limiter,
            routes: {
                story: {
                    role: 'story',
                    offline: false,
                    candidates: [
                        { role: 'story', label: 'Primary', profileId: 'p1', binding: { kind: 'profile', profileId: 'p1' }, limits: { configured: 2048 } },
                        { role: 'story', label: 'Fallback', profileId: 'p2', binding: { kind: 'profile', profileId: 'p2' }, limits: { configured: 2048 } },
                    ],
                },
            },
        });

        await assert.rejects(
            () => runBkModelStep(stepCtx, {
                module: fakeModule('beat'),
                ctx: {},
                namespace: 'turn-1',
                generate: async ({ binding, signal, maxTokens }) => {
                    called.push(binding.profileId);
                    assert.ok(maxTokens >= BK_OUTPUT_FLOOR);
                    assert.equal(limiter.inFlight, 1);
                    return new Promise((_resolve, reject) => {
                        signal.addEventListener('abort', () => {
                            const err = new Error('cancelled');
                            err.name = 'AbortError';
                            reject(err);
                        }, { once: true });
                        setImmediate(() => controller.abort(new Error('user_cancelled')));
                    });
                },
            }),
            err => err.name === 'AbortError',
        );

        assert.deepEqual(called, ['p1']);
        assert.equal(limiter.inFlight, 0);
    });

    it('touch() refreshes idle timeout while finite total deadline still caps the job', async () => {
        let aborted = false;
        const runner = createJobRunner({
            stallTimeoutMs: 120,
            execute: async job => {
                const interval = setInterval(() => {
                    runner.touch(job.id);
                }, 30);
                try {
                    await new Promise((_resolve, reject) => {
                        job.signal.addEventListener('abort', () => {
                            aborted = true;
                            reject(job.signal.reason || new Error('deadline'));
                        }, { once: true });
                    });
                } finally {
                    clearInterval(interval);
                }
            },
        });

        const job = runner.accept({ key: 'k:deadline', kind: 'turn', campaignKey: 'k:deadline' });
        await runner.idle();
        assert.equal(aborted, true);
        assert.equal(job.timedOut, true);
        assert.equal(job.abortReason, 'deadline');
    });

    it('durable checkpoints write atomically, patch cleanly, recover from corrupt JSON, and never double-commit', () => {
        const tmp = tempRoot();
        try {
            const campId = 'camp234567abcdef2345';
            const hash = checkpointInputHash({ op: 'turn', seq: 4, choiceId: 'c1' });
            const saved = writeCheckpoint(tmp.dir, campId, {
                operation: 'turn',
                jobId: 'bkjob_1',
                baseSeq: 4,
                inputHash: hash,
                status: 'running',
                acceptedParts: { beat: { value: { prose: 'Hello.' }, source: 'model' } },
                progress: { step: 'beat', phase: 'done' },
                routeHistory: [{ role: 'story', step: 'beat', attempt: 1, usedFallback: false }],
            });
            assert.equal(saved.schema, 'bk.checkpoint/1');
            assert.equal(saved.baseSeq, 4);
            assert.deepEqual(listCheckpointIds(tmp.dir), [campId]);

            const patched = patchCheckpoint(tmp.dir, campId, {
                acceptedParts: { choices: { value: ['a', 'b'], source: 'model' } },
                progress: { step: 'choices', phase: 'done' },
            });
            assert.ok(patched.acceptedParts.beat);
            assert.ok(patched.acceptedParts.choices);

            // Reconcile when state is still waiting at baseSeq -> resumable.
            const resumable = reconcileCheckpoint(tmp.dir, campId, {
                status: 'active',
                phase: 'narrating',
                seq: 4,
            });
            assert.equal(resumable.action, 'resumable');
            assert.equal(resumable.checkpoint.baseSeq, 4);

            // Reconcile when canonical events already advanced past baseSeq -> discard, never double-commit!
            const committed = reconcileCheckpoint(tmp.dir, campId, {
                status: 'active',
                phase: 'awaiting-choice',
                seq: 5,
            });
            assert.equal(committed.action, 'discarded-committed');
            assert.equal(readCheckpoint(tmp.dir, campId), null);

            // Sealed/archived campaign also discards checkpoint cleanly.
            writeCheckpoint(tmp.dir, campId, { operation: 'ending', baseSeq: 10, status: 'running' });
            const sealed = reconcileCheckpoint(tmp.dir, campId, { status: 'archived', phase: 'sealed', seq: 10 });
            assert.equal(sealed.action, 'discarded-sealed');
            assert.equal(readCheckpoint(tmp.dir, campId), null);

            // Explicit clearCheckpoint removes the file cleanly and is idempotent.
            writeCheckpoint(tmp.dir, campId, { operation: 'turn', baseSeq: 9, status: 'running' });
            assert.ok(readCheckpoint(tmp.dir, campId));
            assert.equal(clearCheckpoint(tmp.dir, campId), true);
            assert.equal(readCheckpoint(tmp.dir, campId), null);
            assert.equal(clearCheckpoint(tmp.dir, campId), false);

            // Corrupt/torn checkpoint file is safely cleaned up without crashing reads.
            const badPath = checkpointPath(tmp.dir, campId);
            fs.mkdirSync(path.dirname(badPath), { recursive: true });
            fs.writeFileSync(badPath, '{not-valid-json', 'utf8');
            assert.equal(readCheckpoint(tmp.dir, campId), null);
            assert.equal(fs.existsSync(badPath), false);
        } finally {
            tmp.cleanup();
        }
    });

    it('recoverAccount cleans orphan checkpoints for deleted or unknown campaigns', () => {
        const tmp = tempRoot();
        try {
            const orphanId = 'orph234567abcdef2345';
            writeCheckpoint(tmp.dir, orphanId, { operation: 'turn', baseSeq: 1, status: 'running' });
            assert.deepEqual(listCheckpointIds(tmp.dir), [orphanId]);

            const report = recoverAccount(tmp.dir);
            assert.ok(Array.isArray(report.needsJob));
            assert.deepEqual(listCheckpointIds(tmp.dir), []);
        } finally {
            tmp.cleanup();
        }
    });

    it('service cancelCampaignWork aborts in-flight turn cleanly, leaves campaign state uncorrupted, and allows skip/resume', async () => {
        const tmp = tempRoot();
        testing.restart();
        try {
            let resolveModelEntered;
            const modelEntered = new Promise(resolve => { resolveModelEntered = resolve; });
            let modelAborted = false;

            const created = await beginCampaign(tmp.dir, {
                scenarioId: 'crown-of-thistles',
                tier: 'housecat',
                length: 'short',
                gmId: 'beau',
                character: { archetype: 'scout', name: 'Pip' },
                useArtPacks: false,
            });
            const id = created.body?.campaign?.id ?? created.campaign?.id ?? created.id;
            await testing.idle();

            const viewBefore = await getCampaign(tmp.dir, id);
            const offered = viewBefore.state.choices?.offered ?? viewBefore.state.choices ?? [];
            const firstChoice = offered[0];
            assert.ok(firstChoice, 'campaign should have an opening choice');

            testing.setNarrator({
                binding: { kind: 'active', backend: 'chat' },
                generate: ({ signal }) => new Promise((_resolve, reject) => {
                    resolveModelEntered?.();
                    resolveModelEntered = null;
                    signal.addEventListener('abort', () => {
                        modelAborted = true;
                        const err = new Error('cancelled');
                        err.name = 'AbortError';
                        reject(err);
                    }, { once: true });
                }),
            });

            await choose(tmp.dir, id, { seq: viewBefore.state.seq, choiceId: firstChoice.id });
            await modelEntered;

            // Cancel + fence while model call is in flight.
            const cancelled = await testing.cancelCampaignWork(tmp.dir, id, {
                reason: 'test_cancel',
                fence: true,
                join: true,
                clearPendingCheckpoint: false,
            });
            assert.equal(cancelled.settled, true);
            assert.equal(modelAborted, true);

            // Campaign state must remain cleanly loadable with zero corruption.
            testing.unfenceCampaignWork(tmp.dir, id);
            testing.setNarrator(null);
            const afterAbort = await getCampaign(tmp.dir, id);
            assert.equal(afterAbort.campaign?.id ?? afterAbort.id, id);

            // Skipping narration cleanly finishes the pending turn and removes any checkpoint.
            const skipped = await skipNarration(tmp.dir, id);
            const skippedSeq = skipped?.body?.state?.seq ?? skipped?.state?.seq ?? 0;
            assert.ok(skippedSeq >= viewBefore.state.seq);
            assert.equal(testing.readCheckpoint(tmp.dir, id), null);
        } finally {
            testing.setNarrator(null);
            testing.restart();
            tmp.cleanup();
        }
    });

    it('a second restart after a table save keeps the accepted parts of the interrupted turn', async () => {
        const tmp = tempRoot();
        testing.restart();
        try {
            let entered = null;
            let calls = 0;
            testing.setNarrator({
                binding: { kind: 'active', backend: 'chat' },
                generate: ({ signal }) => new Promise((_resolve, reject) => {
                    calls += 1;
                    entered?.();
                    signal.addEventListener('abort', () => {
                        const err = new Error('cancelled');
                        err.name = 'AbortError';
                        reject(err);
                    }, { once: true });
                }),
            });
            const waitForCall = () => new Promise(resolve => { entered = resolve; });
            const created = await beginCampaign(tmp.dir, {
                scenarioId: 'crown-of-thistles', tier: 'housecat', length: 'short', character: { archetype: 'scout', name: 'Pip' }, useArtPacks: false,
            });
            const id = created.body.campaign.id;
            await skipNarration(tmp.dir, id);
            await testing.idle();
            const view = await getCampaign(tmp.dir, id);

            let called = waitForCall();
            await choose(tmp.dir, id, { seq: view.state.seq, choiceId: view.state.choices.offered[0].id });
            await called;
            const bkRoot = featureRoot(tmp.dir);
            const first = readCheckpoint(bkRoot, id);
            assert.ok(first, 'the turn wrote its checkpoint');
            const baseSeq = first.baseSeq;
            patchCheckpoint(bkRoot, id, { acceptedParts: { paid: { value: { prose: 'Already paid for.' }, source: 'model' } } });
            await setTable(tmp.dir, id, { seq: baseSeq, writeForPlayer: true });

            for (let restart = 1; restart <= 2; restart += 1) {
                testing.restart();
                called = waitForCall();
                await getCampaign(tmp.dir, id);
                await called;
                const checkpoint = readCheckpoint(bkRoot, id);
                assert.equal(checkpoint.baseSeq, baseSeq, `restart ${restart} keeps the sequence its hash was made from`);
                assert.deepEqual(checkpoint.acceptedParts.paid, { value: { prose: 'Already paid for.' }, source: 'model' }, `restart ${restart} keeps the accepted part`);
            }
            assert.ok(calls >= 3);
        } finally {
            testing.setNarrator(null);
            testing.restart();
            tmp.cleanup();
        }
    });

    it('an interrupted opening resumes once after a restart, and a handled failure leaves no running checkpoint', async () => {
        const tmp = tempRoot();
        testing.restart();
        try {
            let entered = null;
            let openingCalls = 0;
            testing.setNarrator({
                binding: { kind: 'active', backend: 'chat' },
                generate: ({ signal }) => new Promise((_resolve, reject) => {
                    openingCalls += 1;
                    entered?.();
                    signal.addEventListener('abort', () => {
                        const err = new Error('cancelled');
                        err.name = 'AbortError';
                        reject(err);
                    }, { once: true });
                }),
            });
            let called = new Promise(resolve => { entered = resolve; });
            const created = await beginCampaign(tmp.dir, {
                scenarioId: 'crown-of-thistles', tier: 'housecat', length: 'short', character: { archetype: 'scout', name: 'Pip' }, useArtPacks: false,
            });
            const id = created.body.campaign.id;
            await called;
            const bkRoot = featureRoot(tmp.dir);
            assert.equal(readCheckpoint(bkRoot, id)?.operation, 'opening');

            testing.restart();
            const before = openingCalls;
            called = new Promise(resolve => { entered = resolve; });
            const reopened = await getCampaign(tmp.dir, id);
            await called;
            assert.ok(openingCalls > before, 'the opening was asked for again');
            assert.equal(reopened.storyteller.openingPending, true);

            // A provider that fails is a handled failure: the template stays and the checkpoint goes.
            testing.restart();
            testing.setNarrator({
                binding: { kind: 'active', backend: 'chat' },
                generate: async () => {
                    const err = new Error('provider down');
                    err.status = 502;
                    throw err;
                },
            });
            await getCampaign(tmp.dir, id);
            await testing.idle();
            const settled = await getCampaign(tmp.dir, id);
            assert.equal(settled.storyteller.openingPending, false);
            assert.equal(readCheckpoint(bkRoot, id), null);
        } finally {
            testing.setNarrator(null);
            testing.restart();
            tmp.cleanup();
        }
    });
});
