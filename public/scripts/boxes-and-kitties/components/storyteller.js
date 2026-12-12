// The Storyteller model picker and the calm notice shown when a step fell back to template text.
// Nothing here ever sees a key: the server sends only a provider and model label.

import { button, h, icon } from '../ui.js';

const REASONS = Object.freeze({
    no_connection: 'No model is connected, so the house template told this part.',
    model_error: 'The model did not answer, so the house template told this part.',
    provider_error: 'The model returned an error, so the house template told this part.',
    empty_reply: 'The model sent back an empty reply, so the house template told this part.',
    timeout: 'The model took too long, so the house template told this part.',
    skipped: 'You switched to the house template for this part.',
    offline_mode: 'Offline preview is on, so the house template tells the story.',
    opening_fallback: 'The opening fell back to the house template.',
});

const CLAUSES = Object.freeze({
    no_connection: 'no model is connected',
    model_error: 'the model did not answer',
    provider_error: 'the model returned an error',
    empty_reply: 'the model sent back an empty reply',
    timeout: 'the model took too long',
    skipped: 'you switched to the house template',
    offline_mode: 'offline preview is on',
    opening_fallback: 'the opening fell back to the house template',
});

const STEPS = Object.freeze({
    opening: 'The opening',
    turn: 'This turn',
    battle: 'This round',
    ending: 'The ending',
});

export function openConnections() {
    if (typeof globalThis.NeconyanShell?.openTab === 'function') {
        globalThis.NeconyanShell.openTab('left', 'api');
        return true;
    }
    const toggle = document.querySelector('#sys-settings-button > .drawer-toggle');
    toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return Boolean(toggle);
}

export function reasonText(reason) {
    return REASONS[reason] || REASONS.model_error;
}

// The reason as a clause, for notices that name their own subject.
export function reasonClause(reason) {
    return CLAUSES[reason] || CLAUSES.model_error;
}

function choiceValue(narrator) {
    if (narrator?.kind === 'none') return 'none';
    if (narrator?.kind === 'profile' && narrator.profileId) return `profile:${narrator.profileId}`;
    return 'active';
}

function narratorFor(value) {
    if (value === 'none') return { kind: 'none' };
    if (value.startsWith('profile:')) return { kind: 'profile', profileId: value.slice('profile:'.length) };
    return { kind: 'active' };
}

function activeText(storyteller) {
    const label = storyteller?.active?.label;
    return label ? `Current Neconyan connection (${label})` : 'Current Neconyan connection (none connected yet)';
}

function hintText(value, storyteller) {
    if (value === 'none') return 'Offline preview plays with template text and never calls a model.';
    if (value === 'active' && !storyteller?.active) return 'Connect a model in Connections and the Game Master will narrate with it.';
    if (value === 'active') return 'The Game Master narrates with the model you chat with. Your roleplay chat is left as it is.';
    return 'The Game Master narrates with this saved connection.';
}

// One select that saves at once. `read` returns the latest settings view
// ({ revision, values, storyteller }); `adopt` takes a saved one back.
export function storytellerField({ api, read, adopt, say = () => {}, id = 'bk-storyteller' }) {
    const select = h('select', { id, class: 'text_pole bk-input bk-storyteller-select', dataset: { bkStoryteller: 'select' } });
    const hint = h('p', { class: 'bk-quiet bk-storyteller-hint' });
    const element = h('div', { class: 'bk-field bk-storyteller', dataset: { bkField: 'storyteller' } }, [
        h('label', { class: 'bk-field-label', for: id, text: 'Storyteller model' }),
        h('div', { class: 'bk-storyteller-row' }, [
            select,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connections', onclick: () => openConnections() }),
        ]),
        hint,
    ]);

    function draw() {
        const settings = read() || {};
        const storyteller = settings.storyteller || null;
        const current = choiceValue(settings.values?.narrator);
        const profiles = Array.isArray(storyteller?.profiles) ? storyteller.profiles : [];
        const option = (value, text) => h('option', { value, text, selected: value === current });
        const known = current === 'active' || current === 'none' || profiles.some(profile => `profile:${profile.id}` === current);
        select.replaceChildren(...[
            option('active', activeText(storyteller)),
            profiles.length ? h('optgroup', { label: 'Saved connections' }, profiles.map(profile => h('option', {
                value: `profile:${profile.id}`,
                text: profile.model ? `${profile.name} (${profile.model})` : profile.name,
                selected: `profile:${profile.id}` === current,
                'data-i18n-ignore': 'true',
            }))) : null,
            known ? null : option(current, 'A saved connection that is gone'),
            option('none', 'Offline preview (no model)'),
        ].filter(Boolean));
        hint.textContent = hintText(current, storyteller);
    }

    select.addEventListener('change', async () => {
        const narrator = narratorFor(select.value);
        select.disabled = true;
        try {
            const saved = await api.putSettings(read()?.revision ?? 0, { narrator });
            adopt(saved);
            say(narrator.kind === 'none' ? 'Offline preview is on.' : 'Storyteller model saved.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                adopt(error.data.settings);
                say('Your settings changed on another device. Showing the latest.');
            } else {
                say(error?.message || 'That setting could not be saved.');
            }
        } finally {
            select.disabled = false;
            draw();
        }
    });

    draw();
    return { element, draw, focus: () => select.focus({ preventScroll: false }) };
}

function concurrencyValue(value) {
    return value === 'single-slot' ? 'single-slot' : 'parallel';
}

function concurrencyHint(value) {
    if (value === 'single-slot') {
        return 'Sends one model request at a time so single-slot local servers never drop a step.';
    }
    return 'Runs independent turn and setup steps side by side when the model allows it.';
}

// Parallel vs single-slot concurrency profile for multi-step turns and world setup.
export function concurrencyField({ api, read, adopt, say = () => {}, id = 'bk-concurrency' }) {
    const select = h('select', { id, class: 'text_pole bk-input bk-concurrency-select', dataset: { bkConcurrency: 'select' } });
    const hint = h('p', { class: 'bk-quiet bk-storyteller-hint' });
    const element = h('div', { class: 'bk-field bk-concurrency', dataset: { bkField: 'concurrency' } }, [
        h('label', { class: 'bk-field-label', for: id, text: 'Parallel steps' }),
        select,
        hint,
    ]);

    function draw() {
        const settings = read() || {};
        const current = concurrencyValue(settings.values?.concurrency);
        select.replaceChildren(
            h('option', { value: 'parallel', text: 'Parallel (cloud APIs)', selected: current === 'parallel' }),
            h('option', { value: 'single-slot', text: 'One step at a time (local)', selected: current === 'single-slot' }),
        );
        hint.textContent = concurrencyHint(current);
    }

    select.addEventListener('change', async () => {
        const concurrency = concurrencyValue(select.value);
        select.disabled = true;
        try {
            const saved = await api.putSettings(read()?.revision ?? 0, { concurrency });
            adopt(saved);
            say('Step concurrency saved.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                adopt(error.data.settings);
                say('Your settings changed on another device. Showing the latest.');
            } else {
                say(error?.message || 'That setting could not be saved.');
            }
        } finally {
            select.disabled = false;
            draw();
        }
    });

    draw();
    return { element, draw, focus: () => select.focus({ preventScroll: false }) };
}

// A calm, non-blocking note under the story. `notice` is { step, reason } or null.
export function storytellerNotice(notice, { onSettings, onRetry, label = '', text: wording = '' } = {}) {
    if (!notice?.reason) return null;
    const lead = (wording || notice.reason === 'offline_mode') ? '' : (label || STEPS[notice.step] || 'This part');
    const text = wording || reasonText(notice.reason);
    return h('div', { class: 'bk-storyteller-notice', role: 'status', dataset: { bkNotice: notice.reason } }, [
        h('span', { class: 'bk-storyteller-notice-mark', 'aria-hidden': 'true' }, [icon('fa-feather')]),
        h('p', { class: 'bk-storyteller-notice-text' }, [
            lead ? h('strong', { class: 'bk-storyteller-notice-step', text: lead }) : null,
            h('span', { text }),
        ]),
        h('div', { class: 'bk-storyteller-notice-actions' }, [
            onRetry ? button('Retry opening', { iconName: 'fa-rotate-right', className: 'bk-storyteller-retry', onclick: () => onRetry() }) : null,
            onSettings ? button('Storyteller model', { iconName: 'fa-sliders', className: 'bk-storyteller-settings', onclick: () => onSettings() }) : null,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connect', onclick: () => openConnections() }),
        ].filter(Boolean)),
    ]);
}
