// Who writes a build (plan 1.4): one model for every builder job or one per
// job, and 'Let the model think while planning'. Saved once for the account,
// so this sheet, Fine-tuning and Models & global settings always agree.

import { button, h } from '../ui.js';
import { MERGE_NOTE, fillProfileSelect, usesSingleMessage } from '../components/storyteller.js';
import { putSettingsPatch, settingsFailure } from '../components/settings-patch.js';

export const JOBS = [['questions', 'Questions and planning'], ['world', 'World and places'], ['cast', 'Cast and factions'], ['plot', 'Chapters and endings'], ['opening', 'Opening scene'], ['review', 'Checking']];
export const THINK_LABEL = 'Let the model think while planning';
export const THINK_HINT = 'Used for the questions, the chapters and the check. It follows the thinking level set on each connection profile. Slower, and most providers bill thinking as output.';
const valueOf = choice => (choice?.kind === 'profile' ? `profile:${choice.profileId}` : choice?.kind || '');
const choiceOf = value => (!value ? null : value.startsWith('profile:') ? { kind: 'profile', profileId: value.slice(8) } : { kind: value });
export const isSimple = () => Boolean(globalThis.document?.documentElement?.classList?.contains('neconyan-simple-mode'));

/** The name of the model a choice reaches; no choice is the scenario prep model. */
export function modelLabel(choice, settings) {
    const values = settings?.values || {};
    const storyteller = settings?.storyteller || {};
    let pick = choice || values.preparation?.primary || { kind: 'story' };
    if (pick.kind === 'story') pick = values.narrator || { kind: 'active' };
    if (pick.kind === 'profile') {
        const profile = (storyteller.profiles || []).find(item => item.id === pick.profileId);
        if (!profile) return 'Unavailable saved profile';
        return profile.model ? `${profile.name} (${profile.model})` : profile.name;
    }
    if (pick.kind === 'none') return 'Offline preview (no model)';
    return `Current Neconyan connection (${storyteller.active?.label || 'none connected yet'})`;
}

/** The model that would write this build. */
export const writerLabel = settings => modelLabel(settings?.values?.builder?.primary, settings);

/** False only when the settings say nothing can write ('Connect a model first'). */
export const connected = settings => !settings || !/^Offline preview|\(none connected yet\)$/.test(writerLabel(settings));

/** 'Several models': each job with a model of its own, named. Shown in Simple Mode too, so the line stays true. */
export function jobLines(settings, more = []) {
    const builder = settings?.values?.builder;
    if (builder?.mode !== 'several') return [];
    return [...JOBS, ...more].filter(([job]) => builder.steps?.[job]).map(([job, label]) => `${label}: ${modelLabel(builder.steps[job], settings)}`);
}

/** The controls, saving at once. `link` is { read, adopt } over the account's settings, `extra` a kamige's own jobs. */
export function modelChoice({ api, link, id = 'bk-bld-models', onFallbacks = null, extra = {} }) {
    // The grid is inline because Models & global settings can show these controls without the builder's
    // sheet; nothing that hides carries an inline display.
    const hint = text => h('p', { class: 'bk-models-popup-hint', text });
    const status = h('p', { class: 'bk-models-popup-status', role: 'status', 'aria-live': 'polite' });
    let busy = false;
    const save = async patch => {
        busy = true;
        draw();
        try {
            link.adopt(await putSettingsPatch(api, link.read(), { builder: patch }));
            status.textContent = 'Saved to your account.';
        } catch (error) {
            settingsFailure(error, link.adopt, text => { status.textContent = text; });
        } finally {
            busy = false;
            draw();
        }
    };
    const field = (key, label) => {
        const select = h('select', { id: `${id}-${key}`, class: 'text_pole bk-input', dataset: { bkBuilderModel: key } });
        select.addEventListener('change', () => void save(key === 'primary' ? { primary: choiceOf(select.value) } : { steps: { [key]: choiceOf(select.value) } }));
        return { key, select, row: h('div', { class: 'bk-field', dataset: key === 'primary' ? null : { bkBuilderJob: key } }, [h('label', { class: 'bk-field-label', for: select.id, text: label }), select]) };
    };
    const primary = field('primary', 'Model');
    const jobs = [...JOBS, ...(extra.jobs ?? [])].map(([key, label]) => field(key, label));
    const modes = [['one', 'One model'], ['several', 'Several models']].map(([mode, text]) => h('button', { type: 'button', class: 'bk-studio-segment', dataset: { bkBuilderMode: mode }, text, onclick: () => void save({ mode }) }));
    const segments = h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'One model or several' }, modes);
    const merge = hint(MERGE_NOTE);
    const think = h('input', { type: 'checkbox', id: `${id}-think`, dataset: { bkBuilderThink: '' }, onchange: () => void save({ thinking: think.checked }) });
    const thinkRow = h('div', { class: 'bk-field' }, [h('label', { class: 'bk-check', for: think.id }, [think, h('span', { text: THINK_LABEL })]), hint(extra.think || THINK_HINT)]);
    const element = h('div', { class: 'bk-bld-models', style: 'display: grid; gap: 0.75rem; min-width: 0', dataset: { bkBuilderModels: '' } }, [
        segments,
        primary.row,
        ...jobs.map(job => job.row),
        merge,
        hint('Fallbacks are the ones set in Models & global settings.'),
        onFallbacks ? button('Fallbacks', { iconName: 'fa-sliders', className: 'bk-bld-fallbacks', onclick: () => onFallbacks() }) : null,
        thinkRow,
        status,
    ].filter(Boolean));

    function draw() {
        const settings = link.read() || {};
        const builder = settings.values?.builder || {};
        const simple = isSimple();
        const several = builder.mode === 'several' && !simple;
        fillProfileSelect(primary.select, valueOf(builder.primary), settings.storyteller, { allowEmpty: true, emptyText: 'Same as scenario prep model' });
        for (const job of jobs) fillProfileSelect(job.select, valueOf(builder.steps?.[job.key]), settings.storyteller, { allowEmpty: true, emptyText: 'Same as above' });
        for (const node of modes) node.setAttribute('aria-pressed', String(node.dataset.bkBuilderMode === (several ? 'several' : 'one')));
        segments.hidden = simple;
        thinkRow.hidden = simple;
        for (const job of jobs) job.row.hidden = !several;
        think.checked = builder.thinking === true;
        merge.hidden = ![builder.primary, ...(several ? jobs.map(job => builder.steps?.[job.key]) : [])].some(choice => usesSingleMessage(valueOf(choice), settings.storyteller));
        for (const control of [...modes, think, primary.select, ...jobs.map(job => job.select)]) control.disabled = busy;
    }
    draw();
    return { element, draw };
}

/** One copy of the account's settings for a builder tab; a save is handed back to Setup too. */
export function settingsLink(ctx, onChange = () => {}) {
    let snap = ctx.settings?.() ?? null;
    return {
        read: () => snap,
        adopt: next => {
            if (!next) return;
            snap = next;
            ctx.adoptSettings?.(next);
            onChange(next);
        },
    };
}

/** Opens Models & global settings at its Fallbacks section. */
export const fallbacks = (api, link) => () => import('../components/models-profiles.js').then(({ openModelsProfiles }) => openModelsProfiles({ api, onSaved: link.adopt, focusSection: 'fallbacks' }));

/** 'Change' beside 'Written by', on the Brief tab and on a part a model wrote. */
export function changeButton(ctx, link) {
    const node = button('Change', { iconName: 'fa-sliders', className: 'bk-bld-change', onclick: () => void openModelSheet({ api: ctx.api, link, extra: ctx.shell?.models(ctx.state), returnFocus: node, onFallbacks: fallbacks(ctx.api, link) }) });
    return node;
}

/** The same controls in a sheet. */
export async function openModelSheet({ api, link, returnFocus = null, onFallbacks = null, extra }) {
    const { Popup, POPUP_TYPE } = await import('../../popup.js');
    const choice = modelChoice({ api, link, id: 'bk-bld-sheet', onFallbacks, extra });
    const body = h('div', { class: 'bk-models-popup', dataset: { bkBuilderSheet: '' } }, [h('h2', { class: 'bk-models-popup-title', text: 'Written by' }), choice.element]);
    await new Popup(body, POPUP_TYPE.TEXT, null, { okButton: 'Done', cancelButton: false, host: document.getElementById('bk-root') }).show();
    returnFocus?.focus?.();
}
