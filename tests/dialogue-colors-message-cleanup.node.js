/* global globalThis */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Dialogue Colors reaches the host only through st-api.js, which imports paths that resolve
// inside a running app. Stubbing that one module lets the real extension code run here.
const stApiStub = `
export const converter = { makeHtml: value => String(value) };
export const power_user = { quote_text_color: '#888888', encode_tags: false, personas: {} };
export const escapeHtml = value => String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
export const escapeRegex = value => String(value).replace(/[/\\-\\\\^$*+?.()|[\\]{}]/g, '\\\\$&');
export const extension_settings = {};
export const getContext = () => globalThis.__dcCleanupContext ?? { chat: [], chatMetadata: {} };
export const eventSource = { on() {}, emit() {} };
export const event_types = {};
export const setExtensionPrompt = () => {};
export const saveSettings = () => {};
export const saveSettingsDebounced = () => {};
export const saveCharacterDebounced = () => {};
export const getCharacters = () => [];
export const extension_prompt_types = {};
export const extension_prompt_roles = {};
export const generateQuietPrompt = async options => globalThis.__dcCleanupQuiet?.(options) ?? '';
export const registerMacro = () => {};
export const getRequestHeaders = () => ({});
export const saveMetadata = () => {};
export const saveMetadataDebounced = () => {};
export const promptManager = null;
`;

function createStubElement() {
    return {
        id: '',
        innerHTML: '',
        style: { cssText: '', display: 'none' },
        classList: { add() {}, remove() {}, contains: () => false },
        appendChild() {},
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        contains: () => false,
        closest: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    };
}

globalThis.document ??= {
    body: createStubElement(),
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: createStubElement,
    addEventListener() {},
};
globalThis.getComputedStyle ??= () => ({ backgroundColor: 'rgb(0, 0, 0)' });
globalThis.window ??= { innerWidth: 1024, innerHeight: 768, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.requestAnimationFrame ??= () => 0;
globalThis.fetch ??= async () => ({ ok: true, status: 200, json: async () => ({}) });
globalThis.toastr ??= { info() {}, success() {}, warning() {}, error() {} };

const EXTENSION = '../public/scripts/extensions/third-party/sillytavern-character-colors/src';
const stApiUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(stApiStub)}`;
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === './st-api.js') return { url: stApiUrl, shortCircuit: true };
        return nextResolve(specifier, context);
    },
});

const { stripAllColorMetadataLines } = await import(`${EXTENSION}/color-blocks.js`);
const {
    applyChatColorMarkupCleanup,
    applyEscapedQuoteRepair,
    cleanChatColorMarkup,
    cleanColorMarkupText,
    countChatEscapedQuoteRepairs,
    repairChatEscapedQuotes,
    repairEscapedQuotesText,
    restoreChatColorMarkup,
    stripColorFontTags,
} = await import(`${EXTENSION}/message-cleanup.js`);
const {
    formatCleanedMessagesToast,
    formatColorizedMessagesToast,
    formatConflictRepairToast,
    formatDeletedCharactersToast,
    formatDomVerificationToast,
    formatEscapedQuoteRepairToast,
    formatRandomizedColorsToast,
    formatRestoredTablesToast,
    formatSetGroupToast,
    formatVerificationStoppedToast,
} = await import(`${EXTENSION}/utils.js`);
hooks.deregister();

const COLORED = '<font color="#22aa66">"Hello."</font> Mira waves.';
const LINE = '[COLORS:Mira=#22aa66]';

test('every standalone colour line goes, but lines inside code and inline mentions stay', () => {
    assert.equal(stripAllColorMetadataLines(`${COLORED}\n${LINE}`), COLORED);
    assert.equal(stripAllColorMetadataLines(`${LINE}\nIntro.\n[COLOR:Mira=#22aa66]\nMore.\n${LINE}`), 'Intro.\nMore.');
    const code = 'Example:\n```\n[COLORS:Mira=#22aa66]\n```';
    assert.equal(stripAllColorMetadataLines(code), code);
    const inline = 'She wrote [COLORS:Mira=#22aa66] on the wall.';
    assert.equal(stripAllColorMetadataLines(inline), inline);
    assert.equal(stripAllColorMetadataLines('Nothing here.'), 'Nothing here.');
});

test('colour tags are removed only when asked, and other font tags stay', () => {
    assert.equal(cleanColorMarkupText(`${COLORED}\n${LINE}`), COLORED);
    assert.equal(cleanColorMarkupText(`${COLORED}\n${LINE}`, { fontTags: true }), '"Hello." Mira waves.');
    assert.equal(stripColorFontTags('<font face="serif"><font color=#a2c>"Hi"</font> there</font>'), '<font face="serif">"Hi" there</font>');
    assert.equal(stripColorFontTags('<FONT COLOR=\'#AABBCC\'>"Hi"</FONT>'), '"Hi"');
});

test('character messages and every swipe are cleaned, user and tool messages are not', () => {
    const userText = `I typed ${LINE} myself\n${LINE}`;
    const chat = [
        { is_user: true, mes: userText },
        { is_user: false, mes: `${COLORED}\n${LINE}`, swipe_id: 0, swipes: [`${COLORED}\n${LINE}`, `"Bye."\n${LINE}`, 'Plain.'] },
        { is_user: false, mes: `Tool output\n${LINE}`, extra: { tool_invocations: [] } },
        { is_user: false, mes: 'Already clean.' },
    ];
    const report = cleanChatColorMarkup(chat);
    assert.equal(report.messageCount, 1);
    assert.equal(report.swipeCount, 2);
    assert.equal(chat[0].mes, userText);
    assert.equal(chat[1].mes, COLORED);
    assert.deepEqual(chat[1].swipes, [COLORED, '"Bye."', 'Plain.']);
    assert.equal(chat[2].mes, `Tool output\n${LINE}`);

    assert.deepEqual(restoreChatColorMarkup(chat, report.changes), [1]);
    assert.equal(chat[1].mes, `${COLORED}\n${LINE}`);
    assert.deepEqual(chat[1].swipes, [`${COLORED}\n${LINE}`, `"Bye."\n${LINE}`, 'Plain.']);
});

test('the cleanup action edits the open chat and its undo puts the text back', async () => {
    const original = `${COLORED}\n${LINE}`;
    const chat = [{ is_user: false, mes: original, swipes: [original] }];
    globalThis.__dcCleanupContext = { chat, chatMetadata: {}, chatId: 'c1', characterId: 0, characters: [{ avatar: 'mira.png' }] };

    const report = await applyChatColorMarkupCleanup({ fontTags: true, silent: true });
    assert.equal(report.messageCount, 1);
    assert.equal(chat[0].mes, '"Hello." Mira waves.');
    assert.equal(await report.undo(), true);
    assert.equal(chat[0].mes, original);
    assert.deepEqual(chat[0].swipes, [original]);

    chat[0].mes = 'Plain.';
    chat[0].swipes = ['Plain.'];
    const empty = await applyChatColorMarkupCleanup({ silent: true });
    assert.equal(empty.messageCount, 0);
    assert.equal(empty.undo, null);
});

// What the old Agents 'Combined reply' bug saved: every quote, including the ones in the
// color tags, carries a backslash.
const DAMAGED = '<font color=\\"#70cfff\\">\\"You are,\\"</font> Makima says. <font color=\\"#70cfff\\">\\"You\'re fading.\\"</font>\n\n<font color=\\"#ffb070\\">\\"Because you keep talkin\'-\\"</font>';
const REPAIRED = '<font color="#70cfff">"You are,"</font> Makima says. <font color="#70cfff">"You\'re fading."</font>\n\n<font color="#ffb070">"Because you keep talkin\'-"</font>';

test('escaped quotes and the color tags around them are turned back into plain quotes', () => {
    assert.equal(repairEscapedQuotesText(DAMAGED), REPAIRED);
    assert.equal(repairEscapedQuotesText('\\"Plain dialogue,\\" she says.'), '"Plain dialogue," she says.');
    // Damage inside tags only, around dialogue that uses other quote marks.
    assert.equal(repairEscapedQuotesText('<font color=\\"#76dbef\\">『Gods.』</font> He sighs.'), '<font color="#76dbef">『Gods.』</font> He sighs.');
    // A later Colorize can add proper tags; their quotes are not story text.
    assert.equal(repairEscapedQuotesText('<font color="#22aa66">\\"Hi.\\"</font>'), '<font color="#22aa66">"Hi."</font>');
});

test('clean text, code and backslashes that mean something are left alone', () => {
    for (const text of [
        'Nothing to fix here.',
        COLORED,
        // A plain quote in the story means the backslashes might be meant.
        '"Look," he says, pointing at the sign that reads \\"EXIT\\".',
        // A doubled backslash before a quote is a real backslash.
        '\\\\"Path,\\\\" she reads.',
        '',
    ]) {
        assert.equal(repairEscapedQuotesText(text), text);
    }
    assert.equal(repairEscapedQuotesText(null), '');

    const fenced = '\\"Run this,\\" Kai says.\n```js\nconst s = "a \\"quoted\\" word";\n```\n\\"Done.\\"';
    assert.equal(repairEscapedQuotesText(fenced), '"Run this," Kai says.\n```js\nconst s = "a \\"quoted\\" word";\n```\n"Done."');
    const inline = '\\"Type `echo \\"hi\\"`,\\" she says.';
    assert.equal(repairEscapedQuotesText(inline), '"Type `echo \\"hi\\"`," she says.');
    const html = '\\"See:\\" <pre>say \\"hi\\"</pre> <code>"x"</code> <!-- \\"note\\" -->';
    assert.equal(repairEscapedQuotesText(html), '"See:" <pre>say \\"hi\\"</pre> <code>"x"</code> <!-- \\"note\\" -->');
    const unclosed = '\\"Here:\\"\n```\nprint(\\"x\\")';
    assert.equal(repairEscapedQuotesText(unclosed), '"Here:"\n```\nprint(\\"x\\")');
});

test('the shown text and its swipe are repaired, other swipes and user or tool messages are not', () => {
    const userText = 'I typed \\"this\\" myself.';
    const otherSwipe = '\\"Another take.\\"';
    const chat = [
        { is_user: true, mes: userText },
        { is_user: false, mes: DAMAGED, swipe_id: 1, swipes: [otherSwipe, DAMAGED, 'Plain.'] },
        { is_user: false, mes: `Tool output ${DAMAGED}`, extra: { tool_invocations: [] } },
        { is_user: false, mes: COLORED },
        { is_user: false, mes: DAMAGED },
    ];
    assert.equal(countChatEscapedQuoteRepairs(chat), 2);
    const report = repairChatEscapedQuotes(chat);
    assert.equal(report.messageCount, 2);
    assert.deepEqual(report.changes.map(change => change.index), [1, 4]);
    assert.equal(chat[0].mes, userText);
    assert.equal(chat[1].mes, REPAIRED);
    assert.deepEqual(chat[1].swipes, [otherSwipe, REPAIRED, 'Plain.']);
    assert.equal(chat[2].mes, `Tool output ${DAMAGED}`);
    assert.equal(chat[3].mes, COLORED);
    assert.equal(chat[4].mes, REPAIRED);
    assert.equal(chat[4].swipes, undefined);
    assert.equal(countChatEscapedQuoteRepairs(chat), 0);

    assert.deepEqual(restoreChatColorMarkup(chat, report.changes), [1, 4]);
    assert.equal(chat[1].mes, DAMAGED);
    assert.deepEqual(chat[1].swipes, [otherSwipe, DAMAGED, 'Plain.']);
    assert.equal(chat[4].mes, DAMAGED);
});

test('an edited swipe that no longer matches the shown text keeps its own wording', () => {
    const chat = [{ is_user: false, mes: DAMAGED, swipe_id: 0, swipes: ['\\"Older draft.\\"'] }];
    repairChatEscapedQuotes(chat);
    assert.equal(chat[0].mes, REPAIRED);
    assert.deepEqual(chat[0].swipes, ['\\"Older draft.\\"']);
});

test('the escaped-quote repair edits the open chat and its undo puts the text back', async () => {
    const chat = [{ is_user: false, mes: DAMAGED, swipe_id: 0, swipes: [DAMAGED] }];
    globalThis.__dcCleanupContext = { chat, chatMetadata: {}, chatId: 'c2', characterId: 0, characters: [{ avatar: 'makima.png' }] };

    const report = await applyEscapedQuoteRepair();
    assert.equal(report.messageCount, 1);
    assert.equal(chat[0].mes, REPAIRED);
    assert.deepEqual(chat[0].swipes, [REPAIRED]);
    assert.equal(await report.undo(), true);
    assert.equal(chat[0].mes, DAMAGED);
    assert.deepEqual(chat[0].swipes, [DAMAGED]);

    chat[0].mes = COLORED;
    chat[0].swipes = [COLORED];
    const empty = await applyEscapedQuoteRepair();
    assert.equal(empty.messageCount, 0);
    assert.equal(empty.undo, null);
    assert.equal(chat[0].mes, COLORED);

    assert.equal(formatEscapedQuoteRepairToast(1), 'Fixed escaped quotes in 1 message.');
    assert.equal(formatEscapedQuoteRepairToast(3), 'Fixed escaped quotes in 3 messages.');
});

test('Dialogue Colors toast formatters emit exact singular and plural messages across all 22 branches', () => {
    assert.equal(formatColorizedMessagesToast(1, 0, true), 'Colorized 1 message.');
    assert.equal(formatColorizedMessagesToast(3, 0, true), 'Colorized 3 messages.');
    assert.equal(formatColorizedMessagesToast(1, 2, true), 'Colorized 1 message (2 skipped - no speaker/color match).');
    assert.equal(formatColorizedMessagesToast(3, 2, true), 'Colorized 3 messages (2 skipped - no speaker/color match).');
    assert.equal(formatColorizedMessagesToast(1, 0, false), 'Colorized 1 message; the host did not confirm the chat save.');
    assert.equal(formatColorizedMessagesToast(3, 0, false), 'Colorized 3 messages; the host did not confirm the chat save.');
    assert.equal(formatColorizedMessagesToast(1, 2, false), 'Colorized 1 message (2 skipped - no speaker/color match); the host did not confirm the chat save.');
    assert.equal(formatColorizedMessagesToast(3, 2, false), 'Colorized 3 messages (2 skipped - no speaker/color match); the host did not confirm the chat save.');

    assert.equal(formatRandomizedColorsToast(1, 0), 'Randomized 1 unlocked color.');
    assert.equal(formatRandomizedColorsToast(3, 0), 'Randomized 3 unlocked colors.');
    assert.equal(formatRandomizedColorsToast(1, 2), 'Randomized 1 unlocked color; skipped 2 locked.');
    assert.equal(formatRandomizedColorsToast(3, 2), 'Randomized 3 unlocked colors; skipped 2 locked.');

    assert.equal(formatSetGroupToast(1, 0), 'Set group for 1 character.');
    assert.equal(formatSetGroupToast(3, 0), 'Set group for 3 characters.');
    assert.equal(formatSetGroupToast(1, 2), 'Set group for 1 character; applied its profile to 2.');
    assert.equal(formatSetGroupToast(3, 2), 'Set group for 3 characters; applied its profile to 2.');

    assert.equal(formatCleanedMessagesToast(1, 0), 'Cleaned 1 message.');
    assert.equal(formatCleanedMessagesToast(2, 0), 'Cleaned 2 messages.');
    assert.equal(formatCleanedMessagesToast(1, 1), 'Cleaned 1 message (1 swipe).');
    assert.equal(formatCleanedMessagesToast(2, 1), 'Cleaned 2 messages (1 swipe).');
    assert.equal(formatCleanedMessagesToast(1, 2), 'Cleaned 1 message (2 swipes).');
    assert.equal(formatCleanedMessagesToast(2, 2), 'Cleaned 2 messages (2 swipes).');
});

test('Dialogue Colors M102b toast formatters emit exact singular and plural messages across all 30 branches', () => {
    assert.equal(formatConflictRepairToast(1, 1), 'Recolored 1 character; 1 conflict remains.');
    assert.equal(formatConflictRepairToast(1, 3), 'Recolored 1 character; 3 conflicts remain.');
    assert.equal(formatConflictRepairToast(2, 1), 'Recolored 2 characters; 1 conflict remains.');
    assert.equal(formatConflictRepairToast(2, 3), 'Recolored 2 characters; 3 conflicts remain.');

    assert.equal(formatRestoredTablesToast(1, 0), 'Restored 1 stored color table.');
    assert.equal(formatRestoredTablesToast(2, 0), 'Restored 2 stored color tables.');
    assert.equal(formatRestoredTablesToast(1, 1), 'Restored 1 stored color table. Skipped 1 key that now exists.');
    assert.equal(formatRestoredTablesToast(2, 1), 'Restored 2 stored color tables. Skipped 1 key that now exists.');
    assert.equal(formatRestoredTablesToast(1, 3), 'Restored 1 stored color table. Skipped 3 keys that now exist.');
    assert.equal(formatRestoredTablesToast(2, 3), 'Restored 2 stored color tables. Skipped 3 keys that now exist.');

    assert.equal(formatDeletedCharactersToast(1, 0), 'Deleted 1 selected character.');
    assert.equal(formatDeletedCharactersToast(2, 0), 'Deleted 2 selected characters.');
    assert.equal(formatDeletedCharactersToast(1, 1), 'Deleted 1 selected character. Kept 1 pinned character.');
    assert.equal(formatDeletedCharactersToast(2, 1), 'Deleted 2 selected characters. Kept 1 pinned character.');
    assert.equal(formatDeletedCharactersToast(1, 3), 'Deleted 1 selected character. Kept 3 pinned characters.');
    assert.equal(formatDeletedCharactersToast(2, 3), 'Deleted 2 selected characters. Kept 3 pinned characters.');

    assert.equal(formatDomVerificationToast(1, 1), 'Verified DOM colors: applied 1 correction, queued 1 suggestion for review.');
    assert.equal(formatDomVerificationToast(1, 2), 'Verified DOM colors: applied 1 correction, queued 2 suggestions for review.');
    assert.equal(formatDomVerificationToast(2, 1), 'Verified DOM colors: applied 2 corrections, queued 1 suggestion for review.');
    assert.equal(formatDomVerificationToast(2, 2), 'Verified DOM colors: applied 2 corrections, queued 2 suggestions for review.');

    assert.equal(formatVerificationStoppedToast(1, 0, 0), 'Verification stopped after 1 message: the provider request failed.');
    assert.equal(formatVerificationStoppedToast(3, 0, 0), 'Verification stopped after 3 messages: the provider request failed.');
    assert.equal(formatVerificationStoppedToast(1, 1, 1), 'Verification stopped after 1 message: the provider request failed. Applied 1 correction and queued 1 suggestion before stopping.');
    assert.equal(formatVerificationStoppedToast(1, 1, 2), 'Verification stopped after 1 message: the provider request failed. Applied 1 correction and queued 2 suggestions before stopping.');
    assert.equal(formatVerificationStoppedToast(1, 2, 1), 'Verification stopped after 1 message: the provider request failed. Applied 2 corrections and queued 1 suggestion before stopping.');
    assert.equal(formatVerificationStoppedToast(1, 2, 2), 'Verification stopped after 1 message: the provider request failed. Applied 2 corrections and queued 2 suggestions before stopping.');
    assert.equal(formatVerificationStoppedToast(3, 1, 1), 'Verification stopped after 3 messages: the provider request failed. Applied 1 correction and queued 1 suggestion before stopping.');
    assert.equal(formatVerificationStoppedToast(3, 1, 2), 'Verification stopped after 3 messages: the provider request failed. Applied 1 correction and queued 2 suggestions before stopping.');
    assert.equal(formatVerificationStoppedToast(3, 2, 1), 'Verification stopped after 3 messages: the provider request failed. Applied 2 corrections and queued 1 suggestion before stopping.');
    assert.equal(formatVerificationStoppedToast(3, 2, 2), 'Verification stopped after 3 messages: the provider request failed. Applied 2 corrections and queued 2 suggestions before stopping.');
});
