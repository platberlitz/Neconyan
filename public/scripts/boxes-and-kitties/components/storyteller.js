// Storyteller picker and fallback notices; it never sees a key.

import { button, h, icon } from '../ui.js';
import { putSettingsPatch, settingsFailure } from './settings-patch.js';

const TOLD = ', so the house template told this part.';
const REASONS = Object.freeze({
    no_connection: `No model is connected${TOLD}`,
    model_error: `The model did not answer${TOLD}`,
    provider_error: `The model returned an error${TOLD}`,
    empty_reply: `The model sent back an empty reply${TOLD}`,
    timeout: `The model took too long${TOLD}`,
    context_too_small: `The model context window was too small for this step${TOLD}`,
    context_trimmed: 'To fit the model context window, this part left some story out. Raise the context size or pick a larger model to send everything.',
    checks_failed: `The reply did not follow the table rules${TOLD}`,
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
    checks_failed: 'the reply did not follow the table rules',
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
    checks_failed: 'The reply did not follow the table rules',
    stopped: 'You stopped the storyteller',
});

const STEPS = Object.freeze({
    opening: 'The opening',
    turn: 'This turn',
    battle: 'This round',
    ending: 'The ending',
    talk: 'This talk reply',
    lead: 'This play lead',
    action: 'This action check',
    choices: 'The next choices',
});

const FORMAT_RULE_LABELS = Object.freeze({
    'j3:outcome_shown': 'missing the settled ruling outcome',
    'j3:rescue': 'softening a loss that must land',
    'j3:death_softened': 'softening a required character death',
    'j3:speech_obeyed': 'changing the player\'s chosen action',
    'j3:dead_acting': 'letting a dead character act',
    'j3:persona_action': 'acting beyond the chosen card',
    'j3:persona_full': 'making a forbidden player choice',
    'j3:callout_obeyed': 'granting a blocked impossible attempt',
    'j3:no_invented_progress': 'inventing lead progress or items',
    'j3:contradiction': 'contradicting established story facts',
});

const SKIP_REASON_LABELS = Object.freeze({
    no_connection: 'no connection',
    unavailable: 'unavailable',
    missing_key: 'missing key',
    offline_mode: 'offline',
    offline: 'offline',
    no_model: 'no model configured',
});

const joinPlain = a => (a.length > 2 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a.join(' and '));

export function describeChecksFailure(notice) {
    const attempts = Array.isArray(notice?.route?.attempts) ? notice.route.attempts : [];
    const tried = [], skipped = [];
    for (const e of attempts) {
        const n = String(e?.label || e?.profileId || '').trim();
        const r = String(e?.reason || '').trim();
        if (r && SKIP_REASON_LABELS[r]) {
            const s = n ? `${n} (${SKIP_REASON_LABELS[r]})` : SKIP_REASON_LABELS[r];
            if (!skipped.includes(s)) skipped.push(s);
        } else if (n && !tried.includes(n)) tried.push(n);
    }
    const raw = String(notice?.detail || '');
    const why = [];
    for (const [k, v] of Object.entries(FORMAT_RULE_LABELS)) {
        if (raw.includes(k) && !why.includes(v)) why.push(v);
    }
    const head = (raw.includes('j3:') || attempts.some(a => a?.stage === 'decision'))
        ? 'The Decision check turned down the reply'
        : notice?.step === 'action' ? LEADS.checks_failed : 'The Storyteller reply did not follow the table rules';
    const out = [why.length ? `${head}: it was ${joinPlain(why)}.` : `${head}.`];
    if (tried.length) out.push(`Tried: ${tried.join(', ')}.`);
    if (skipped.length) out.push(`Skipped: ${skipped.join(', ')}.`);
    return out.join(' ');
}

const STEP_FALLBACKS = Object.freeze({
    talk: 'so the prepared reply was used',
    lead: 'so the stock lead was used',
    action: 'so the house rules judged your action',
});

const SPECIALIST_ROLES = Object.freeze([
    ['adjudicator', 'adjudicator', 'Roll and action checks', 'Roll and action checks'],
    ['turnChecks', 'turn-checks', 'Scene planning and choices', 'Scene planning'],
    ['proofreader', 'proof', 'Proofreader', 'Proofreader', ' profile', 'Proofreader model'],
    ['humaniser', 'human', 'Dialogue humaniser', 'Dialogue humaniser', ' profile', 'Dialogue humaniser model'],
    ['preparation', 'prep', 'Scenario and character prep', 'Scenario prep', '', 'Scenario and character prep model'],
    ['tropeGuardRoute', 'trope', 'Trope Guard', 'Trope Guard'],
    ['summary', 'summary', 'Story so far (memory)', 'Story so far (memory)'],
    ['picturePrompts', 'picture-prompts', 'Picture prompts', 'Picture prompts'],
    ['chatroom', 'chatroom', 'Chatroom', 'Chatroom'],
].map(([key, slug, label, fb, suf = '', primaryLabel = `${label} model`]) => ({
    key, slug, label, primaryLabel,
    fb1Label: `${fb} fallback${suf}`,
    fb2Label: `${fb} second fallback`,
})));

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
    // A build's kept opening that left out a main character: the names come exactly as written.
    if (reason === 'opening_unkept') return `Your kept opening left out ${why || 'a main character'}, so the Game Master wrote a new one.`;
    if (reason === 'context_trimmed') {
        return why ? `To fit the model context window, this part left out ${why}. Raise the context size or pick a larger model to send everything.` : REASONS.context_trimmed;
    }
    const lead = LEADS[reason] || LEADS.model_error;
    const said = why ? `${lead} (${why})` : lead;
    if (retry) return [`${said}.`, step === 'choices' ? 'Try again when ready.' : 'Your roll stands.'].join(' ');
    const fallback = STEP_FALLBACKS[step];
    if (fallback && reason !== 'offline_mode') {
        return !why && reason === 'context_too_small'
            ? `${lead}, ${fallback}. Raise the context size or pick a larger model.`
            : `${said}, ${fallback}.`;
    }
    return why ? said + TOLD : REASONS[reason] || REASONS.model_error;
}

export function reasonClause(reason, detail = '') {
    const clause = CLAUSES[reason] || CLAUSES.model_error;
    return detail ? `${clause} (${String(detail).slice(0, 200)})` : clause;
}

function choiceValue(c, { allowStory = false, allowNone = false } = {}) {
    if (allowStory && c?.kind === 'story') return 'story';
    if (allowNone && c?.kind === 'none') return 'none';
    if (c?.kind === 'profile' && c.profileId) return `profile:${c.profileId}`;
    return c?.kind === 'active' ? 'active' : (allowStory ? 'story' : '');
}

function choiceForValue(v) {
    if (!v) return null;
    if (v === 'story' || v === 'none' || v === 'active') return { kind: v };
    return v.startsWith('profile:') ? { kind: 'profile', profileId: v.slice(8) } : null;
}

const activeText = st => st?.active?.label
    ? `Current Neconyan connection (${st.active.label})`
    : 'Current Neconyan connection (none connected yet)';

function hintText(v, st) {
    if (v === 'none') return 'Offline preview plays with template text and never calls a model.';
    if (v === 'active' && !st?.active) return 'Connect a model in Connections and the Game Master will narrate with it.';
    if (v === 'active') return 'The Game Master narrates with the model you chat with. Your roleplay chat is left as it is.';
    return 'The Game Master narrates with this saved connection.';
}

export const MERGE_NOTE = 'Boxes & Kitties runs this profile with Merge so story instructions stay intact.';

export function usesSingleMessage(value, st) {
    if (value === 'active') return st?.active?.single === true;
    return Boolean(value?.startsWith?.('profile:') && (st?.profiles || []).some(p => p.id === value.slice(8) && p.single === true));
}

export function fillProfileSelect(select, current, storyteller, { allowStory = false, allowEmpty = false, allowNone = false, emptyText = 'None', exclude = new Set() } = {}) {
    const profiles = Array.isArray(storyteller?.profiles) ? storyteller.profiles : [];
    const opt = (value, text) => h('option', { value, text, selected: value === current });
    const known = !current || current === 'active' || current === 'story' || current === 'none' || profiles.some(p => `profile:${p.id}` === current);
    const avail = profiles.filter(p => `profile:${p.id}` === current || !exclude.has(`profile:${p.id}`));
    select.replaceChildren(...[
        allowEmpty ? opt('', emptyText) : null,
        allowStory ? opt('story', 'Same as Storyteller') : null,
        (current === 'active' || !exclude.has('active')) ? opt('active', activeText(storyteller)) : null,
        avail.length ? h('optgroup', { label: 'Saved connections' }, avail.map(p => h('option', {
            value: `profile:${p.id}`,
            text: p.model ? `${p.name} (${p.model})` : p.name,
            selected: `profile:${p.id}` === current,
            'data-i18n-ignore': 'true',
        }))) : null,
        known ? null : opt(current, 'Unavailable (saved connection missing)'),
        allowNone ? opt('none', 'Offline preview (no model)') : null,
    ].filter(Boolean));
}

function uniqueFallbacks(list, excludeValues) {
    const seen = new Set(excludeValues), out = [];
    for (const item of list) {
        const val = item && choiceValue(item);
        if (!val || seen.has(val)) continue;
        seen.add(val);
        out.push(item);
        if (out.length >= 2) break;
    }
    return out;
}

// One select that saves at once, plus specialist roles and fallbacks.
export function storytellerField({ api, read, adopt, say = () => {}, id = 'bk-storyteller', split = false }) {
    const select = h('select', { id, class: 'text_pole bk-input bk-storyteller-select', dataset: { bkStoryteller: 'select' } });
    const hint = h('p', { class: 'bk-quiet bk-storyteller-hint' });
    const mergeNote = h('p', { class: 'bk-quiet', dataset: { bkMergeNote: '' }, text: MERGE_NOTE, hidden: true });

    const sel = (sid, role) => h('select', { id: sid, class: 'text_pole bk-input', dataset: { bkRoleSelect: role } });
    const storyFb1 = sel(`${id}-fb1`, 'story-fb1');
    const storyFb2 = sel(`${id}-fb2`, 'story-fb2');

    const roleGroups = SPECIALIST_ROLES.map(spec => ({
        spec,
        primary: sel(`${id}-${spec.slug}-primary`, `${spec.key}-primary`),
        fb1: sel(`${id}-${spec.slug}-fb1`, `${spec.key}-fb1`),
        fb2: sel(`${id}-${spec.slug}-fb2`, `${spec.key}-fb2`),
    }));

    const streamToggle = h('input', { type: 'checkbox', id: `${id}-stream-story`, dataset: { bkSetting: 'streamStory' } });
    const piecesToggle = h('input', { type: 'checkbox', id: `${id}-story-calls`, dataset: { bkSetting: 'storyCalls' } });
    const roleSelects = roleGroups.flatMap(g => [g.primary, g.fb1, g.fb2]);
    const allControls = [select, streamToggle, piecesToggle, storyFb1, storyFb2, ...roleSelects];

    const fieldRow = (labelText, control) => h('div', { class: 'bk-field' }, [
        h('label', { class: 'bk-field-label', for: control.id, text: labelText }),
        control,
    ]);
    const chkRow = (box, text) => h('label', { class: 'bk-check', for: box.id }, [box, h('span', { text })]);
    const extraBox = (kind, title, kids) => h('details', { class: 'bk-setup-extra', dataset: { bkStoryteller: kind } }, [
        h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: title }), icon('fa-chevron-down')]),
        h('div', { class: 'bk-setup-extra-body' }, kids),
    ]);

    const rolesDetails = extraBox('roles', split ? 'Specialist roles' : 'Model roles and fallbacks', split ? [
        h('p', { class: 'bk-quiet', text: 'Optional connections for Roll and action checks, Scene planning, Proofreader, Dialogue humaniser, Prep, Trope Guard, Story so far (memory), Picture prompts, and Chatroom.' }),
        ...roleGroups.map(({ spec, primary }) => fieldRow(spec.primaryLabel, primary)),
    ] : [
        h('p', { class: 'bk-quiet', text: 'Assign separate connections for Roll and action checks, Scene planning, Proofreader, Dialogue humaniser, Prep, Trope Guard, Story so far (memory), Picture prompts, and Chatroom, or set up to two backup connections per role.' }),
        fieldRow('Storyteller fallback profile', storyFb1),
        fieldRow('Storyteller second fallback', storyFb2),
        ...roleGroups.flatMap(({ spec, primary, fb1, fb2 }) => [
            fieldRow(spec.primaryLabel, primary),
            fieldRow(spec.fb1Label, fb1),
            fieldRow(spec.fb2Label, fb2),
        ]),
    ]);

    const fallbacksElement = split ? h('div', { class: 'bk-field bk-storyteller-fallbacks', dataset: { bkStoryteller: 'fallbacks' } }, [
        fieldRow('Storyteller fallback profile', storyFb1),
        fieldRow('Storyteller second fallback', storyFb2),
        extraBox('specialist-fallbacks', 'Specialist role fallbacks', roleGroups.flatMap(({ spec, fb1, fb2 }) => [
            fieldRow(spec.fb1Label, fb1),
            fieldRow(spec.fb2Label, fb2),
        ])),
    ]) : null;

    const element = h('div', { class: 'bk-field bk-storyteller', dataset: { bkField: 'storyteller' } }, [
        h('label', { class: 'bk-field-label', for: id, text: 'Storyteller model' }),
        h('div', { class: 'bk-storyteller-row' }, [
            select,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connections', onclick: () => openConnections() }),
        ]),
        split ? h('p', { class: 'bk-quiet', text: 'Story so far uses this Storyteller model by default, or give it its own profile and backups under Specialist roles.' }) : null,
        hint,
        mergeNote,
        chkRow(streamToggle, 'Show the story as it arrives'),
        chkRow(piecesToggle, 'Write in smaller parts'),
        rolesDetails,
    ].filter(Boolean));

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

        const fillFbs = (f1, f2, list, main, skip) => {
            const v1 = choiceValue(list?.[0]), v2 = choiceValue(list?.[1]);
            const ex1 = new Set(main && main !== skip ? [main] : []);
            fillProfileSelect(f1, v1, storyteller, { allowEmpty: true, exclude: ex1 });
            fillProfileSelect(f2, v2, storyteller, { allowEmpty: true, exclude: new Set([...ex1, ...(v1 ? [v1] : [])]) });
        };
        fillFbs(storyFb1, storyFb2, values.narratorFallbacks, current, 'none');
        for (const { spec, primary, fb1, fb2 } of roleGroups) {
            const rv = values[spec.key] || {};
            const pVal = choiceValue(rv.primary, { allowStory: true });
            fillProfileSelect(primary, pVal, storyteller, { allowStory: true });
            fillFbs(fb1, fb2, rv.fallbacks, pVal, 'story');
        }

        streamToggle.checked = values.streamStory !== false;
        piecesToggle.checked = values.storyCalls === 'pieces';

        select.disabled = saving;
        for (const ctl of [streamToggle, piecesToggle, storyFb1, storyFb2, ...roleSelects]) {
            ctl.disabled = saving || offline;
        }
    }

    async function savePatch(change, message) {
        saving = true;
        for (const ctl of allControls) ctl.disabled = true;
        try {
            adopt(await putSettingsPatch(api, read(), typeof change === 'function' ? change() : change));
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
    return { element, fallbacksElement, draw, focus: () => select.focus({ preventScroll: false }) };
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
        select.disabled = true;
        try {
            adopt(await putSettingsPatch(api, read(), { concurrency: concurrencyValue(select.value) }));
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

export const completedFallback = notice => Boolean(notice?.reason && !notice.retry
    && (notice.step === 'action' || notice.reason === 'checks_failed'));

// `notice` is { step, reason } or null.
export function storytellerNotice(notice, { onSettings, onRetry, onDismiss, retryBusy = false, choicesRetry = false, label = '', text: wording = '' } = {}) {
    if (!notice?.reason) return null;
    const lead = (wording || notice.reason === 'offline_mode' || notice.reason === 'opening_unkept') ? '' : (label || STEPS[notice.step] || 'This part');
    const fallback = STEP_FALLBACKS[notice.step]?.replace(/^so t/, 'T') ?? 'The house template told this part';
    const checksText = notice.reason === 'checks_failed'
        ? `${describeChecksFailure(notice)} ${completedFallback(notice) ? fallback : (notice.step === 'choices' ? 'Try again when ready' : 'Your roll stands')}.`
        : '';
    const text = wording || checksText || reasonText(notice.reason, notice.detail, notice.retry, notice.step);
    const retryLabel = retryBusy
        ? 'Retrying...'
        : (notice.step === 'battle' ? 'Retry narration' : (notice.retry || choicesRetry) ? 'Retry' : 'Retry opening');
    const more = h('button', {
        type: 'button', class: 'bk-storyteller-notice-more', 'aria-label': 'Read the whole notice', 'aria-expanded': 'false',
        onclick: () => {
            const card = more.closest('.bk-storyteller-notice');
            const open = !('bkOpen' in card.dataset);
            if (open) card.dataset.bkOpen = '';
            else delete card.dataset.bkOpen;
            more.setAttribute('aria-expanded', String(open));
        },
    });
    return h('div', { class: 'bk-storyteller-notice', role: 'status', dataset: { bkNotice: notice.reason } }, [
        h('span', { class: 'bk-storyteller-notice-mark', 'aria-hidden': 'true' }, [icon('fa-feather')]),
        h('p', { class: 'bk-storyteller-notice-text' }, [
            lead ? h('strong', { class: 'bk-storyteller-notice-step', text: lead }) : null,
            h('span', { text }),
        ]),
        more,
        h('div', { class: 'bk-storyteller-notice-actions' }, [
            onRetry ? button(retryLabel, {
                iconName: 'fa-rotate-right',
                className: 'bk-storyteller-retry',
                title: retryLabel,
                disabled: retryBusy,
                attrs: retryBusy ? { 'aria-busy': 'true' } : {},
                onclick: () => { if (!retryBusy) onRetry(); },
            }) : null,
            onSettings ? button('Storyteller model', { iconName: 'fa-sliders', className: 'bk-storyteller-settings', title: 'Storyteller model', onclick: () => onSettings() }) : null,
            button('Connections', { iconName: 'fa-plug', className: 'bk-storyteller-connect', title: 'Connections', onclick: () => openConnections() }),
            onDismiss ? button('Dismiss', { iconName: 'fa-xmark', title: 'Dismiss', onclick: onDismiss }) : null,
        ].filter(Boolean)),
    ]);
}
