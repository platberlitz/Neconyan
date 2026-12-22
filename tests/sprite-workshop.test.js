import { describe, expect, test } from '@jest/globals';
import {
    CORE_EXPRESSIONS, SPRITE_POLL_MAX, SPRITE_POLL_MIN, getSpriteBatchScope, missingInScope, nextPollDelay, queueSummary, tileState,
} from '../public/scripts/extensions/expressions/sprite-workshop.js';

const job = (label, status, extra = {}) => ({ jobId: label, groupId: 'one', label, spriteName: label, status, paused: false, error: '', createdAt: 1, ...extra });

describe('sprite workshop state', () => {
    test('a tile shows its live or failed draw before its picture', () => {
        const ready = { label: 'joy', fileName: 'joy.png' };
        expect(tileState(ready)).toBe('ready');
        expect(tileState({ label: 'joy', missing: true })).toBe('missing');
        expect(tileState(ready, [job('joy', 'queued')])).toBe('queued');
        expect(tileState(ready, [job('joy', 'queued', { paused: true })])).toBe('paused');
        expect(tileState(ready, [job('joy', 'running')])).toBe('drawing');
        expect(tileState(ready, [job('joy', 'saving')])).toBe('saving');
        expect(tileState(ready, [job('joy', 'failed')])).toBe('failed');
    });

    test('a newer finished draw clears an older failure, and extras keep their own state', () => {
        expect(tileState({ label: 'joy', fileName: 'joy.png' }, [job('joy', 'failed'), job('joy', 'done', { createdAt: 2 })])).toBe('ready');
        const extra = [job('joy', 'running', { spriteName: 'joy-2' })];
        expect(tileState({ label: 'joy', fileName: 'joy.png' }, extra)).toBe('ready');
        expect(tileState({ label: 'joy', fileName: 'joy-2.webp' }, extra)).toBe('drawing');
    });

    test('a batch counts only missing faces in scope without a live draw', () => {
        const labels = [...CORE_EXPRESSIONS, 'pride', 'wink'];
        const sprites = [{ label: 'neutral', files: [{}] }, { label: 'joy', files: [] }];
        const jobs = [job('anger', 'running'), job('sadness', 'failed')];
        expect(missingInScope(labels, sprites, jobs, 'core')).toEqual(['joy', 'sadness', 'surprise', 'embarrassment']);
        expect(missingInScope(labels, sprites, jobs, 'all')).toEqual(['joy', 'sadness', 'surprise', 'embarrassment', 'pride', 'wink']);
        expect(missingInScope(['wink'], [], [], 'core')).toEqual([]);
        expect(getSpriteBatchScope('everything')).toBe('core');
    });

    test('the queue card hides finished work and reports failures', () => {
        expect(queueSummary([job('joy', 'done')]).visible).toBe(false);
        expect(queueSummary([
            job('neutral', 'done'), job('joy', 'running'), job('anger', 'queued'), job('fear', 'failed', { error: 'No credit left.' }),
            job('pride', 'cancelled'), job('old', 'done', { groupId: 'two' }),
        ])).toMatchObject({ visible: true, total: 4, done: 1, live: 2, failed: 1, paused: false, canPause: true, canResume: false, error: 'No credit left.' });
        expect(queueSummary([job('joy', 'queued', { paused: true })])).toMatchObject({ paused: true, canResume: true, canPause: false });
    });

    test('polling slows while nothing changes and speeds up again', () => {
        expect(nextPollDelay(undefined, false)).toBe(SPRITE_POLL_MIN);
        expect(nextPollDelay(4000, false)).toBe(6000);
        expect(nextPollDelay(14000, false)).toBe(SPRITE_POLL_MAX);
        expect(nextPollDelay(SPRITE_POLL_MAX, true)).toBe(SPRITE_POLL_MIN);
    });
});
