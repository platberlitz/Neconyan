// Campaign Builder loads each tab's editors on first use.

import { loadStylesheetAsync } from '../../dynamic-styles.js';
import { button, h } from '../ui.js';
import { createBuilderApi } from './api-builder.js';
import { copyDiffers, createBuildState, readCopy } from './state.js';

const BUILDER_STYLESHEET = 'css/neconyan-boxes-and-kitties-builder.css';
export const SIMPLE_MODE_CLASS = 'neconyan-simple-mode';
export const SIMPLE_MODE_EVENT = 'neconyan:simple-mode-changed';
const NEW_TITLE = 'New campaign build';
// The parts on each tab, for the dot that marks a waiting suggestion.
const TAB_PARTS = {
    premise: ['premise'],
    world: ['core', 'places', 'facts', 'bible'],
    cast: ['cast', 'ally'],
    story: ['core', 'calamities', 'encounters', 'bestiary', 'finale', 'endings', 'loot', 'puzzles'],
    opening: ['opening'],
    party: ['keepsakes'],
};

export function isSimpleMode(doc = globalThis.document) {
    return Boolean(doc?.documentElement?.classList?.contains(SIMPLE_MODE_CLASS));
}

/** Questions still waiting for an answer or a skip. */
function waitingQuestions(interview) {
    return (interview?.rounds ?? []).reduce((total, round) => total + (round.questions ?? []).filter(item => !item.skipped && !String(item.answer ?? '').trim()).length, 0);
}

export function loadBuilderStyles() {
    const loading = loadStylesheetAsync(BUILDER_STYLESHEET, { id: 'bk-builder-stylesheet', priority: 'high' });
    const link = document.getElementById('bk-builder-stylesheet');
    const vars = document.getElementById('bk-ui-vars');
    if (link && vars?.parentNode && link.nextSibling !== vars) vars.before(link);
    return loading.catch(() => null);
}

/** A build this version cannot edit shows its title over blank parts. */
const legible = async answer => (answer.readOnly ? (await import('./blank.js')).overBlank(answer) : answer);

/** A saved build, 'Build out' from a scenario, or a new build. */
export async function openBuilder(options) {
    const { api, target = {}, loadStyles = loadBuilderStyles } = options;
    const builderApi = options.builderApi || createBuilderApi(api);
    const ready = Promise.all([import('./job.js').catch(() => null), import('../../i18n.js').catch(() => ({})), loadStyles()]);
    let answer;
    if (target.id) answer = await builderApi.read(target.id);
    else if (target.scenarioId) answer = await builderApi.create({ scenarioId: target.scenarioId, sealed: target.sealed });
    else answer = { build: (await import('./blank.js')).emptyBuild() };
    const shell = (target.kind || answer.build?.kind) === 'kamige' ? await import('./kamige-shell.js') : null;
    if (target.kind) answer.build = shell.emptyKamige(answer.build);
    const [jobs, { translate, localizeMessage }] = await ready;
    return renderBuilder({ translate, localizeMessage, ...options, builderApi, answer: await legible(answer), jobs, shell });
}

function renderBuilder(options) {
    const { answer, builderApi, onClose, storage, timers, signal = null, translate = text => text, shell } = options;
    const maker = shell?.MAKER || 'Campaign Builder';
    const tabParts = { ...TAB_PARTS, ...shell?.TAB_PARTS };
    const TABS = (shell?.TABS || ['Brief', 'Questions', 'Premise', 'World', 'cast', 'Story', 'Opening', 'Party']).map(label => ({
        id: label.toLowerCase(), label: label === 'cast' ? translate('Cast', 'scoped.cast.title') : label,
    }));
    const life = new AbortController();
    signal?.addEventListener('abort', () => close(false), { once: true, signal: life.signal });
    const readOnly = Boolean(answer?.readOnly);
    const { build } = answer;
    const state = createBuildState({ build, api: builderApi, storage, timers, readOnly });
    [state.answer, state.names, state.follow] = [answer, answer?.names, shell?.follow];
    const ctx = { ...options, translate, state, builderApi, signal: life.signal, simple: isSimpleMode, tabParts, select, reopen };

    const title = h('h2', { class: 'bk-heading bk-bld-title', 'data-i18n-ignore': 'true' });
    const saveLine = h('p', { class: 'bk-quiet bk-bld-save', role: 'status', 'aria-live': 'polite' });
    const alertLine = h('p', { class: 'bk-error bk-bld-alert', role: 'alert', hidden: true });
    const reload = button('Reload', { iconName: 'fa-arrows-rotate', className: 'bk-bld-reload', hidden: true, onclick: () => void reopen() });
    const alertRow = h('div', { class: 'bk-bld-alert-row' }, [alertLine, reload]);
    const back = button('Back', { iconName: 'fa-arrow-left', className: 'bk-back bk-bld-back', onclick: () => close(true) });

    const recover = h('div', { class: 'bk-bld-recover', hidden: true });
    const copy = readOnly ? null : readCopy(storage === undefined ? globalThis.localStorage : storage, build.id || build.draft);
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
    const tabRow = h('div', { class: 'bk-bld-tabs', role: 'tablist', 'aria-label': shell?.TABS_LABEL || 'Campaign build parts' }, tabButtons);
    const panel = h('div', { class: 'bk-bld-panel', id: 'bk-bld-panel', role: 'tabpanel', tabindex: '-1' });

    // job.js fills the bar: 'Save a version', the primary button and the progress line.
    const barButtons = h('div', { class: 'bk-bld-bar-buttons' });
    const bar = h('div', { class: 'bk-bld-bar' }, [barButtons]);

    const root = h('section', { class: 'bk-bld', 'aria-label': maker, dataset: { bkBuildId: build.id || '', bkSealed: String(Boolean(build.sealed)) } }, [
        h('header', { class: 'bk-bld-head' }, [
            back,
            h('div', { class: 'bk-bld-titles' }, [h('p', { class: 'bk-bld-kicker', text: maker }), title, build.sealed ? h('span', { class: 'bk-scn-badges' }, [h('span', { class: 'bk-badge', text: 'Sealed' })]) : null, saveLine]),
        ]),
        recover,
        alertRow,
        readOnly
            ? h('p', { class: 'bk-bld-readonly', text: `${answer?.notice || 'Made by a newer version of Neconyan'}. Update Neconyan to change it.` })
            : [tabRow, panel],
        readOnly ? null : bar,
    ].flat());

    function moveFocus(event, id) {
        const shown = tabButtons.filter(tab => !tab.hidden);
        const at = shown.findIndex(tab => tab.dataset.bkBldTab === id);
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        let next = at;
        if (step) next = (at + step + shown.length) % shown.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = shown.length - 1;
        else return;
        event.preventDefault();
        void select(shown[next].dataset.bkBldTab);
        shown[next].focus();
    }

    async function select(id, open) {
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
            const mod = id === 'brief' ? await import('./brief.js') : id === 'questions' ? await import('./questions.js') : await (shell?.load(id) || import('./parts.js'));
            if (token !== renderToken || life.signal.aborted) return;
            const view = mod.renderTab(id, ctx);
            panel.replaceChildren(view.element);
            cleanup = view.dispose || (() => {});
            if (open) view.open?.(open.card, open.item);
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
            const parts = tabParts[id] || [];
            if (shell) tab.hidden = shell.hides(id, state);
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
        for (const node of barButtons.children) if (node.dataset.bkSimpleHide) node.hidden = simple;
        bar.hidden = [...barButtons.children].every(item => item.hidden);
    }

    function drawChrome() {
        title.textContent = state.title() || state.value('premise')?.title || shell?.TITLE || NEW_TITLE;
        saveLine.textContent = state.statusText();
        saveLine.dataset.bkSave = state.status;
        alertLine.textContent = state.message;
        alertLine.hidden = !state.message;
        reload.hidden = !state.conflict;
        root.dataset.bkBuildId = state.id || '';
        drawDots();
    }

    async function reopen() {
        if (!state.id) return;
        try {
            const fresh = await legible(await builderApi.read(state.id));
            const next = renderBuilder({ ...options, target: {}, answer: fresh });
            dispose();
            root.replaceWith(next);
            // Play closes the builder through the first screen's handle.
            root.bkBuilder.close = () => next.bkBuilder.close();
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
        options.jobs?.attachJobs(ctx, { root, bar: barButtons });
        drawBar();
        void select('brief');
    }
    root.bkBuilder = { state, select, close: () => close(true) };
    return root;
}
