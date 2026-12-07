/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

import {
    AGENT_PROGRESS_DONE_HOLD_MS,
    AGENT_PROGRESS_FAILED_HOLD_MS,
    clearAllAgentProgressToasts,
    getActiveAgentProgressToasts,
    getAgentProgressToast,
    setAgentProgressToastTranslator,
    showAgentProgressToast,
} from '../public/scripts/extensions/in-chat-agents/agent-progress-toast.js';
import {
    describeCompanionProgress,
    installRoleplayPreviewCompanionProgress,
    trackCompanionRunProgress,
} from '../public/scripts/extensions/in-chat-agents/companion/companion-progress.js';

class FakeClassList {
    constructor(element) {
        this.element = element;
    }

    get values() {
        return String(this.element.className || '').split(/\s+/).filter(Boolean);
    }

    add(...names) {
        this.element.className = [...new Set([...this.values, ...names])].join(' ');
    }

    remove(...names) {
        this.element.className = this.values.filter(name => !names.includes(name)).join(' ');
    }

    contains(name) {
        return this.values.includes(name);
    }
}

class FakeElement {
    constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.className = '';
        this.classList = new FakeClassList(this);
        this.dataset = {};
        this.attributes = new Map();
        this.children = [];
        this.parent = null;
        this.listeners = new Map();
        this.hidden = false;
        this.type = '';
        this.ownText = '';
        const properties = new Map();
        this.style = {
            setProperty: (name, value) => properties.set(name, String(value)),
            getPropertyValue: name => properties.get(name) ?? '',
        };
    }

    get textContent() {
        return this.ownText + this.children.map(child => child.textContent).join('');
    }

    set textContent(value) {
        this.children = [];
        this.ownText = String(value ?? '');
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    append(...nodes) {
        for (const node of nodes) {
            node.parent?.children.splice(node.parent.children.indexOf(node), 1);
            node.parent = this;
            this.children.push(node);
        }
    }

    appendChild(node) {
        this.append(node);
        return node;
    }

    replaceChildren(...nodes) {
        this.children = [];
        this.ownText = '';
        this.append(...nodes);
    }

    remove() {
        if (!this.parent) return;
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
    }

    contains(node) {
        return node === this || this.children.some(child => child.contains(node));
    }

    addEventListener(type, listener) {
        const list = this.listeners.get(type) ?? [];
        list.push(listener);
        this.listeners.set(type, list);
    }

    dispatch(type, event = {}) {
        for (const listener of this.listeners.get(type) ?? []) {
            listener({ type, target: this, preventDefault() {}, stopPropagation() {}, ...event });
        }
    }

    all() {
        return [this, ...this.children.flatMap(child => child.all())];
    }

    querySelectorAll(selector) {
        const className = selector.replace(/^\./, '');
        return this.all().slice(1).filter(element => element.classList.contains(className));
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }
}

function createDocument() {
    const listeners = new Map();
    return {
        body: new FakeElement('body'),
        createElement: tag => new FakeElement(tag),
        addEventListener(type, listener) {
            const list = listeners.get(type) ?? [];
            list.push(listener);
            listeners.set(type, list);
        },
        removeEventListener(type, listener) {
            listeners.set(type, (listeners.get(type) ?? []).filter(item => item !== listener));
        },
        dispatch(type, detail) {
            for (const listener of listeners.get(type) ?? []) listener({ type, detail });
        },
        listenerCount: type => (listeners.get(type) ?? []).length,
    };
}

function createToastr({ withMessage = false } = {}) {
    const shown = [];
    const api = {
        options: { onHidden: jest.fn() },
        info: jest.fn((message, title, options) => {
            const element = new FakeElement('div');
            element.className = 'toast toast-info';
            if (withMessage) {
                const titleElement = new FakeElement('div');
                titleElement.className = 'toast-title';
                const messageElement = new FakeElement('div');
                messageElement.className = 'toast-message';
                element.append(titleElement, messageElement);
            }
            const toast = { 0: element, options, stop: jest.fn(), hide: jest.fn() };
            shown.push(toast);
            return toast;
        }),
        clear: jest.fn((toast) => toast?.options?.onHidden?.()),
        remove: jest.fn(),
    };
    return { api, shown };
}

const chips = toast => toast.element.querySelectorAll('.ica--progress-chip');
const chipByName = (toast, name) => chips(toast).find(chip => chip.querySelector('.ica--progress-name').textContent === name);

describe('Agent progress toast', () => {
    let documentRef;
    let toastr;

    beforeEach(() => {
        jest.useFakeTimers();
        documentRef = createDocument();
        toastr = createToastr();
        globalThis.matchMedia = undefined;
    });

    afterEach(() => {
        clearAllAgentProgressToasts();
        setAgentProgressToastTranslator(null);
        jest.useRealTimers();
    });

    function open(options = {}) {
        return showAgentProgressToast({
            key: 'post-gen:4',
            title: 'Agent changes',
            agents: [
                { id: 'a', name: 'Prose Polish' },
                { id: 'b', name: 'NSFW Enhancer' },
                { id: 'c', name: '<img src=x onerror=alert(1)>' },
            ],
            toastrApi: toastr.api,
            documentRef,
            ...options,
        });
    }

    test('draws a sticky toast with a title, close button, progress bar and one waiting chip per Agent', () => {
        const toast = open();
        const [message, title, options] = toastr.api.info.mock.calls[0];
        expect([message, title]).toEqual(['', '']);
        expect(options).toMatchObject({ timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, closeButton: false, escapeHtml: true });

        const toastElement = toastr.shown[0][0];
        expect(toastElement.classList.contains('ica--progress-toast')).toBe(true);
        expect(toastElement.dataset.agentProgressKey).toBe('post-gen:4');
        expect(toastElement.dataset.phase).toBe('running');

        const root = toast.element;
        expect(root.getAttribute('role')).toBe('group');
        expect(root.querySelector('.ica--progress-title').textContent).toBe('Agent changes');
        expect(root.querySelector('.ica--progress-phase').hidden).toBe(true);
        const close = root.querySelector('.ica--progress-close');
        expect(close.type).toBe('button');
        expect(close.getAttribute('aria-label')).toBe('Hide Agent progress');

        const track = root.querySelector('.ica--progress-track');
        expect(track.getAttribute('role')).toBe('progressbar');
        expect(track.getAttribute('aria-valuemax')).toBe('3');
        expect(track.getAttribute('aria-valuenow')).toBe('0');
        expect(root.querySelector('.ica--progress-count').textContent).toBe('0/3');

        expect(chips(toast).map(chip => chip.dataset.status)).toEqual(['pending', 'pending', 'pending']);
        expect(chips(toast).map(chip => chip.querySelector('.ica--progress-glyph').textContent)).toEqual(['·', '·', '·']);
        expect(getAgentProgressToast('post-gen:4')).toBe(toast);
    });

    test('keeps Agent names as text, never markup', () => {
        const toast = open();
        const chip = chipByName(toast, '<img src=x onerror=alert(1)>');
        expect(chip).toBeDefined();
        expect(chip.querySelector('.ica--progress-name').children).toHaveLength(0);
        expect(chip.getAttribute('aria-label')).toBe('<img src=x onerror=alert(1)>: Waiting');
    });

    test('ticks off each Agent as it settles and keeps No changes apart from real failures', () => {
        const toast = open();
        toast.markRunning('a');
        toast.setStatus('a', 'running', { detail: 'Model: claude' });
        expect(chipByName(toast, 'Prose Polish').getAttribute('title')).toBe('Running · Model: claude');

        toast.setStatus('a', 'changed');
        toast.setStatus('b', 'unchanged');
        toast.setStatus('c', 'error', { detail: 'HTTP 500' });

        const statuses = chips(toast).map(chip => [chip.dataset.status, chip.querySelector('.ica--progress-glyph').textContent, chip.getAttribute('aria-label')]);
        expect(statuses).toEqual([
            ['changed', '✓', 'Prose Polish: Changed'],
            ['unchanged', '–', 'NSFW Enhancer: No changes'],
            ['error', '!', '<img src=x onerror=alert(1)>: Failed'],
        ]);
        expect(statuses.map(([, glyph]) => glyph)).not.toContain('×');
        expect(chipByName(toast, 'Prose Polish').getAttribute('title')).toBe('Changed · Model: claude');
        expect(toast.element.querySelector('.ica--progress-count').textContent).toBe('3/3');
        expect(toast.element.querySelector('.ica--progress-fill').style.getPropertyValue('--ica-progress')).toBe('1');
    });

    test('shows warnings with their own label', () => {
        const toast = open();
        toast.setStatus('b', 'warning', { label: 'Refused' });
        const chip = chipByName(toast, 'NSFW Enhancer');
        expect(chip.dataset.status).toBe('warning');
        expect(chip.getAttribute('aria-label')).toBe('NSFW Enhancer: Refused');
        expect(toast.getState().settled).toBe(1);
    });

    test('switches to Combining with a full bar, announces it and returns to running after', () => {
        const toast = open();
        toast.setStatus('a', 'changed').setStatus('b', 'changed');
        expect(toast.element.querySelector('.ica--progress-fill').style.getPropertyValue('--ica-progress')).toBe(String(2 / 3));

        toast.setCombining(true);
        const toastElement = toastr.shown[0][0];
        expect(toastElement.dataset.phase).toBe('combining');
        expect(toast.element.dataset.phase).toBe('combining');
        const phase = toast.element.querySelector('.ica--progress-phase');
        expect(phase.hidden).toBe(false);
        expect(phase.textContent).toBe('Combining');
        expect(toast.element.querySelector('.ica--progress-fill').style.getPropertyValue('--ica-progress')).toBe('1');
        expect(toast.element.querySelector('.ica--progress-live').textContent).toBe('Agent changes: Combining');

        toast.setCombining(false);
        expect(toast.getState().phase).toBe('running');
        expect(phase.hidden).toBe(true);
    });

    test('says Done, holds briefly, then closes itself through toastr', () => {
        const toast = open();
        toast.setStatus('a', 'changed');
        toast.finish();

        const state = toast.getState();
        expect(state.phase).toBe('done');
        expect(state.agents.map(agent => agent.status)).toEqual(['changed', 'skipped', 'skipped']);
        expect(toast.element.querySelector('.ica--progress-phase').textContent).toBe('Done');

        jest.advanceTimersByTime(AGENT_PROGRESS_DONE_HOLD_MS - 1);
        expect(toastr.api.clear).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(toastr.api.clear).toHaveBeenCalledWith(toastr.shown[0], { force: true });
        expect(toastr.api.options.onHidden).toHaveBeenCalled();
        expect(getAgentProgressToast('post-gen:4')).toBeNull();
    });

    test('ignores late updates once finished', () => {
        const toast = open();
        toast.finish();
        toast.setStatus('a', 'error');
        toast.setCombining(true);
        expect(toast.getState().phase).toBe('done');
        expect(toast.getState().agents[0].status).toBe('skipped');
    });

    test('holds failures longer and marks a stopped run', () => {
        const failed = open();
        failed.setStatus('a', 'error');
        failed.finish({ failed: true });
        expect(failed.getState().phase).toBe('failed');
        jest.advanceTimersByTime(AGENT_PROGRESS_DONE_HOLD_MS + 10);
        expect(failed.dismissed).toBe(false);
        jest.advanceTimersByTime(AGENT_PROGRESS_FAILED_HOLD_MS);
        expect(failed.dismissed).toBe(true);

        const stopped = open({ key: 'post-gen:5' });
        stopped.finish({ cancelled: true });
        expect(stopped.getState()).toMatchObject({ phase: 'stopped' });
        expect(stopped.getState().agents.map(agent => agent.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    });

    test('hover and focus keep a finished toast open until the pointer and focus leave', () => {
        const toast = open();
        const toastElement = toastr.shown[0][0];
        toastElement.dispatch('mouseenter');
        toast.finish();
        jest.advanceTimersByTime(AGENT_PROGRESS_DONE_HOLD_MS * 3);
        expect(toast.dismissed).toBe(false);

        toastElement.dispatch('focusin');
        toastElement.dispatch('mouseleave');
        jest.advanceTimersByTime(AGENT_PROGRESS_DONE_HOLD_MS * 3);
        expect(toast.dismissed).toBe(false);

        const close = toast.element.querySelector('.ica--progress-close');
        toastElement.dispatch('focusout', { relatedTarget: close });
        jest.advanceTimersByTime(AGENT_PROGRESS_DONE_HOLD_MS * 3);
        expect(toast.dismissed).toBe(false);

        toastElement.dispatch('focusout', { relatedTarget: null });
        jest.advanceTimersByTime(AGENT_PROGRESS_DONE_HOLD_MS);
        expect(toast.dismissed).toBe(true);
    });

    test('the close button hides the toast at once and leaves the run going', () => {
        const toast = open();
        toast.element.querySelector('.ica--progress-close').dispatch('click');
        expect(toast.dismissed).toBe(true);
        expect(toastr.api.clear).toHaveBeenCalledTimes(1);
        expect(getActiveAgentProgressToasts()).toEqual([]);
        expect(() => toast.setStatus('a', 'changed').finish()).not.toThrow();
        jest.advanceTimersByTime(AGENT_PROGRESS_FAILED_HOLD_MS);
        expect(toastr.api.clear).toHaveBeenCalledTimes(1);
    });

    test('removes the toast without its fade when motion is reduced', () => {
        documentRef.body.classList.add('reduced-motion');
        const toast = open();
        expect(toastr.api.info.mock.calls[0][2]).toMatchObject({ showDuration: 0, hideDuration: 0 });
        toast.dismiss();
        expect(toastr.shown[0].stop).toHaveBeenCalledWith(true, true);
        expect(toastr.api.remove).toHaveBeenCalledWith(toastr.shown[0]);
        expect(toastr.api.clear).not.toHaveBeenCalled();
        expect(toastr.api.options.onHidden).toHaveBeenCalled();
    });

    test('puts its content in the toastr message box when there is one', () => {
        toastr = createToastr({ withMessage: true });
        const toast = open();
        const toastElement = toastr.shown[0][0];
        expect(toastElement.querySelector('.toast-title')).toBeNull();
        expect(toastElement.querySelector('.toast-message').children).toEqual([toast.element]);
    });

    test('a new toast with the same key replaces the old one, and clear-all can pick a kind', () => {
        const first = open();
        const second = open();
        expect(first.dismissed).toBe(true);
        expect(getAgentProgressToast('post-gen:4')).toBe(second);

        const companion = open({ key: 'companion:4', kind: 'companion', title: 'Companion agents' });
        expect(getActiveAgentProgressToasts()).toHaveLength(2);
        clearAllAgentProgressToasts({ kind: 'post-gen' });
        expect(second.dismissed).toBe(true);
        expect(companion.dismissed).toBe(false);
        clearAllAgentProgressToasts();
        expect(companion.dismissed).toBe(true);
    });

    test('does nothing visible without Agents and still tracks state without a DOM', () => {
        const empty = open({ agents: [] });
        expect(empty.dismissed).toBe(true);
        expect(toastr.api.info).not.toHaveBeenCalled();

        const headless = showAgentProgressToast({ key: 'k', title: 'Agent changes', agents: [{ id: 'a', name: 'A' }], toastrApi: toastr.api, documentRef: {} });
        expect(headless.element).toBeNull();
        headless.setStatus('a', 'changed');
        expect(headless.getState()).toMatchObject({ settled: 1, total: 1 });
    });

    test('translates its fixed wording', () => {
        setAgentProgressToastTranslator(text => `[${text}]`);
        const toast = open();
        expect(toast.element.querySelector('.ica--progress-title').textContent).toBe('[Agent changes]');
        expect(chipByName(toast, 'Prose Polish').getAttribute('aria-label')).toBe('Prose Polish: [Waiting]');
    });
});

describe('Companion progress', () => {
    let documentRef;
    let toastr;

    beforeEach(() => {
        jest.useFakeTimers();
        documentRef = createDocument();
        toastr = createToastr();
    });

    afterEach(() => {
        clearAllAgentProgressToasts();
        jest.useRealTimers();
    });

    test('maps stored Companion results to chips', () => {
        expect(describeCompanionProgress(null)).toBeNull();
        expect(describeCompanionProgress({ status: 'pending' })).toEqual({ status: 'running' });
        expect(describeCompanionProgress({ status: 'done' })).toEqual({ status: 'done' });
        expect(describeCompanionProgress({ status: 'done', lastRunError: 'HTTP 500' })).toEqual({ status: 'error', detail: 'HTTP 500' });
        expect(describeCompanionProgress({ status: 'done', lastRunError: 'Stopped', lastRunFailureKind: 'cancelled' })).toEqual({ status: 'cancelled', detail: 'Stopped' });
        expect(describeCompanionProgress({ status: 'cancelled' })).toMatchObject({ status: 'cancelled' });
        expect(describeCompanionProgress({ status: 'error', error: 'Bad' })).toEqual({ status: 'error', detail: 'Bad' });
        expect(describeCompanionProgress({ status: 'error', error: 'No', failureKind: 'refusal' })).toEqual({ status: 'warning', label: 'Refused', detail: 'No' });
    });

    test('follows a browser run through stored results and finishes as Done', () => {
        let results = { mood: { status: 'done', updatedAt: 1, content: 'old' } };
        let notify = null;
        const unsubscribe = jest.fn();
        const tracker = trackCompanionRunProgress({
            key: 'companion:3',
            agents: [{ id: 'mood', name: 'Mood' }, { id: 'stats', name: 'Stats' }, { id: 'idle', name: 'Idle' }],
            readResults: () => results,
            subscribe: sync => { notify = sync; return unsubscribe; },
            toastOptions: { toastrApi: toastr.api, documentRef },
        });
        const toast = tracker.toast;
        expect(toast.kind).toBe('companion');
        expect(toast.title).toBe('Companion agents');

        results = { ...results, mood: { status: 'pending', updatedAt: 2 }, stats: { status: 'pending', updatedAt: 2 } };
        notify();
        expect(toast.getState().agents.map(agent => agent.status)).toEqual(['running', 'running', 'pending']);

        results = { ...results, mood: { status: 'done', updatedAt: 3 } };
        notify();
        expect(toast.getState().agents[0].status).toBe('done');

        results = { ...results, stats: { status: 'done', updatedAt: 2, lastRunError: 'HTTP 429', previousResult: null } };
        notify();
        expect(toast.getState().agents[1]).toMatchObject({ status: 'error', detail: 'HTTP 429' });

        tracker.finish();
        expect(unsubscribe).toHaveBeenCalled();
        expect(toast.getState().phase).toBe('done');
        expect(toast.getState().agents.map(agent => agent.status)).toEqual(['done', 'error', 'skipped']);
    });

    test('counts a result that changed without a pending step as settled, and an untouched one as skipped', () => {
        let results = { a: { status: 'done', updatedAt: 1 }, b: { status: 'done', updatedAt: 1 } };
        const tracker = trackCompanionRunProgress({
            key: 'companion:server',
            agents: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
            readResults: () => results,
            toastOptions: { toastrApi: toastr.api, documentRef },
        });
        results = { a: { status: 'done', updatedAt: 5 }, b: { status: 'done', updatedAt: 1 } };
        tracker.finish();
        expect(tracker.toast.getState().agents.map(agent => agent.status)).toEqual(['done', 'skipped']);
    });

    test('a run whose only results failed ends as Failed, and a stale run closes at once', () => {
        let results = {};
        const failed = trackCompanionRunProgress({
            key: 'companion:1',
            agents: [{ id: 'a', name: 'A' }],
            readResults: () => results,
            toastOptions: { toastrApi: toastr.api, documentRef },
        });
        results = { a: { status: 'error', error: 'HTTP 500', updatedAt: 2 } };
        failed.finish();
        expect(failed.toast.getState().phase).toBe('failed');

        const stale = trackCompanionRunProgress({
            key: 'companion:2',
            agents: [{ id: 'a', name: 'A' }],
            readResults: () => ({}),
            toastOptions: { toastrApi: toastr.api, documentRef },
        });
        stale.finish({ current: false });
        expect(stale.toast.dismissed).toBe(true);

        const stopped = trackCompanionRunProgress({
            key: 'companion:3',
            agents: [{ id: 'a', name: 'A' }],
            readResults: () => ({}),
            toastOptions: { toastrApi: toastr.api, documentRef },
        });
        stopped.finish({ cancelled: true });
        expect(stopped.toast.getState()).toMatchObject({ phase: 'stopped' });
    });

    test('shows nothing without Companions', () => {
        expect(trackCompanionRunProgress({ key: 'k', agents: [], readResults: () => ({}) })).toBeNull();
        expect(toastr.api.info).not.toHaveBeenCalled();
    });

    test('follows server-run Roleplay Companions through the live preview', () => {
        const uninstall = installRoleplayPreviewCompanionProgress({ documentRef, toastOptions: { toastrApi: toastr.api, documentRef } });
        const element = new FakeElement('div');
        const frame = companions => documentRef.dispatch('neconyan:roleplay-preview-rendered', {
            jobId: 'job-1',
            element,
            message: { extra: { inChatAgentCompanionResults: companions } },
        });

        frame({});
        expect(getAgentProgressToast('companion:job:job-1')).toBeNull();

        frame({
            mood: { agentName: 'Mood', status: 'pending' },
            stats: { agentName: 'Stats', status: 'pending' },
            kept: { agentName: 'Kept note', status: 'done' },
        });
        const toast = getAgentProgressToast('companion:job:job-1');
        expect(toast.getState().agents.map(agent => [agent.name, agent.status])).toEqual([['Mood', 'running'], ['Stats', 'running']]);

        frame({ mood: { agentName: 'Mood', status: 'done' }, stats: { agentName: 'Stats', status: 'pending' } });
        expect(toast.getState().agents.map(agent => agent.status)).toEqual(['done', 'running']);

        frame({ mood: { agentName: 'Mood', status: 'done' }, stats: { agentName: 'Stats', status: 'error', error: 'HTTP 500' } });
        expect(toast.getState()).toMatchObject({ phase: 'done', settled: 2 });
        expect(toast.getState().agents[1].status).toBe('error');

        uninstall();
        expect(documentRef.listenerCount('neconyan:roleplay-preview-rendered')).toBe(0);
    });

    test('closes the preview toast when the server pauses or the preview goes away', () => {
        const uninstall = installRoleplayPreviewCompanionProgress({ documentRef, toastOptions: { toastrApi: toastr.api, documentRef } });
        const element = new FakeElement('div');
        const frame = (jobId, companions) => documentRef.dispatch('neconyan:roleplay-preview-rendered', {
            jobId, element, message: { extra: { inChatAgentCompanionResults: companions } },
        });

        frame('paused', { mood: { agentName: 'Mood', status: 'pending' } });
        const paused = getAgentProgressToast('companion:job:paused');
        frame('paused', {});
        expect(paused.dismissed).toBe(true);

        frame('removed', { mood: { agentName: 'Mood', status: 'pending' } });
        const removed = getAgentProgressToast('companion:job:removed');
        documentRef.dispatch('neconyan:roleplay-preview-removed', { element });
        expect(removed.getState()).toMatchObject({ finished: true, phase: 'done' });
        uninstall();
    });

    test('respects the notifications switch for server previews', () => {
        const uninstall = installRoleplayPreviewCompanionProgress({ documentRef, isEnabled: () => false, toastOptions: { toastrApi: toastr.api, documentRef } });
        documentRef.dispatch('neconyan:roleplay-preview-rendered', {
            jobId: 'off', message: { extra: { inChatAgentCompanionResults: { mood: { status: 'pending' } } } },
        });
        expect(getAgentProgressToast('companion:job:off')).toBeNull();
        expect(toastr.api.info).not.toHaveBeenCalled();
        uninstall();
    });
});
