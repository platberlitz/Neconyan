// The Campaign Builder screen (plan 1.2): a header with the save state, a
// sideways tab row, the open tab and a bar at the bottom. It replaces the
// wizard body in Setup, the way the scenario editor does, and loads each tab's
// editors on first use. Hand editing only: no model is called from here yet.

import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { button, h } from '../ui.js';
import { createBuilderApi } from './api-builder.js';
import { copyDiffers, createBuildState, readCopy } from './state.js';

export const BUILDER_STYLESHEET = 'css/neconyan-boxes-and-kitties-builder.css?v=20261221-bk-builder';
export const SIMPLE_MODE_CLASS = 'neconyan-simple-mode';
export const SIMPLE_MODE_EVENT = 'neconyan:simple-mode-changed';
export const NEW_TITLE = 'New campaign build';
export const TABS = Object.freeze(['Brief', 'Questions', 'Premise', 'World', 'Cast', 'Story', 'Opening', 'Party'].map(label => ({ id: label.toLowerCase(), label })));
// The parts on each tab, for the dot that marks a waiting suggestion.
const TAB_PARTS = {
    premise: ['premise'],
    world: ['core', 'places', 'facts', 'bible'],
    cast: ['cast', 'ally'],
    story: ['core', 'calamities', 'encounters', 'bestiary', 'finale', 'endings', 'loot', 'puzzles'],
    opening: ['opening'],
    party: ['keepsakes'],
};
const LIST_PARTS = ['cast', 'places', 'loot', 'calamities', 'finale', 'endings', 'facts', 'encounters', 'bestiary', 'puzzles', 'bible', 'keepsakes'];

export function isSimpleMode(doc = globalThis.document) {
    return Boolean(doc?.documentElement?.classList?.contains(SIMPLE_MODE_CLASS));
}

/** A build nobody has saved yet: 'Build a campaign' writes it to the account on the first key. */
export function emptyBuild() {
    const value = part => (LIST_PARTS.includes(part) ? [] : part === 'core' ? { digest: '', places: [], acts: [] } : part === 'opening' ? { direction: '', pinned: null } : {});
    return {
        id: null,
        revision: 0,
        title: '',
        sealed: false,
        brief: { text: '', genres: [], mode: 'auto' },
        interview: { rounds: [], characterChecks: [] },
        parts: Object.fromEntries(['premise', 'core', 'ally', 'opening', ...LIST_PARTS].map(part => [part, { value: value(part), status: 'empty', locked: false }])),
        proposals: [],
        setup: { gm: null, gmInStory: false, persona: { id: null, noteIds: [] }, castSelection: null, castFit: {}, lore: { books: [], pathfinder: true }, tier: null, length: null, webSearch: 'off' },
        plays: [],
    };
}

/** Questions still waiting for an answer or a skip. */
export function waitingQuestions(interview) {
    return (interview?.rounds ?? []).reduce((total, round) => total + (round.questions ?? []).filter(item => !item.skipped && !String(item.answer ?? '').trim()).length, 0);
}

export function loadBuilderStyles() {
    const loading = loadStylesheetAsync(BUILDER_STYLESHEET, { id: 'bk-builder-stylesheet', priority: 'high' });
    const link = document.getElementById('bk-builder-stylesheet');
    const vars = document.getElementById('bk-ui-vars');
    if (link && vars?.parentNode && link.nextSibling !== vars) vars.before(link);
    return loading.catch(() => null);
}

function titleOf(state) {
    return state.title() || state.value('premise')?.title || NEW_TITLE;
}

/**
 * Opens a build: `target` is { id } for a saved build, { scenarioId } for 'Build out', or {} for 'Build a campaign'.
 * Resolves to the screen, or rejects with the server's reason so the gallery can say it.
 */
export async function openBuilder(options) {
    const { api, target = {}, loadStyles = loadBuilderStyles } = options;
    const builderApi = options.builderApi || createBuilderApi(api);
    const styles = loadStyles();
    let answer;
    if (target.id) answer = await builderApi.read(target.id);
    else if (target.scenarioId) answer = await builderApi.create({ scenarioId: target.scenarioId });
    else answer = { build: emptyBuild(), readOnly: false };
    await styles;
    return renderBuilder({ ...options, builderApi, answer });
}

export function renderBuilder(options) {
    const { answer, builderApi, onClose, storage, timers, signal = null } = options;
    const life = new AbortController();
    signal?.addEventListener('abort', () => close(false), { once: true, signal: life.signal });
    const readOnly = Boolean(answer?.readOnly);
    const build = readOnly ? { ...emptyBuild(), title: answer?.build?.title || '', id: answer?.build?.id ?? null } : answer.build;
    const state = createBuildState({ build, api: builderApi, storage, timers, readOnly });
    const ctx = { ...options, state, builderApi, signal: life.signal, simple: isSimpleMode };

    const title = h('h2', { class: 'bk-heading bk-bld-title', 'data-i18n-ignore': 'true' });
    const saveLine = h('p', { class: 'bk-quiet bk-bld-save', role: 'status', 'aria-live': 'polite' });
    const alertLine = h('p', { class: 'bk-error bk-bld-alert', role: 'alert', hidden: true });
    const reload = button('Reload', { iconName: 'fa-arrows-rotate', className: 'bk-bld-reload', hidden: true, onclick: () => void reopen() });
    const alertRow = h('div', { class: 'bk-bld-alert-row' }, [alertLine, reload]);
    const back = button('Back', { iconName: 'fa-arrow-left', className: 'bk-back bk-bld-back', onclick: () => close(true) });

    const recover = h('div', { class: 'bk-bld-recover', hidden: true });
    const copy = readOnly ? null : readCopy(storage === undefined ? globalThis.localStorage : storage, build.id);
    if (copy && copyDiffers(copy, build)) {
        recover.hidden = false;
        recover.append(
            h('p', { text: 'Something you typed on this device did not reach your account.' }),
            h('div', { class: 'bk-bld-pair', dataset: { bkPair: 'true' } }, [
                button('Discard', { className: 'bk-bld-discard', dataset: { bkPeer: 'true' }, onclick: () => { state.discardCopy(); recover.hidden = true; } }),
                button('Restore what you typed on this device', { variant: 'primary', className: 'bk-bld-restore', onclick: () => { state.restore(copy); recover.hidden = true; void select(current); } }),
            ]),
        );
    } else if (copy) {
        state.discardCopy();
    }

    let current = 'brief';
    let renderToken = 0;
    let cleanup = () => {};
    const tabButtons = TABS.map(tab => h('button', {
        type: 'button',
        class: 'bk-bld-tab',
        role: 'tab',
        id: `bk-bld-tab-${tab.id}`,
        'aria-selected': 'false',
        'aria-controls': 'bk-bld-panel',
        tabindex: '-1',
        dataset: { bkBldTab: tab.id },
        onclick: () => void select(tab.id),
        onkeydown: event => moveFocus(event, tab.id),
    }, [h('span', { class: 'bk-bld-tab-label', text: tab.label }), h('span', { class: 'bk-bld-dot', 'aria-hidden': 'true', hidden: true })]));
    const tabRow = h('div', { class: 'bk-bld-tabs', role: 'tablist', 'aria-label': 'Campaign build parts' }, tabButtons);
    const panel = h('div', { class: 'bk-bld-panel', id: 'bk-bld-panel', role: 'tabpanel', tabindex: '-1' });

    const barNote = h('p', { class: 'bk-quiet bk-bld-bar-note', role: 'status', 'aria-live': 'polite' });
    const versionButton = button('Save a version', { iconName: 'fa-bookmark', className: 'bk-bld-version', dataset: { bkSimpleHide: 'true' }, onclick: () => void saveVersion() });
    const barButtons = h('div', { class: 'bk-bld-bar-buttons' }, [versionButton]);
    const bar = h('div', { class: 'bk-bld-bar' }, [barNote, barButtons]);

    const root = h('section', { class: 'bk-bld', 'aria-label': 'Campaign Builder', dataset: { bkBuildId: build.id || '', bkSealed: String(Boolean(build.sealed)) } }, [
        h('header', { class: 'bk-bld-head' }, [
            back,
            h('div', { class: 'bk-bld-titles' }, [h('p', { class: 'bk-bld-kicker', text: 'Campaign Builder' }), title, saveLine]),
        ]),
        recover,
        alertRow,
        readOnly
            ? h('p', { class: 'bk-bld-readonly', text: `${answer?.notice || 'Made by a newer version of Neconyan'}. Update Neconyan to change it.` })
            : [tabRow, panel],
        readOnly ? null : bar,
    ].flat());

    function moveFocus(event, id) {
        const at = TABS.findIndex(tab => tab.id === id);
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        let next = at;
        if (step) next = (at + step + TABS.length) % TABS.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = TABS.length - 1;
        else return;
        event.preventDefault();
        void select(TABS[next].id);
        tabButtons[next].focus();
    }

    async function select(id) {
        current = id;
        for (const tab of tabButtons) {
            const on = tab.dataset.bkBldTab === id;
            tab.setAttribute('aria-selected', String(on));
            tab.setAttribute('tabindex', on ? '0' : '-1');
            if (on) tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }
        panel.setAttribute('aria-labelledby', `bk-bld-tab-${id}`);
        panel.dataset.bkBldTab = id;
        const token = ++renderToken;
        cleanup();
        cleanup = () => {};
        try {
            const mod = id === 'brief' ? await import('./brief.js') : await import('./parts.js');
            if (token !== renderToken || life.signal.aborted) return;
            const view = id === 'brief' ? mod.renderBrief(ctx) : mod.renderTab(id, ctx);
            panel.replaceChildren(view.element);
            cleanup = view.dispose || (() => {});
        } catch (error) {
            if (token !== renderToken) return;
            panel.replaceChildren(h('p', { class: 'bk-error', role: 'alert', text: 'This part of the builder did not load. Check your connection, then open the tab again.' }));
            console.warn('Campaign Builder tab did not load.', error);
        }
    }

    function drawDots() {
        const build = state.build;
        for (const tab of tabButtons) {
            const id = tab.dataset.bkBldTab;
            const parts = TAB_PARTS[id] || [];
            const count = id === 'questions'
                ? waitingQuestions(state.interview())
                : (build.proposals ?? []).filter(item => parts.includes(item.part)).length;
            const label = TABS.find(item => item.id === id).label;
            tab.querySelector('.bk-bld-dot').hidden = count === 0;
            if (count) tab.setAttribute('aria-label', `${label}, ${count} waiting`);
            else tab.removeAttribute('aria-label');
        }
    }

    function drawBar() {
        const simple = isSimpleMode();
        root.dataset.bkSimple = String(simple);
        versionButton.hidden = simple;
        bar.hidden = [...barButtons.children].every(item => item.hidden);
    }

    function drawChrome() {
        title.textContent = titleOf(state);
        saveLine.textContent = state.statusText();
        saveLine.dataset.bkSave = state.status;
        alertLine.textContent = state.message;
        alertLine.hidden = !state.message;
        reload.hidden = !state.conflict;
        root.dataset.bkBuildId = state.id || '';
        drawDots();
    }

    async function saveVersion() {
        versionButton.disabled = true;
        barNote.textContent = '';
        try {
            await state.flush();
            if (state.conflict) return;
            if (!state.id) {
                barNote.textContent = 'Write something first, then save a version.';
                return;
            }
            const made = await builderApi.saveVersion(state.id);
            barNote.textContent = `Saved a version: ${made?.version?.name || 'this build'}.`;
        } catch (error) {
            barNote.textContent = error?.message || 'The version could not be saved. Try again.';
        } finally {
            versionButton.disabled = false;
        }
    }

    async function reopen() {
        if (!state.id) return;
        try {
            const fresh = await builderApi.read(state.id);
            const next = renderBuilder({ ...options, answer: fresh });
            dispose();
            root.replaceWith(next);
        } catch (error) {
            alertLine.textContent = error?.message || 'The build could not be opened. Try again.';
            alertLine.hidden = false;
        }
    }

    function dispose() {
        cleanup();
        state.dispose();
        life.abort();
    }

    function close(notify) {
        if (life.signal.aborted) return;
        void state.flush();
        const id = state.id;
        dispose();
        if (notify) onClose?.(id);
    }

    state.subscribe(drawChrome);
    globalThis.addEventListener?.('pagehide', () => state.sendOnExit(), { signal: life.signal });
    globalThis.addEventListener?.(SIMPLE_MODE_EVENT, drawBar, { signal: life.signal });
    globalThis.document?.addEventListener?.('visibilitychange', () => {
        if (globalThis.document.visibilityState === 'hidden') void state.flush();
    }, { signal: life.signal });

    drawChrome();
    if (!readOnly) {
        drawBar();
        void select('brief');
    }
    root.bkBuilder = { state, select, close: () => close(true) };
    return root;
}
