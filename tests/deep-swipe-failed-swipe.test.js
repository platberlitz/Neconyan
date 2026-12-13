/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { EventEmitter } from '../public/lib/eventemitter.js';

const STOPPED = 'generation_stopped';
const REASONING_DONE = 'stream_reasoning_done';
const HIDE_STYLE_ID = 'deep-swipe-hide-show-more';

let chat;
let context;
let core;
let ui;
let settings;
let workflows;
let holds;
let holdEvents;
let dom;
let generateMessageSwipe;

const settle = () => new Promise(resolve => setImmediate(resolve));

function createMockDom() {
    const headChildren = [];
    const chatNodes = [];
    let styleEverAppended = false;

    const removeFrom = (list, item) => {
        const idx = list.indexOf(item);
        if (idx !== -1) list.splice(idx, 1);
    };

    const makeElement = (tagName = 'div') => {
        const classes = new Set();
        const attrs = new Map();
        const el = {
            tagName: tagName.toUpperCase(),
            id: '',
            textContent: '',
            _parentList: null,
            classList: {
                add: (...names) => names.forEach(n => classes.add(n)),
                remove: (...names) => names.forEach(n => classes.delete(n)),
                contains: name => classes.has(name),
            },
            setAttribute: (name, value) => {
                attrs.set(name, String(value));
                if (name === 'id') el.id = String(value);
            },
            getAttribute: name => (name === 'id' ? (el.id || null) : (attrs.get(name) ?? null)),
            remove: () => {
                if (el._parentList) removeFrom(el._parentList, el);
            },
        };
        return el;
    };

    const makeMesNode = (mesid, text = '') => {
        const node = makeElement('div');
        node.setAttribute('mesid', String(mesid));
        node.mesText = { textContent: text };
        node._parentList = chatNodes;
        chatNodes.push(node);
        return node;
    };

    const matchMesSelector = (list, selector) => {
        if (selector === '.mes[mesid^="stale-"]') {
            return list.filter(n => (n.getAttribute('mesid') || '').startsWith('stale-'));
        }
        if (selector === '#chat .mes' || selector === '.mes') {
            return [...list];
        }
        const exact = selector.match(/^\.mes\[mesid="([^"]+)"\]$/);
        if (exact) {
            return list.filter(n => n.getAttribute('mesid') === exact[1]);
        }
        return [];
    };

    const chatEl = {
        id: 'chat',
        set innerHTML(val) {
            if (val === '') chatNodes.length = 0;
        },
        get innerHTML() {
            return '';
        },
        querySelectorAll: selector => matchMesSelector(chatNodes, selector),
    };

    const documentMock = {
        head: {
            appendChild: el => {
                if (el.id === HIDE_STYLE_ID) styleEverAppended = true;
                el._parentList = headChildren;
                headChildren.push(el);
            },
        },
        createElement: tag => makeElement(tag),
        getElementById: id => {
            if (id === 'chat') return chatEl;
            return headChildren.find(el => el.id === id) || null;
        },
        querySelector: selector => {
            const textMatch = selector.match(/^\.mes\[mesid="([^"]+)"\] \.mes_text$/);
            if (textMatch) {
                return chatNodes.find(n => n.getAttribute('mesid') === textMatch[1])?.mesText || null;
            }
            const exact = selector.match(/^\.mes\[mesid="([^"]+)"\]$/);
            if (exact) {
                return chatNodes.find(n => n.getAttribute('mesid') === exact[1]) || null;
            }
            return null;
        },
        querySelectorAll: selector => matchMesSelector(chatNodes, selector),
    };

    return {
        documentMock,
        headChildren,
        chatNodes,
        makeMesNode,
        wasStyleEverAppended: () => styleEverAppended,
    };
}

function makeMessage(index, isUser, swipeCount = 2, swipeId = 0) {
    const label = isUser ? `User msg ${index}` : `Assistant msg ${index}`;
    const swipes = Array.from({ length: swipeCount }, (_, s) => (s === 0 ? label : `${label} (alt ${s})`));
    const swipe_info = swipes.map((_, s) => ({
        send_date: `2026-01-01T00:00:0${s}.000Z`,
        gen_started: null,
        gen_finished: null,
        extra: { api: 'openai', model: `m-${s}` },
    }));
    const active = swipes[swipeId];
    return {
        name: isUser ? 'User' : 'Nova',
        is_user: isUser,
        is_system: false,
        mes: active,
        send_date: '2026-01-01T00:00:00.000Z',
        extra: structuredClone(swipe_info[swipeId].extra),
        swipes,
        swipe_id: swipeId,
        swipe_info,
    };
}

function buildChat(specs) {
    chat.length = 0;
    dom.chatNodes.length = 0;
    specs.forEach(([isUser, swipeCount, swipeId], index) => {
        const msg = makeMessage(index, isUser, swipeCount, swipeId);
        chat.push(msg);
        dom.makeMesNode(index, msg.mes);
    });
}

async function runSwipe(messageId) {
    const target = chat[messageId];
    return generateMessageSwipe(target, messageId, context, target.is_user);
}

async function flushMicrotasks(turns = 4) {
    for (let i = 0; i < turns; i++) await settle();
}

beforeEach(async () => {
    jest.resetModules();
    dom = createMockDom();
    const no = () => {};
    Object.assign(globalThis, {
        document: dom.documentMock,
        window: {},
        localStorage: { getItem: () => null },
        $: () => ({ remove: no }),
        toastr: { info: jest.fn(() => ({})), warning: jest.fn(), error: jest.fn() },
    });

    chat = [];
    buildChat([
        [true, 2, 0],
        [false, 2, 0],
        [true, 2, 0],
        [false, 2, 0],
    ]);

    holds = new Set();
    holdEvents = [];
    settings = {
        impersonationPrompt: 'Rewrite {{input}} for {{user}}.',
        assistantPrompt: 'Continue.',
        autoAdvanceToLatest: false,
    };
    workflows = {
        ready: false,
        capturePagePrompts: jest.fn(async () => []),
        submitRoleplayWorkflow: jest.fn(async () => {}),
    };

    const eventSource = new EventEmitter();
    context = {
        chat,
        name1: 'User',
        name2: 'Nova',
        addOneMessage: jest.fn(),
        reloadCurrentChat: jest.fn(async () => {}),
        printMessages: jest.fn(async () => {
            holdEvents.push(['print', holds.size > 0]);
            await settle();
        }),
    };

    core = {
        Generate: jest.fn(async () => {
            chat.push({
                name: 'Nova',
                is_user: false,
                mes: 'Generated reply.',
                extra: {},
            });
            dom.makeMesNode(chat.length - 1, 'Generated reply.');
        }),
        eventSource,
        event_types: {
            STREAM_REASONING_DONE: REASONING_DONE,
            GENERATION_STOPPED: STOPPED,
        },
        cancelDebouncedChatSave: jest.fn(),
        saveChatConditional: jest.fn(async () => {
            holdEvents.push(['save', holds.size > 0]);
            await settle();
        }),
        stopGeneration: jest.fn(),
        getGeneratingApi: jest.fn(() => 'custom'),
        getGeneratingModel: jest.fn(() => 'test-model'),
        holdServerWrites: jest.fn(() => {
            const hold = {};
            holds.add(hold);
            return () => holds.delete(hold);
        }),
    };

    ui = {
        createSwipeOverlay: jest.fn(),
        completeSwipeOverlay: jest.fn(),
        fadeOutAndRemoveSwipeOverlay: jest.fn(),
        highlightLatestSwipeMessage: jest.fn(),
        removeSwipeOverlay: jest.fn(),
        removeInlineSwipeOverlay: jest.fn(),
        updateMessageSwipeUI: jest.fn(),
        addSwipeNavigationToMessage: jest.fn(),
    };

    const folder = '../public/scripts/extensions/third-party/Neconyan-Deep-Swipe';
    await jest.unstable_mockModule('../public/script.js', () => core);
    await jest.unstable_mockModule('../public/scripts/extensions.js', () => ({ getContext: () => context }));
    await jest.unstable_mockModule('../public/scripts/reasoning.js', () => ({ updateReasoningUI: no, ReasoningType: { Model: 'model' } }));
    await jest.unstable_mockModule('../public/scripts/neconyan-conversation/roleplay-workflows.js', () => ({
        isNativeRoleplayWorkflowReady: () => workflows.ready,
        resolvePageText: text => text,
        capturePagePrompts: (...args) => workflows.capturePagePrompts(...args),
        submitRoleplayWorkflow: (...args) => workflows.submitRoleplayWorkflow(...args),
    }));
    await jest.unstable_mockModule(`${folder}/config.js`, () => ({
        getSettings: () => settings,
        EXTENSION_NAME: 'deep-swipe',
        DEFAULT_ASSISTANT_PROMPT: 'Again.',
    }));
    await jest.unstable_mockModule(`${folder}/utils.js`, () => ({
        syncReasoningFromSwipeInfo: no,
        error: no,
        isValidMessageId: () => true,
    }));
    await jest.unstable_mockModule(`${folder}/ui.js`, () => ui);

    ({ generateMessageSwipe } = await import(`${folder}/deep-swipe.js`));
    jest.spyOn(globalThis, 'setTimeout').mockImplementation(() => 0);
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('Deep Swipe browser failure restoration', () => {
    test.each([
        ['user 1-swipe', true, 1, 0],
        ['user 2-swipe on id 0', true, 2, 0],
        ['user 3-swipe on middle id 1', true, 3, 1],
        ['assistant 1-swipe', false, 1, 0],
        ['assistant 2-swipe on id 0', false, 2, 0],
        ['assistant 3-swipe on middle id 1', false, 3, 1],
    ])('provider error preserves %s swipes, swipe_info, swipe_id, and chat without saving', async (_label, isUser, swipeCount, swipeId) => {
        buildChat([
            [true, 2, 0],
            [isUser, swipeCount, swipeId],
            [false, 2, 1],
        ]);
        const expectedChat = structuredClone(chat);
        core.Generate.mockRejectedValueOnce(new Error('Provider failed'));

        await expect(runSwipe(1)).rejects.toThrow('Provider failed');

        expect(chat).toEqual(expectedChat);
        expect(chat.some(m => m?.extra?.isDeepSwipeTemp)).toBe(false);
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(holds.size).toBe(0);
    });

    test.each([
        ['user', 0],
        ['assistant', 1],
    ])('missing assistant reply on %s message propagates exact error and preserves swipes without saving', async (_kind, messageId) => {
        const expectedChat = structuredClone(chat);
        core.Generate.mockImplementationOnce(async () => {});

        await expect(runSwipe(messageId)).rejects.toThrow('No assistant message generated');

        expect(chat).toEqual(expectedChat);
        expect(chat.some(m => m?.extra?.isDeepSwipeTemp)).toBe(false);
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
    });

    test.each([
        ['user', 0],
        ['assistant', 1],
    ])('whitespace-only reply on %s message propagates exact error without leaving blank swipe or popping swipe_info', async (_kind, messageId) => {
        const expectedChat = structuredClone(chat);
        core.Generate.mockImplementationOnce(async () => {
            chat.push({ name: 'Nova', is_user: false, mes: '   ', extra: {} });
            dom.makeMesNode(chat.length - 1, '   ');
        });

        await expect(runSwipe(messageId)).rejects.toThrow('Generation failed: no text received');

        expect(chat).toEqual(expectedChat);
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
    });

    test.each([
        ['user', 0],
        ['assistant', 1],
    ])('getCurrentApiAndModel failure on %s message preserves original swipes, swipe_info, and swipe_id', async (_kind, messageId) => {
        const expectedChat = structuredClone(chat);
        core.getGeneratingApi.mockImplementationOnce(() => {
            throw new Error('No active API');
        });

        await expect(runSwipe(messageId)).rejects.toThrow('No active API');

        expect(chat).toEqual(expectedChat);
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
    });

    test.each([
        ['user', 0, false],
        ['user', 0, true],
        ['assistant', 1, false],
        ['assistant', 1, true],
    ])('saveChatConditional rejection on %s message (autoAdvance=%s) reverts swipes, mes, extra, and refreshes swipe UI', async (_kind, messageId, autoAdvance) => {
        settings.autoAdvanceToLatest = autoAdvance;
        const expectedChat = structuredClone(chat);
        core.saveChatConditional.mockRejectedValueOnce(new Error('Offline'));

        await expect(runSwipe(messageId)).rejects.toThrow('Offline');

        expect(chat).toEqual(expectedChat);
        expect(ui.updateMessageSwipeUI).toHaveBeenCalledWith(messageId);
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(holds.size).toBe(0);
    });

    test('long-chat failure at messageId 105 restores stale-105..107 and removes temp and orphan DOM nodes', async () => {
        const specs = Array.from({ length: 108 }, (_, i) => [i % 2 === 0, 2, 0]);
        buildChat(specs);
        const expectedChat = structuredClone(chat);

        core.Generate.mockImplementationOnce(async () => {
            dom.makeMesNode(105, 'Temp user prompt DOM');
            dom.makeMesNode(106, 'Generated orphan DOM');
            throw new Error('Provider failed');
        });

        await expect(runSwipe(105)).rejects.toThrow('Provider failed');

        expect(chat).toEqual(expectedChat);
        expect(dom.documentMock.querySelectorAll('.mes[mesid^="stale-"]')).toEqual([]);
        expect(dom.chatNodes).toHaveLength(108);
        expect(dom.chatNodes.map(n => n.getAttribute('mesid'))).toEqual(
            Array.from({ length: 108 }, (_, i) => String(i)),
        );
        expect(dom.chatNodes[105].mesText.textContent).toBe(expectedChat[105].mes);
    });
});

describe('Deep Swipe listener cleanup and Stop scoping', () => {
    test.each([
        ['provider error', async () => { throw new Error('Provider failed'); }],
        ['missing reply', async () => {}],
        ['whitespace reply', async () => { chat.push({ name: 'Nova', is_user: false, mes: '   ', extra: {} }); }],
        ['save error', async () => {
            chat.push({ name: 'Nova', is_user: false, mes: 'Generated reply.', extra: {} });
            core.saveChatConditional.mockRejectedValueOnce(new Error('Offline'));
        }],
    ])('after failed Deep Swipe (%s), listeners are detached and a later Stop is a no-op', async (_label, genImpl) => {
        core.Generate.mockImplementationOnce(genImpl);
        await expect(runSwipe(1)).rejects.toThrow();

        expect(core.eventSource.events[STOPPED]).toEqual([]);
        expect(core.eventSource.events[REASONING_DONE]).toEqual([]);

        const newerMessage = makeMessage(chat.length, false, 1, 0);
        chat.push(newerMessage);
        const chatBeforeLaterStop = structuredClone(chat);

        context.printMessages.mockClear();
        core.saveChatConditional.mockClear();
        core.stopGeneration.mockClear();
        core.holdServerWrites.mockClear();
        globalThis.toastr.warning.mockClear();
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        await core.eventSource.emit(STOPPED);
        await flushMicrotasks();

        expect(chat).toEqual(chatBeforeLaterStop);
        expect(context.printMessages).not.toHaveBeenCalled();
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(core.stopGeneration).not.toHaveBeenCalled();
        expect(core.holdServerWrites).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
    });

    test.each([
        ['user', 0, false],
        ['user', 0, true],
        ['assistant', 1, false],
        ['assistant', 1, true],
    ])('after successful Deep Swipe (%s, autoAdvance=%s), swipes & swipe_info match, listeners detach, and later Stop is a no-op', async (_kind, messageId, autoAdvance) => {
        settings.autoAdvanceToLatest = autoAdvance;
        const preSwipeCount = chat[messageId].swipes.length;

        await runSwipe(messageId);

        expect(chat[messageId].swipes).toHaveLength(preSwipeCount + 1);
        expect(chat[messageId].swipe_info).toHaveLength(preSwipeCount + 1);
        expect(chat[messageId].swipes.at(-1)).toBe('Generated reply.');
        expect(core.saveChatConditional).toHaveBeenCalledTimes(1);
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(core.eventSource.events[STOPPED]).toEqual([]);
        expect(core.eventSource.events[REASONING_DONE]).toEqual([]);

        const newerMessage = makeMessage(chat.length, false, 1, 0);
        chat.push(newerMessage);
        const snapshotWithNewer = structuredClone(chat);

        context.printMessages.mockClear();
        core.saveChatConditional.mockClear();
        core.stopGeneration.mockClear();
        core.holdServerWrites.mockClear();
        globalThis.toastr.warning.mockClear();

        await core.eventSource.emit(STOPPED);
        await flushMicrotasks();

        expect(chat).toEqual(snapshotWithNewer);
        expect(context.printMessages).not.toHaveBeenCalled();
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(core.stopGeneration).not.toHaveBeenCalled();
        expect(core.holdServerWrites).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
    });

    test.each([
        ['user', 0],
        ['assistant', 1],
    ])('Stop during active %s Deep Swipe restores chat under hold, cleans DOM/listeners, and a second Stop is a no-op', async (_kind, messageId) => {
        const expectedChat = structuredClone(chat);
        core.Generate.mockImplementationOnce(async () => {
            core.eventSource.emitAndWait(STOPPED);
        });

        await runSwipe(messageId);
        await flushMicrotasks();

        expect(chat).toEqual(expectedChat);
        expect(holdEvents).toEqual([['print', true], ['save', true]]);
        expect(holds.size).toBe(0);
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(core.eventSource.events[STOPPED]).toEqual([]);
        expect(core.eventSource.events[REASONING_DONE]).toEqual([]);

        const newerMessage = makeMessage(chat.length, false, 1, 0);
        chat.push(newerMessage);
        const snapshotWithNewer = structuredClone(chat);

        context.printMessages.mockClear();
        core.saveChatConditional.mockClear();
        core.stopGeneration.mockClear();
        core.holdServerWrites.mockClear();
        globalThis.toastr.warning.mockClear();

        await core.eventSource.emit(STOPPED);
        await flushMicrotasks();

        expect(chat).toEqual(snapshotWithNewer);
        expect(context.printMessages).not.toHaveBeenCalled();
        expect(core.saveChatConditional).not.toHaveBeenCalled();
        expect(core.stopGeneration).not.toHaveBeenCalled();
        expect(core.holdServerWrites).not.toHaveBeenCalled();
        expect(globalThis.toastr.warning).not.toHaveBeenCalled();
    });

    test.each([
        ['accepted', false],
        ['refused', true],
    ])('solo server-handled Deep Swipe (%s) does not inject hide style, take hold, or register Stop listeners', async (_outcome, shouldRefuse) => {
        workflows.ready = true;
        if (shouldRefuse) {
            workflows.submitRoleplayWorkflow.mockRejectedValueOnce(new Error('Refused by server'));
        }
        const expectedChat = structuredClone(chat);

        await runSwipe(1);

        expect(core.Generate).not.toHaveBeenCalled();
        expect(core.holdServerWrites).not.toHaveBeenCalled();
        expect(dom.wasStyleEverAppended()).toBe(false);
        expect(dom.documentMock.getElementById(HIDE_STYLE_ID)).toBeNull();
        expect(core.eventSource.events[STOPPED] ?? []).toEqual([]);
        expect(core.eventSource.events[REASONING_DONE] ?? []).toEqual([]);
        expect(chat).toEqual(expectedChat);
    });
});
