// Easy Decisions (Jev) model picker shared by Setup and Table Studio.
// Surfaces all 37 curated Decision presets grouped by provider, one-tap quick
// picks with live connection readiness, and optional threshold + backups.

import { h, icon } from '../ui.js';

const QUICK_PICKS = Object.freeze([
    { value: 'off', label: 'Off', hint: 'Code checks only' },
    { value: 'mewmory', label: 'Mewmory', hint: 'Shared recall model' },
    { value: 'preset:nanogpt-jev-latest', label: 'Nano-GPT Jev Latest', hint: 'Recommended' },
    { value: 'preset:openrouter-jev-latest', label: 'OpenRouter Jev Latest', hint: 'Hosted System One' },
    { value: 'preset:open-jev-9b', label: 'Open-Jev 9B', hint: 'Local server' },
]);

function valueOf(setting) {
    if (!setting || setting.source === 'off') return 'off';
    if (setting.source === 'mewmory') return 'mewmory';
    if (setting.source === 'preset' && setting.presetId) return `preset:${setting.presetId}`;
    return 'off';
}

function decisionFromValue(value, base = null) {
    const threshold = Number.isFinite(base?.threshold) ? base.threshold : null;
    const profileId = typeof base?.profileId === 'string' ? base.profileId : '';
    if (value === 'mewmory') {
        return { source: 'mewmory', presetId: '', endpoint: '', model: '', threshold, profileId: '' };
    }
    if (value.startsWith('preset:')) {
        const presetId = value.slice('preset:'.length);
        if (presetId === 'custom' && base?.source === 'preset' && base?.presetId === 'custom') {
            return { ...base, threshold, profileId };
        }
        return { source: 'preset', presetId, endpoint: '', model: '', threshold, profileId };
    }
    return { source: 'off', presetId: '', endpoint: '', model: '', threshold: null, profileId: '' };
}

function fallbackFromValue(value) {
    if (!value || value === 'off') return null;
    if (value === 'mewmory') return { source: 'mewmory', presetId: '', endpoint: '', model: '', threshold: null, profileId: '' };
    if (value.startsWith('preset:')) {
        const presetId = value.slice('preset:'.length);
        if (!presetId || presetId === 'custom') return null;
        return { source: 'preset', presetId, endpoint: '', model: '', threshold: null, profileId: '' };
    }
    return null;
}

function targetKey(entry) {
    if (!entry || entry.source === 'off') return '';
    return [entry.source, entry.presetId || '', entry.endpoint || '', entry.model || '', entry.profileId || ''].join('|');
}

function dedupeFallbacks(list, primary) {
    const seen = new Set();
    const pKey = targetKey(primary);
    if (pKey) seen.add(pKey);
    const out = [];
    for (const item of list) {
        if (!item || item.source === 'off') continue;
        const key = targetKey(item);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(item);
        if (out.length >= 2) break;
    }
    return out;
}

function presetReady(preset, status) {
    if (!preset || !status) return false;
    if (preset.family === 'Nano-GPT') return Boolean(status.providers?.nanogpt);
    if (preset.family === 'Hosted System One') return Boolean(status.providers?.openrouter);
    if (preset.family === 'Self-hosted / Open-weights') return true;
    return false;
}

function shortPresetLabel(preset) {
    return String(preset?.label || '').replace(/\s+\([^)]*\)$/, '');
}

function quickPickReady(value, status) {
    if (!status) return false;
    if (value === 'mewmory') return Boolean(status.mewmory?.ready);
    if (value === 'preset:nanogpt-jev-latest') return Boolean(status.providers?.nanogpt);
    if (value === 'preset:openrouter-jev-latest') return Boolean(status.providers?.openrouter);
    return false;
}

function statusMeta(saved, status) {
    if (!saved || saved.source === 'off') {
        return { tone: 'off', text: 'Off' };
    }
    if (status?.active?.ready) {
        return { tone: 'ready', text: 'Ready' };
    }
    if (saved.source === 'mewmory') {
        return { tone: 'warn', text: 'Set up in Mewmory' };
    }
    return { tone: 'warn', text: 'Needs API key or profile' };
}

function fillDecisionSelect(select, current, presets, status, { includeOff = true, allowEmpty = false, includeCustom = false, exclude = new Set() } = {}) {
    const option = (value, text, extra = {}) => h('option', { value, text, selected: value === current, ...extra });
    const families = [...new Set(presets.map(preset => preset.family))];
    const children = [];
    if (allowEmpty) children.push(option('', 'None'));
    if (includeOff) children.push(option('off', 'Off'));
    if (current === 'mewmory' || !exclude.has('mewmory')) {
        const mewText = status?.mewmory?.ready
            ? 'Use the Mewmory decision model (ready)'
            : 'Use the Mewmory decision model';
        children.push(option('mewmory', mewText));
    }
    if (includeCustom && current === 'preset:custom') {
        children.push(option('preset:custom', 'Custom endpoint'));
    }
    for (const family of families) {
        const items = presets.filter(preset => {
            if (preset.family !== family) return false;
            const val = `preset:${preset.id}`;
            return val === current || !exclude.has(val);
        });
        if (!items.length) continue;
        children.push(h('optgroup', { label: family, 'data-i18n-ignore': 'true' }, items.map(preset => {
            const val = `preset:${preset.id}`;
            const label = presetReady(preset, status) ? `${preset.label} [ready]` : preset.label;
            return option(val, label, { 'data-i18n-ignore': 'true' });
        })));
    }
    select.replaceChildren(...children);
}

/**
 * Reusable Decision (Jev) picker for Setup and Table Studio.
 */
export function decisionPickerField({
    api,
    read,
    adopt,
    decisionRules = null,
    say = () => {},
    beforeSave = null,
    id = 'bk-decision-picker',
    fieldAttr = 'checks.decision',
}) {
    const statusBadge = h('span', { class: 'bk-decision-status', dataset: { bkDecisionStatus: 'off' }, text: 'Off' });
    const quickBar = h('div', {
        class: 'bk-decision-quick',
        role: 'group',
        'aria-label': 'Quick Decision model picks',
        dataset: { bkDecisionQuick: 'true' },
    });
    const select = h('select', {
        id,
        class: 'text_pole bk-input',
        dataset: { bkDecisionSelect: 'primary' },
    });
    const thresholdInput = h('input', {
        type: 'number',
        id: `${id}-threshold`,
        class: 'text_pole bk-input',
        min: '0.1',
        max: '0.99',
        step: '0.05',
        placeholder: 'Preset default (0.50)',
        dataset: { bkDecisionControl: 'threshold' },
    });
    const profileSelect = h('select', {
        id: `${id}-profile`,
        class: 'text_pole bk-input',
        dataset: { bkDecisionControl: 'profile' },
    });
    const fb1Select = h('select', {
        id: `${id}-fb1`,
        class: 'text_pole bk-input',
        dataset: { bkDecisionControl: 'fb1' },
    });
    const fb2Select = h('select', {
        id: `${id}-fb2`,
        class: 'text_pole bk-input',
        dataset: { bkDecisionControl: 'fb2' },
    });

    const fieldRow = (labelText, control) => h('div', { class: 'bk-field' }, [
        h('label', { class: 'bk-field-label', for: control.id, text: labelText }),
        control,
    ]);

    const advanced = h('details', { class: 'bk-setup-extra', dataset: { bkDecisionAdvanced: 'true' } }, [
        h('summary', { class: 'bk-setup-extra-summary' }, [h('span', { text: 'Threshold & backups' }), icon('fa-chevron-down')]),
        h('div', { class: 'bk-setup-extra-body' }, [
            fieldRow('Confidence threshold', thresholdInput),
            fieldRow('Saved connection profile (optional)', profileSelect),
            fieldRow('Backup decision model', fb1Select),
            fieldRow('Second backup decision model', fb2Select),
        ]),
    ]);

    const note = h('p', {
        class: 'bk-quiet bk-studio-note',
        text: 'A yes-or-no model checks story beats and battle tactics. It never touches a roll, and the table plays the same without it.',
    });

    const element = h('div', {
        class: 'bk-studio-field bk-decision-picker',
        dataset: { bkField: fieldAttr, bkCapped: 'false' },
    }, [
        h('div', { class: 'bk-decision-head' }, [
            h('label', { class: 'bk-studio-label bk-field-label', for: id, text: 'Decision checks' }),
            statusBadge,
        ]),
        quickBar,
        select,
        advanced,
        note,
    ]);

    const controls = [select, thresholdInput, profileSelect, fb1Select, fb2Select];
    let saving = false;

    function presetsList() {
        const rules = typeof decisionRules === 'function' ? decisionRules() : decisionRules;
        return Array.isArray(rules?.presets) ? rules.presets : [];
    }

    function setDisabled(flag) {
        for (const ctl of controls) ctl.disabled = flag;
        for (const btn of quickBar.querySelectorAll('button')) btn.disabled = flag;
    }

    async function savePatch(patch, message) {
        saving = true;
        setDisabled(true);
        try {
            if (typeof beforeSave === 'function') await beforeSave();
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

    function pickValue(value) {
        const currentValues = read()?.values || {};
        const currentDecision = currentValues.decision || { source: 'off' };
        const nextDecision = decisionFromValue(value, currentDecision);
        const existingFbs = Array.isArray(currentValues.decisionFallbacks) ? currentValues.decisionFallbacks : [];
        const nextFbs = nextDecision.source === 'off' ? existingFbs : dedupeFallbacks(existingFbs, nextDecision);
        const presets = presetsList();
        const presetId = value.startsWith('preset:') ? value.slice('preset:'.length) : '';
        const pickedPreset = presets.find(p => p.id === presetId);
        const msg = value === 'off'
            ? 'Decision checks are off.'
            : value === 'mewmory'
                ? 'Decision checks now use the Mewmory decision model.'
                : `Decision checks now use ${shortPresetLabel(pickedPreset) || presetId}.`;
        void savePatch({ decision: nextDecision, decisionFallbacks: nextFbs }, msg);
    }

    function draw() {
        const settings = read() || {};
        const values = settings.values || {};
        const saved = values.decision || { source: 'off' };
        const status = settings.decisionStatus || null;
        const presets = presetsList();
        const current = valueOf(saved);
        const isOff = saved.source === 'off';

        const meta = statusMeta(saved, status);
        statusBadge.textContent = meta.text;
        statusBadge.dataset.bkDecisionStatus = meta.tone;

        quickBar.replaceChildren(...QUICK_PICKS.map(item => {
            const pressed = current === item.value;
            const ready = quickPickReady(item.value, status);
            return h('button', {
                type: 'button',
                class: 'bk-decision-chip',
                dataset: {
                    bkDecisionQuickPick: item.value,
                    bkDecisionReady: ready ? 'true' : 'false',
                },
                'aria-pressed': pressed ? 'true' : 'false',
                disabled: saving,
                onclick: () => pickValue(item.value),
            }, [
                h('span', { text: item.label }),
                ready ? h('span', { class: 'bk-decision-chip-tag', text: 'Ready' }) : null,
            ].filter(Boolean));
        }));

        fillDecisionSelect(select, current, presets, status, {
            includeOff: true,
            includeCustom: saved.source === 'preset' && saved.presetId === 'custom',
        });

        thresholdInput.value = Number.isFinite(saved.threshold) ? String(saved.threshold) : '';
        const profiles = Array.isArray(settings.storyteller?.profiles) ? settings.storyteller.profiles : [];
        const currentProfile = saved.profileId || '';
        const knownProfile = !currentProfile || profiles.some(p => p.id === currentProfile);
        profileSelect.replaceChildren(
            h('option', { value: '', text: 'Use provider key (default)', selected: !currentProfile }),
            ...profiles.map(profile => h('option', {
                value: profile.id,
                text: profile.model ? `${profile.name} (${profile.model})` : profile.name,
                selected: profile.id === currentProfile,
                'data-i18n-ignore': 'true',
            })),
            knownProfile ? null : h('option', { value: currentProfile, text: 'Unavailable (saved connection missing)', selected: true }),
        );

        const fbs = Array.isArray(values.decisionFallbacks) ? values.decisionFallbacks : [];
        const fb1Val = fbs[0] ? valueOf(fbs[0]) : '';
        const fb2Val = fbs[1] ? valueOf(fbs[1]) : '';
        const excl1 = new Set(current !== 'off' ? [current] : []);
        fillDecisionSelect(fb1Select, fb1Val, presets, status, { includeOff: false, allowEmpty: true, exclude: excl1 });
        const excl2 = new Set([...excl1, ...(fb1Val ? [fb1Val] : [])]);
        fillDecisionSelect(fb2Select, fb2Val, presets, status, { includeOff: false, allowEmpty: true, exclude: excl2 });

        select.disabled = saving;
        thresholdInput.disabled = saving || isOff;
        profileSelect.disabled = saving || saved.source !== 'preset';
        fb1Select.disabled = saving || isOff;
        fb2Select.disabled = saving || isOff;
    }

    select.addEventListener('change', () => {
        pickValue(select.value);
    });

    thresholdInput.addEventListener('change', () => {
        const current = read()?.values?.decision || { source: 'off' };
        if (current.source === 'off') return;
        const raw = thresholdInput.value.trim();
        const parsed = raw === '' ? null : Number(raw);
        if (parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 1)) {
            say('Confidence threshold must be between 0 and 1.');
            draw();
            return;
        }
        void savePatch({ decision: { ...current, threshold: parsed } }, 'Decision threshold saved.');
    });

    profileSelect.addEventListener('change', () => {
        const current = read()?.values?.decision || { source: 'off' };
        if (current.source !== 'preset') return;
        void savePatch({ decision: { ...current, profileId: profileSelect.value } }, 'Decision connection profile saved.');
    });

    const saveFallbacks = () => {
        const current = read()?.values?.decision || { source: 'off' };
        const list = dedupeFallbacks([
            fallbackFromValue(fb1Select.value),
            fallbackFromValue(fb2Select.value),
        ], current);
        void savePatch({ decisionFallbacks: list }, 'Decision backup models saved.');
    };
    fb1Select.addEventListener('change', saveFallbacks);
    fb2Select.addEventListener('change', saveFallbacks);

    draw();
    return { element, draw };
}
