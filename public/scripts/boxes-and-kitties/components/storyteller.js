// Storyteller picker and fallback notices; it never sees a key.

import { button, h, icon } from '../ui.js';
import { settingsFailure } from './settings-patch.js';

const REASONS = Object.freeze({
    no_connection: 'No model is connected, so the house template told this part.',
    model_error: 'The model did not answer, so the house template told this part.',
    provider_error: 'The model returned an error, so the house template told this part.',
    empty_reply: 'The model sent back an empty reply, so the house template told this part.',
    timeout: 'The model took too long, so the house template told this part.',
    context_too_small: 'The model context window was too small for this step, so the house template told this part.',
    context_trimmed: 'To fit the model context window, this part left some story out. Raise the context size or pick a larger model to send everything.',
    checks_failed: 'The reply did not follow the table rules twice, so the house template told this part.',
    skipped: 'You switched to the house template for this part.',
    offline_mode: 'Offline preview is on. Sample table: built-in text, no model.',
    opening_fallback: 'The opening fell back to the house template.',
    opening_conflict: 'The campaign changed while the opening was written, so the house template stays for now.',
    stopped: 'You stopped the storyteller, so the house template stays for now.',
});

const CLAUSES = Object.freeze({
    no_connection: 'no model is connected',
    model_error: 'the model did not answer',
    provider_error: 'the model returned an error',
    empty_reply: 'the model sent back an empty reply',
    timeout: 'the model took too long',
    context_too_small: 'the context window was too small',
    context_trimmed: 'some story was left out to fit the context window',
    checks_failed: 'the reply did not follow the table rules twice',
    skipped: 'you switched to the house template',
    offline_mode: 'offline preview is on',
    opening_fallback: 'the opening fell back to the house template',
    opening_conflict: 'the campaign changed while the opening was written',
    stopped: 'you stopped the storyteller',
});

const LEADS = Object.freeze({
    no_connection: 'The saved connection could not be used',
    model_error: 'The model returned an error',
    empty_reply: 'The model sent back an empty reply',
    timeout: 'The model took too long',
    context_too_small: 'The model context window was too small',
    checks_failed: 'The reply did not follow the table rules twice',
    stopped: 'You stopped the storyteller',
});

const STEPS = Object.freeze({
    opening: 'The opening',
    turn: 'This turn',
    battle: 'This round',
    ending: 'The ending',
    talk: 'This talk reply',
    lead: 'This play lead',
});

const STEP_FALLBACKS = Object.freeze({
    talk: 'so the prepared reply was used',
    lead: 'so the stock lead was used',
});

const SPECIALIST_ROLES = Object.freeze([
    {
        key: 'adjudicator',
        slug: 'adjudicator',
        label: 'Roll and action checks',
        primaryLabel: 'Roll and action checks model',
        fb1Label: 'Roll and action checks fallback',
        fb2Label: 'Roll and action checks second fallback',
    },
    {
        key: 'turnChecks',
        slug: 'turn-checks',
        label: 'Scene planning and choices',
        primaryLabel: 'Scene planning and choices model',
        fb1Label: 'Scene planning fallback',
        fb2Label: 'Scene planning second fallback',
    },
    {
        key: 'proofreader',
        slug: 'proof',
        label: 'Proofreader',
        primaryLabel: 'Proofreader model',
        fb1Label: 'Proofreader fallback profile',
        fb2Label: 'Proofreader second fallback',
    },
    {
        key: 'humaniser',
        slug: 'human',
        label: 'Dialogue humaniser',
        primaryLabel: 'Dialogue humaniser model',
        fb1Label: 'Dialogue humaniser fallback profile',
        fb2Label: 'Dialogue humaniser second fallback',
    },
    {
        key: 'preparation',
        slug: 'prep',
        label: 'Scenario and character prep',
        primaryLabel: 'Scenario and character prep model',
        fb1Label: 'Scenario prep fallback',
        fb2Label: 'Scenario prep second fallback',
    },
    {
        key: 'tropeGuardRoute',
        slug: 'trope',
        label: 'Trope Guard',
        primaryLabel: 'Trope Guard model',
        fb1Label: 'Trope Guard fallback',
        fb2Label: 'Trope Guard second fallback',
    },
]);

export function openConnections() {
    if (typeof globalThis.NeconyanShell?.openTab === 'function') {
        globalThis.NeconyanShell.openTab('left', 'api');
        return true;
    }
    const toggle = document.querySelector('#sys-settings-button > .drawer-toggle');
    toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return Boolean(toggle);
}

export function reasonText(reason, detail = '', retry = false, step = '') {
    const why = String(detail || '').slice(0, 200);
    if (reason === 'context_trimmed') {
        return why ? `To fit the model context window, this part left out ${why}. Raise the context size or pick a larger model to send everything.` : REASONS.context_trimmed;
    }
    if (retry) return [`${LEADS[reason] || LEADS.model_error}${why ? ` (${why})` : ''}.`, 'Your roll stands.'].join(' ');
    const fallback = STEP_FALLBACKS[step];
    if (fallback && reason !== 'offline_mode') {
        const lead = LEADS[reason] || LEADS.model_error;
        if (why) return `${lead} (${why}), ${fallback}.`;
        return reason === 'context_too_small'
            ? `${lead}, ${fallback}. Raise the context size or pick a larger model.`
            : `${lead}, ${fallback}.`;
    }
    return why ? `${LEADS[reason] || LEADS.model_error} (${why}), so the house template told this part.` : REASONS[reason] || REASONS.model_error;
}

export function reasonClause(reason, detail = '') {
    const clause = CLAUSES[reason] || CLAUSES.model_error;
    return detail ? `${clause} (${String(detail).slice(0, 200)})` : clause;
}

function choiceValue(choice, { allowStory = false, allowNone = false } = {}) {
    if (allowStory && choice?.kind === 'story') return 'story';
    if (allowNone && choice?.kind === 'none') return 'none';
    if (choice?.kind === 'profile' && choice.profileId) return `profile:${choice.profileId}`;
    if (choice?.kind === 'active') return 'active';
    return allowStory ? 'story' : '';
}

function choiceForValue(value) {
    if (!value) return null;
    if (value === 'story') return { kind: 'story' };
    if (value === 'none') return { kind: 'none' };
    if (value === 'active') return { kind: 'active' };
    if (value.startsWith('profile:')) return { kind: 'profile', profileId: value.slice('profile:'.length) };
    return null;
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

export const MERGE_NOTE = 'Boxes & Kitties runs this profile with Merge so story instructions stay intact.';

// True when the chosen connection uses Single user message, which B&K swaps
// for Merge on its own calls.
export function usesSingleMessage(value, storyteller) {
    if (value === 'active') return storyteller?.active?.single === true;
    if (!value?.startsWith?.('profile:')) return false;
    const id = value.slice('profile:'.length);
    return (storyteller?.profiles || []).some(profile => profile.id === id && profile.single === true);
}

export function fillProfileSelect(select, current, storyteller, { allowStory = false, allowEmpty = false, allowNone = false, emptyText = 'None', exclude = new Set() } = {}) {
    const profiles = Array.isArray(storyteller?.profiles) ? storyteller.profiles : [];
    const option = (value, text, extra = {}) => h('option', { value, text, selected: value === current, ...extra });
    const known = !current
        || current === 'active'
        || current === 'story'
        || current === 'none'
        || profiles.some(profile => `profile:${profile.id}` === current);
    const availableProfiles = profiles.filter(profile => {
        const val = `profile:${profile.id}`;
        return val === current || !exclude.has(val);
    });
    const showActive = current === 'active' || !exclude.has('active');
    const children = [
        allowEmpty ? option('', emptyText) : null,
        allowStory ? option('story', 'Same as Storyteller') : null,
        showActive ? option('active', activeText(storyteller)) : null,
        availableProfiles.length ? h('optgroup', { label: 'Saved connections' }, availableProfiles.map(profile => h('option', {
            value: `profile:${profile.id}`,
            text: profile.model ? `${profile.name} (${profile.model})` : profile.name,
            selected: `profile:${profile.id}` === current,
            'data-i18n-ignore': 'true',
        }))) : null,
        known ? null : option(current, 'Unavailable (saved connection missing)'),
        allowNone ? option('none', 'Offline preview (no model)') : null,
    ].filter(Boolean);
    select.replaceChildren(...children);
}

function uniqueFallbacks(list, excludeValues) {
    const seen = new Set(excludeValues);
    const out = [];
    for (const item of list) {
        if (!item) continue;
        const val = choiceValue(item);
        if (!val || seen.has(val)) continue;
        seen.add(val);
        out.push(item);
        if (out.length >= 2) break;
    }
    return out;
}

// One select that saves at once, plus specialist roles and fallbacks.
export function storytellerField({ api, read, adopt, say = () => {}, id = 'bk-storyteller' }) {
    const select = h('select', { id, class: 'text_pole bk-input bk-storyteller-select', dataset: { bkStoryteller: 'select' } });
    const hint = h('p', { class: 'bk-quiet bk-storyteller-hint' });
    const mergeNote = h('p', { class: 'bk-quiet', dataset: { bkMergeNote: '' }, text: MERGE_NOTE, hidden: true });

    const storyFb1 = h('select', { id: `${id}-fb1`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'story-fb1' } });
    const storyFb2 = h('select', { id: `${id}-fb2`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'story-fb2' } });

    const roleGroups = SPECIALIST_ROLES.map(spec => ({
        spec,
        primary: h('select', { id: `${id}-${spec.slug}-primary`, class: 'text_pole bk-input', dataset: { bkRoleSelect: `${spec.key}-primary` } }),
        fb1: h('select', { id: `${id}-${spec.slug}-fb1`, class: 'text_pole bk-input', dataset: { bkRoleSelect: `${spec.key}-fb1` } }),
        fb2: h('select', { id: `${id}-${spec.slug}-fb2`, class: 'text_pole bk-input', dataset: { bkRoleSelect: `${spec.key}-fb2` } }),
    }));

    const streamToggle = h('input', {
        type: 'checkbox',
        id: `${id}-stream-story`,
        dataset: { bkSetting: 'streamStory' },
    });
    const piecesToggle = h('input', {
        type: 'checkbox',
        id: `${id}-story-calls`,
        dataset: { bkSetting: 'storyCalls' },
    });

    const roleSelects = roleGroups.flatMap(group => [group.primary, group.fb1, group.fb2]);
    const allControls = [select, streamToggle, piecesToggle, storyFb1, storyFb2, ...roleSelects];

    const fieldRow = (labelText, control) => h('div', { class: 'bk-field' }, [
        h('label', { class: 'bk-field-label', for: control.id, text: labelText }),
        control,
    ]);

    const streamRow = h('label', { class: 'bk-check', for: streamToggle.id }, [
        streamToggle,
        h('span', { text: 'Show the story as it arrives' }),
    ]);
    const piecesRow = h('label', { class: 'bk-check', for: piecesToggle.id }, [
        piecesToggle,
        h('span', { text: 'Write in smaller parts' }),
    ]);

    const rolesDetails = h('details', { class: 'bk-setup-extra', dataset: { bkStoryteller: 'roles' } }, [
        h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: 'Model roles and fallbacks' }), icon('fa-chevron-down')]),
        h('div', { class: 'bk-setup-extra-body' }, [
            h('p', { class: 'bk-quiet', text: 'Assign separate connections for Roll and action checks, Scene planning, Proofreader, Dialogue humaniser, Prep, and Trope Guard, or set up to two backup connections per role.' }),
            fieldRow('Storyteller fallback profile', storyFb1),
            fieldRow('Storyteller second fallback', storyFb2),
            ...roleGroups.flatMap(({ spec, primary, fb1, fb2 }) => [
                fieldRow(spec.primaryLabel, primary),
                fieldRow(spec.fb1Label, fb1),
                fieldRow(spec.fb2Label, fb2),
            ]),
        ]),
    ]);

    const element = h('div', { class: 'bk-field bk-storyteller', dataset: { bkField: 'storyteller' } }, [
        h('label', { class: 'bk-field-label', for: id, text: 'Storyteller model' }),
        h('div', { class: 'bk-storyteller-row' }, [
            select,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connections', onclick: () => openConnections() }),
        ]),
        hint,
        mergeNote,
        streamRow,
        piecesRow,
        rolesDetails,
    ]);

    let saving = false;

    function draw() {
        const settings = read() || {};
        const storyteller = settings.storyteller || null;
        const values = settings.values || {};
        const current = choiceValue(values.narrator, { allowNone: true }) || 'active';
        const offline = current === 'none';

        fillProfileSelect(select, current, storyteller, { allowNone: true });
        hint.textContent = hintText(current, storyteller);
        mergeNote.hidden = !usesSingleMessage(current, storyteller);

        const sFbs = Array.isArray(values.narratorFallbacks) ? values.narratorFallbacks : [];
        const sFb1Val = choiceValue(sFbs[0]);
        const sFb2Val = choiceValue(sFbs[1]);
        const storyExcl1 = new Set(current && current !== 'none' ? [current] : []);
        fillProfileSelect(storyFb1, sFb1Val, storyteller, { allowEmpty: true, exclude: storyExcl1 });
        const storyExcl2 = new Set([...storyExcl1, ...(sFb1Val ? [sFb1Val] : [])]);
        fillProfileSelect(storyFb2, sFb2Val, storyteller, { allowEmpty: true, exclude: storyExcl2 });

        for (const { spec, primary, fb1, fb2 } of roleGroups) {
            const roleVal = values[spec.key] || { primary: { kind: 'story' }, fallbacks: [] };
            const pVal = choiceValue(roleVal.primary, { allowStory: true });
            const fbs = Array.isArray(roleVal.fallbacks) ? roleVal.fallbacks : [];
            const fb1Val = choiceValue(fbs[0]);
            const fb2Val = choiceValue(fbs[1]);
            fillProfileSelect(primary, pVal, storyteller, { allowStory: true });
            const excl1 = new Set(pVal && pVal !== 'story' ? [pVal] : []);
            fillProfileSelect(fb1, fb1Val, storyteller, { allowEmpty: true, exclude: excl1 });
            const excl2 = new Set([...excl1, ...(fb1Val ? [fb1Val] : [])]);
            fillProfileSelect(fb2, fb2Val, storyteller, { allowEmpty: true, exclude: excl2 });
        }

        streamToggle.checked = values.streamStory !== false;
        piecesToggle.checked = values.storyCalls === 'pieces';

        select.disabled = saving;
        for (const ctl of [streamToggle, piecesToggle, storyFb1, storyFb2, ...roleSelects]) {
            ctl.disabled = saving || offline;
        }
    }

    // A conflict reapplies the choice on the latest copy.
    async function savePatch(change, message) {
        saving = true;
        for (const ctl of allControls) ctl.disabled = true;
        const send = () => api.putSettings(read()?.revision ?? 0, typeof change === 'function' ? change() : change);
        try {
            const saved = await send().catch(error => {
                if (error?.code !== 'settings_conflict' || !error.data?.settings) throw error;
                adopt(error.data.settings);
                return send();
            });
            adopt(saved);
            say(message);
        } catch (error) {
            settingsFailure(error, adopt, say);
        } finally {
            saving = false;
            draw();
        }
    }

    select.addEventListener('change', () => {
        const narrator = choiceForValue(select.value) || { kind: 'active' };
        const exclude = narrator.kind === 'none' ? [] : [choiceValue(narrator)];
        savePatch(
            () => ({ narrator, narratorFallbacks: uniqueFallbacks(read()?.values?.narratorFallbacks || [], exclude) }),
            narrator.kind === 'none' ? 'Offline preview is on.' : 'Storyteller model saved.',
        );
    });

    streamToggle.addEventListener('change', () => {
        const streamStory = Boolean(streamToggle.checked);
        savePatch(
            { streamStory },
            streamStory ? 'Live story streaming is on.' : 'Live story streaming is off.',
        );
    });
    piecesToggle.addEventListener('change', () => {
        const storyCalls = piecesToggle.checked ? 'pieces' : 'single';
        savePatch(
            { storyCalls },
            storyCalls === 'pieces'
                ? 'Smaller part-by-part story calls are on.'
                : 'Single-call story writing is on.',
        );
    });

    const saveStoryFallbacks = () => {
        const current = choiceValue(read()?.values?.narrator, { allowNone: true });
        const narratorFallbacks = uniqueFallbacks(
            [choiceForValue(storyFb1.value), choiceForValue(storyFb2.value)],
            current && current !== 'none' ? [current] : [],
        );
        savePatch({ narratorFallbacks }, 'Storyteller fallback connections saved.');
    };
    storyFb1.addEventListener('change', saveStoryFallbacks);
    storyFb2.addEventListener('change', saveStoryFallbacks);

    const saveEditorRole = (key, primaryEl, fb1El, fb2El, label) => () => {
        const primary = choiceForValue(primaryEl.value) || { kind: 'story' };
        const exclude = primary.kind === 'story' ? [] : [choiceValue(primary)];
        const fallbacks = uniqueFallbacks(
            [choiceForValue(fb1El.value), choiceForValue(fb2El.value)],
            exclude,
        );
        savePatch({ [key]: { primary, fallbacks } }, `${label} connection saved.`);
    };
    for (const { spec, primary, fb1, fb2 } of roleGroups) {
        const handler = saveEditorRole(spec.key, primary, fb1, fb2, spec.label);
        primary.addEventListener('change', handler);
        fb1.addEventListener('change', handler);
        fb2.addEventListener('change', handler);
    }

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
            settingsFailure(error, adopt, say);
        } finally {
            select.disabled = false;
            draw();
        }
    });

    draw();
    return { element, draw, focus: () => select.focus({ preventScroll: false }) };
}

// `notice` is { step, reason } or null.
export function storytellerNotice(notice, { onSettings, onRetry, label = '', text: wording = '' } = {}) {
    if (!notice?.reason) return null;
    const lead = (wording || notice.reason === 'offline_mode') ? '' : (label || STEPS[notice.step] || 'This part');
    const text = wording || reasonText(notice.reason, notice.detail, notice.retry, notice.step);
    return h('div', { class: 'bk-storyteller-notice', role: 'status', dataset: { bkNotice: notice.reason } }, [
        h('span', { class: 'bk-storyteller-notice-mark', 'aria-hidden': 'true' }, [icon('fa-feather')]),
        h('p', { class: 'bk-storyteller-notice-text' }, [
            lead ? h('strong', { class: 'bk-storyteller-notice-step', text: lead }) : null,
            h('span', { text }),
        ]),
        h('div', { class: 'bk-storyteller-notice-actions' }, [
            onRetry ? button(notice.retry ? 'Retry' : 'Retry opening', { iconName: 'fa-rotate-right', className: 'bk-storyteller-retry', onclick: () => onRetry() }) : null,
            onSettings ? button('Storyteller model', { iconName: 'fa-sliders', className: 'bk-storyteller-settings', title: 'Storyteller model', onclick: () => onSettings() }) : null,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connect', title: 'Connections', onclick: () => openConnections() }),
        ].filter(Boolean)),
    ]);
}
