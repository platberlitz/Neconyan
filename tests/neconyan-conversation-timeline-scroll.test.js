/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import {
    CONVERSATION_TIMELINE_SCROLL_QUIET_MS,
    createConversationTimelineScrollMotion,
    selectConversationTimelineWindow,
} from '../public/scripts/neconyan-conversation/timeline-window.js';

await jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    getCurrentLocale: () => 'en',
    localizeMessage: text => String(text ?? ''),
    t: (strings, ...values) => String.raw({ raw: strings }, ...values),
    translate: text => text,
}));
await jest.unstable_mockModule('../public/scripts/user.js', () => ({ getCurrentUserHandle: () => 'tester' }));

let lowMemoryActive = false;
let threadMessages = [];
const prefersReducedUiMotion = jest.fn(() => false);
await jest.unstable_mockModule('../public/scripts/ui-motion.js', () => ({ revealUi: jest.fn(), prefersReducedUiMotion }));
await jest.unstable_mockModule('../public/scripts/low-memory-mode.js', () => ({
    isLowMemoryModeActive: () => lowMemoryActive,
    subscribeLowMemoryState: () => () => {},
}));
await jest.unstable_mockModule('../public/script.js', () => ({
    characters: [{ avatar: 'char.png', name: 'Aster' }],
    default_user_avatar: 'default.png',
    getOneCharacter: async () => true,
    getThumbnailUrl: () => '',
    getThumbnailUrlForViewport: () => '',
    messageFormatting: value => value,
    name1: 'User',
}));
await jest.unstable_mockModule('../public/scripts/utils.js', () => ({ timestampToMoment: () => ({ isValid: () => false }) }));
await jest.unstable_mockModule('../public/scripts/personas.js', () => ({ user_avatar: 'persona-a.png' }));
await jest.unstable_mockModule('../public/scripts/world-info.js', () => ({ world_info: {}, world_names: [] }));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/context.js', () => ({
    createConversationBranch: (name, id = 'new-branch') => ({ id, name, messages: [] }),
    getActiveConversationBranch: () => ({ id: 'branch-a', messages: threadMessages }),
    getConversationBranches: () => [{ id: 'branch-a', messages: threadMessages }],
    getConversationGroupById: () => null,
    getConversationGroupIdForAvatar: () => '',
    getConversationPersonaId: value => String(typeof value === 'undefined' ? 'persona-a.png' : value || ''),
    getConversationThreadStore: () => ({ activeBranchId: 'branch-a', branches: { 'branch-a': { id: 'branch-a', messages: threadMessages } } }),
    getCurrentCharAvatar: () => 'char.png',
    getCurrentCharName: () => 'Aster',
    persistConversationStore: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/generation.js', () => ({
    captureConversationTextBinding: jest.fn(async () => ({})),
    commitCharacterReplyCommands: jest.fn(),
    extractCharacterReplyCommands: jest.fn(rawText => ({ text: String(rawText || '').trim(), selfieRequests: [] })),
    requestConversationSelfie: jest.fn(),
    getCharacterReplyCommandMetadata: () => null,
    normalizeConversationOutputText: value => String(value || '').trim(),
    reportConversationGenerationError: jest.fn(),
    submitConversationRewrite: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/media.js', () => ({
    getCharacterForAvatar: avatar => ({ avatar, name: 'Aster' }),
    getConversationParticipants: () => [],
    getEffectiveConversationStatus: () => 'online',
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/pals-rail.js', () => ({
    getConversationMessageAvatar: () => '',
    getConversationMessageReceipt: () => '',
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/partners.js', () => ({
    escapeRegExp: value => value,
    getCharacterMentionHandles: () => [],
    parseAvatarList: () => [],
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/personas.js', () => ({ getConnectionProfiles: () => [] }));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/prompt.js', () => ({
    buildConversationPromptMessages: jest.fn(async () => []),
    buildConversationSystemPrompt: () => '',
    fetchConversationLorebook: jest.fn(async () => null),
    renderConversationAttachments: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-scheduler.js', () => ({
    registerConversationRenderer: jest.fn(),
    scheduleInterfaceRefresh: jest.fn(),
    schedulePalsRailRender: jest.fn(),
    scheduleTimelineRender: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/render-utils.js', () => ({
    escapeHtmlAttribute: value => value,
    escapeHtmlText: value => value,
    getConversationMessageExtraFingerprint: () => '',
    hashConversationRenderFingerprint: value => value,
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/schedule.js', () => ({ getConversationReplyMaxTokens: () => 100 }));
let replyDelay = 100;
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/settings-store.js', () => ({ getSettings: () => ({ reply_delay_multiplier: replyDelay }) }));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/store-sync.js', () => ({
    assertConversationAccount: () => {},
    captureConversationStore: jest.fn(),
    flushConversationStore: jest.fn(async () => true),
    getConversationSavedSnapshot: jest.fn(() => null),
    getConversationSavedVersion: jest.fn(() => 0),
    getConversationSyncState: jest.fn(() => ({})),
    initConversationStoreSync: jest.fn(),
    persistConversationStoreDebounced: jest.fn(),
    persistConversationStoreNow: jest.fn(async () => true),
    refreshConversationStore: jest.fn(async () => null),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/timeline-search.js', () => ({ getConversationTimelineMessages: messages => messages }));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/timeline-slash-commands.js', () => ({
    appendConversationOocNote: jest.fn(),
    handleConversationSlashAction: jest.fn(),
    parseConversationReminderArgs: jest.fn(),
    parseConversationSlashCommand: jest.fn(),
    quickConversationSummarize: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/tts.js', () => ({ narrateConversationMessage: jest.fn() }));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/thread-store.js', () => ({
    addConversationReminder: jest.fn(),
    buildConversationMessageReplyReference: message => ({ messageId: message.id }),
    getConversationAttachmentSummary: () => '',
    getConversationMessagePreviewText: message => message?.mes || '',
    getConversationSeenAt: () => 0,
    getConversationThread: () => threadMessages,
    saveConversationThread: jest.fn(),
}));
await jest.unstable_mockModule('../public/scripts/neconyan-conversation/typing.js', () => ({
    getActiveTypingParticipants: () => [],
    getPrimaryTypingParticipant: () => null,
    updateLastPreviewFromConversation: jest.fn(),
    withTypingParticipant: (_participant, task) => task(),
}));

const { conversationState } = await import('../public/scripts/neconyan-conversation/state.js');
const { renderConversationTimeline } = await import('../public/scripts/neconyan-conversation/timeline-render.js');

const ROW_HEIGHT = 80;

/** Just enough DOM for the timeline: rows stack at 80px each and scrollTop clamps like a browser. */
class FakeDomNode extends EventTarget {
    constructor(tagName = 'div') {
        super();
        this.tagName = tagName;
        this.children = [];
        this.parentNode = null;
        this.dataset = {};
        this.innerHTML = '';
        this._textContent = '';
        this.isConnected = true;
        this._scrollTop = 0;
        this.clientHeight = 500;
        this.attributes = new Map();
        const classes = new Set();
        this.classList = {
            add: (...names) => names.forEach(name => classes.add(name)),
            remove: (...names) => names.forEach(name => classes.delete(name)),
            toggle: (name, force) => {
                const next = force === undefined ? !classes.has(name) : Boolean(force);
                if (next) classes.add(name);
                else classes.delete(name);
                return next;
            },
            contains: name => classes.has(name),
        };
        Object.defineProperty(this, 'className', {
            get: () => [...classes].join(' '),
            set: value => {
                classes.clear();
                String(value || '').split(/\s+/).filter(Boolean).forEach(name => classes.add(name));
            },
        });
    }

    get scrollHeight() { return Math.max(this.clientHeight, this.children.reduce((sum, child) => sum + (child._height ?? ROW_HEIGHT), 0)); }
    get scrollTop() { return this._scrollTop; }
    set scrollTop(value) { this._scrollTop = Math.max(0, Math.min(Number(value) || 0, this.scrollHeight - this.clientHeight)); }
    get textContent() { return this._textContent; }
    set textContent(value) {
        this._textContent = String(value ?? '');
        if (this._textContent === '') {
            this.children.forEach((child) => { child.parentNode = null; });
            this.children.length = 0;
        }
    }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
        if (!this.parentNode) return null;
        const index = this.parentNode.children.indexOf(this);
        return index >= 0 ? (this.parentNode.children[index + 1] || null) : null;
    }
    get offsetTop() {
        if (!this.parentNode) return 0;
        const index = this.parentNode.children.indexOf(this);
        if (index < 0) return 0;
        return this.parentNode.children.slice(0, index).reduce((sum, child) => sum + (child._height ?? ROW_HEIGHT), 0);
    }
    get offsetHeight() { return this._height ?? ROW_HEIGHT; }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    appendChild(child) {
        if (child.parentNode) child.remove();
        child.parentNode = this;
        this.children.push(child);
        return child;
    }
    insertBefore(newNode, referenceNode) {
        if (!referenceNode) return this.appendChild(newNode);
        if (newNode === referenceNode) return newNode;
        if (newNode.parentNode) newNode.remove();
        newNode.parentNode = this;
        const index = this.children.indexOf(referenceNode);
        if (index < 0) this.children.push(newNode);
        else this.children.splice(index, 0, newNode);
        return newNode;
    }
    replaceWith(nextNode) {
        if (!this.parentNode) return;
        const parent = this.parentNode;
        const index = parent.children.indexOf(this);
        if (index >= 0) {
            if (nextNode.parentNode) nextNode.remove();
            nextNode.parentNode = parent;
            parent.children[index] = nextNode;
            this.parentNode = null;
        }
    }
    remove() {
        if (!this.parentNode) return;
        const index = this.parentNode.children.indexOf(this);
        if (index >= 0) this.parentNode.children.splice(index, 1);
        this.parentNode = null;
    }
    append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
    prepend(...nodes) { for (let index = nodes.length - 1; index >= 0; index--) this.insertBefore(nodes[index], this.firstChild); }
    querySelector() { return null; }
    querySelectorAll(selector) {
        if (selector === '.sb-conversation-history-button') {
            return this.children.filter(child => child.dataset?.sbConversationHistoryNav).flatMap(container => container.children);
        }
        return [];
    }
}

function makeMessage(index) {
    return { id: `m-${index}`, role: index % 2 ? 'character' : 'user', name: index % 2 ? 'Aster' : 'User', mes: `Line ${index}`, created_at: 1000 + index, extra: {} };
}

const messageRows = timeline => timeline.children.filter(node => node.classList.contains('sb-conversation-message'));
const rowById = (timeline, id) => messageRows(timeline).find(node => node.dataset.messageId === id);
const offsetOf = (timeline, id) => rowById(timeline, id).offsetTop - timeline.scrollTop;
const gapOf = timeline => timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;

describe('Conversation timeline scroll motion tracking', () => {
    test('a finger on the timeline, or momentum soon after touch or wheel input, counts as moving', () => {
        const motion = createConversationTimelineScrollMotion();
        const position = { scrollHeight: 5000, clientHeight: 500 };
        expect(motion.isInMotion(10_000)).toBe(false);
        motion.noteInput('touchstart', { now: 10_000 });
        expect(motion.isInMotion(20_000)).toBe(true);
        motion.noteInput('touchend', { touches: 0, now: 10_500 });
        motion.noteScroll({ ...position, scrollTop: 4400, now: 10_600 });
        expect(motion.isInMotion(10_700)).toBe(true);
        expect(motion.isInMotion(10_600 + CONVERSATION_TIMELINE_SCROLL_QUIET_MS + 1)).toBe(false);
        // Scroll events long after any input are the app's own, not momentum.
        motion.noteScroll({ ...position, scrollTop: 4300, now: 14_000 });
        expect(motion.isInMotion(14_010)).toBe(false);
    });

    test('scrolling up by hand detaches the reader until they return to the bottom', () => {
        const motion = createConversationTimelineScrollMotion();
        const position = { scrollHeight: 5000, clientHeight: 500 };
        motion.noteScroll({ ...position, scrollTop: 4500, now: 1000 });
        motion.noteInput('wheel', { now: 1100 });
        motion.noteScroll({ ...position, scrollTop: 4440, now: 1110 });
        expect(motion.isDetached()).toBe(true);
        motion.noteScroll({ ...position, scrollTop: 4460, now: 1200 });
        expect(motion.isDetached()).toBe(true);
        motion.noteScroll({ ...position, scrollTop: 4490, now: 1300 });
        expect(motion.isDetached()).toBe(false);
        motion.noteScroll({ ...position, scrollTop: 4400, now: 1400 });
        motion.reattach();
        expect(motion.isDetached()).toBe(false);
    });

    test('the app\'s own scroll writes neither detach the reader nor count as motion', () => {
        const motion = createConversationTimelineScrollMotion();
        const position = { scrollHeight: 5000, clientHeight: 500 };
        motion.noteScroll({ ...position, scrollTop: 4500, now: 1000 });
        motion.noteInput('pointerdown', { now: 1100 });
        motion.noteProgrammaticScroll(3000);
        motion.noteScroll({ ...position, scrollTop: 3000, now: 1500 });
        expect(motion.isDetached()).toBe(false);
        expect(motion.isInMotion(1510)).toBe(false);
        // samplePosition ignores an unchanged position and catches a move whose event has not fired yet.
        motion.samplePosition({ ...position, scrollTop: 3000, now: 1600 });
        expect(motion.isInMotion(1610)).toBe(false);
        motion.noteInput('wheel', { now: 1700 });
        motion.samplePosition({ ...position, scrollTop: 2900, now: 1700 });
        expect(motion.isDetached()).toBe(true);
    });

    test('touch drag and its momentum count as touch motion; wheel and pointer input do not', () => {
        const motion = createConversationTimelineScrollMotion();
        const position = { scrollHeight: 5000, clientHeight: 500 };
        expect(motion.isTouchScrollInMotion(10_000)).toBe(false);
        motion.noteInput('wheel', { now: 10_000 });
        motion.noteScroll({ ...position, scrollTop: 4400, now: 10_050 });
        expect(motion.isTouchScrollInMotion(10_100)).toBe(false);
        motion.noteInput('pointerdown', { now: 10_200 });
        expect(motion.isTouchScrollInMotion(10_250)).toBe(false);
        motion.noteInput('touchstart', { now: 11_000 });
        // Real touchscreens fire pointerdown with pointerType="touch" right after touchstart.
        motion.noteInput('pointerdown', { now: 11_005, pointerType: 'touch' });
        expect(motion.isTouchScrollInMotion(20_000)).toBe(true);
        motion.noteInput('touchend', { touches: 0, now: 11_500 });
        motion.noteScroll({ ...position, scrollTop: 4300, now: 11_600 });
        expect(motion.isTouchScrollInMotion(11_700)).toBe(true);
        expect(motion.isTouchScrollInMotion(11_600 + CONVERSATION_TIMELINE_SCROLL_QUIET_MS + 1)).toBe(false);
        // Mouse or pen pointerdown clears touch mode.
        motion.noteInput('pointerdown', { now: 12_000, pointerType: 'mouse' });
        motion.noteScroll({ ...position, scrollTop: 4250, now: 12_050 });
        expect(motion.isTouchScrollInMotion(12_100)).toBe(false);
    });
});

describe('Conversation timeline window keeps rows above a reader', () => {
    const list = Array.from({ length: 230 }, (_, index) => makeMessage(index));

    test('preserveStart keeps the start row while following the latest, up to twice the window', () => {
        const opened = selectConversationTimelineWindow(list.slice(0, 210), null, { identityKey: 'k' }).descriptor;
        expect(opened.startMessageId).toBe('m-10');
        const grown = selectConversationTimelineWindow(list.slice(0, 211), opened, { identityKey: 'k', preserveStart: true });
        expect(grown.descriptor.startMessageId).toBe('m-10');
        expect(grown.messages).toHaveLength(201);
        expect(grown.descriptor.followingLatest).toBe(true);
        const slid = selectConversationTimelineWindow(list.slice(0, 211), opened, { identityKey: 'k' });
        expect(slid.descriptor.startMessageId).toBe('m-11');
        const capped = selectConversationTimelineWindow(list.slice(0, 20), selectConversationTimelineWindow(list.slice(0, 5), null, { identityKey: 'k', windowSize: 5 }).descriptor, {
            identityKey: 'k', windowSize: 5, preserveStart: true,
        });
        expect(capped.descriptor.startMessageId).toBe('m-15');
    });
});

describe('Conversation timeline redraws keep the reader in place', () => {
    let timeline;
    let frames;
    // The scroll tracker lives for the whole module, so the clock only moves forward between tests.
    let clock = 5_000_000;

    beforeEach(() => {
        jest.useFakeTimers({ now: clock });
        frames = [];
        globalThis.requestAnimationFrame = callback => frames.push(callback);
        globalThis.HTMLElement = FakeDomNode;
        globalThis.HTMLInputElement = class HTMLInputElement extends FakeDomNode {};
        timeline = new FakeDomNode('div');
        const elements = new Map([['sb_conversation_timeline', timeline]]);
        globalThis.document = { createElement: tag => new FakeDomNode(tag), getElementById: id => elements.get(id) };
        lowMemoryActive = false;
        replyDelay = 100;
        threadMessages = Array.from({ length: 210 }, (_, index) => makeMessage(index));
        Object.assign(conversationState, {
            conversationTimelineChannel: 'main',
            conversationTimelineSearchQuery: '',
            lastRenderedThreadKey: '',
            lastRenderedMessageCount: 0,
            lastTimelineFingerprint: '',
            lastTimelineTypingFingerprint: '',
            timelineWindowDescriptor: null,
            timelineBottomScrollPending: false,
        });
        renderConversationTimeline();
        flush();
    });

    afterEach(() => {
        jest.advanceTimersByTime(10_000);
        clock = Date.now();
        jest.useRealTimers();
        delete globalThis.requestAnimationFrame;
    });

    function flush(ms = 400) {
        for (let pass = 0; pass < 5; pass++) {
            while (frames.length) frames.shift()();
            jest.advanceTimersByTime(ms / 5);
        }
    }

    function appendMessage() {
        threadMessages.push(makeMessage(threadMessages.length));
        renderConversationTimeline();
        flush();
    }

    test('batched replies arrive once per line across redraws and follow the bottom', () => {
        threadMessages.push(makeMessage(211), makeMessage(213), makeMessage(215));
        renderConversationTimeline();
        const first = rowById(timeline, 'm-211');
        flush(200);
        renderConversationTimeline();
        expect(messageRows(timeline).at(-1).dataset.messageId).toBe('m-211');
        flush(250);
        expect(messageRows(timeline).at(-1).dataset.messageId).toBe('m-213');
        flush();
        expect(messageRows(timeline).at(-1).dataset.messageId).toBe('m-215');
        expect(rowById(timeline, 'm-211')).toBe(first);
        expect(gapOf(timeline)).toBe(0);
    });

    test('reduced motion shows every line immediately', () => {
        prefersReducedUiMotion.mockReturnValueOnce(true);
        threadMessages.push(makeMessage(211), makeMessage(213));
        renderConversationTimeline();
        expect(rowById(timeline, 'm-213')).toBeDefined();
    });

    test('setting Reply delay to zero releases pending lines on the next redraw', () => {
        threadMessages.push(makeMessage(211), makeMessage(213));
        renderConversationTimeline();
        expect(rowById(timeline, 'm-213')).toBeUndefined();
        replyDelay = 0;
        renderConversationTimeline();
        expect(rowById(timeline, 'm-213')).toBeDefined();
    });

    test('sending a message during a pause shows it immediately and cancels the timer', () => {
        threadMessages.push(makeMessage(211), makeMessage(213));
        renderConversationTimeline();
        threadMessages.push(makeMessage(214));
        renderConversationTimeline();
        expect(rowById(timeline, 'm-214')).toBeDefined();
        const sent = rowById(timeline, 'm-214');
        flush(800);
        expect(messageRows(timeline).at(-1)).toBe(sent);
    });

    test('a message arriving past the window keeps the reader\'s row where it was', () => {
        timeline.scrollTop = rowById(timeline, 'm-150').offsetTop - 120;
        const firstRow = messageRows(timeline)[0].dataset.messageId;
        appendMessage();
        expect(offsetOf(timeline, 'm-150')).toBe(120);
        expect(messageRows(timeline)[0].dataset.messageId).toBe(firstRow);
        expect(rowById(timeline, 'm-210')).toBeDefined();
    });

    test('rows removed above the reader are made up for by moving the scroll position', () => {
        timeline.scrollTop = rowById(timeline, 'm-150').offsetTop - 120;
        threadMessages.splice(threadMessages.findIndex(message => message.id === 'm-60'), 1);
        renderConversationTimeline();
        flush();
        expect(rowById(timeline, 'm-60')).toBeUndefined();
        expect(offsetOf(timeline, 'm-150')).toBe(120);
    });

    test('a correction owed while a finger is down waits for the gesture to end, then lands', () => {
        // A reply above the reader settles shorter (its streamed preview gave way to the saved
        // text). The reader's row moves up; the scroll position owes a matching correction.
        rowById(timeline, 'm-60')._height = ROW_HEIGHT * 3;
        timeline.scrollTop = rowById(timeline, 'm-150').offsetTop - 120;
        timeline.dispatchEvent(new Event('touchstart'));
        const settled = threadMessages.find(message => message.id === 'm-60');
        settled.mes = 'The saved reply, shorter than the preview that stood in for it.';
        renderConversationTimeline();
        flush();
        // iOS drops a scrollTop write made mid-gesture, so hold the correction instead of losing it.
        expect(offsetOf(timeline, 'm-150')).toBe(120 - ROW_HEIGHT * 2);
        timeline.dispatchEvent(new Event('touchend'));
        flush(600);
        expect(offsetOf(timeline, 'm-150')).toBe(120);
    });

    test('a reader at the bottom still follows new messages and the window slides once they are there', () => {
        expect(gapOf(timeline)).toBe(0);
        appendMessage();
        expect(gapOf(timeline)).toBe(0);
        expect(messageRows(timeline)).toHaveLength(200);
        expect(messageRows(timeline)[0].dataset.messageId).toBe('m-11');
    });

    test('no bottom pin while a finger is on the timeline; following resumes after it settles near the bottom', () => {
        timeline.dispatchEvent(new Event('touchstart'));
        appendMessage();
        expect(gapOf(timeline)).toBe(ROW_HEIGHT);
        jest.advanceTimersByTime(1000);
        expect(gapOf(timeline)).toBe(ROW_HEIGHT);
        timeline.dispatchEvent(new Event('touchend'));
        flush(600);
        expect(gapOf(timeline)).toBe(0);
    });

    test('a finger held down longer than the settle wait is still never pulled to the bottom', () => {
        timeline.dispatchEvent(new Event('touchstart'));
        appendMessage();
        jest.advanceTimersByTime(8000);
        expect(gapOf(timeline)).toBe(ROW_HEIGHT);
        timeline.dispatchEvent(new Event('touchend'));
        jest.advanceTimersByTime(4000);
        appendMessage();
        expect(gapOf(timeline)).toBe(0);
    });

    test('a reader who scrolled up within the near-bottom band is not pulled back down', () => {
        timeline.dispatchEvent(new Event('wheel'));
        timeline.scrollTop -= 60;
        timeline.dispatchEvent(new Event('scroll'));
        appendMessage();
        jest.advanceTimersByTime(3000);
        appendMessage();
        expect(gapOf(timeline)).toBe(60 + 2 * ROW_HEIGHT);
        // Choosing the latest messages explicitly brings them back down.
        conversationState.timelineBottomScrollPending = true;
        renderConversationTimeline();
        flush();
        expect(gapOf(timeline)).toBe(0);
    });

    test('an explicit request for the latest messages scrolls at once, even straight after a key or pointer press', () => {
        timeline.dispatchEvent(new Event('wheel'));
        timeline.scrollTop -= 400;
        timeline.dispatchEvent(new Event('scroll'));
        jest.advanceTimersByTime(3000);
        timeline.dispatchEvent(new Event('pointerdown'));
        timeline.dispatchEvent(new Event('keydown'));
        timeline.dispatchEvent(new Event('touchstart'));
        conversationState.timelineBottomScrollPending = true;
        renderConversationTimeline();
        expect(gapOf(timeline)).toBe(0);
        timeline.dispatchEvent(new Event('touchend'));
        flush();
    });

    test('automatic following still waits while the reader is pressing the timeline', () => {
        timeline.dispatchEvent(new Event('pointerdown'));
        timeline.dispatchEvent(new Event('touchstart'));
        appendMessage();
        expect(gapOf(timeline)).toBe(ROW_HEIGHT);
        timeline.dispatchEvent(new Event('touchend'));
        flush(600);
        expect(gapOf(timeline)).toBe(0);
    });
});
