import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { expect, jest, test } from '@jest/globals';
import { beginRoleplaySave, bindRoleplayAccount, finishRoleplaySave, rememberRoleplayRead, sendRoleplaySave } from '../public/scripts/roleplay-save-chain.js';
import { fingerprintMessages, rememberChatPatchBase } from '../public/scripts/chat-patch-save.js';

const source = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const functions = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(row => row.declaration ?? row)
    .filter(row => ['refreshCurrentChatFromSaved', 'adoptSavedChatTail', 'SAME_CHAT_REFRESH'].includes(row.id?.name ?? row.declarations?.[0]?.id?.name))
    .map(row => source.slice(row.start, row.end)).join('\n');

function fixture() {
    const no = () => {};
    const chat = [{ mes: 'Keep this reply.', extra: {} }];
    const reload = jest.fn();
    const redraw = jest.fn();
    const remove = jest.fn();
    const read = jest.fn(async () => ({ records: [{ chat_metadata: { stylePins: ['kept'] } }, ...chat, { mes: 'Saved reply.', extra: {} }], evidence: {} }));
    const runtime = vm.createContext({
        console, chat, chat_metadata: { stylePins: ['kept'] }, chatGeneration: 1, chatScrollVersion: 0, savedChatRedraw: null,
        this_chid: 0, selected_group: null, characters: [{ avatar: 'nova.png' }], is_delete_mode: false,
        isChatSaving: false, this_edit_mes_id: undefined, hasPendingChatSave: () => false,
        getCurrentChatId: () => 'chat', captureChatRenderValidity: () => () => runtime.chatGeneration === 1,
        loadRoleplayChat: read, rememberRoleplayRead: () => true, rememberChatPatchBase, fingerprintMessages,
        prepareSavedRoleplayRegexDisplay: () => null,
        reloadChatMutex: { isBusy: false }, reloadCurrentChat: reload,
        chatElement: { 0: { querySelector: selector => selector.startsWith('.mes') ? {} : null }, find: selector => ({ remove: () => remove(selector) }) },
        getRenderedChatMessageWindow: () => ({ renderedMessageCount: 1, firstMessageId: 0, lastMessageId: 0 }),
        getChatRenderWindowSize: () => 50, removeRenderedChatMessages: remove,
        cancelDebouncedMetadataSave: no, ensureMessageMediaIsArray: no,
        saveItemizedPrompts: async () => {}, loadItemizedPrompts: async () => {},
        takeChatReloadReadingAnchor: () => null, isChatScrolledNearBottom: () => true,
        isChatScrollInMotion: () => false, isChatTouchScrollInMotion: () => false, isChatScrollMoving: () => false,
        CHAT_SCROLL_SETTLE_MAX_WAIT_MS: 6000,
        runWhenChatScrollSettles: callback => callback(), runWhenChatTouchScrollStops: callback => callback(),
        captureVisibleChatMessageAnchor: () => null, normalizeChatReloadReadingAnchor: anchor => anchor,
        redisplayChat: redraw, pruneRenderedChatMessagesToWindow: no, syncRenderedChatLastMessageClass: no,
        syncChatHistoryWindowControls: no, refreshSwipeButtons: no, scrollLoadedChatToBottomThroughLifecycle: no,
        holdChatReloadReadingAnchor: no, stopChatReloadReadingAnchorHold: no,
        transferRoleplayReplacementReserve: no, syncRoleplayReplacementReserve: no,
        event_types: { CHAT_CHANGED: 'chat_id_changed', CHAT_LOADED: 'chatLoaded' }, eventSource: { emit: jest.fn(async () => {}) },
    });
    vm.runInContext(functions, runtime);
    return { runtime, read, reload, redraw, remove, chat };
}

test('a saved refresh tells chat listeners it is the same chat, not another one', async () => {
    const { runtime } = fixture();
    await runtime.refreshCurrentChatFromSaved();
    expect(runtime.eventSource.emit.mock.calls).toEqual([
        ['chat_id_changed', 'chat', { sameChat: true }],
        ['chatLoaded', { detail: { id: 0, character: { avatar: 'nova.png' }, sameChat: true } }],
    ]);
});

test('a failed saved read leaves the messages and styles on screen and propagates the failure', async () => {
    const { runtime, read, reload, redraw, remove, chat } = fixture();
    read.mockRejectedValue(new Error('Offline'));
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('Offline');
    expect(chat).toEqual([{ mes: 'Keep this reply.', extra: {} }]);
    expect(runtime.chat_metadata).toEqual({ stylePins: ['kept'] });
    expect(reload).not.toHaveBeenCalled();
    expect(redraw).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(runtime.reloadChatMutex.isBusy).toBe(false);
});

test.each(['saving', 'pending save', 'editing', 'reload busy', 'unadoptable read'])('%s cannot clear the chat or count as an adopted reply', async state => {
    const { runtime, reload, redraw, remove, chat } = fixture();
    if (state === 'saving') runtime.isChatSaving = true;
    if (state === 'pending save') runtime.hasPendingChatSave = () => true;
    if (state === 'editing') runtime.this_edit_mes_id = 0;
    if (state === 'reload busy') runtime.reloadChatMutex.isBusy = true;
    if (state === 'unadoptable read') runtime.rememberRoleplayRead = () => false;
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow();
    expect(chat).toHaveLength(1);
    expect(reload).not.toHaveBeenCalled();
    expect(redraw).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});

test.each(['tail', 'large change', 'replacement', 'group'])('%s refresh adopts the read without clearing chat identity or metadata', async kind => {
    const { runtime, read, reload, redraw, chat } = fixture();
    const extra = { inChatAgentTransformHistory: [{ beforeText: 'Draft.', afterText: 'Saved reply.' }] };
    const saved = kind === 'large change' ? Array.from({ length: 12 }, (_, index) => ({ mes: `Changed ${index}.`, extra: {} }))
        : kind === 'replacement' ? [] : [...chat];
    saved.push({ mes: 'Saved reply.', extra });
    read.mockResolvedValue({ records: [{ chat_metadata: { stylePins: ['kept'] } }, ...saved], evidence: {} });
    if (kind === 'replacement') runtime.chatElement[0].querySelector = () => null;
    if (kind === 'group') runtime.selected_group = 'group-1';
    await runtime.refreshCurrentChatFromSaved();
    expect(chat).toEqual(saved);
    expect(chat.at(-1).extra).toEqual(extra);
    expect(runtime.chatGeneration).toBe(1);
    expect(runtime.chat_metadata).toEqual({ stylePins: ['kept'] });
    expect(reload).not.toHaveBeenCalled();
    expect(redraw).toHaveBeenCalledTimes(1);
});

test('the saved reply takes over the pictures of the streamed preview it retires', async () => {
    const { runtime, redraw } = fixture();
    const preview = { id: 'neconyan-roleplay-preview' };
    runtime.chatElement.find = selector => Object.assign(selector === '#neconyan-roleplay-preview' ? [preview] : [], { remove: () => {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledTimes(1);
    expect([...redraw.mock.calls[0][0].retiringRows()]).toEqual([preview]);
});

test('a saved read completing after navigation cannot change the newly opened chat', async () => {
    const { runtime, read, redraw, reload, chat } = fixture();
    read.mockImplementation(async () => {
        runtime.chatGeneration++;
        chat.splice(0, chat.length, { mes: 'Another chat.' });
        return { records: [{}, { mes: 'Stale reply.' }], evidence: {} };
    });
    await runtime.refreshCurrentChatFromSaved();
    expect(chat).toEqual([{ mes: 'Another chat.' }]);
    expect(redraw).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
});

test('the preview remains until the saved tail has been rendered', async () => {
    const { runtime, redraw, remove } = fixture();
    redraw.mockImplementation(async options => {
        expect(options.atomic).toBe(true);
        expect(remove).not.toHaveBeenCalledWith('#neconyan-roleplay-preview');
        await Promise.resolve();
        expect(remove).not.toHaveBeenCalledWith('#neconyan-roleplay-preview');
    });
    await runtime.refreshCurrentChatFromSaved();
    expect(remove).toHaveBeenCalledWith('#neconyan-roleplay-preview');
});

test('an unchanged read preserves the detached original for a cancelled replacement to restore', async () => {
    const { runtime, read, redraw, remove, chat } = fixture();
    chat.push({ mes: 'Original reply.', extra: {} });
    // The original is held by the replacement marker, so the visible window ends before it.
    read.mockResolvedValue({ records: [{ chat_metadata: runtime.chat_metadata }, ...chat], evidence: {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalledWith('[data-roleplay-replacement]');
    expect(chat.at(-1).mes).toBe('Original reply.');
});

test.each([1, 2])('a kept thinking-only append redraws the detached source at %s and the new reply', async replacementIndex => {
    const { runtime, read, redraw, remove, chat } = fixture();
    chat.splice(0, chat.length, ...Array.from({ length: 3 }, (_, index) => ({ mes: `Original ${index}.`,
        swipes: ['Older alternative.', `Original ${index}.`], swipe_id: 1, extra: {} })));
    const originals = structuredClone(chat);
    const kept = { mes: '', extra: { reasoning: 'Paid thinking.',
        generation_outcome: { version: 1, status: 'error', reason: 'reasoning_only' } } };
    const visible = [0, 1, 2].filter(index => index !== replacementIndex);
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: visible.length,
        firstMessageId: visible[0], lastMessageId: visible.at(-1) });
    runtime.chatElement[0].querySelector = selector => {
        if (selector === '[data-roleplay-replacement]') return { dataset: { roleplayReplacement: String(replacementIndex) } };
        return /^\.mes\[mesid="(\d+)"\]$/.test(selector) && visible.includes(Number(selector.match(/\d+/)[0])) ? {} : null;
    };
    read.mockResolvedValue({ records: [{}, ...originals, kept], evidence: {} });
    let rendered;
    redraw.mockImplementation(async ({ startIndex, onCommit }) => {
        rendered = chat.slice(startIndex, startIndex + runtime.getChatRenderWindowSize());
        onCommit();
    });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(rendered).toContainEqual(originals[replacementIndex]);
    expect(rendered.at(-1)).toEqual(kept);
    expect(chat.slice(0, 3)).toEqual(originals);
    expect(remove).toHaveBeenCalledWith('[data-roleplay-replacement]');
});

test('a detached tail still follows its kept appended reply when earlier metadata fills the render window', async () => {
    const { runtime, read, redraw, chat } = fixture();
    chat.splice(0, chat.length, ...Array.from({ length: 50 }, (_, index) => ({ mes: `Reply ${index}.` })));
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: 49, firstMessageId: 0, lastMessageId: 48 });
    runtime.chatElement[0].querySelector = selector => selector === '[data-roleplay-replacement]'
        ? { dataset: { roleplayReplacement: '49' } } : selector.startsWith('.mes') ? {} : null;
    runtime.chatElement[0].clientHeight = 700;
    runtime.isChatScrolledNearBottom = () => false;
    runtime.takeChatReloadReadingAnchor = () => ({ messageId: 50, offsetTop: 100 });
    read.mockResolvedValue({ records: [{}, ...chat.map(message => ({ ...message, extra: {} })),
        { mes: '', extra: { reasoning: 'Kept thinking.' } }], evidence: {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledWith(expect.objectContaining({ startIndex: 1, replaceRenderedWindow: true, atomic: true }));
});

test.each([true, false])('a full window follows the saved tail only while reading at the bottom: %s', async nearBottom => {
    const { runtime, read, redraw, chat } = fixture();
    chat.splice(0, chat.length, ...Array.from({ length: 50 }, (_, index) => ({ mes: `Reply ${index}.` })));
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: 50, firstMessageId: 0, lastMessageId: 49 });
    runtime.isChatScrolledNearBottom = () => nearBottom;
    read.mockResolvedValue({ records: [{}, ...chat.map(message => ({ ...message, extra: {} })), { mes: 'New reply.' }], evidence: {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledWith(expect.objectContaining({ startIndex: nearBottom ? 1 : 0, replaceRenderedWindow: nearBottom, atomic: true }));
});

test.each([1, 5, 50])('a %s-message window includes the finished reply while reading above its bottom', async windowSize => {
    const { runtime, read, redraw, chat } = fixture();
    chat.splice(0, chat.length, ...Array.from({ length: 60 }, (_, index) => ({ mes: `Reply ${index}.` })));
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: windowSize, firstMessageId: 60 - windowSize, lastMessageId: 59 });
    runtime.getChatRenderWindowSize = () => windowSize;
    runtime.chatElement[0].clientHeight = 700;
    runtime.isChatScrolledNearBottom = () => false;
    const anchor = { messageId: '60', offsetTop: -200 };
    runtime.takeChatReloadReadingAnchor = () => anchor;
    runtime.holdChatReloadReadingAnchor = jest.fn(() => true);
    runtime.scrollLoadedChatToBottomThroughLifecycle = jest.fn();
    // Earlier metadata changes require redrawing more than just the appended row.
    read.mockResolvedValue({ records: [{}, ...chat.map(message => ({ ...message, extra: {} })), { mes: 'Completed reply.' }], evidence: {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledWith(expect.objectContaining({ startIndex: 61 - windowSize, replaceRenderedWindow: true, atomic: true }));
    expect(runtime.holdChatReloadReadingAnchor).toHaveBeenCalledWith(anchor, expect.any(Function));
    expect(runtime.scrollLoadedChatToBottomThroughLifecycle).not.toHaveBeenCalled();
});

test.each(['preview below viewport', 'older history', 'append only'])('saved readback preserves %s instead of rebuilding the tail unnecessarily', async scenario => {
    const { runtime, read, redraw, chat } = fixture();
    chat.splice(0, chat.length, ...Array.from({ length: 30 }, (_, index) => ({ mes: `Reply ${index}.` })));
    const older = scenario === 'older history';
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: 5, firstMessageId: older ? 10 : 25, lastMessageId: older ? 14 : 29 });
    runtime.getChatRenderWindowSize = () => 5;
    runtime.chatElement[0].clientHeight = 700;
    runtime.isChatScrolledNearBottom = () => false;
    runtime.takeChatReloadReadingAnchor = () => ({ messageId: '30', offsetTop: scenario === 'preview below viewport' ? 900 : 20 });
    const saved = scenario === 'append only' ? [...chat] : chat.map(message => ({ ...message, extra: {} }));
    read.mockResolvedValue({ records: [{}, ...saved, { mes: 'Completed reply.' }], evidence: {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledWith(expect.objectContaining({ startIndex: older ? 10 : scenario === 'append only' ? 30 : 25, replaceRenderedWindow: false }));
});

test('a failed redraw leaves the preview available and the next readback retries the redraw', async () => {
    const { runtime, read, redraw, remove, chat } = fixture();
    const previous = [...chat];
    read.mockResolvedValue({ records: [{ chat_metadata: { stylePins: ['new'] } }, ...previous, { mes: 'Final reply.' }], evidence: {} });
    redraw.mockRejectedValueOnce(new Error('Render interrupted'));
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('Render interrupted');
    expect(remove).not.toHaveBeenCalled();
    expect(chat.at(-1).mes).toBe('Final reply.');
    expect(runtime.chat_metadata).toEqual({ stylePins: ['new'] });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledTimes(2);
    expect(chat.at(-1).mes).toBe('Final reply.');
    expect(runtime.chat_metadata).toEqual({ stylePins: ['new'] });
    expect(remove).toHaveBeenCalledWith('#neconyan-roleplay-preview');
});

test('an editor opened during prompt storage leaves the old data and preview intact', async () => {
    const { runtime, redraw, remove, chat } = fixture();
    runtime.loadItemizedPrompts = async () => { runtime.this_edit_mes_id = 0; };
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('not ready');
    expect(chat).toHaveLength(1);
    expect(redraw).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
});

test('a deleted row after a failed redraw cannot leave the completed reply outside the retry', async () => {
    const { runtime, read, redraw, chat } = fixture();
    chat.push({ mes: 'Second old reply.' });
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: 2, firstMessageId: 0, lastMessageId: 1 });
    read.mockResolvedValueOnce({ records: [{}, ...chat, { mes: 'Completed reply.' }], evidence: {} });
    redraw.mockRejectedValueOnce(new Error('Render interrupted'));
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('Render interrupted');
    // Deleting an earlier row renumbers the old visible messages and the new data.
    chat.splice(0, 1);
    runtime.getRenderedChatMessageWindow = () => ({ renderedMessageCount: 1, firstMessageId: 0, lastMessageId: 0 });
    read.mockResolvedValue({ records: [{}, ...chat], evidence: {} });
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledTimes(2);
    expect(redraw).toHaveBeenLastCalledWith(expect.objectContaining({ startIndex: 0, replaceRenderedWindow: true }));
    expect(chat.at(-1).mes).toBe('Completed reply.');
});

test('a late pending save keeps the completed reply and does not interrupt its redraw', async () => {
    const { runtime, redraw, remove, chat } = fixture();
    redraw.mockImplementationOnce(async options => {
        runtime.hasPendingChatSave = () => true;
        expect(options.isCurrent()).toBe(true);
        expect(chat.at(-1).mes).toBe('Saved reply.');
    });
    await runtime.refreshCurrentChatFromSaved();
    expect(chat).toHaveLength(2);
    expect(remove).toHaveBeenCalledWith('#neconyan-roleplay-preview');
    expect(redraw).toHaveBeenCalledTimes(1);
});

test('a failed swipe redraw cannot restore old text for a save using the new read evidence', async () => {
    const { runtime, read, redraw, chat } = fixture();
    const saved = [{ mes: 'Paid new swipe.', extra: {} }];
    const account = { accountId: '11111111-1111-4111-8111-111111111111', dataEpoch: 1 };
    const source = { instanceId: '22222222-2222-4222-8222-222222222222', revision: 2, rawHash: 'a'.repeat(64) };
    const locator = { group: false, avatar: 'nova.png', chat: 'chat' };
    bindRoleplayAccount('failed-redraw-save', account);
    read.mockResolvedValue({ records: [{}, ...saved], evidence: { account, source } });
    runtime.rememberRoleplayRead = rememberRoleplayRead;
    redraw.mockImplementationOnce(async () => {
        runtime.hasPendingChatSave = () => true;
        throw new Error('Render interrupted');
    });
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('Render interrupted');
    // Run the real save serialisation before any readback retry. Its evidence
    // and text must both describe the new swipe, never old text with new authority.
    const token = beginRoleplaySave(locator, { operationKey: 'save-after-render-failure' });
    const send = jest.fn(async body => ({ ok: true, status: 200, json: async () => ({ ok: true, integrity: 'saved',
        roleplay: { account, source, changed: false, operationKey: JSON.parse(body).roleplay.operationKey } }) }));
    try {
        await expect(sendRoleplaySave(token, { avatar_url: locator.avatar, file_name: locator.chat, chat: [{}, ...chat] }, send)).resolves.toMatchObject({ ok: true });
    } finally {
        await finishRoleplaySave(token);
    }
    expect(JSON.parse(send.mock.calls[0][0])).toMatchObject({ chat: [{}, ...saved], roleplay: { source } });
    runtime.hasPendingChatSave = () => false;
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledTimes(2);
});

test('an open editor during preparation keeps the new data and retries the undrawn swipe', async () => {
    const { runtime, read, redraw, chat } = fixture();
    read.mockResolvedValue({ records: [{}, { mes: 'Paid new swipe.' }], evidence: {} });
    redraw.mockImplementationOnce(async options => {
        runtime.this_edit_mes_id = 0;
        expect(options.isCurrent()).toBe(false);
    });
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('not ready');
    expect(chat[0].mes).toBe('Paid new swipe.');
    runtime.this_edit_mes_id = undefined;
    await runtime.refreshCurrentChatFromSaved();
    expect(redraw).toHaveBeenCalledTimes(2);
});

test('scrolling while batches prepare prevents a stale jump to the bottom', async () => {
    const { runtime, redraw } = fixture();
    runtime.scrollLoadedChatToBottomThroughLifecycle = jest.fn();
    redraw.mockImplementation(async () => { runtime.chatScrollVersion++; });
    await runtime.refreshCurrentChatFromSaved();
    expect(runtime.scrollLoadedChatToBottomThroughLifecycle).not.toHaveBeenCalled();
});

test('a failure after navigation never rolls back the newly opened chat', async () => {
    const { runtime, redraw, chat } = fixture();
    redraw.mockImplementation(async () => {
        runtime.chatGeneration++;
        chat.splice(0, chat.length, { mes: 'Another chat.' });
        throw new Error('Stale render failed');
    });
    await expect(runtime.refreshCurrentChatFromSaved()).rejects.toThrow('Stale render failed');
    expect(chat).toEqual([{ mes: 'Another chat.' }]);
});

test('the reading place is measured again from the preview just before the saved rows replace it', async () => {
    const { runtime, redraw } = fixture();
    const steps = [];
    let previewTop = 300;
    const previewText = { isConnected: true, getBoundingClientRect: () => ({ top: previewTop }) };
    runtime.chatElement[0].getBoundingClientRect = () => ({ top: 100 });
    runtime.chatElement.find = selector => Object.assign(selector === '#neconyan-roleplay-preview .mes_text' ? [previewText] : [],
        { remove: () => steps.push(`remove ${selector}`) });
    runtime.takeChatReloadReadingAnchor = () => ({ messageId: '1', offsetTop: 260, part: '.mes_text',
        content: { candidates: [{ key: 'P\nOld words.', occurrence: 0, offsetTop: 10 }] },
        fallback: { messageId: '0', offsetTop: 40 } });
    runtime.captureContentAnchor = (scroller, container) => {
        steps.push('capture');
        return container === previewText ? { candidates: [{ key: 'P\nWords on screen.', occurrence: 0, offsetTop: 5 }] } : null;
    };
    const restored = [];
    runtime.restoreVisibleChatMessageAnchor = anchor => { steps.push('restore'); restored.push(anchor); return true; };
    const held = [];
    runtime.holdChatReloadReadingAnchor = anchor => { held.push(anchor); return true; };
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => {
        // The reader scrolled 60px while the saved chat was being read.
        previewTop = 240;
        onBeforeCommit();
        steps.push('swap');
        onCommit();
    });

    await runtime.refreshCurrentChatFromSaved();

    const expected = { messageId: '1', offsetTop: 140, part: '.mes_text',
        content: { candidates: [{ key: 'P\nWords on screen.', occurrence: 0, offsetTop: 5 }] },
        fallback: { messageId: '0', offsetTop: -80 } };
    expect(steps).toEqual(['capture', 'swap', 'remove [data-roleplay-replacement]', 'remove #neconyan-roleplay-preview', 'restore',
        'remove [data-roleplay-replacement]', 'remove #neconyan-roleplay-preview']);
    expect(JSON.parse(JSON.stringify(restored))).toEqual([expected]);
    expect(JSON.parse(JSON.stringify(held))).toEqual([expected]);
});

test('a saved reply with no preview on screen keeps the place it was given', async () => {
    const { runtime, redraw } = fixture();
    const anchor = { messageId: '1', offsetTop: 260, part: null, fallback: null };
    runtime.takeChatReloadReadingAnchor = () => anchor;
    runtime.captureContentAnchor = jest.fn();
    runtime.restoreVisibleChatMessageAnchor = jest.fn();
    const held = [];
    runtime.holdChatReloadReadingAnchor = value => { held.push(value); return true; };
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => { onBeforeCommit(); onCommit(); });

    await runtime.refreshCurrentChatFromSaved();

    expect(runtime.captureContentAnchor).not.toHaveBeenCalled();
    expect(runtime.restoreVisibleChatMessageAnchor).not.toHaveBeenCalled();
    expect(held).toEqual([anchor]);
});

test('a row-level reply anchor re-measures the preview row top and transfers any reserve before restoring', async () => {
    const { runtime, redraw } = fixture();
    const steps = [];
    let previewRowTop = 320;
    const previewRow = { isConnected: true, getBoundingClientRect: () => ({ top: previewRowTop }) };
    const savedRow = { id: 'saved-row' };
    runtime.chatElement[0].getBoundingClientRect = () => ({ top: 100 });
    runtime.chatElement[0].querySelector = selector => selector === '.mes[mesid="1"]' ? savedRow : selector.startsWith('.mes') ? {} : null;
    runtime.chatElement.find = selector => Object.assign(selector === '#neconyan-roleplay-preview' ? [previewRow] : [],
        { remove: () => steps.push(`remove ${selector}`) });
    runtime.takeChatReloadReadingAnchor = () => ({
        messageId: '1',
        offsetTop: 220,
        fallback: { messageId: '0', offsetTop: 60 },
    });
    runtime.captureContentAnchor = jest.fn();
    runtime.transferRoleplayReplacementReserve = (from, to) => {
        steps.push(`transfer:${from === previewRow}:${to === savedRow}`);
    };
    runtime.syncRoleplayReplacementReserve = target => {
        steps.push(`sync:${target === savedRow}`);
    };
    const restored = [];
    runtime.restoreVisibleChatMessageAnchor = anchor => {
        steps.push('restore');
        restored.push(anchor);
        return true;
    };
    runtime.holdChatReloadReadingAnchor = () => true;
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => {
        previewRowTop = 280;
        onBeforeCommit();
        steps.push('swap');
        onCommit();
    });

    await runtime.refreshCurrentChatFromSaved();

    expect(runtime.captureContentAnchor).not.toHaveBeenCalled();
    expect(restored).toEqual([{
        messageId: '1',
        offsetTop: 180,
        fallback: { messageId: '0', offsetTop: 20 },
    }]);
    expect(steps.indexOf('transfer:true:true')).toBeLessThan(steps.indexOf('restore'));
    expect(steps.indexOf('restore')).toBeLessThan(steps.indexOf('sync:true'));
});

test('a preceding-row fallback anchor does not re-measure the unsaved preview row', async () => {
    const { runtime, read, redraw } = fixture();
    const previewRow = { isConnected: true, getBoundingClientRect: () => ({ top: 320 }) };
    runtime.chatElement[0].getBoundingClientRect = () => ({ top: 100 });
    runtime.chatElement.find = selector => Object.assign(selector === '#neconyan-roleplay-preview' ? [previewRow] : [], { remove: () => {} });
    const fallbackAnchor = { messageId: '0', offsetTop: 80, fallback: null };
    runtime.takeChatReloadReadingAnchor = () => fallbackAnchor;
    runtime.restoreVisibleChatMessageAnchor = jest.fn();
    const held = [];
    runtime.holdChatReloadReadingAnchor = value => { held.push(value); return true; };
    read.mockResolvedValue({
        records: [{ chat_metadata: { stylePins: ['kept'] } }, { mes: 'Keep this reply.', extra: {} }, { mes: 'Speaker 1.', extra: {} }, { mes: 'Speaker 2.', extra: {} }],
        evidence: {},
    });
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => { onBeforeCommit(); onCommit(); });

    await runtime.refreshCurrentChatFromSaved();

    expect(runtime.restoreVisibleChatMessageAnchor).not.toHaveBeenCalled();
    expect(held).toEqual([fallbackAnchor]);
});

test('a saved chat refresh waits for active scrolling after reading from the server and drops a stale saved anchor', async () => {
    const { runtime, read, redraw } = fixture();
    let inMotion = false;
    const settleWaiters = [];
    runtime.isChatScrollMoving = () => inMotion;
    runtime.runWhenChatScrollSettles = callback => settleWaiters.push(callback);
    const staleAnchor = { messageId: '0', offsetTop: 320, part: null, fallback: null };
    const freshAnchor = { messageId: '0', offsetTop: 120, part: null, fallback: null };
    runtime.takeChatReloadReadingAnchor = () => staleAnchor;
    runtime.captureVisibleChatMessageAnchor = () => freshAnchor;
    runtime.isChatScrolledNearBottom = () => false;
    const held = [];
    runtime.holdChatReloadReadingAnchor = value => { held.push(value); return true; };

    let releaseRead;
    read.mockImplementation(() => new Promise(resolve => { releaseRead = resolve; }));
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => { onBeforeCommit(); onCommit(); });

    const refreshPromise = runtime.refreshCurrentChatFromSaved();
    // Reader starts scrolling while the saved chat is being fetched.
    inMotion = true;
    runtime.chatScrollVersion += 1;
    releaseRead({
        records: [{ chat_metadata: { stylePins: ['kept'] } }, { mes: 'Updated saved reply.', extra: {} }],
        evidence: {},
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));

    // Must not redraw while the reader is actively scrolling.
    expect(redraw).not.toHaveBeenCalled();
    expect(settleWaiters).toHaveLength(1);

    inMotion = false;
    settleWaiters.shift()();
    await refreshPromise;

    expect(redraw).toHaveBeenCalledTimes(1);
    expect(held).toEqual([freshAnchor]);
});

test('a finger resting still on the chat does not hold back the saved reply or its reading place', async () => {
    const { runtime, redraw } = fixture();
    // The finger is down, so the old checks report motion, but nothing is scrolling.
    runtime.isChatScrollInMotion = () => true;
    runtime.isChatTouchScrollInMotion = () => true;
    runtime.isChatScrollMoving = () => false;
    runtime.runWhenChatScrollSettles = jest.fn();
    let previewTop = 300;
    const previewText = { isConnected: true, getBoundingClientRect: () => ({ top: previewTop }) };
    runtime.chatElement[0].getBoundingClientRect = () => ({ top: 100 });
    runtime.chatElement.find = selector => Object.assign(selector === '#neconyan-roleplay-preview .mes_text' ? [previewText] : [], { remove: () => {} });
    const anchor = { messageId: '1', offsetTop: 200, part: '.mes_text', content: null, fallback: null };
    runtime.takeChatReloadReadingAnchor = () => anchor;
    runtime.captureContentAnchor = () => null;
    runtime.isChatScrolledNearBottom = () => false;
    const restores = [];
    runtime.restoreVisibleChatMessageAnchor = (value, options) => { restores.push(options); return true; };
    const held = [];
    runtime.holdChatReloadReadingAnchor = value => { held.push(value); return true; };
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => { previewTop = 280; onBeforeCommit(); onCommit(); });

    await runtime.refreshCurrentChatFromSaved();

    expect(runtime.runWhenChatScrollSettles).not.toHaveBeenCalled();
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(JSON.parse(JSON.stringify(restores))).toEqual([{ immediate: true }]);
    expect(held).toHaveLength(1);
});

test('both scroll waits in one saved refresh share a single deadline', async () => {
    const { runtime, read, redraw } = fixture();
    let moving = true;
    const waits = [];
    runtime.isChatScrollMoving = () => moving;
    runtime.runWhenChatScrollSettles = (callback, options) => waits.push({ callback, options });
    let releaseRead;
    read.mockImplementation(() => new Promise(resolve => { releaseRead = resolve; }));
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => { onBeforeCommit(); onCommit(); });

    const refreshPromise = runtime.refreshCurrentChatFromSaved();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(waits).toHaveLength(1);
    // Still scrolling when the first wait gives up; the saved chat arrives during the next scroll.
    waits[0].callback();
    await new Promise(resolve => setTimeout(resolve, 0));
    releaseRead({ records: [{ chat_metadata: { stylePins: ['kept'] } }, { mes: 'Updated saved reply.', extra: {} }], evidence: {} });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(waits).toHaveLength(2);
    expect(redraw).not.toHaveBeenCalled();
    moving = false;
    waits[1].callback();
    await refreshPromise;

    expect(redraw).toHaveBeenCalledTimes(1);
    expect(waits[0].options.isMoving).toBe(runtime.isChatScrollMoving);
    expect(waits[1].options).toBe(waits[0].options);
    expect(waits[0].options.deadline).toBeGreaterThan(Date.now());
    expect(waits[0].options.deadline).toBeLessThanOrEqual(Date.now() + 6000);
});

test('finishHandover attaches the replacement reserve to the saved reply row, not an earlier reading anchor', async () => {
    const { runtime, read, redraw } = fixture();
    const previewRow = { isConnected: true, getBoundingClientRect: () => ({ top: 1200 }) };
    const earlierRow = { isConnected: true, id: 'row-0' };
    const savedReplyRow = { isConnected: true, id: 'row-2' };
    runtime.chatElement[0].getBoundingClientRect = () => ({ top: 100 });
    runtime.chatElement[0].querySelector = selector => {
        if (selector === '.mes[mesid="0"]') return earlierRow;
        if (selector === '.mes[mesid="2"]') return savedReplyRow;
        return null;
    };
    runtime.chatElement.find = selector => {
        if (selector === '#neconyan-roleplay-preview') return Object.assign([previewRow], { remove: () => {} });
        return Object.assign([], { remove: () => {} });
    };
    const earlierAnchor = { messageId: '0', offsetTop: 40, fallback: null };
    runtime.takeChatReloadReadingAnchor = () => earlierAnchor;
    const transferredTargets = [];
    runtime.transferRoleplayReplacementReserve = (preview, target) => {
        transferredTargets.push({ preview, target });
    };
    const syncedTargets = [];
    runtime.syncRoleplayReplacementReserve = target => {
        syncedTargets.push(target);
    };
    runtime.holdChatReloadReadingAnchor = () => true;
    read.mockResolvedValue({
        records: [
            { chat_metadata: { stylePins: ['kept'] } },
            { mes: 'Earlier message.', extra: {} },
            { mes: 'Second message.', extra: {} },
            { mes: 'Saved reply with finished Companions.', extra: {} },
        ],
        evidence: {},
    });
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => {
        onBeforeCommit();
        onCommit();
    });

    await runtime.refreshCurrentChatFromSaved();

    expect(transferredTargets).toEqual([{ preview: previewRow, target: savedReplyRow }]);
    expect(syncedTargets).toEqual([savedReplyRow]);
});

test('a saved chat refresh keeps the existing reading anchor if re-capturing the visible anchor returns null', async () => {
    const { runtime, read, redraw } = fixture();
    const existingAnchor = { messageId: '0', offsetTop: 140, part: null, fallback: null };
    runtime.takeChatReloadReadingAnchor = () => existingAnchor;
    runtime.captureVisibleChatMessageAnchor = () => null;
    runtime.isChatScrolledNearBottom = () => false;
    const held = [];
    runtime.holdChatReloadReadingAnchor = value => { held.push(value); return true; };

    let releaseRead;
    read.mockImplementation(() => new Promise(resolve => { releaseRead = resolve; }));
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => { onBeforeCommit(); onCommit(); });

    const refreshPromise = runtime.refreshCurrentChatFromSaved();
    runtime.chatScrollVersion += 1;
    releaseRead({
        records: [{ chat_metadata: { stylePins: ['kept'] } }, { mes: 'Updated saved reply.', extra: {} }],
        evidence: {},
    });
    await refreshPromise;

    expect(held).toEqual([existingAnchor]);
});

test.each([
    { label: 'a named reading anchor', nearBottom: false, anchor: { messageId: '1', offsetTop: 140 }, inMotion: false, expectedKeepView: true },
    { label: 'an active touch scroll near the bottom', nearBottom: true, anchor: null, inMotion: true, expectedKeepView: true },
    { label: 'a still reader pinned to the bottom without an anchor', nearBottom: true, anchor: null, inMotion: false, expectedKeepView: false },
])('window pruning after tail adoption sets keepView=$expectedKeepView for $label', async ({ nearBottom, anchor, inMotion, expectedKeepView }) => {
    const { runtime } = fixture();
    const pruneCalls = [];
    runtime.isChatScrolledNearBottom = () => nearBottom;
    runtime.takeChatReloadReadingAnchor = () => anchor;
    runtime.isChatScrollInMotion = () => inMotion;
    runtime.pruneRenderedChatMessagesToWindow = options => pruneCalls.push(options);

    await runtime.refreshCurrentChatFromSaved();

    expect(pruneCalls).toHaveLength(1);
    expect(pruneCalls[0]).toEqual(expect.objectContaining({ pruneFrom: 'start', keepView: expectedKeepView }));
});

test('measureHandover switches between body-text and row-top anchors when the reader scrolls past the preview top', async () => {
    const { runtime, redraw } = fixture();
    let previewRowTop = 260;
    let previewTextTop = 380;
    const previewRow = { isConnected: true, getBoundingClientRect: () => ({ top: previewRowTop }) };
    const previewText = { isConnected: true, getBoundingClientRect: () => ({ top: previewTextTop }) };
    const fallbackRow = { isConnected: true, getBoundingClientRect: () => ({ top: 120 }) };
    runtime.chatElement[0].getBoundingClientRect = () => ({ top: 100 });
    runtime.chatElement[0].querySelector = selector => selector === '.mes[mesid="0"]' ? fallbackRow : selector.startsWith('.mes') ? {} : null;
    runtime.chatElement.find = selector => {
        if (selector === '#neconyan-roleplay-preview') return Object.assign([previewRow], { remove: () => {} });
        if (selector === '#neconyan-roleplay-preview .mes_text') return Object.assign([previewText], { remove: () => {} });
        return Object.assign([], { remove: () => {} });
    };
    runtime.takeChatReloadReadingAnchor = () => ({
        messageId: '1',
        offsetTop: -40,
        part: '.mes_text',
        content: { kind: 'text', candidates: [{ text: 'old', offsetTop: 10 }] },
        fallback: { messageId: '0', offsetTop: -180 },
    });
    runtime.captureContentAnchor = jest.fn(() => ({ kind: 'text', candidates: [{ text: 'new', offsetTop: 20 }] }));
    const restored = [];
    runtime.restoreVisibleChatMessageAnchor = anchor => {
        restored.push(anchor);
        return true;
    };
    runtime.holdChatReloadReadingAnchor = () => true;
    redraw.mockImplementation(async ({ onBeforeCommit, onCommit }) => {
        onBeforeCommit();
        onCommit();
    });

    // Reader scrolled up so the preview top is visible (260 - 100 = 160 >= -1): drops .mes_text anchor for row top.
    await runtime.refreshCurrentChatFromSaved();
    expect(runtime.captureContentAnchor).not.toHaveBeenCalled();
    expect(restored).toEqual([{
        messageId: '1',
        offsetTop: 160,
        fallback: { messageId: '0', offsetTop: 20 },
    }]);

    // Reader scrolled down inside the preview (50 - 100 = -50 < -1): upgrades row-top anchor to .mes_text.
    restored.length = 0;
    runtime.chat.splice(1);
    previewRowTop = 50;
    previewTextTop = 170;
    runtime.takeChatReloadReadingAnchor = () => ({
        messageId: '1',
        offsetTop: 160,
        fallback: { messageId: '0', offsetTop: 20 },
    });
    await runtime.refreshCurrentChatFromSaved();
    expect(runtime.captureContentAnchor).toHaveBeenCalledWith(runtime.chatElement[0], previewText);
    expect(restored).toEqual([{
        messageId: '1',
        offsetTop: 70,
        part: '.mes_text',
        content: { kind: 'text', candidates: [{ text: 'new', offsetTop: 20 }] },
        fallback: { messageId: '0', offsetTop: 20 },
    }]);
});


