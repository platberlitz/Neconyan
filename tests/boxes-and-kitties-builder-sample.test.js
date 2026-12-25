import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom } from './boxes-and-kitties-mini-dom.js';

// 'Write a sample opening' on the builder screen (plan 1.6): the bar's progress, result and failure
// lines name it, a failed sample says so on the card, and its suggestion shows the scene alone under
// 'Sample opening', with the note about the stand-in and without 'What changed'.

let job;
let kamigeShell;
let revise;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    job = await import('../public/scripts/boxes-and-kitties/builder/job.js');
    kamigeShell = await import('../public/scripts/boxes-and-kitties/builder/kamige-shell.js');
    revise = await import('../public/scripts/boxes-and-kitties/builder/revise.js');
});

afterEach(() => {
    dom.document.body.replaceChildren();
});

const SCENE = 'Dusk settles over the hedge gate.\n\nSir Hesketh Marr waits beside you.';

describe('the bar names the sample opening', () => {
    test('progress, result and failure lines', () => {
        expect(job.progressLine({ action: 'sample-opening', parts: ['opening'], progress: { running: ['sample'], done: 0, total: 1 } })).toBe('Writing a sample opening...');
        expect(job.resultLine({ status: 'completed', run: { action: 'sample-opening' }, result: { proposal: { id: 'sample-x', part: 'opening' } } })).toBe('A sample opening is waiting on the Opening card.');
        const failed = { status: 'failed', run: { action: 'sample-opening' }, result: { failed: [{ part: 'opening', reason: 'checks_failed', detail: 'left out Mira, so it could not be kept' }] } };
        expect(job.failLine(failed)).toBe('The sample opening was not written: the reply did not follow the table rules (left out Mira, so it could not be kept).');
        expect(job.failText({ part: 'opening', action: 'sample-opening', reason: 'timeout' })).toBe('No sample opening: the model took too long.');
        // The other actions keep their own words.
        expect(job.failText({ part: 'facts', action: 'revise', reason: 'timeout' })).toBe('No suggestion: the model took too long.');
        expect(job.failText({ part: 'facts', action: 'write', reason: 'no_connection' })).toBe('Not written: no model is connected. Connect a model, then try again.');
    });
});

describe('the sample in the suggestion box', () => {
    test('shows the scene alone under Sample opening, with the stand-in note and no What changed', () => {
        const box = revise.suggestionBox({}, {
            id: 'sample-bkjob-1-1',
            part: 'opening',
            after: { direction: 'Start at the hedge gate.', pinned: { text: SCENE } },
            coverage: 'A sample of how the first scene reads.',
            stale: false,
        }, { locked: false, after: () => {} });
        expect(box.querySelector('.bk-bld-item-title').textContent).toBe('Sample opening');
        expect(box.querySelector('.bk-bld-suggest-text').textContent).toBe(SCENE);
        expect(box.textContent).toContain('A sample of how the first scene reads.');
        expect(box.textContent).not.toContain('What changed');
        expect(box.querySelector('.bk-bld-use').textContent).toBe('Use suggestion');
    });

    test('an ordinary suggestion keeps its title and What changed', () => {
        const box = revise.suggestionBox({}, { id: 'facts-bkjob-1-1', part: 'facts', after: ['A darker fact.'], coverage: 'Made it darker.', stale: false }, { locked: false, after: () => {} });
        expect(box.querySelector('.bk-bld-item-title').textContent).toBe('Generated suggestion');
        expect(box.textContent).toContain('What changed: Made it darker.');
    });
});

describe('human failure lines, resumed progress and failed-save guards', () => {
    test('strips raw machine codes while naming failed parts and resumed progress', () => {
        expect(job.failText({ part: 'opening', action: 'write', reason: 'checks_failed', detail: 'the reply could not be used: value:missing' }))
            .toBe('Not written: the reply did not follow the table rules.');
        expect(job.failLine({
            status: 'failed',
            run: { action: 'write' },
            result: { failed: [{ part: 'opening', reason: 'checks_failed', detail: 'the reply could not be used: value:missing' }] },
        })).toBe('The opening was not written: the reply did not follow the table rules.');
        expect(job.failLine({
            status: 'failed',
            run: { action: 'write' },
            result: {
                failed: [
                    { part: 'scenes', reason: 'needs_facts' },
                    { part: 'script', reason: 'needs_facts' },
                ],
            },
        }, {}, kamigeShell.NAMES)).toBe('2 parts were not written: the scenes and the script; the facts have to be written first.');
        expect(job.progressLine({ action: 'write', progress: { running: ['opening'], done: 0, total: 3, resumed: true } }))
            .toBe('Carrying on with the opening: 0 of 3 remaining parts done');
        expect(kamigeShell.progress({ action: 'write', progress: { running: ['scenes'], done: 2, total: 21, resumed: true } }, 'the scenes'))
            .toBe('Carrying on with the scenes: 2 of 21 remaining steps done');
    });

    test('blocks drafting, version saves and suggestion actions while ordinary edits remain unsaved', async () => {
        let requests = 0;
        const root = dom.document.createElement('div');
        const bar = dom.document.createElement('div');
        root.append(bar);
        dom.document.body.append(root);
        const controller = new AbortController();
        const state = {
            id: 'aaaaaaaaaaaaaaaaaaaa',
            build: { id: 'aaaaaaaaaaaaaaaaaaaa', brief: {}, parts: { opening: { value: { direction: '', pinned: null }, status: 'empty', locked: false } }, proposals: [] },
            dirty: true,
            conflict: false,
            flush: async () => false,
            chip: () => 'empty',
            value: () => ({}),
            adopt: () => {},
            subscribe: () => {},
        };
        const api = {
            call: async (method) => {
                if (method === 'POST') requests += 1;
                return { job: null, plan: { requests: 0, thinking: false } };
            },
        };
        const builderApi = { read: async () => ({ build: state.build }), saveVersion: async () => { requests += 1; return {}; } };
        const ctx = { state, signal: controller.signal, api, builderApi, settings: () => ({ values: {}, storyteller: { active: { label: 'Mock' } } }), askFirst: false, render: () => {}, announce: () => {} };
        const jobs = job.attachJobs(ctx, { root, bar });
        await jobs.run('write');
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('Your last changes are not saved yet, so the model did not start. Try again in a moment.');
        bar.querySelector('.bk-bld-version').click();
        await Promise.resolve();
        await Promise.resolve();
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('Your last changes are not saved yet, so no version was saved. Try again in a moment.');
        await jobs.act('POST', '/proposals/p-1/accept', {});
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('Your last changes are not saved yet, so that change did not go through. Try again in a moment.');
        expect(requests).toBe(0);
        controller.abort();
    });

    test('clears a stale Opening failure when Write a sample opening starts and settles', async () => {
        const root = dom.document.createElement('div');
        const bar = dom.document.createElement('div');
        root.append(bar);
        dom.document.body.append(root);
        const controller = new AbortController();
        const state = {
            id: 'bbbbbbbbbbbbbbbbbbbb',
            build: { id: 'bbbbbbbbbbbbbbbbbbbb', brief: {}, parts: { opening: { value: { direction: 'Dusk', pinned: null }, status: 'empty', locked: false } }, proposals: [] },
            dirty: false,
            conflict: false,
            flush: async () => true,
            chip: () => 'empty',
            value: () => ({}),
            adopt: () => {},
            subscribe: () => {},
        };
        const op1 = {
            operationId: 'op-1',
            status: 'failed',
            run: { action: 'write' },
            result: { failed: [{ part: 'opening', reason: 'checks_failed', detail: 'the reply could not be used: value:missing' }] },
        };
        const op2 = {
            operationId: 'op-2',
            status: 'completed',
            run: { action: 'sample-opening' },
            result: { proposal: { id: 'sample-1', part: 'opening' } },
        };
        const api = {
            call: async (method, path, body) => {
                if (method === 'GET' && path.includes('/generations/op-1')) return { generation: op1 };
                if (method === 'GET' && path.includes('/generations/op-2')) return { generation: op2 };
                if (method === 'GET') return { job: null, plan: { requests: 1, thinking: false } };
                if (body?.action === 'write') return { job: { jobId: 'j-1' }, generation: op1 };
                return { job: { jobId: 'j-2' }, generation: op2 };
            },
        };
        const builderApi = { read: async () => ({ build: state.build }) };
        const ctx = { state, signal: controller.signal, api, builderApi, settings: () => ({ values: {}, storyteller: { active: { label: 'Mock' } } }), askFirst: false, render: () => {}, announce: () => {} };
        const jobs = job.attachJobs(ctx, { root, bar });
        await jobs.run('write');
        expect(jobs.failure('opening')).toBeTruthy();
        await jobs.run('sample-opening');
        expect(jobs.failure('opening')).toBeUndefined();
        controller.abort();
    });

    it('reports failed polish as unfinished work with Carry on instead of false completion', async () => {
        const root = dom.document.createElement('div');
        const bar = dom.document.createElement('div');
        dom.document.body.append(root);
        const controller = new AbortController();
        const state = {
            id: 'cccccccccccccccccccc',
            build: {
                id: 'cccccccccccccccccccc',
                brief: {},
                parts: { scenes: { value: {}, status: 'drafted', locked: false } },
                polish: { parts: { scenes: { hash: 'a'.repeat(64), basis: 'b'.repeat(64), proposalId: 'polish-scenes' } }, done: [] },
                proposals: [],
            },
            dirty: false,
            conflict: false,
            flush: async () => true,
            chip: () => 'drafted',
            value: () => ({}),
            adopt: () => {},
            subscribe: () => {},
        };
        const failedPolish = {
            operationId: 'op-polish-fail',
            status: 'failed',
            retryable: true,
            run: { action: 'write' },
            result: { written: [], failed: [{ part: 'scenes', phase: 'polish', reason: 'too_many_suggestions', detail: '' }] },
        };
        const retriedOk = {
            operationId: 'op-polish-retry',
            status: 'completed',
            retryable: false,
            run: { action: 'write' },
            result: { written: [], polished: ['scenes'], failed: [] },
        };
        const calls = [];
        const api = {
            call: async (method, path, body) => {
                calls.push({ method, path, body });
                if (method === 'GET' && path.includes('/generations/op-polish-fail')) return { generation: failedPolish };
                if (method === 'GET' && path.includes('/generations/op-polish-retry')) return { generation: retriedOk };
                if (method === 'POST' && path.includes('/generations/op-polish-fail/retry')) return { job: { jobId: 'j-retry' }, generation: retriedOk };
                if (method === 'GET') return { job: null, plan: { requests: 1, thinking: false } };
                return { job: { jobId: 'j-fail' }, generation: failedPolish };
            },
        };
        const builderApi = { read: async () => ({ build: state.build }) };
        const ctx = {
            state,
            signal: controller.signal,
            api,
            builderApi,
            settings: () => ({ values: {}, storyteller: { active: { label: 'Mock' } } }),
            askFirst: false,
            render: () => {},
            announce: () => {},
            shell: {
                NAMES: { scenes: 'the scenes' },
                toWrite: () => [],
                needsWords: () => [],
                tell() {},
                problems: () => null,
            },
        };
        root.appendChild(bar);
        const jobs = job.attachJobs(ctx, { root, bar });
        await jobs.run('write');
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('Polishing the scenes did not finish: there are already too many waiting suggestions.');
        expect(root.querySelector('.bk-bld-bar-note.bk-quiet').textContent).not.toContain('Wrote 0 parts');
        expect(job.failText(jobs.failure('scenes'))).toBe('Not polished: there are already too many waiting suggestions. Use or discard a waiting suggestion, then try again.');
        const primary = bar.querySelector('.bk-bld-primary');
        expect(primary.textContent).toBe('Carry on');
        primary.click();
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(calls.some(c => c.method === 'POST' && c.path.includes('/generations/op-polish-fail/retry'))).toBe(true);
        controller.abort();
    });

    it('never shows clean on failed or outdated checks, clears clean on edit or failed revision, and labels older findings', async () => {
        const root = document.createElement('div');
        const bar = document.createElement('div');
        root.appendChild(bar);
        let revision = 5;
        let dirty = false;
        const listeners = new Set();
        const notify = () => { for (const fn of listeners) fn(); };
        let nextJob = null;
        const state = {
            id: 'dddddddddddddddddddd',
            get build() { return { id: 'dddddddddddddddddddd', kind: 'kamige', revision, parts: { premise: { status: 'drafted' } }, brief: { text: 'A brief' }, proposals: [] }; },
            get dirty() { return dirty; },
            conflict: false,
            flush: async () => true,
            chip: () => 'drafted',
            interview: () => ({ rounds: [] }),
            adopt: () => {},
            subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        };
        const api = {
            call: async (method, path) => {
                if (method === 'GET' && path.includes('/generations/')) return { generation: { ...nextJob, operationId: nextJob.id } };
                if (method === 'GET') return { job: null, plan: { requests: 1, thinking: false } };
                return { job: { jobId: nextJob.id }, generation: { ...nextJob, operationId: nextJob.id } };
            },
        };
        const builderApi = { read: async () => ({ build: state.build }) };
        const controller = new AbortController();
        const ctx = {
            state, api, builderApi, signal: controller.signal,
            settings: () => ({ values: {}, storyteller: { active: { label: 'Mock' } } }),
            askFirst: false, render: () => {}, announce: () => {},
            shell: { NAMES: { premise: 'the premise' }, toWrite: () => [], needsWords: () => [], tell() {}, problems: () => null },
        };
        const panel = document.createElement('div');
        panel.className = 'bk-bld-panel';
        root.appendChild(panel);
        root.appendChild(bar);
        const tick = () => new Promise(resolve => setTimeout(resolve, 15));
        const jobs = job.attachJobs(ctx, { root, bar });
        const box = root.querySelector('.bk-bld-findings');

        // 1. Failed check with zero findings must NOT show clean.
        nextJob = { id: 'op-fail', status: 'failed', run: { action: 'review' }, result: { complete: false, reviewedRevision: 5, failed: [{ part: 'review', reason: 'model_error' }] } };
        await jobs.run('review');
        await tick();
        expect(box.hidden).toBe(true);
        expect(root.textContent).not.toContain('Everything fits together');

        // 2. Outdated clean check (stale: true) must NOT show clean.
        nextJob = { id: 'op-stale', status: 'completed', run: { action: 'review' }, result: { complete: true, stale: true, reviewedRevision: 4, findings: [] } };
        await jobs.run('review');
        await tick();
        expect(box.hidden).toBe(true);
        expect(root.querySelector('.bk-bld-bar-note.bk-quiet').textContent).toBe('The draft changed while the check ran. Check again to be sure.');

        // 3. Complete current clean check shows clean, then clears immediately when edited.
        nextJob = { id: 'op-clean', status: 'completed', run: { action: 'review' }, result: { complete: true, stale: false, reviewedRevision: 5, findings: [] } };
        await jobs.run('review');
        await tick();
        expect(box.hidden).toBe(false);
        expect(box.textContent).toContain('Everything fits together. Nothing was changed.');
        dirty = true;
        notify();
        expect(box.hidden).toBe(true);
        expect(root.querySelector('.bk-bld-bar-note.bk-quiet').textContent).toBe('');

        // 4. Clean check also clears after an attempted failed revision (even with unchanged revision).
        dirty = false;
        await jobs.run('review');
        await tick();
        expect(box.hidden).toBe(false);
        nextJob = { id: 'op-rev-fail', status: 'failed', run: { action: 'revise', parts: ['premise'] }, result: { failed: [{ part: 'premise', reason: 'checks_failed' }] } };
        await jobs.run('revise', { parts: ['premise'], instruction: 'Tighten it.' });
        await tick();
        expect(box.hidden).toBe(true);

        // 5. Real findings from an earlier draft stay visible with a clear qualification after an edit.
        nextJob = { id: 'op-found', status: 'completed', run: { action: 'review' }, result: { complete: true, stale: false, reviewedRevision: 5, findings: [{ part: 'premise', issue: 'A date clashes.', suggestion: 'Match Tuesday.' }] } };
        await jobs.run('review');
        await tick();
        expect(box.textContent).toContain('A date clashes.');
        revision = 6;
        notify();
        expect(box.hidden).toBe(false);
        expect(box.textContent).toContain('From an earlier draft; check again when ready.');
        expect(box.textContent).toContain('A date clashes.');

        // 6. Partial findings from an incomplete check stay visible with an incomplete qualification.
        nextJob = { id: 'op-partial', status: 'failed', run: { action: 'review' }, result: { complete: false, reviewedRevision: 6, findings: [{ part: 'premise', issue: 'A date clashes.', suggestion: 'Match Tuesday.' }], failed: [{ part: 'review', reason: 'timeout' }] } };
        await jobs.run('review');
        await tick();
        expect(box.hidden).toBe(false);
        expect(box.textContent).toContain('Incomplete check; some parts were not checked.');
        controller.abort();
    });
});
