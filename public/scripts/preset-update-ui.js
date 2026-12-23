import { event_types, eventSource } from './events.js';
import { t, translate } from './i18n.js';
import { formatLocaleSlots } from './localization-format.js';
import { POPUP_RESULT, Popup } from './popup.js';
import { recognisePreset, suggestCopyName, updateNotice } from './preset-update.js';
import { accountStorage } from './util/AccountStorage.js';

const DISMISSED_KEY = 'preset-updates-dismissed';
const NOTICE_ID = 'nn-preset-update-notice';
/** The places that lead to the Presets page: the sidebar (also the phone drawer) and the tab row. */
const ENTRY_POINTS = {
    'nn-preset-update-dot-rail': '#neconyan-workspace-rail [data-neconyan-route="presets"]',
    'nn-preset-update-dot-tab': '#sb-shell-tab-left-presets',
};

/**
 * @typedef {object} PresetUpdateHost
 * @property {() => {name: string, body: object}[]} getPresets saved Chat Completion presets
 * @property {() => string} getSelectedName
 * @property {() => Promise<boolean>} hasUnsavedChanges
 * @property {(name: string, body: object) => Promise<{name?: string, error?: string}>} saveCopy
 * @property {(name: string) => Promise<void>} selectPreset
 * @property {() => Record<string, string>} getHeaders
 */

/** @type {PresetUpdateHost} */
let host;
let manifest = null;
let manifestRequest = null;
let isReviewing = false;

function getDismissed() {
    try {
        const saved = JSON.parse(accountStorage.getItem(DISMISSED_KEY) ?? '[]');
        return Array.isArray(saved) ? saved : [];
    } catch {
        return [];
    }
}

function dismiss(key) {
    accountStorage.setItem(DISMISSED_KEY, JSON.stringify([...new Set([...getDismissed(), key])]));
}

async function request(body) {
    const response = await fetch('/api/presets/update-sources', { method: 'POST', headers: host.getHeaders(), body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Preset originals could not be read (${response.status})`);
    return await response.json();
}

/** Start-up, opening Presets and 'Check for updates' share one request. A failed one is asked again next time. */
async function loadManifest() {
    if (manifest) return manifest;
    manifestRequest ??= request({}).finally(() => { manifestRequest = null; });
    manifest = await manifestRequest;
    return manifest;
}

function selectedPreset() {
    const name = host.getSelectedName();
    return host.getPresets().find(preset => preset.name === name) ?? null;
}

const familyOf = recognised => manifest.families.find(family => family.id === recognised.family);
const latestName = recognised => {
    const family = familyOf(recognised);
    return family.versions.find(entry => entry.version === family.latest)?.name ?? `${family.name} ${family.latest}`;
};

function syncDots(show) {
    for (const [id, selector] of Object.entries(ENTRY_POINTS)) {
        const entry = document.querySelector(selector);
        const dot = document.getElementById(id);
        if (!show || !entry) {
            dot?.remove();
            entry?.removeAttribute('aria-describedby');
            continue;
        }
        if (dot?.parentElement === entry) continue;
        dot?.remove();
        const next = document.createElement('span');
        next.id = id;
        next.className = 'nn-preset-update-dot';
        next.setAttribute('role', 'img');
        next.setAttribute('aria-label', t`Update available`);
        entry.append(next);
        entry.setAttribute('aria-describedby', id);
    }
}

function noticeButton(label, className, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `menu_button ${className}`;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
}

function syncNotice(notice, recognised) {
    const row = document.querySelector('#openai_api-presets .sb-preset-bar-row');
    const current = document.getElementById(NOTICE_ID);
    const signature = notice ? `${notice.key}|${notice.from}|${recognised.exact}` : '';
    if (current && current.dataset.signature === signature) return;
    current?.remove();
    if (!notice || !row) return;

    const bar = document.createElement('div');
    bar.id = NOTICE_ID;
    bar.className = 'nn-preset-update-notice';
    bar.dataset.signature = signature;
    const text = document.createElement('p');
    text.setAttribute('role', 'status');
    const name = document.createElement('strong');
    name.setAttribute('data-i18n-ignore', '');
    name.textContent = latestName(recognised);
    const [before, after] = formatLocaleSlots(translate('${0} is here.', 'scoped.preset_update.is_here'), '\u0001').split('\u0001');
    const origin = recognised.exact ? t`This preset is based on ${notice.from}.` : t`This preset looks like an older Pura preset.`;
    text.append(before, name, `${after} ${origin}`);
    const actions = document.createElement('div');
    actions.className = 'nn-preset-update-notice-actions';
    actions.append(
        noticeButton(t`Review changes`, 'nn-preset-update-review', () => void checkSelectedPreset()),
        noticeButton(t`Dismiss`, 'nn-preset-update-dismiss', () => {
            dismiss(notice.key);
            refreshPresetUpdates();
            // The app's own picker hides the select, and a hidden select cannot take focus.
            (document.getElementById('sb-openai-preset-picker-button') ?? document.getElementById('settings_preset_openai'))?.focus();
        }),
    );
    bar.append(text, actions);
    row.after(bar);
}

/** Compares the saved presets with the shipped families, in memory, and shows or clears the bar and the dots. */
export function refreshPresetUpdates() {
    if (!manifest) return;
    const dismissed = getDismissed();
    if (manifest.families.every(family => dismissed.includes(`${family.id}@${family.latest}`))) {
        syncNotice(null);
        syncDots(false);
        return;
    }
    const selected = selectedPreset();
    const recognised = selected && recognisePreset(selected.body, selected.name, manifest);
    const notice = updateNotice(recognised, dismissed);
    syncNotice(notice, recognised);
    syncDots(Boolean(notice) || host.getPresets().some(preset => updateNotice(recognisePreset(preset.body, preset.name, manifest), dismissed)));
}

async function reviewPreset(preset, recognised) {
    if (await host.hasUnsavedChanges()) {
        const confirm = await Popup.show.confirm(t`Unsaved changes`, t`You have unsaved changes to this preset. Discard them?`);
        if (confirm !== POPUP_RESULT.AFFIRMATIVE) return;
    }
    const [sources, { openPresetUpdateDialog }] = await Promise.all([
        request({ family: recognised.family, from: recognised.version }),
        import('./preset-update-dialog.js'),
    ]);
    const names = host.getPresets().map(entry => entry.name);
    const createdName = await openPresetUpdateDialog({
        sources,
        mine: preset.body,
        origin: { family: recognised.family, version: recognised.latest },
        from: recognised.version,
        incomingName: latestName(recognised),
        suggestedName: suggestCopyName(latestName(recognised), names),
        isNameTaken: name => host.getPresets().some(entry => entry.name.trim().toLowerCase() === name.trim().toLowerCase()),
        saveCopy: host.saveCopy,
    });
    if (!createdName) return;
    dismiss(`${recognised.family}@${recognised.latest}`);
    await host.selectPreset(createdName);
    refreshPresetUpdates();
    toastr.success(t`Updated copy created`);
}

/** 'Check for updates' and 'Review changes': says where the selected preset stands, or opens the review. */
export async function checkSelectedPreset() {
    if (isReviewing) return;
    isReviewing = true;
    try {
        await loadManifest();
        refreshPresetUpdates();
        const preset = selectedPreset();
        const recognised = preset && recognisePreset(preset.body, preset.name, manifest);
        if (!recognised) {
            toastr.info(t`This preset is not based on one that ships with Neconyan, so there is nothing to update.`);
        } else if (recognised.status === 'current') {
            toastr.info(t`This preset is up to date.`);
        } else if (recognised.status === 'newer') {
            toastr.info(t`This preset is newer than the one that ships with this Neconyan.`);
        } else {
            await reviewPreset(preset, recognised);
        }
    } catch (error) {
        console.error('Could not check the preset for updates', error);
        toastr.error(t`Could not check this preset for updates.`);
    } finally {
        isReviewing = false;
    }
}

/** @param {PresetUpdateHost} presetHost */
export function initPresetUpdates(presetHost) {
    host = presetHost;
    for (const event of [event_types.PRESET_CHANGED, event_types.PRESET_RENAMED, event_types.PRESET_DELETED]) {
        eventSource.on(event, refreshPresetUpdates);
    }
    window.addEventListener('neconyan:rail-ready', refreshPresetUpdates);
}

/** Runs after start-up and whenever Presets opens, so a slow start or one failed request cannot hide the notice. */
export async function syncPresetUpdates() {
    try {
        await loadManifest();
        refreshPresetUpdates();
    } catch (error) {
        // The notice is optional: 'Check for updates' tries again and reports the failure.
        console.warn('Preset updates could not be checked', error);
    }
}
