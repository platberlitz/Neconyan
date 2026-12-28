import fs from 'node:fs';

import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { localizeString } from '../public/scripts/ui-localization.js';
import { installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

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
        expect(job.resultLine({ status: 'completed', run: { action: 'sample-opening' }, result: { proposal: { id: 'sample-x', part: 'opening' } } }).join('')).toBe('A sample opening is waiting on the Opening card.');
        const failed = { status: 'failed', run: { action: 'sample-opening' }, result: { failed: [{ part: 'opening', reason: 'checks_failed', detail: 'left out Mira, so it could not be kept' }] } };
        expect(job.failLine(failed)).toBe('The sample opening was not written: the reply did not follow the table rules (left out Mira, so it could not be kept).');
        expect(job.failText({ part: 'opening', action: 'sample-opening', reason: 'timeout' }).join('')).toBe('No sample opening: the model took too long.');
        // The other actions keep their own words.
        expect(job.failText({ part: 'facts', action: 'revise', reason: 'timeout' }).join('')).toBe('No suggestion: the model took too long.');
        expect(job.failText({ part: 'facts', action: 'write', reason: 'no_connection' }).join('')).toBe('Not written: no model is connected. Connect a model, then try again.');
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

describe('what the bar and the cards say can be translated', () => {
    const EN = JSON.parse(fs.readFileSync(new URL('../public/locales/neconyan/en.json', import.meta.url), 'utf8'));
    // Every key marked, so a sentence that finds its key shows the marks.
    const marked = Object.fromEntries(Object.keys(EN).map(key => [key, `[${key}]`]));
    const translated = text => expect(localizeString(text.trim(), marked)).toBe(`[${text.trim()}]`);

    test('each sentence of a result or failure finds its key by itself', () => {
        expect.hasAssertions();
        const kinds = [[undefined, undefined], [kamigeShell.SAY, kamigeShell.NAMES]];
        for (const [say, names] of kinds) {
            for (const failed of [
                [{ part: 'opening', reason: 'timeout' }],
                [{ part: 'opening', reason: 'timeout' }, { part: 'opening', reason: 'timeout' }],
                [{ part: 'opening', reason: 'timeout' }, { part: 'facts', reason: 'waiting' }],
                [{ part: 'unknown', reason: 'timeout' }],
                [{ part: 'unknown', reason: 'timeout' }, { part: 'unknown', reason: 'timeout' }],
            ]) {
                for (const phase of [undefined, 'polish']) {
                    for (const action of ['write', 'questions', 'review', 'revise', 'sample-opening']) {
                        const list = failed.map(item => ({ ...item, phase }));
                        translated(job.failLine({ status: 'failed', run: { action }, result: { failed: list } }, say, names && { opening: 'the opening', facts: 'the facts', ...names }));
                    }
                }
            }
            for (const action of ['write', 'revise', 'sample-opening']) for (const reason of ['needs_hearing', 'too_many_suggestions', 'unchanged']) job.failText({ action, reason }, say).forEach(translated);
            for (const [stale, count] of [[true, 0], [true, 1], [true, 3], [false, 0], [false, 1], [false, 3]]) {
                job.resultLine({ status: 'completed', run: { action: 'review' }, result: { complete: true, stale, findings: Array(count).fill({}) } }, say).forEach(translated);
            }
            job.resultLine({ status: 'completed', run: { action: 'write' }, result: { written: ['scenes', 'script'], polished: ['script'], round: 1 } }, say).forEach(translated);
        }
    });

    test('an outdated check keeps its English words', () => {
        const line = count => job.resultLine({ status: 'completed', run: { action: 'review' }, result: { complete: true, stale: true, findings: Array(count).fill({}) } }).join('');
        expect(line(1)).toBe('The check found 1 thing to look at from an earlier draft.');
        expect(line(2)).toBe('The check found 2 things to look at from an earlier draft.');
    });

    test('every name a sentence can hold has a key', () => {
        for (const name of Object.values({ ...job.PART_NAMES, ...kamigeShell.NAMES })) expect(EN).toHaveProperty([name], name);
        for (const reason of ['needs_premise', 'needs_facts', 'waiting', 'needs_hearing', 'too_many_suggestions', 'unchanged', 'no_connection', 'timeout', 'checks_failed', 'context_too_small']) {
            const clause = job.failText({ action: 'write', reason })[0].slice('Not written: '.length, -1);
            expect(EN).toHaveProperty([clause], clause);
        }
    });

    test('the line under a suggestion is kept as written only when a model wrote it', () => {
        const box = (id, extra) => revise.suggestionBox({}, { id, part: 'facts', after: ['A fact.'], coverage: 'Words.', stale: false, ...extra }, { locked: false, after: () => {} });
        const kept = id => box(id).querySelector('.bk-bld-note').querySelector('span').hasAttribute('data-i18n-ignore');
        expect(kept('polish-bkjob-1-script')).toBe(false);
        expect(kept('facts-bkjob-1-1')).toBe(true);
    });

    test('an outdated suggestion says whether the part or something before it changed', () => {
        const box = moved => revise.suggestionBox({}, { id: 'facts-1', part: 'facts', after: ['A fact.'], coverage: '', stale: true, ...(moved && { moved }) }, { locked: false, after: () => {} });
        const press = node => {
            const use = node.querySelector('.bk-bld-use');
            use.click();
            return [node.querySelector('.bk-bld-stale').textContent, use.textContent];
        };
        expect(press(box(true))).toEqual(['Something this suggestion was written from has changed. Check the suggestion, then use it again.', 'Use it anyway']);
        expect(press(box(false))).toEqual(['You changed this part while it was being written', 'Replace my changes']);
        for (const text of press(box(true))) translated(text);
    });
});

describe('human failure lines, resumed progress and failed-save guards', () => {
    test('strips raw machine codes while naming failed parts and resumed progress', () => {
        expect(job.failText({ part: 'opening', action: 'write', reason: 'checks_failed', detail: 'the reply could not be used: value:missing' }).join(''))
            .toBe('Not written: the reply did not follow the table rules.');
        expect(job.failLine({
            status: 'failed',
            run: { action: 'write' },
            result: { failed: [{ part: 'opening', reason: 'checks_failed', detail: 'the reply could not be used: value:missing' }] },
        })).toBe('Writing the opening did not finish: the reply did not follow the table rules.');
        expect(job.failLine({
            status: 'failed',
            run: { action: 'write' },
            result: {
                failed: [
                    { part: 'scenes', reason: 'needs_facts' },
                    { part: 'script', reason: 'needs_facts' },
                ],
            },
        }, {}, kamigeShell.NAMES)).toBe('Writing 2 parts did not finish: the scenes and the script; the facts have to be written first.');
        expect(job.progressLine({ action: 'write', progress: { running: ['opening'], done: 0, total: 3, resumed: true } }))
            .toBe('Carrying on with the opening: 0 of 3 remaining parts done');
        expect(kamigeShell.progress({ action: 'write', progress: { running: ['scenes'], done: 2, total: 21, resumed: true } }, 'the scenes'))
            .toBe('Carrying on with the scenes: 2 of 21 remaining steps done');
        expect(kamigeShell.progress({ action: 'write', progress: { running: ['scenes'], done: 18, total: 39, resumed: true, counted: true } }, 'the scenes'))
            .toBe('Carrying on with the scenes: 18 of 39 steps done');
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
        await waitFor(() => !jobs.busy);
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
        await waitFor(() => !jobs.busy);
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
        await waitFor(() => !jobs.busy);
        await jobs.run('write');
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('Polishing the scenes did not finish: there are already too many waiting suggestions.');
        expect(root.querySelector('.bk-bld-bar-note.bk-quiet').textContent).not.toContain('Wrote 0 parts');
        expect(job.failText(jobs.failure('scenes')).join('')).toBe('Not polished: there are already too many waiting suggestions. Use or discard a waiting suggestion, then try again.');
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
        await waitFor(() => !jobs.busy);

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
        nextJob = { id: 'op-found', status: 'completed', run: { action: 'review' }, result: { complete: true, stale: false, reviewedRevision: 5, findings: [{ part: 'premise', issue: 'A date clashes.', suggestion: 'Match Tuesday.' }, { part: 'premise', issue: 'The lamp: It cannot be true.', suggestion: 'The lamp: Say less.', fixed: { issue: 'It cannot be true.' } }] } };
        await jobs.run('review');
        await tick();
        expect(box.textContent).toContain('A date clashes.');
        // The game's own sentence is open to translation; names and a model's words are not.
        const [issue, suggestion] = box.querySelectorAll('.bk-bld-finding')[1].querySelectorAll('span');
        expect([issue.textContent, issue.parentNode.textContent]).toEqual(['The lamp: ', 'The lamp: It cannot be true.']);
        expect(suggestion.textContent).toBe('The lamp: Say less.');
        for (const span of [issue, suggestion]) expect(span.hasAttribute('data-i18n-ignore')).toBe(true);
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

        // 7. A clean check does not stand beside a newer refusal to play.
        nextJob = { id: 'op-clean-again', status: 'completed', run: { action: 'review' }, result: { complete: true, stale: false, reviewedRevision: 6, findings: [] } };
        await jobs.run('review');
        await tick();
        expect(box.textContent).toContain('Everything fits together. Nothing was changed.');
        ctx.onPlay = async () => { throw new Error('Mira is part of this story but is no longer invited.'); };
        notify();
        expect(bar.querySelector('.bk-bld-primary').textContent).toBe('Play');
        bar.querySelector('.bk-bld-primary').click();
        await tick();
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('Mira is part of this story but is no longer invited.');
        expect(root.querySelector('.bk-bld-bar-note.bk-quiet').textContent).toBe('');
        expect(box.hidden).toBe(true);
        controller.abort();
    });

    it.each([['campaign', true], ['kamige', false]])('leaves a clean check beside a refused Play in a campaign, as before kamige: %s', async (kind, stays) => {
        const [root, bar] = [document.createElement('div'), document.createElement('div')];
        const panel = document.createElement('div');
        panel.className = 'bk-bld-panel';
        root.append(panel, bar);
        const done = { operationId: 'op-clean', status: 'completed', run: { action: 'review' }, result: { complete: true, stale: false, reviewedRevision: 5, findings: [] } };
        const controller = new AbortController();
        const ctx = {
            state: {
                id: 'dddddddddddddddddddd',
                build: { id: 'dddddddddddddddddddd', kind, revision: 5, parts: { premise: { status: 'drafted' } }, brief: { text: 'A brief' }, proposals: [] },
                dirty: false, conflict: false, flush: async () => true, chip: () => 'drafted', value: () => null, interview: () => ({ rounds: [] }), adopt: () => {}, subscribe: () => () => {},
            },
            api: { call: async (method, path) => (method === 'POST' ? { job: { jobId: 'op-clean' }, generation: done } : path.includes('/generations/') ? { generation: done } : { job: null, plan: { requests: 1, thinking: false } }) },
            builderApi: { read: async () => null },
            signal: controller.signal, settings: () => ({ values: {}, storyteller: { active: { label: 'Mock' } } }), askFirst: false, render: () => {}, announce: () => {},
            onPlay: async () => { throw new Error('This build could not be read.'); },
            ...(kind === 'kamige' ? { shell: { NAMES: {}, toWrite: () => [], needsWords: () => [], tell() {}, problems: () => null } } : {}),
        };
        const tick = () => new Promise(resolve => setTimeout(resolve, 15));
        const jobs = job.attachJobs(ctx, { root, bar });
        const [box, note] = ['.bk-bld-findings', '.bk-bld-bar-note.bk-quiet'].map(name => root.querySelector(name));
        await waitFor(() => !jobs.busy);
        await jobs.run('review');
        await tick();
        expect(box.hidden).toBe(false);
        expect(note.textContent).toBe('The check found nothing that needs a change.');
        bar.querySelector('.bk-bld-primary').click();
        await tick();
        expect(root.querySelector('.bk-bld-job-alert').textContent).toBe('This build could not be read.');
        expect([box.hidden, note.textContent]).toEqual(stays ? [false, 'The check found nothing that needs a change.'] : [true, '']);
        controller.abort();
    });
});
