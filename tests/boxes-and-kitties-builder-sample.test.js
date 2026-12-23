import { afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom } from './boxes-and-kitties-mini-dom.js';

// 'Write a sample opening' on the builder screen (plan 1.6): the bar's progress, result and failure
// lines name it, a failed sample says so on the card, and its suggestion shows the scene alone under
// 'Sample opening', with the note about the stand-in and without 'What changed'.

let job;
let revise;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    job = await import('../public/scripts/boxes-and-kitties/builder/job.js');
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
