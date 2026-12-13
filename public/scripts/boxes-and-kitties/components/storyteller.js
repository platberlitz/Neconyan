// The Storyteller model picker, per-role profile routing, and calm fallback notices.
// Nothing here ever sees a key: the server sends only a provider and model label.

import { button, h, icon } from '../ui.js';

const REASONS = Object.freeze({
    no_connection: 'No model is connected, so the house template told this part.',
    model_error: 'The model did not answer, so the house template told this part.',
    provider_error: 'The model returned an error, so the house template told this part.',
    empty_reply: 'The model sent back an empty reply, so the house template told this part.',
    timeout: 'The model took too long, so the house template told this part.',
    context_too_small: 'The model context window was too small for this step, so the house template told this part.',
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
    context_too_small: 'the context window was too small',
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

const ROLE_NAMES = Object.freeze({
    story: 'Storyteller',
    proofreader: 'Proofreader',
    humaniser: 'Dialogue humaniser',
    decision: 'Decision check',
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

export function routeNoticeText(notice) {
    if (!notice || typeof notice !== 'object') return '';
    const role = ROLE_NAMES[notice.role] || 'Storyteller';
    if (notice.label) {
        return `${role} switched to fallback connection ${notice.label}.`;
    }
    return `${role} used a fallback connection.`;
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

function fillProfileSelect(select, current, storyteller, { allowStory = false, allowEmpty = false, allowNone = false, exclude = new Set() } = {}) {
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
        allowEmpty ? option('', 'None') : null,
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

// One select that saves at once, plus a collapsed disclosure for Proofreader,
// Dialogue humaniser, and bounded fallback connections.
export function storytellerField({ api, read, adopt, say = () => {}, id = 'bk-storyteller' }) {
    const select = h('select', { id, class: 'text_pole bk-input bk-storyteller-select', dataset: { bkStoryteller: 'select' } });
    const hint = h('p', { class: 'bk-quiet bk-storyteller-hint' });

    const storyFb1 = h('select', { id: `${id}-fb1`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'story-fb1' } });
    const storyFb2 = h('select', { id: `${id}-fb2`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'story-fb2' } });

    const proofPrimary = h('select', { id: `${id}-proof-primary`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'proofreader-primary' } });
    const proofFb1 = h('select', { id: `${id}-proof-fb1`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'proofreader-fb1' } });
    const proofFb2 = h('select', { id: `${id}-proof-fb2`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'proofreader-fb2' } });

    const humanPrimary = h('select', { id: `${id}-human-primary`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'humaniser-primary' } });
    const humanFb1 = h('select', { id: `${id}-human-fb1`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'humaniser-fb1' } });
    const humanFb2 = h('select', { id: `${id}-human-fb2`, class: 'text_pole bk-input', dataset: { bkRoleSelect: 'humaniser-fb2' } });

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

    const allControls = [
        select,
        streamToggle,
        piecesToggle,
        storyFb1,
        storyFb2,
        proofPrimary,
        proofFb1,
        proofFb2,
        humanPrimary,
        humanFb1,
        humanFb2,
    ];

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
        h('summary', { class: 'bk-setup-extra-summary', text: 'Model roles and fallbacks' }),
        h('div', { class: 'bk-setup-extra-body' }, [
            h('p', { class: 'bk-quiet', text: 'Assign separate connections for Proofreader and Dialogue humaniser, or set up to two backup connections per role.' }),
            fieldRow('Storyteller fallback profile', storyFb1),
            fieldRow('Storyteller second fallback', storyFb2),
            fieldRow('Proofreader model', proofPrimary),
            fieldRow('Proofreader fallback profile', proofFb1),
            fieldRow('Proofreader second fallback', proofFb2),
            fieldRow('Dialogue humaniser model', humanPrimary),
            fieldRow('Dialogue humaniser fallback profile', humanFb1),
            fieldRow('Dialogue humaniser second fallback', humanFb2),
        ]),
    ]);

    const element = h('div', { class: 'bk-field bk-storyteller', dataset: { bkField: 'storyteller' } }, [
        h('label', { class: 'bk-field-label', for: id, text: 'Storyteller model' }),
        h('div', { class: 'bk-storyteller-row' }, [
            select,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connections', onclick: () => openConnections() }),
        ]),
        hint,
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

        const sFbs = Array.isArray(values.narratorFallbacks) ? values.narratorFallbacks : [];
        const sFb1Val = choiceValue(sFbs[0]);
        const sFb2Val = choiceValue(sFbs[1]);
        const storyExcl1 = new Set(current && current !== 'none' ? [current] : []);
        fillProfileSelect(storyFb1, sFb1Val, storyteller, { allowEmpty: true, exclude: storyExcl1 });
        const storyExcl2 = new Set([...storyExcl1, ...(sFb1Val ? [sFb1Val] : [])]);
        fillProfileSelect(storyFb2, sFb2Val, storyteller, { allowEmpty: true, exclude: storyExcl2 });

        const proof = values.proofreader || { primary: { kind: 'story' }, fallbacks: [] };
        const pPrimaryVal = choiceValue(proof.primary, { allowStory: true });
        const pFbs = Array.isArray(proof.fallbacks) ? proof.fallbacks : [];
        const pFb1Val = choiceValue(pFbs[0]);
        const pFb2Val = choiceValue(pFbs[1]);
        fillProfileSelect(proofPrimary, pPrimaryVal, storyteller, { allowStory: true });
        const pExcl1 = new Set(pPrimaryVal && pPrimaryVal !== 'story' ? [pPrimaryVal] : []);
        fillProfileSelect(proofFb1, pFb1Val, storyteller, { allowEmpty: true, exclude: pExcl1 });
        const pExcl2 = new Set([...pExcl1, ...(pFb1Val ? [pFb1Val] : [])]);
        fillProfileSelect(proofFb2, pFb2Val, storyteller, { allowEmpty: true, exclude: pExcl2 });

        const human = values.humaniser || { primary: { kind: 'story' }, fallbacks: [] };
        const hPrimaryVal = choiceValue(human.primary, { allowStory: true });
        const hFbs = Array.isArray(human.fallbacks) ? human.fallbacks : [];
        const hFb1Val = choiceValue(hFbs[0]);
        const hFb2Val = choiceValue(hFbs[1]);
        fillProfileSelect(humanPrimary, hPrimaryVal, storyteller, { allowStory: true });
        const hExcl1 = new Set(hPrimaryVal && hPrimaryVal !== 'story' ? [hPrimaryVal] : []);
        fillProfileSelect(humanFb1, hFb1Val, storyteller, { allowEmpty: true, exclude: hExcl1 });
        const hExcl2 = new Set([...hExcl1, ...(hFb1Val ? [hFb1Val] : [])]);
        fillProfileSelect(humanFb2, hFb2Val, storyteller, { allowEmpty: true, exclude: hExcl2 });

        streamToggle.checked = values.streamStory !== false;
        piecesToggle.checked = values.storyCalls === 'pieces';

        select.disabled = saving;
        for (const ctl of [streamToggle, piecesToggle, storyFb1, storyFb2, proofPrimary, proofFb1, proofFb2, humanPrimary, humanFb1, humanFb2]) {
            ctl.disabled = saving || offline;
        }
    }

    async function savePatch(patch, message) {
        saving = true;
        for (const ctl of allControls) ctl.disabled = true;
        try {
            const saved = await api.putSettings(read()?.revision ?? 0, patch);
            adopt(saved);
            say(message);
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                adopt(error.data.settings);
                say('Your settings changed on another device. Showing the latest.');
            } else {
                say(error?.message || 'That setting could not be saved.');
            }
        } finally {
            saving = false;
            draw();
        }
    }

    select.addEventListener('change', () => {
        const narrator = choiceForValue(select.value) || { kind: 'active' };
        const existingFbs = Array.isArray(read()?.values?.narratorFallbacks) ? read().values.narratorFallbacks : [];
        const exclude = narrator.kind === 'none' ? [] : [choiceValue(narrator)];
        const narratorFallbacks = uniqueFallbacks(existingFbs, exclude);
        savePatch(
            { narrator, narratorFallbacks },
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
    const saveProof = saveEditorRole('proofreader', proofPrimary, proofFb1, proofFb2, 'Proofreader');
    proofPrimary.addEventListener('change', saveProof);
    proofFb1.addEventListener('change', saveProof);
    proofFb2.addEventListener('change', saveProof);

    const saveHuman = saveEditorRole('humaniser', humanPrimary, humanFb1, humanFb2, 'Dialogue humaniser');
    humanPrimary.addEventListener('change', saveHuman);
    humanFb1.addEventListener('change', saveHuman);
    humanFb2.addEventListener('change', saveHuman);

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
