/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const translate = jest.fn(text => text);
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), ''),
    translate,
}));

const {
    REASONING_STEP_DOWN_HEADER,
    noticeReasoningStepDown,
    noticeReasoningStepDowns,
    normaliseReasoningStepDown,
    readReasoningStepDownHeader,
    resetReasoningStepDownNotices,
} = await import('../public/scripts/reasoning-step-down-notice.js');

const fact = { model: 'acme/reasoner-large', requested: 'xhigh', sent: 'high' };

function headerResponse(value) {
    return { headers: { get: name => (name === REASONING_STEP_DOWN_HEADER ? value : null) } };
}

describe('reasoning step-down notice', () => {
    let info;

    beforeEach(() => {
        resetReasoningStepDownNotices();
        info = jest.fn();
        globalThis.toastr = { info };
    });

    afterEach(() => {
        delete globalThis.toastr;
    });

    test('normalises the reported fact and rejects anything unusable', () => {
        expect(normaliseReasoningStepDown({ model: ' m ', requested: 'MINIMAL', sent: 'none' })).toEqual({ model: 'm', requested: 'min', sent: 'none' });
        expect(normaliseReasoningStepDown({ model: 'm', requested: 'high', sent: 'high' })).toBeNull();
        expect(normaliseReasoningStepDown({ model: 'm', requested: 'turbo', sent: 'high' })).toBeNull();
        expect(normaliseReasoningStepDown({ requested: 'xhigh', sent: 'high' })).toBeNull();
        expect(normaliseReasoningStepDown('xhigh')).toBeNull();
    });

    test('reads the server header and ignores a missing or broken one', () => {
        expect(readReasoningStepDownHeader(headerResponse(encodeURIComponent(JSON.stringify(fact))))).toEqual(fact);
        expect(readReasoningStepDownHeader(headerResponse(null))).toBeNull();
        expect(readReasoningStepDownHeader(headerResponse('%E0%A4%A'))).toBeNull();
        expect(readReasoningStepDownHeader(headerResponse('not json'))).toBeNull();
        expect(readReasoningStepDownHeader(undefined)).toBeNull();
    });

    test('names the model, the saved level and the level used, once per page session', async () => {
        expect(await noticeReasoningStepDown(fact)).toBe(true);
        expect(await noticeReasoningStepDown({ ...fact })).toBe(false);
        noticeReasoningStepDowns([fact, fact]);
        await Promise.resolve();
        expect(info).toHaveBeenCalledTimes(1);
        expect(info.mock.calls[0][0]).toBe('Reasoning Effort Extra High is not available for acme/reasoner-large, so background work used High instead.');
        expect(info.mock.calls[0][2]).toEqual({ timeOut: 8000 });
    });

    test('takes level names from the translations, not from the menu, which marks levels the model lacks', async () => {
        globalThis.document = { querySelector: () => ({ textContent: 'Extra High (unavailable)' }) };
        try {
            await noticeReasoningStepDown(fact);
            expect(translate).toHaveBeenCalledWith('Extra High', 'openai_reasoning_effort_xhigh');
            expect(translate).toHaveBeenCalledWith('High', 'openai_reasoning_effort_high');
            expect(info.mock.calls[0][0]).not.toContain('unavailable');
        } finally {
            delete globalThis.document;
        }
    });

    test('a different model or level gets its own notice', async () => {
        await noticeReasoningStepDown(fact);
        await noticeReasoningStepDown({ ...fact, sent: 'medium' });
        await noticeReasoningStepDown({ ...fact, model: 'acme/other' });
        expect(info).toHaveBeenCalledTimes(3);
    });

    test('a notice that could not be shown is still shown later', async () => {
        delete globalThis.toastr;
        expect(await noticeReasoningStepDown(fact)).toBe(false);
        globalThis.toastr = { info };
        expect(await noticeReasoningStepDown(fact)).toBe(true);
        expect(info).toHaveBeenCalledTimes(1);
    });

    test('ignores job records without step-downs', () => {
        expect(() => noticeReasoningStepDowns(undefined)).not.toThrow();
        expect(() => noticeReasoningStepDowns({})).not.toThrow();
        expect(info).not.toHaveBeenCalled();
    });
});
