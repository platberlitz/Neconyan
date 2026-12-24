import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { PROVIDER_UNREACHABLE_MESSAGES } from '../src/generation/provider-reach.js';
import { isUnconfirmedSubmission, unconfirmedSubmissionError } from '../public/scripts/submission-outcome.js';

let locale = 'en';
let dictionary = {};
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => locale,
    localizeMessage: text => dictionary[text] ?? String(text ?? ''),
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
    translate: text => text,
}));

let wording;
let notice;
beforeAll(async () => {
    // roleplayReplyNotice logs every raw error on purpose.
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    wording = await import('../public/scripts/provider-failure-wording.js');
    notice = await import('../public/scripts/roleplay-reply-notice.js');
});

describe('AI provider failure wording', () => {
    test('a bare connection message from the provider says the provider link failed, not Neconyan', () => {
        for (const raw of ['Connection error.', 'connection error', 'Error: fetch failed', 'terminated', 'EOF', 'unexpected EOF',
            'socket hang up', 'Bad Gateway', 'upstream connect error or disconnect/reset before headers. reset reason: connection termination',
            'read tcp 10.0.0.2:443: connection reset by peer']) {
            const shown = wording.providerFailureText(raw);
            expect(shown).toContain('The connection to the AI provider failed');
            expect(shown).toContain('Neconyan itself is still connected');
            expect(shown).toContain(raw.trim());
        }
    });

    test('other provider messages pass through unchanged', () => {
        for (const raw of ['Invalid API key.', 'The model `gpt-9` does not exist', 'Rate limit reached. Try again in 20s.', 'A connection error was reported in the logs for request 1234 while the account was being upgraded, and so on']) {
            expect(wording.providerFailureText(raw)).toBe(raw);
        }
        expect(wording.isProviderConnectionText('x'.repeat(301) + ' connection reset by peer')).toBe(false);
        expect(wording.providerFailureText(undefined)).toBe('');
    });

    test('the server\'s provider-unreachable reply is shown in plain words for each reason', () => {
        for (const [reason, english] of Object.entries(PROVIDER_UNREACHABLE_MESSAGES)) {
            expect(wording.providerFailureText(english, { code: wording.PROVIDER_UNREACHABLE, reason })).toBe(english);
            // A reply job keeps only the message text, which still maps to the same wording.
            expect(wording.providerFailureText(english)).toBe(english);
        }
        expect(wording.providerFailureText('fetch failed', { code: 'provider_unreachable', reason: 'refused' })).toBe(PROVIDER_UNREACHABLE_MESSAGES.refused);
        expect(wording.providerFailureText('fetch failed', { code: 'provider_unreachable' })).toBe(PROVIDER_UNREACHABLE_MESSAGES.unknown);
    });
});

describe('roleplay reply notices', () => {
    test('a reply job that ended with a provider connection message says which connection failed', () => {
        const ended = notice.roleplayReplyNotice(Object.assign(new Error('Connection error.'), { code: 'JOB_FAILED' }), 'failed');
        expect(ended.title).toBe('Reply failed');
        expect(ended.message).toContain('The connection to the AI provider failed');
        const unreachable = notice.roleplayReplyNotice({ message: 'fetch failed', body: { error: { code: 'provider_unreachable', reason: 'timeout' } } }, 'failed');
        expect(unreachable.message).toBe(PROVIDER_UNREACHABLE_MESSAGES.timeout);
    });

    test('the browser failing to reach Neconyan keeps its own message', () => {
        const ended = notice.roleplayReplyNotice(new TypeError('Failed to fetch'), 'interrupted');
        expect(ended.message).toBe('Failed to fetch');
        expect(notice.roleplayReplyNotice(new Error('Invalid API key.'), 'failed').message).toBe('Invalid API key.');
    });

    test('a connection failure in two sentences is reworded as a whole', () => {
        const messageParts = ['read: connection reset by peer', 'The provider may still have processed this request, so it was not retried automatically.'];
        const error = { message: messageParts.join(' '), messageParts, code: 'ROLEPLAY_WORKFLOW_CHILD' };
        expect(notice.roleplayReplyNotice(error, 'interrupted').message)
            .toBe(`The connection to the AI provider failed ('${error.message}'). Neconyan itself is still connected. Wait a moment, then try again.`);
    });

    test('the sentences quoted in a reworded connection failure are in the page language', () => {
        const messageParts = ['read: connection reset by peer', 'The provider may still have processed this request, so it was not retried automatically.'];
        const error = { message: messageParts.join(' '), messageParts, code: 'ROLEPLAY_WORKFLOW_CHILD' };
        locale = 'de-de';
        dictionary = { [messageParts[1]]: 'Der Anbieter hat die Anfrage vielleicht trotzdem verarbeitet.' };
        try {
            const shown = notice.roleplayReplyNotice(error, 'interrupted').message;
            expect(shown).toContain(`('${messageParts[0]} ${dictionary[messageParts[1]]}')`);
            expect(shown).not.toContain(messageParts[1]);
            // Without messageParts the text stays as it came, and an error with no message shows nothing.
            expect(notice.roleplayReplyNotice({ message: error.message, code: error.code }, 'interrupted').message).toContain(`('${error.message}')`);
            expect(notice.roleplayReplyNotice({ code: error.code }, 'interrupted').message).toBe('');
        } finally {
            locale = 'en';
            dictionary = {};
        }
    });

    test('an error in two sentences shows each one in the page language, and in English reads as its message', () => {
        const messageParts = ['Connection error.', 'The provider may still have processed this request, so it was not retried automatically.'];
        const error = { message: messageParts.join(' '), messageParts, code: 'JOB_FAILED' };
        expect(notice.roleplayReplyNotice(error, 'interrupted').message).toBe(error.message);
        expect(notice.roleplayReplyNotice(error, 'interrupted', { kept: true }).message)
            .toBe(`${error.message} The text written so far was saved in this chat.`);
        locale = 'de-de';
        dictionary = { [messageParts[0]]: 'Verbindungsfehler.', [messageParts[1]]: 'Der Anbieter hat die Anfrage vielleicht trotzdem verarbeitet.' };
        try {
            const german = 'Verbindungsfehler. Der Anbieter hat die Anfrage vielleicht trotzdem verarbeitet.';
            expect(notice.roleplayReplyNotice(error, 'interrupted').message).toBe(german);
            expect(notice.roleplayReplyNotice(error, 'interrupted', { kept: true }).message).toContain(german);
        } finally {
            locale = 'en';
            dictionary = {};
        }
    });

    test('an oversized settings file is named as such instead of damaged reply records', () => {
        const oversized = notice.roleplayReplyNotice({ message: 'This account\'s settings file is larger than Neconyan can read (more than 64 MiB). Nothing was changed.',
            code: 'ROLEPLAY_SETTINGS_TOO_LARGE' }, 'failed');
        expect(oversized.message).toContain('settings file is larger than 64 MiB');
        expect(oversized.message).not.toContain('saved reply records');
        const damaged = notice.roleplayReplyNotice({ message: 'Protected Roleplay evidence needs recovery and was left untouched.', code: 'ROLEPLAY_STORE_DAMAGED' }, 'failed');
        expect(damaged.message).toContain('saved reply records');
    });

    test('a saved file edited outside Neconyan points to Repair transferred data instead of a retry', () => {
        const repair = 'This chat\'s saved files need recovery. Open Settings → Account & data → Import & Restore → Repair transferred data.';
        const message = 'A protected Roleplay resource changed.';
        const changed = { message, code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'protected-file' };
        // A workflow's root job reports its failed child under its own code and keeps the reason.
        expect(notice.roleplayReplyNotice({ message, code: 'ROLEPLAY_WORKFLOW_CHILD', reason: 'protected-file' }, 'interrupted').message).toBe(repair);
        // A job that failed, a refused request (the reason arrives in the response body) and each terminal state.
        for (const [error, state] of [[changed, 'failed'], [changed, 'conflict'], [changed, 'interrupted'],
            [Object.assign(new Error(message), { code: 'ROLEPLAY_SOURCE_CHANGED', body: { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'protected-file' } }), 'refused']]) {
            const shown = notice.roleplayReplyNotice(error, state);
            expect(shown.message).toBe(repair);
            expect(shown.message).not.toMatch(/try again|changed while/i);
        }
        const kept = notice.roleplayReplyNotice(changed, 'conflict', { kept: true });
        expect(kept.message).toBe(`${repair} The text written so far was saved in this chat.`);
        expect(kept.message).not.toMatch(/try again|changed while/i);
    });

    test('a chat that moved on while the reply was running still says so and offers a retry', () => {
        for (const reason of [undefined, 'chat-saved', 'range', 'message']) {
            const error = { message: 'A protected Roleplay resource changed.', code: 'ROLEPLAY_SOURCE_CHANGED', ...(reason ? { reason } : {}) };
            expect(notice.roleplayReplyNotice(error, 'refused')).toEqual({ title: 'Nothing was generated',
                message: 'The chat changed while the reply was being written, so the reply was not saved. Try again.' });
            expect(notice.roleplayReplyNotice(error, 'conflict', { kept: true }).message)
                .toBe('The chat changed while the reply was being written. The text written so far was saved in this chat.');
        }
        // Other reasons never select the repair advice.
        expect(notice.roleplayReplyNotice({ message: 'Provider failed.', code: 'JOB_FAILED', reason: 'timeout' }, 'failed').message)
            .not.toContain('Repair transferred data');
    });

    test('a request Neconyan could not confirm with the server is reported as not confirmed, never as nothing generated', () => {
        const unconfirmed = unconfirmedSubmissionError('roleplay-workflow:roleplay.reply:1', 'Neconyan could not confirm whether the server started this request.');
        expect(isUnconfirmedSubmission(unconfirmed)).toBe(true);
        for (const other of [new TypeError('Load failed'), null, undefined, 'ROLEPLAY_SUBMISSION_UNCONFIRMED']) {
            expect(isUnconfirmedSubmission(other)).toBe(false);
        }
        const shown = notice.unconfirmedReplyNotice(unconfirmed);
        expect(shown.title).toBe('Reply not confirmed');
        expect(shown.message).toContain('could not confirm whether this reply started');
        // It says what to do, and neither claims a refusal nor hides that the reply may exist.
        expect(shown.message).toContain('Check the chat before sending the reply again.');
        // Any other error gets no such notice: its own words and title stay as they were.
        expect(notice.unconfirmedReplyNotice(new TypeError('Load failed'))).toBeNull();
        expect(notice.roleplayReplyNotice(new TypeError('Load failed'), 'refused')).toEqual({ title: 'Nothing was generated', message: 'Load failed' });
    });
});
