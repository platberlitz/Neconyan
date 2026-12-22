/* eslint playwright/expect-expect: off -- These checks use node:assert. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { continueState, forkState, pendingReviewHolds, putRecord, refKey, sourceRead, validateRecord } = await import('../src/mewmory/core.js');
const { planPreservedMessageHiding } = await import('../src/mewmory/hiding.js');
const { defaultConfig, readConfig, saveConfig } = await import('../src/mewmory/models.js');
const { reviewInspection } = await import('../src/mewmory/pending-review.js');
const { prepareMewmoryPrompt } = await import('../src/mewmory/prepare.js');
const { admitReviewAttempt, pendingCounts, pendingSources, processBatch, processingVersion } = await import('../src/mewmory/processing.js');
const { loadCurrentState } = await import('../src/mewmory/sources.js');
const { recordSpend } = await import('../src/mewmory/spend.js');
const { chatPath, mutateState, readState, writeJson } = await import('../src/mewmory/store.js');
const { dismissPendingReview, scanProcessing, startPendingReview, startProcessing, waitForPendingReview, waitForProcessing } = await import('../src/mewmory/worker.js');
const { heldReviewWrite, restorePendingReviewVisibility } = await import('../src/mewmory/visibility.js');

const empty = { records: [], interviews: [], activeNpcIds: [] };
const model = value => ({ value, usage: { role: 'extractor', input: 5, output: 3 } });
const surveyor = 'Nayuta is the surveyor.';
const compass = 'Nayuta wears a brass compass.';
const target = 'npc:nayuta';
const intro = {
    id: target, kind: 'entity', entityId: target, isCharacter: true, name: 'Nayuta', claims: [
        { field: 'name', value: 'Nayuta', quote: surveyor },
        { field: 'text', value: surveyor, quote: surveyor },
        { field: 'appearance', value: compass },
    ],
};
const repaired = { ...empty, records: [{ id: target, kind: 'entity', claims: [{ field: 'appearance', value: compass, quote: compass }] }] };
const initial = async () => model({ ...empty, records: [intro], activeNpcIds: [target] });

function deferredModel(value) {
    let arrive;
    let complete;
    const arrived = new Promise(resolve => { arrive = resolve; });
    const result = new Promise(resolve => { complete = resolve; });
    let requests = 0;
    return {
        arrived, finish: () => complete(model(value)), get requests() { return requests; },
        call: async (_directories, _config, _role, _contract, input, options) => {
            options.beforeDispatch();
            requests++;
            arrive(input);
            return result;
        },
    };
}

async function fixture(t, { group = false, autoUpdate = true, dailyTokenLimit = 0 } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mewmory-review-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const directories = Object.fromEntries(['chats', 'groupChats', 'groups', 'worlds', 'characters', 'files']
        .map(name => [name, path.join(root, name)]));
    directories.root = root;
    for (const directory of Object.values(directories)) fs.mkdirSync(directory, { recursive: true });
    const locator = { chat: 'Crossing', avatar: group ? '' : 'Nova.png', group };
    const filename = chatPath(directories, locator);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    writeJson(path.join(root, 'settings.json'), {});
    const groupFile = path.join(directories.groups, 'one.json');
    if (group) writeJson(groupFile, { id: 'one', chat_id: locator.chat, members: ['Nova.png', 'Nayuta.png'] });
    const metadata = {};
    const audience = group ? { group_scene: { present: ['Nova.png', 'Nayuta.png'], whisper_to: ['Nova.png'] } } : {};
    const rows = Array.from({ length: 4 }, (_, index) => ({
        name: 'Nova', send_date: 'message-' + index, mewmory_id: 'm-' + index, extra: structuredClone(audience),
        mes: index === 0 ? surveyor : index === 1 ? compass : 'The lamp had grown dimmer with every passing hour.',
    }));
    const saveChat = () => fs.writeFileSync(filename, [{ chat_metadata: metadata }, ...rows].map(row => JSON.stringify(row)).join('\n'));
    saveChat();
    const config = defaultConfig();
    Object.assign(config, { autoUpdate, dailyTokenLimit, writerTokenizer: 'cl100k_base', recentMessages: 2, historyBatchMessages: 1,
        historyMode: 'messages' });
    Object.assign(config.roles.extractor, { enabled: true, endpoint: 'http://127.0.0.1:1234/v1', model: 'facts' });
    saveConfig(directories, config);
    await loadCurrentState(directories, locator);
    mutateState(directories, locator, state => { state.enabled = true; });
    return { directories, locator, rows, metadata, groupFile, saveChat, config: readConfig(directories) };
}

const pending = state => reviewInspection(state, defaultConfig()).pendingReviews;

async function anotherChat({ directories, locator, rows }, name, mtime) {
    const other = { ...locator, chat: name };
    const filename = chatPath(directories, other);
    fs.writeFileSync(filename, [{ chat_metadata: {} }, ...rows].map(row => JSON.stringify(row)).join('\n'));
    fs.utimesSync(filename, mtime, mtime);
    await loadCurrentState(directories, other);
    mutateState(directories, other, state => { state.enabled = true; });
    return other;
}

test('a clean empty update advances once, and malformed record lists leave the messages unread', async t => {
    for (const malformed of [{}, { records: {} }]) {
        const { directories, locator } = await fixture(t);
        await assert.rejects(processBatch(directories, locator, {}, async () => model(malformed)), { status: 502 });
        const state = readState(directories, locator);
        assert.equal(Object.keys(state.coverage).length, 0);
        assert.equal(state.jobs.at(-1).status, 'failed');
        assert.deepEqual(pending(state), []);
    }
    const { directories, locator } = await fixture(t);
    let calls = 0;
    const call = async () => { calls++; return model(empty); };
    await processBatch(directories, locator, { checkpoint: true }, call);
    await scanProcessing(directories, call);
    assert.equal(calls, 1);
    const state = readState(directories, locator);
    assert.ok(state.timeline.every(ref => sourceRead(state.coverage, ref)));
    assert.deepEqual(pending(state), []);
});

test('changes to extraction settings reject an admitted response until the update runs under the new policy', async t => {
    for (const { checkpoint, change, instruction } of [
        { checkpoint: false, change: { extractionFocus: 'compact' }, instruction: 'Extraction focus: KEY MILESTONES ONLY.' },
        { checkpoint: true, change: { extractionInstructions: 'Record every inventory item.' }, instruction: 'Additional memory instructions: Record every inventory item.' },
    ]) {
        const { directories, locator, config } = await fixture(t, { autoUpdate: false });
        const mode = checkpoint ? 'preservation_checkpoint' : 'live_update';
        const eventId = 'event:lamplight';
        const output = input => {
            const { id, revision, text } = input.sources.find(source => source.type === 'chat' && source.text.includes('lamp'));
            return model({ ...empty, records: [{ id: eventId, kind: 'event', text, refs: [{ id, revision }] }] });
        };
        let calls = 0;
        await assert.rejects(processBatch(directories, locator, { checkpoint }, async (_directories, _config, _role, contract, input, options) => {
            assert.equal(input.mode, mode);
            assert.ok(!contract.includes(instruction));
            options.beforeDispatch();
            calls++;
            saveConfig(directories, { ...readConfig(directories), ...change });
            return output(input);
        }), { status: 409 });
        assert.equal(calls, 1);
        assert.equal(processingVersion(readConfig(directories)), processingVersion(config));
        const rejected = readState(directories, locator);
        assert.deepEqual(rejected.records, []);
        assert.deepEqual(rejected.coverage, {});
        assert.deepEqual(rejected.checkpoints, {});
        assert.equal(rejected.checkpointContent, undefined);
        assert.equal(rejected.jobs.at(-1).status, 'failed');

        const saved = await processBatch(directories, locator, { checkpoint }, async (_directories, _config, _role, contract, input) => {
            assert.equal(input.mode, mode);
            assert.ok(contract.includes(instruction));
            calls++;
            return output(input);
        });
        assert.equal(calls, 2);
        assert.equal(saved.jobs.at(-1).status, 'complete');
        assert.equal(saved.records.find(record => record.id === eventId)?.text, 'The lamp had grown dimmer with every passing hour.');
        assert.ok(saved.timeline.every(ref => sourceRead(saved.coverage, ref)));
        assert.ok(saved.timeline.every(ref => sourceRead(saved.checkpoints, ref) === checkpoint));
        assert.deepEqual(pendingSources(saved, readConfig(directories), { checkpoint }), []);
    }
});

test('one background repair and a distinct checkpoint let both catch-up modes keep review evidence', async t => {
    const { directories, locator, rows, config } = await fixture(t);
    const admitted = await processBatch(directories, locator, {}, initial);
    const [item] = pending(admitted);
    assert.equal(pending(admitted).length, 1);
    assert.equal(admitted.records.find(record => record.id === target).appearance, '');
    const repair = deferredModel(repaired);
    // Use independent replies for the pending repair and the preservation review.
    let checkpointCalls = 0;
    const call = async (...args) => {
        const input = args[4];
        if (input.mode === 'targeted_repair') return repair.call(...args);
        assert.equal(input.mode, 'preservation_checkpoint');
        checkpointCalls++;
        const source = input.sources.filter(source => source.type === 'chat').at(-1);
        return model({ ...empty, records: [intro, { id: 'event:lamplight', kind: 'event',
            text: 'The lamp gradually grew dimmer.', refs: [{ id: source.id, revision: source.revision }] }] });
    };
    // With no ordinary work outstanding, the existing worker dispatches the one queued repair.
    saveConfig(directories, { ...config, excludeHistory: false });
    await scanProcessing(directories, call);
    const payload = await repair.arrived;
    assert.equal(payload.pendingClaims.length, 1);
    assert.equal(payload.pendingClaims[0].claim.value, compass);
    for (const historyCatchUp of ['reply', 'wait']) {
        saveConfig(directories, { ...readConfig(directories), excludeHistory: true, historyCatchUp });
        const result = await prepareMewmoryPrompt(directories, {
            locator, history: rows.map((row, index) => ({ index, text: row.mes })),
        }, undefined, { scheduleBackground: false });
        assert.equal(result.waiting, undefined);
        assert.ok(!result.excludedIndices.includes(0));
        assert.ok(!result.excludedIndices.includes(1));
    }
    assert.deepEqual(planPreservedMessageHiding([{ chat_metadata: {} }, ...rows], readState(directories, locator), config, []), []);
    const checked = await processBatch(directories, locator, { checkpoint: true }, call);
    assert.ok(checked.timeline.every(ref => sourceRead(checked.checkpoints, ref)));
    assert.equal(checkpointCalls, 1);
    assert.equal(checked.records.find(record => record.id === 'event:lamplight').text, 'The lamp gradually grew dimmer.');
    assert.deepEqual(pending(checked).map(current => current.id), [item.id]);
    assert.ok(pendingReviewHolds(checked).has(refKey(checked.timeline[1])));
    assert.equal(repair.requests, 1);
    repair.finish();
    const saved = await waitForPendingReview(directories, locator);
    assert.equal(saved.records.find(record => record.id === target).appearance, compass);
    assert.equal(saved.records.find(record => record.id === target).text, surveyor);
    assert.equal(pending(saved).length, 0);
    assert.equal(pendingReviewHolds(saved).size, 0);
    assert.equal(saved.reviewOutcomes.at(-1).status, 'saved');
    assert.deepEqual(planPreservedMessageHiding([{ chat_metadata: {} }, ...rows], saved, config, []), [0, 1]);
    await scanProcessing(directories, call);
    assert.equal(repair.requests, 1);
});

test('empty repairs stay open, concurrent retries join, and dismissal defeats late results', async t => {
    const { directories, locator } = await fixture(t, { autoUpdate: false });
    const admitted = await processBatch(directories, locator, {}, initial);
    const [{ id }] = pending(admitted);
    let calls = 0;
    const call = async () => { calls++; return model(empty); };
    await scanProcessing(directories, call);
    assert.equal(calls, 0, 'auto-update is off');
    await startPendingReview(directories, locator, { id }, call);
    const stillOpen = await waitForPendingReview(directories, locator);
    assert.equal(calls, 1);
    assert.equal(pending(stillOpen)[0].status, 'pending');
    assert.equal(pending(stillOpen)[0].attempts, 1);
    const late = deferredModel(repaired);
    await Promise.all([startPendingReview(directories, locator, { id }, late.call), startPendingReview(directories, locator, { id }, late.call)]);
    await late.arrived;
    assert.equal(late.requests, 1);
    const dismissed = await dismissPendingReview(directories, locator, id);
    assert.deepEqual(pending(dismissed), []);
    assert.equal(dismissed.reviewOutcomes.at(-1).status, 'dismissed');
    late.finish();
    const final = await waitForPendingReview(directories, locator);
    assert.equal(final.records.find(record => record.id === target).appearance, '');
    assert.equal(final.reviewOutcomes.at(-1).status, 'dismissed');
    assert.equal(pendingReviewHolds(final).size, 0);
});

test('an interrupted automatic attempt survives restart as manual work and honours the daily cap', async t => {
    const { directories, locator, config } = await fixture(t, { dailyTokenLimit: 10 });
    const clean = await processBatch(directories, locator, { checkpoint: true }, initial);
    const [item] = pending(clean);
    const attempt = admitReviewAttempt(directories, locator, clean, config, { id: clean.reviewBatches[0].id, automatic: true });
    assert.ok(attempt.attemptId);
    let calls = 0;
    const call = async () => { calls++; return model(repaired); };
    await scanProcessing(directories, call);
    const restarted = await waitForPendingReview(directories, locator);
    assert.equal(calls, 0);
    assert.equal(pending(restarted)[0].id, item.id);
    assert.equal(pending(restarted)[0].status, 'pending');
    assert.equal(pending(restarted)[0].attempts, 1);
    recordSpend(directories, { role: 'extractor', input: 10, output: 1 });
    await assert.rejects(startPendingReview(directories, locator, { id: item.id }, call), { status: 429 });
    assert.equal(calls, 0);
});

test('a source change at dispatch prevents the remote request and pending work survives rolling job history', async t => {
    const { directories, locator, rows, saveChat } = await fixture(t, { autoUpdate: false });
    const state = await processBatch(directories, locator, {}, initial);
    const [item] = pending(state);
    const rolled = mutateState(directories, locator, current => {
        current.jobs = Array.from({ length: 40 }, (_, index) => ({ id: 'new-' + index, status: 'complete' }));
    }, state.revision);
    assert.equal(pending(rolled)[0].id, item.id);
    let arrived;
    let resume;
    const waiting = new Promise(resolve => { arrived = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    let sent = 0;
    await startPendingReview(directories, locator, { id: item.id }, async (_directories, _config, _role, _contract, _input, options) => {
        arrived();
        await paused;
        options.beforeDispatch();
        sent++;
        return model(repaired);
    });
    await waiting;
    rows[1].mes = 'The author revised this passage.';
    saveChat();
    resume();
    const result = await waitForPendingReview(directories, locator);
    assert.equal(sent, 0);
    assert.equal(pending(result).length, 0);
    assert.equal(result.reviewOutcomes.at(-1).status, 'source_changed');
});

test('an automatic repair follows the active saved chat and shares existing worker capacity', async t => {
    const f = await fixture(t);
    const { directories, locator } = f;
    const state = await processBatch(directories, locator, { checkpoint: true }, initial);
    const [item] = pending(state);
    const batchId = state.reviewBatches[0].id;
    const previous = new Date(Date.now() - 60_000);
    const first = await anotherChat(f, 'Previous', previous);
    const second = await anotherChat(f, 'Earlier', previous);
    let finishRead;
    const blockedRead = new Promise(resolve => { finishRead = resolve; });
    await startProcessing(directories, first, {}, async () => blockedRead);
    await startProcessing(directories, second, {}, async () => blockedRead);
    let sent = 0;
    const shouldWait = await startPendingReview(directories, locator, { id: batchId, automatic: true }, async () => {
        sent++;
        return model(repaired);
    });
    assert.equal(pending(shouldWait)[0].attempts, 0, 'the two active workers exhaust the account’s automatic slots');
    finishRead(model(empty));
    await waitForProcessing(directories, first);
    await waitForProcessing(directories, second);
    assert.equal(sent, 0);

    let arrive;
    let resume;
    const waiting = new Promise(resolve => { arrive = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    await startPendingReview(directories, locator, { id: batchId, automatic: true },
        async (_directories, _config, _role, _contract, _input, options) => {
            arrive();
            await paused;
            options.beforeDispatch();
            sent++;
            return model(repaired);
        });
    await waiting;
    await anotherChat(f, 'Current', new Date(Date.now() + 60_000));
    resume();
    const stopped = await waitForPendingReview(directories, locator);
    assert.equal(sent, 0);
    assert.equal(pending(stopped)[0].status, 'pending');
    await startPendingReview(directories, locator, { id: item.id }, async () => { sent++; return model(repaired); });
    const retried = await waitForPendingReview(directories, locator);
    assert.equal(sent, 1, 'an explicit retry is still allowed for the other chat');
    assert.equal(pending(retried).length, 0);
});

test('source changes purge retry prose and stop late repairs across an audience, edit and branch boundary', async t => {
    for (const change of ['listeners', 'group start', 'membership', 'delete', 'off record', 'exclude', 'memory edit', 'focus', 'instructions']) {
        const { directories, locator, rows, metadata, groupFile, saveChat, config } = await fixture(t, { group: true, autoUpdate: false });
        const admitted = await processBatch(directories, locator, {}, initial);
        const [{ id }] = pending(admitted);
        assert.deepEqual(pending(forkState(admitted, { ...locator, chat: 'Fork' }, rows.length - 1, rows)), []);
        assert.deepEqual(pending(continueState(admitted, { ...locator, chat: 'Continue' }, [])), []);
        const repair = deferredModel(repaired);
        await startPendingReview(directories, locator, { id }, repair.call);
        await repair.arrived;
        const ref = admitted.timeline[1];
        if (change === 'listeners') {
            rows[1].extra.group_scene.whisper_to = ['Nayuta.png'];
            saveChat();
        } else if (change === 'group start') {
            metadata.group_scene = { heard_from: 2 };
            saveChat();
        } else if (change === 'membership') {
            writeJson(groupFile, { id: 'one', chat_id: locator.chat, members: ['Nayuta.png'] });
        } else if (change === 'delete') {
            rows.splice(1, 1);
            saveChat();
        } else if (change === 'off record') {
            rows[1].extra.mewmoryExclude = true;
            saveChat();
        } else if (change === 'exclude') {
            mutateState(directories, locator, state => { state.excludedSources.push(ref.id); });
        } else if (change === 'memory edit') {
            mutateState(directories, locator, state => {
                const record = state.records.find(record => record.id === target);
                putRecord(state, validateRecord(state, { ...record, text: surveyor + ' The author reviewed this.' }));
            });
        } else if (change === 'focus') {
            saveConfig(directories, { ...config, extractionFocus: 'compact' });
        } else {
            saveConfig(directories, { ...config, extractionInstructions: 'Record every inventory item.' });
        }
        repair.finish();
        const final = await waitForPendingReview(directories, locator);
        if (change === 'listeners') assert.equal(final.timeline[1].revision, ref.revision);
        assert.deepEqual(pending(final), [], change);
        assert.equal(final.reviewOutcomes.at(-1).status, 'source_changed', change);
        assert.equal(pendingReviewHolds(final).size, 0, change);
        assert.notEqual(final.records.find(record => record.id === target)?.appearance, compass, change);
        assert.doesNotMatch(JSON.stringify([final.reviewBatches, final.reviewOutcomes]), /compass/i, change);
    }
});

test('earlier skips offer only current eligible source revisions and retain old coverage', async t => {
    const { directories, locator, config } = await fixture(t, { autoUpdate: false });
    const state = await processBatch(directories, locator, {}, async () => model(empty));
    const saved = mutateState(directories, locator, current => {
        current.jobs.push({ id: 'old', status: 'complete', skipped: 1, skippedReasons: ['Source references must be a list.'], from: 0, through: 1 });
    }, state.revision);
    const [legacy] = reviewInspection(saved, config).legacyReviews;
    assert.deepEqual(legacy.sourceRefs, saved.timeline.slice(0, 2));
    await assert.rejects(startPendingReview(directories, locator, { id: legacy.id, reviewedRefs: [] }, initial), { status: 409 });
    await startPendingReview(directories, locator, { id: legacy.id, reviewedRefs: legacy.sourceRefs }, async (_a, _b, _c, _d, input) => {
        assert.equal(input.mode, 'live_update');
        assert.deepEqual(input.sources.filter(source => source.type === 'chat').map(({ id, revision }) => ({ id, revision })), legacy.sourceRefs);
        return model(empty);
    });
    const finished = await waitForPendingReview(directories, locator);
    assert.deepEqual(finished.coverage, saved.coverage);
    assert.deepEqual(reviewInspection(finished, config).legacyReviews, []);
});

test('jobs saved with the old or new review marker are not offered as earlier skips', async t => {
    const { directories, locator, config } = await fixture(t, { autoUpdate: false });
    const state = await processBatch(directories, locator, {}, async () => model(empty));
    const skipped = { status: 'complete', skipped: 1, skippedReasons: ['Source references must be a list.'], from: 0, through: 1 };
    const saved = mutateState(directories, locator, current => {
        current.jobs.push({ ...skipped, id: 'unmarked' }, { ...skipped, id: 'before', reviewLedger: true }, { ...skipped, id: 'after', reviewLog: true });
    }, state.revision);
    assert.deepEqual(reviewInspection(saved, config).legacyReviews.map(review => review.id), ['legacy:unmarked']);
});

test('an explicit checkpoint checks its content policy and the current group audience', async t => {
    const { directories, locator, config, rows, saveChat } = await fixture(t, { group: true, autoUpdate: false });
    let calls = 0;
    const call = async () => { calls++; return model(empty); };
    const initial = await processBatch(directories, locator, { checkpoint: true }, call);
    assert.deepEqual(pendingSources(initial, config, { checkpoint: true }), []);
    const selector = structuredClone(config);
    Object.assign(selector.roles.selector, { enabled: true, endpoint: 'http://127.0.0.1:1234/v1',
        model: 'typesafe/jev-1.14', decisionMode: 'decision', decisionThreshold: 0.5 });
    assert.equal(processingVersion(selector), processingVersion(config));
    assert.deepEqual(pendingSources(initial, selector, { checkpoint: true }), []);
    const legacy = mutateState(directories, locator, state => { delete state.checkpointContent; });
    assert.equal(pendingSources(legacy, config, { checkpoint: true }).length, rows.length, 'the default policy is also unknown');
    for (const next of [
        { ...config, extractionFocus: 'compact' },
        { ...config, extractionFocus: 'every' },
        { ...config, extractionInstructions: 'Record every inventory item.' },
        { ...selector, extractionFocus: 'every', extractionInstructions: 'Record every inventory item.' },
    ]) {
        assert.equal(processingVersion(next), processingVersion(config));
        assert.deepEqual(pendingSources(initial, next), []);
        assert.deepEqual(pendingSources(legacy, next), []);
        assert.deepEqual(pendingSources(legacy, next, { checkpoint: true, unreadOnly: true }), []);
        assert.equal(pendingSources(legacy, next, { checkpoint: true }).length, rows.length);
        assert.equal(pendingSources(initial, next, { checkpoint: true }).length, rows.length);
        assert.deepEqual(pendingSources(initial, next, { checkpoint: true, unreadOnly: true }), []);
        assert.deepEqual(pendingCounts(initial, next), { unread: 0, checkpointUnread: 0, rereadPending: 0 });
        assert.equal(pendingCounts(initial, next, { followCheckpoints: true }).rereadPending, rows.length);
        assert.deepEqual(pendingCounts(legacy, next, { followCheckpoints: true }),
            { unread: 0, checkpointUnread: 0, rereadPending: rows.length });
    }
    const next = saveConfig(directories, { ...selector, autoUpdate: true, historyCatchUp: 'wait',
        extractionFocus: 'every', extractionInstructions: 'Record every inventory item.' });
    await scanProcessing(directories, call);
    await waitForProcessing(directories, locator);
    assert.equal(calls, 1, 'legacy checkpoints do not trigger an automatic update');
    assert.deepEqual(planPreservedMessageHiding([{ chat_metadata: {} }, ...rows], legacy, next, []), [0, 1]);
    const prepared = await prepareMewmoryPrompt(directories, {
        locator, history: rows.map((row, index) => ({ index, text: row.mes })),
    }, undefined, { scheduleBackground: false });
    assert.equal(prepared.waiting, undefined, 'writer catch-up can proceed with the legacy progress');
    assert.deepEqual(prepared.excludedIndices, [0, 1]);
    const rerun = await processBatch(directories, locator, { checkpoint: true }, call);
    assert.equal(calls, 2, 'an explicit checkpoint establishes the content policy');
    assert.deepEqual(rerun.coverage, initial.coverage, 'a preservation review writes the same published marks');
    assert.deepEqual(rerun.checkpoints, initial.checkpoints);
    assert.deepEqual(pendingSources(rerun, next, { checkpoint: true }), []);
    assert.notEqual(rerun.jobs.at(-1).id, initial.jobs.at(-1).id);
    const reused = await processBatch(directories, locator, { checkpoint: true }, call);
    assert.equal(calls, 2, 'identical preservation work is reused');
    assert.deepEqual(reused.checkpointContent, rerun.checkpointContent);
    rows[0].extra.group_scene.whisper_to = ['Nayuta.png'];
    saveChat();
    const changed = await loadCurrentState(directories, locator);
    assert.equal(changed.timeline[0].revision, initial.timeline[0].revision);
    assert.equal(pendingSources(changed, next, { checkpoint: true }).length, rows.length);
    assert.deepEqual(pendingSources(changed, next, { checkpoint: true, unreadOnly: true }), []);
    assert.deepEqual(changed.coverage, initial.coverage);
});

test('a review leaves the saved chat alone until a page asks, then reopens only eligible Mewmory hides', async t => {
    const { fixture: protectedFixture } = await import('./roleplay-transactions-fixture.js');
    const { readRoleplayChat } = await import('../src/generation/roleplay-source.js');
    const saved = protectedFixture(t, false, 'mewmory-review-visibility');
    const { directories } = saved.scope;
    const { locator } = saved;
    Object.assign(saved.records[1], { mes: surveyor + ' ' + compass, is_system: true,
        extra: { ...saved.records[1].extra, mewmoryKeepHidden: true } });
    Object.assign(saved.records[2], { is_system: true, extra: { manual: true } });
    fs.writeFileSync(saved.filename, saved.records.map(row => JSON.stringify(row)).join('\n'));
    const config = defaultConfig();
    Object.assign(config, { autoUpdate: false, writerTokenizer: 'cl100k_base' });
    Object.assign(config.roles.extractor, { enabled: true, endpoint: 'http://127.0.0.1:1234/v1', model: 'facts' });
    saveConfig(directories, config);
    await loadCurrentState(directories, locator);
    mutateState(directories, locator, state => { state.enabled = true; });

    const state = await processBatch(directories, locator, {}, initial);
    assert.equal(pending(state).length, 1);
    const untouched = readRoleplayChat(saved.scope, locator);
    assert.equal(untouched.records[1].is_system, true, 'a memory update never writes the chat by itself');
    assert.equal(untouched.records[1].extra.mewmoryKeepHidden, true);
    const before = heldReviewWrite(directories, locator, state);
    assert.equal(before.shown, 0);
    assert.equal(before.hidden, 1, 'only the eligible Mewmory hide is held; the manual hide is not');
    restorePendingReviewVisibility(directories, locator, await loadCurrentState(directories, locator));
    const stored = readRoleplayChat(saved.scope, locator);
    assert.equal(stored.records[1].is_system, false);
    assert.equal(stored.records[1].extra.mewmoryKeepHidden, undefined);
    assert.equal(stored.records[2].is_system, true);
    assert.equal(stored.records[2].extra.manual, true);
    const after = heldReviewWrite(directories, locator, await loadCurrentState(directories, locator));
    assert.deepEqual([after.shown, after.hidden], [1, 0]);
    assert.deepEqual(after.write.rows.map(row => [row.index, row.from, row.to]), [[0, [true, true], [false, false]]]);
    const result = await prepareMewmoryPrompt(directories, { locator, history: [{ index: 0, text: stored.records[1].mes }] },
        undefined, { scheduleBackground: false });
    assert.equal(result.waiting, undefined);
    assert.ok(!result.excludedIndices.includes(0));
});
