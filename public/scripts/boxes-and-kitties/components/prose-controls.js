import { button, h, icon } from '../ui.js';

function parseList(text, { splitComma = true, maxItems = 100, maxChars = 40 } = {}) {
    const seen = new Set(), out = [];
    for (const part of String(text ?? '').split(splitComma ? /[\n,;]+/ : /\n+/)) {
        const clean = part.replace(/\s+/g, ' ').trim().slice(0, maxChars);
        if (!clean || seen.has(clean.toLowerCase())) continue;
        seen.add(clean.toLowerCase());
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

const DEFAULT_LANGUAGE_MAX = 80;
const DEFAULT_GROUNDED_MAX = 4000;
const FALLBACK_GROUNDED_TEXT = 'Write immediate, concrete, observable prose on the first pass. Lead with direct physical action, posture, grip, distance, balance, and object handling. Show feeling through specific habits, voice shifts, breath, throat-clearing, quiet laughter, mutters, or broken phrases. Anchor every setting cue in real material detail: light source, residue, wear, layout, temperature, texture, and object placement. Give each speaker their own rhythm, goal, and plain diction rooted in their work and history.';

function normaliseLangUi(input) {
    const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    const mode = ['en-gb', 'en-us', 'custom'].includes(raw.mode) ? raw.mode : 'en-gb';
    const custom = typeof raw.custom === 'string' ? raw.custom.replace(/\s+/g, ' ').trim() : '';
    if (mode === 'custom' && !custom) return { mode: 'en-gb', custom: '' };
    return { mode, custom: mode === 'custom' ? custom : '' };
}

function normaliseGlobalAllow(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const entry of list) {
        if (typeof entry !== 'string') continue;
        const clean = entry.trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= 90) break;
    }
    return out;
}

export function normaliseProseUi(input) {
    const s = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    return {
        directorStyle: s.directorStyle === 'minimal' ? 'minimal' : 'standard',
        styleBudget: ['auto', 'compact', 'full'].includes(s.styleBudget) ? s.styleBudget : 'auto',
        groundedRules: ['auto', 'on', 'off'].includes(s.groundedRules) ? s.groundedRules : 'auto',
        groundedInline: s.groundedInline === true,
        groundedInlineText: typeof s.groundedInlineText === 'string' ? s.groundedInlineText : '',
        banDefaultNames: s.banDefaultNames !== false,
        banExtendedNames: s.banExtendedNames !== false,
        extraBannedNames: Array.isArray(s.extraBannedNames) ? s.extraBannedNames.slice(0, 100) : [],
        allowNames: Array.isArray(s.allowNames) ? s.allowNames.slice(0, 50) : [],
        extraBannedPhrases: Array.isArray(s.extraBannedPhrases) ? s.extraBannedPhrases.slice(0, 40) : [],
        polishMode: ['auto', 'off', 'proofreader', 'dialogue', 'both'].includes(s.polishMode) ? s.polishMode : 'auto',
    };
}

const polishFlagsFor = (m, orch = 'swift') => {
    const r = m === 'auto' ? (orch === 'careful' ? 'proofreader' : 'off') : m;
    return { proofreader: r === 'proofreader' || r === 'both', dialogue: r === 'dialogue' || r === 'both', isAuto: m === 'auto' };
};
const polishModeFromFlags = (p, d) => (p && d ? 'both' : p ? 'proofreader' : d ? 'dialogue' : 'off');
const snap = v => ({ ...v, extraBannedNames: [...v.extraBannedNames], allowNames: [...v.allowNames], extraBannedPhrases: [...v.extraBannedPhrases] });

export function createProseControls({
    initial = null,
    orchestration = 'swift',
    readOnly = false,
    compact = false,
    idPrefix = 'bk-prose',
    saveLabel = '',
    proseDefaults = null,
    storyLanguage = null,
    globalAllowNames = [],
    onChange = null,
    onSave = null,
    onSaveGlobal = null,
} = {}) {
    let value = normaliseProseUi(initial);
    let savedLang = normaliseLangUi(storyLanguage);
    let draftLangMode = savedLang.mode;
    let draftLangCustom = savedLang.custom;
    let globalAllowed = normaliseGlobalAllow(globalAllowNames);
    let groundedOpen = false;
    let groundedSaving = false;
    let langSaving = false;
    let banSearchQuery = '';

    const defaultBannedNames = Array.isArray(proseDefaults?.bannedNames)
        ? proseDefaults.bannedNames.filter(n => typeof n === 'string' && n.trim())
        : [];
    const defaultGroundedText = typeof proseDefaults?.groundedInlineText === 'string' && proseDefaults.groundedInlineText.trim()
        ? proseDefaults.groundedInlineText
        : FALLBACK_GROUNDED_TEXT;
    const groundedMax = Number.isFinite(Number(proseDefaults?.groundedInlineMax)) && Number(proseDefaults.groundedInlineMax) > 0
        ? Math.floor(Number(proseDefaults.groundedInlineMax))
        : DEFAULT_GROUNDED_MAX;

    const status = h('p', { class: 'bk-quiet bk-studio-note', role: 'status', 'aria-live': 'polite' });
    const notify = () => onChange?.(snap(value));

    async function persist(next, notice = '') {
        const previous = value;
        value = normaliseProseUi(next);
        syncUi();
        notify();
        if (typeof onSave !== 'function') return true;
        status.textContent = 'Saving...';
        try {
            status.textContent = (await onSave(snap(value))) || notice || 'Prose settings saved.';
            return true;
        } catch (err) {
            value = previous;
            syncUi();
            notify();
            status.textContent = err?.message || 'Prose settings could not be saved.';
            return false;
        }
    }

    async function persistGlobal(patch, message = '') {
        if (typeof onSaveGlobal !== 'function') return null;
        return onSaveGlobal(patch, message);
    }

    const toggle = (id, key, onclick) => h('button', {
        type: 'button', class: 'bk-studio-flag bk-story-flag', role: 'switch', id: `${idPrefix}-${id}`,
        dataset: { bkProseToggle: key }, disabled: readOnly, onclick,
    }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-story-flag-state' })]);

    const proofBtn = toggle('proofreader', 'proofreader', () => { const f = polishFlagsFor(value.polishMode, orchestration); void persist({ ...value, polishMode: polishModeFromFlags(!f.proofreader, f.dialogue) }); });
    const dialogueBtn = toggle('dialogue', 'dialogue', () => { const f = polishFlagsFor(value.polishMode, orchestration); void persist({ ...value, polishMode: polishModeFromFlags(f.proofreader, !f.dialogue) }); });
    const groundedInlineBtn = toggle('grounded-inline', 'groundedInline', () => void persist({ ...value, groundedInline: !value.groundedInline }));

    const groundedError = h('p', { class: 'bk-error bk-prose-inline-error', role: 'alert', hidden: true, dataset: { bkProseGroundedError: 'true' } });
    const groundedCounter = h('span', { class: 'bk-quiet bk-prose-char-count', 'aria-live': 'polite', dataset: { bkProseGroundedCount: 'true' } });
    const groundedStatus = h('p', { class: 'bk-quiet bk-studio-note', role: 'status', 'aria-live': 'polite', dataset: { bkProseGroundedStatus: 'true' } });
    const groundedTextarea = h('textarea', {
        id: `${idPrefix}-grounded-text`,
        class: 'bk-custom-prompt-input bk-prose-textarea bk-prose-grounded-textarea',
        rows: 5,
        disabled: readOnly,
        'aria-label': 'Grounded Prose (inline) instructions',
        dataset: { bkProseGroundedInput: 'true' },
        oninput: () => {
            groundedError.hidden = true;
            updateGroundedCounter();
        },
    });

    function updateGroundedCounter() {
        const len = groundedTextarea.value.length;
        groundedCounter.textContent = `${len} / ${groundedMax}`;
        groundedCounter.dataset.bkOverLimit = len > groundedMax ? 'true' : 'false';
    }

    function openGroundedEditor() {
        groundedOpen = true;
        groundedTextarea.value = value.groundedInlineText.trim() ? value.groundedInlineText : defaultGroundedText;
        groundedError.hidden = true;
        groundedError.textContent = '';
        updateGroundedCounter();
        syncGroundedEditor();
        if (!readOnly) groundedTextarea.focus();
    }

    function closeGroundedEditor() {
        groundedOpen = false;
        groundedError.hidden = true;
        groundedError.textContent = '';
        syncGroundedEditor();
    }

    const groundedEditBtn = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-ghost bk-prose-edit-btn',
        id: `${idPrefix}-grounded-edit`,
        'aria-expanded': 'false',
        'aria-controls': `${idPrefix}-grounded-editor`,
        dataset: { bkProseGroundedEdit: 'true' },
        onclick: () => {
            if (groundedOpen) closeGroundedEditor();
            else openGroundedEditor();
        },
    }, [icon('fa-pen-to-square'), h('span', { text: 'Edit' })]);

    const groundedSaveBtn = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-primary bk-prose-action-btn',
        dataset: { bkProseGroundedSave: 'true' },
        disabled: readOnly,
        onclick: async () => {
            if (readOnly || groundedSaving) return;
            const raw = groundedTextarea.value;
            if (raw.length > groundedMax) {
                groundedError.textContent = `Grounded Prose instructions must be ${groundedMax} characters or fewer (currently ${raw.length}). Nothing was clipped or saved.`;
                groundedError.hidden = false;
                return;
            }
            const trimmed = raw.trim();
            const nextText = (!trimmed || trimmed === defaultGroundedText.trim()) ? '' : trimmed;
            groundedSaving = true;
            syncGroundedEditor();
            const ok = await persist({ ...value, groundedInlineText: nextText }, nextText ? 'Custom Grounded Prose instructions saved.' : 'Default Grounded Prose instructions restored.');
            groundedSaving = false;
            if (ok) {
                groundedStatus.textContent = nextText ? 'Custom instructions saved.' : 'Using default instructions.';
                closeGroundedEditor();
            } else {
                groundedError.textContent = status.textContent || 'Could not save Grounded Prose instructions.';
                groundedError.hidden = false;
                syncGroundedEditor();
            }
        },
    }, [h('span', { text: 'Save' })]);

    const groundedCancelBtn = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-ghost bk-prose-action-btn',
        dataset: { bkProseGroundedCancel: 'true' },
        onclick: () => closeGroundedEditor(),
    }, [h('span', { text: 'Cancel' })]);

    const groundedRestoreBtn = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-ghost bk-prose-action-btn',
        dataset: { bkProseGroundedRestore: 'true' },
        disabled: readOnly,
        onclick: async () => {
            if (readOnly || groundedSaving) return;
            groundedTextarea.value = defaultGroundedText;
            groundedError.hidden = true;
            updateGroundedCounter();
            groundedSaving = true;
            syncGroundedEditor();
            const ok = await persist({ ...value, groundedInlineText: '' }, 'Default Grounded Prose instructions restored.');
            groundedSaving = false;
            if (ok) {
                groundedStatus.textContent = 'Default instructions restored.';
            } else {
                groundedError.textContent = status.textContent || 'Could not restore default instructions.';
                groundedError.hidden = false;
            }
            syncGroundedEditor();
        },
    }, [h('span', { text: 'Restore default' })]);

    const groundedEditor = h('div', {
        id: `${idPrefix}-grounded-editor`,
        class: 'bk-prose-grounded-editor',
        hidden: true,
        dataset: { bkProseGroundedEditor: 'true' },
    }, [
        h('div', { class: 'bk-prose-editor-head' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-grounded-text`, text: 'Grounded Prose (inline) instructions' }),
            groundedCounter,
        ]),
        h('p', { class: 'bk-quiet bk-studio-note', text: 'Replaces the default inline prompt block only when Grounded Prose (inline) is On. Independent of Proofreader; no extra model call.' }),
        groundedTextarea,
        groundedError,
        h('div', { class: 'bk-prose-editor-actions' }, [groundedSaveBtn, groundedCancelBtn, groundedRestoreBtn]),
    ]);

    function syncGroundedEditor() {
        groundedEditor.hidden = !groundedOpen;
        groundedEditBtn.setAttribute('aria-expanded', String(groundedOpen));
        groundedSaveBtn.disabled = readOnly || groundedSaving;
        groundedRestoreBtn.disabled = readOnly || groundedSaving;
        groundedTextarea.disabled = readOnly || groundedSaving;
        const label = value.groundedInlineText.trim() ? 'Custom instructions active' : '';
        if (!groundedOpen && groundedStatus.textContent !== label && !groundedStatus.textContent) {
            groundedStatus.textContent = label;
        } else if (!value.groundedInlineText.trim() && groundedStatus.textContent === 'Custom instructions active') {
            groundedStatus.textContent = '';
        }
    }

    const polishHint = h('p', { class: 'bk-quiet bk-studio-note bk-prose-polish-hint' });

    const langStatus = h('p', { class: 'bk-quiet bk-studio-note', role: 'status', 'aria-live': 'polite', dataset: { bkStoryLanguageStatus: 'true' } });
    const langError = h('p', { class: 'bk-error bk-prose-inline-error', role: 'alert', hidden: true, dataset: { bkStoryLanguageError: 'true' } });
    const langSelect = h('select', {
        id: `${idPrefix}-story-language`,
        class: 'bk-select bk-prose-lang-select',
        disabled: readOnly,
        dataset: { bkStoryLanguage: 'true' },
        onchange: () => {
            langError.hidden = true;
            langStatus.textContent = '';
            const picked = langSelect.value;
            draftLangMode = picked;
            if (picked === 'custom') {
                draftLangCustom = langCustomInput.value || savedLang.custom || '';
                langCustomInput.value = draftLangCustom;
                syncLanguageUi();
                if (!readOnly) langCustomInput.focus();
                return;
            }
            void saveLanguage(picked, '');
        },
    }, [
        h('option', { value: 'en-gb', text: 'British English (default)' }),
        h('option', { value: 'en-us', text: 'American English' }),
        h('option', { value: 'custom', text: 'Custom' }),
    ]);

    const langCustomInput = h('input', {
        type: 'text',
        id: `${idPrefix}-story-language-custom`,
        class: 'bk-input bk-prose-lang-input',
        placeholder: 'e.g. Québec French, Português Brasileiro',
        disabled: readOnly,
        dataset: { bkStoryLanguageCustom: 'true' },
        oninput: () => {
            draftLangCustom = langCustomInput.value;
            langError.hidden = true;
        },
        onkeydown: event => {
            if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                void saveLanguage('custom', langCustomInput.value);
            }
        },
    });

    const langSaveBtn = h('button', {
        type: 'button',
        class: 'bk-btn bk-btn-primary bk-prose-action-btn',
        disabled: readOnly,
        dataset: { bkStoryLanguageSave: 'true' },
        onclick: () => void saveLanguage('custom', langCustomInput.value),
    }, [h('span', { text: 'Save language' })]);

    const langCustomRow = h('div', { class: 'bk-prose-lang-custom-row', hidden: true, dataset: { bkStoryLanguageCustomRow: 'true' } }, [
        langCustomInput,
        langSaveBtn,
    ]);

    async function saveLanguage(mode, rawCustom) {
        if (readOnly || langSaving) return;
        const customClean = String(rawCustom ?? '').replace(/\s+/g, ' ').trim();
        if (mode === 'custom' && !customClean) {
            const kept = savedLang.mode === 'custom' && savedLang.custom
                ? `Your previous setting (${savedLang.custom}) was kept.`
                : 'Your previous setting was kept.';
            langError.textContent = `Enter a language name when Custom is selected. ${kept}`;
            if (savedLang.mode === 'custom' && savedLang.custom) {
                draftLangCustom = savedLang.custom;
                langCustomInput.value = savedLang.custom;
            }
            langError.hidden = false;
            langStatus.textContent = '';
            return;
        }
        if (mode === 'custom' && customClean.length > DEFAULT_LANGUAGE_MAX) {
            langError.textContent = `Language name must be ${DEFAULT_LANGUAGE_MAX} characters or fewer (currently ${customClean.length}).`;
            langError.hidden = false;
            langStatus.textContent = '';
            return;
        }
        const nextLang = { mode, custom: mode === 'custom' ? customClean : '' };
        langError.hidden = true;
        langSaving = true;
        langStatus.textContent = 'Saving...';
        syncLanguageUi();
        try {
            if (typeof onSaveGlobal === 'function') {
                await persistGlobal({ storyLanguage: nextLang });
            }
            savedLang = nextLang;
            draftLangMode = nextLang.mode;
            draftLangCustom = nextLang.custom;
            langStatus.textContent = nextLang.mode === 'en-us'
                ? 'Story language saved: American English.'
                : nextLang.mode === 'custom'
                    ? `Story language saved: ${nextLang.custom}.`
                    : 'Story language saved: British English.';
        } catch (err) {
            draftLangMode = savedLang.mode;
            draftLangCustom = savedLang.custom;
            langError.textContent = err?.message || 'Story language could not be saved.';
            langError.hidden = false;
            langStatus.textContent = '';
        } finally {
            langSaving = false;
            syncLanguageUi();
        }
    }

    function syncLanguageUi() {
        langSelect.value = draftLangMode;
        langSelect.disabled = readOnly || langSaving;
        langCustomRow.hidden = draftLangMode !== 'custom';
        if (document.activeElement !== langCustomInput) {
            langCustomInput.value = draftLangCustom;
        }
        langCustomInput.disabled = readOnly || langSaving;
        langSaveBtn.disabled = readOnly || langSaving;
    }

    const segs = (opts, attr, key) => opts.map(o => h('button', {
        type: 'button', class: 'bk-studio-segment', dataset: { [attr]: o.id }, disabled: readOnly,
        onclick: () => void persist({ ...value, [key]: o.id }), text: o.label,
    }));
    const directorButtons = segs([{ id: 'standard', label: 'Standard prose' }, { id: 'minimal', label: 'Minimal' }], 'bkProseDirector', 'directorStyle');
    const groundedButtons = segs([{ id: 'auto', label: 'Auto' }, { id: 'on', label: 'On' }, { id: 'off', label: 'Off' }], 'bkProseGrounded', 'groundedRules');

    const chk = (id, key) => h('input', { type: 'checkbox', id: `${idPrefix}-${id}`, class: 'bk-accept-box', disabled: readOnly, onchange: e => void persist({ ...value, [key]: Boolean(e.target.checked) }) });
    const banDefaultBox = chk('ban-default', 'banDefaultNames');
    const banExtendedBox = chk('ban-extended', 'banExtendedNames');

    const bannedSearchInput = h('input', {
        type: 'search',
        id: `${idPrefix}-banned-search`,
        class: 'bk-input bk-prose-banned-search',
        placeholder: `Search ${defaultBannedNames.length || 90} default banned names...`,
        'aria-label': 'Search default banned names',
        dataset: { bkBannedSearch: 'true' },
        oninput: () => {
            banSearchQuery = bannedSearchInput.value.trim().toLowerCase();
            renderBannedList();
        },
    });
    const bannedCountEl = h('p', { class: 'bk-quiet bk-studio-note bk-prose-banned-count', role: 'status', 'aria-live': 'polite', dataset: { bkBannedCount: 'true' } });
    const bannedListEl = h('ul', { class: 'bk-prose-banned-list', dataset: { bkBannedList: 'true' } });
    const bannedError = h('p', { class: 'bk-error bk-prose-inline-error', role: 'alert', hidden: true });
    const detailsSummaryLabel = h('span', { dataset: { bkProseDetailsSummary: 'true' } });

    async function toggleGlobalBanName(name) {
        if (readOnly) return;
        bannedError.hidden = true;
        const prev = [...globalAllowed];
        const key = name.toLowerCase();
        const isAllowed = prev.some(n => n.toLowerCase() === key);
        const next = isAllowed
            ? prev.filter(n => n.toLowerCase() !== key)
            : normaliseGlobalAllow([...prev, name]);
        globalAllowed = next;
        renderBannedList();
        try {
            if (typeof onSaveGlobal === 'function') {
                await persistGlobal({ globalAllowNames: next });
            }
        } catch (err) {
            globalAllowed = prev;
            renderBannedList();
            bannedError.textContent = err?.message || 'Could not update global banned name list.';
            bannedError.hidden = false;
        }
    }

    function countGlobalBans() {
        const total = defaultBannedNames.length;
        const allowedSet = new Set(globalAllowed.map(n => n.toLowerCase()));
        let allowedDefault = 0;
        for (const name of defaultBannedNames) {
            if (allowedSet.has(name.toLowerCase())) allowedDefault += 1;
        }
        return { total, allowedDefault, banned: Math.max(0, total - allowedDefault) };
    }

    function renderBannedList() {
        const { total, allowedDefault, banned } = countGlobalBans();
        const allowedSet = new Set(globalAllowed.map(n => n.toLowerCase()));
        const matches = banSearchQuery
            ? defaultBannedNames.filter(n => n.toLowerCase().includes(banSearchQuery))
            : defaultBannedNames;
        if (total > 0) {
            const filterNote = banSearchQuery ? ` (showing ${matches.length} matching)` : '';
            bannedCountEl.textContent = `${banned} banned · ${allowedDefault} allowed globally${filterNote}`;
            detailsSummaryLabel.textContent = `Prose style and banned names (${banned} banned globally)`;
        } else {
            bannedCountEl.textContent = 'Default banned name list unavailable right now.';
            detailsSummaryLabel.textContent = 'Prose style and banned names';
        }
        if (!matches.length) {
            bannedListEl.replaceChildren(h('li', { class: 'bk-quiet bk-prose-banned-empty', text: banSearchQuery ? `No default banned names match "${bannedSearchInput.value.trim()}".` : 'No default banned names loaded.' }));
            return;
        }
        bannedListEl.replaceChildren(...matches.map(name => {
            const isAllowed = allowedSet.has(name.toLowerCase());
            const btn = h('button', {
                type: 'button',
                class: 'bk-btn bk-btn-ghost bk-prose-banned-toggle',
                'aria-pressed': String(isAllowed),
                disabled: readOnly,
                dataset: { bkBannedName: name, bkBannedAllowed: String(isAllowed) },
                onclick: () => void toggleGlobalBanName(name),
                text: isAllowed ? 'Re-ban' : 'Allow',
            });
            return h('li', { class: 'bk-prose-banned-item', dataset: { bkBannedItem: name, bkBannedAllowed: String(isAllowed) } }, [
                h('span', { class: 'bk-prose-banned-name', text: name }),
                h('span', { class: 'bk-prose-banned-state', text: isAllowed ? 'Allowed' : 'Banned' }),
                btn,
            ]);
        }));
    }

    const area = (id, ph, key, opts) => h('textarea', {
        id: `${idPrefix}-${id}`, class: 'bk-custom-prompt-input bk-prose-textarea', rows: 2, disabled: readOnly, placeholder: ph,
        oninput: e => { value = { ...value, [key]: parseList(e.target.value, opts) }; notify(); },
    });
    const extraNamesInput = area('extra-names', 'One name per line or comma-separated (e.g. Draven, Sterling)', 'extraBannedNames', { splitComma: true, maxItems: 100, maxChars: 40 });
    const allowNamesInput = area('allow-names', 'Campaign exceptions to keep even if on a ban list (your character and cast are always allowed)', 'allowNames', { splitComma: true, maxItems: 50, maxChars: 40 });
    const extraPhrasesInput = area('extra-phrases', 'One banned phrase per line', 'extraBannedPhrases', { splitComma: false, maxItems: 40, maxChars: 80 });

    const saveListsBtn = typeof onSave === 'function' && !readOnly
        ? button(saveLabel || 'Save prose and ban lists', { variant: 'menu', iconName: 'fa-floppy-disk', className: 'bk-prose-save', onclick: () => void persist(value, 'Prose and ban lists saved.') })
        : null;

    function syncUi() {
        const f = polishFlagsFor(value.polishMode, orchestration);
        proofBtn.setAttribute('aria-checked', String(f.proofreader));
        proofBtn.querySelector('.bk-story-flag-state').textContent = f.proofreader ? 'On' : 'Off';
        dialogueBtn.setAttribute('aria-checked', String(f.dialogue));
        dialogueBtn.querySelector('.bk-story-flag-state').textContent = f.dialogue ? 'On' : 'Off';
        groundedInlineBtn.setAttribute('aria-checked', String(value.groundedInline));
        groundedInlineBtn.querySelector('.bk-story-flag-state').textContent = value.groundedInline ? 'On' : 'Off';
        polishHint.textContent = f.isAuto
            ? 'Default: Off on Swift, Proofreader On on Careful. Every rewrite is checked against the rules so rolls and outcomes never shift.'
            : 'Custom override active. Every rewrite is checked against the rules so rolls and outcomes never shift.';
        for (const b of directorButtons) b.setAttribute('aria-pressed', String(b.dataset.bkProseDirector === value.directorStyle));
        for (const b of groundedButtons) b.setAttribute('aria-pressed', String(b.dataset.bkProseGrounded === value.groundedRules));
        banDefaultBox.checked = value.banDefaultNames;
        banExtendedBox.checked = value.banExtendedNames;
        if (document.activeElement !== extraNamesInput) extraNamesInput.value = value.extraBannedNames.join(', ');
        if (document.activeElement !== allowNamesInput) allowNamesInput.value = value.allowNames.join(', ');
        if (document.activeElement !== extraPhrasesInput) extraPhrasesInput.value = value.extraBannedPhrases.join('\n');
        syncGroundedEditor();
        syncLanguageUi();
        renderBannedList();
    }

    const modeCard = (id, label, ctrl, note = '', bkField = '') => h('div', { class: 'bk-studio-field bk-story-mode-field', ...(bkField ? { dataset: { bkField } } : {}) }, [
        h('label', { class: 'bk-studio-label', for: `${idPrefix}-${id}`, text: label }), ctrl,
        note ? h('p', { class: 'bk-quiet bk-studio-note', text: note }) : null,
    ]);
    const listField = (id, label, ctrl, note = '') => h('div', { class: 'bk-studio-field bk-prose-list-field' }, [
        h('label', { class: 'bk-studio-label', for: `${idPrefix}-${id}`, text: label }), ctrl,
        note ? h('p', { class: 'bk-quiet bk-studio-note', text: note }) : null,
    ]);

    const groundedRow = h('div', { class: 'bk-prose-switch-row' }, [groundedInlineBtn, groundedEditBtn]);
    const groundedCard = modeCard('grounded-inline', 'Grounded Prose (inline)', groundedRow, 'Sent in the prompt on the first draft (no extra pass). Can run with Proofreader.', 'prose.groundedInline');
    groundedCard.append(groundedStatus);
    const polishSection = h('div', { class: 'bk-prose-polish-grid' }, [
        groundedCard,
        modeCard('proofreader', 'Proofreader pass', proofBtn, 'Tightens prose clichés and stock reactions while preserving dialogue function.', 'prose.proofreader'),
        modeCard('dialogue', 'Dialogue Humaniser pass', dialogueBtn, 'Sharpens spoken lines so characters sound distinct and unscripted.', 'prose.dialogue'),
        groundedEditor,
        polishHint,
    ]);

    const langCard = h('div', { class: 'bk-studio-field bk-story-mode-field bk-prose-lang-card', dataset: { bkField: 'storyLanguage' } }, [
        h('label', { class: 'bk-studio-label', for: `${idPrefix}-story-language`, text: 'Story language (global)' }),
        langSelect,
        langCustomRow,
        h('p', { class: 'bk-quiet bk-studio-note', text: 'Applies to story prose and spoken dialogue across active and new campaigns. Menus and past Chronicle entries stay unchanged.' }),
        langError,
        langStatus,
    ]);

    const globalBannedBox = defaultBannedNames.length > 0 ? h('div', { class: 'bk-prose-banned-box', dataset: { bkGlobalBans: 'true' } }, [
        h('span', { class: 'bk-studio-label', text: 'Default banned names (global)' }),
        h('p', { class: 'bk-quiet bk-studio-note', text: 'Allow or re-ban any of the 90 default names across active and new campaigns.' }),
        bannedSearchInput,
        bannedCountEl,
        bannedError,
        bannedListEl,
    ]) : null;

    const bansBody = h('div', { class: 'bk-prose-bans' }, [
        h('div', { class: 'bk-studio-field' }, [h('span', { class: 'bk-studio-label', text: 'Prose direction' }), h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Prose direction' }, directorButtons)]),
        h('div', { class: 'bk-studio-field' }, [h('span', { class: 'bk-studio-label', text: 'Grounded Prose Rules' }), h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Grounded Prose Rules' }, groundedButtons)]),
        globalBannedBox,
        h('label', { class: 'bk-accept', for: `${idPrefix}-ban-default` }, [banDefaultBox, h('span', { text: 'Ban 55 common names (campaign)' })]),
        h('label', { class: 'bk-accept', for: `${idPrefix}-ban-extended` }, [banExtendedBox, h('span', { text: 'Ban 35 extended common names (campaign)' })]),
        listField('extra-names', 'Custom banned names (campaign)', extraNamesInput),
        listField('allow-names', 'Allowed names (campaign exceptions, up to 50)', allowNamesInput),
        listField('extra-phrases', 'Custom banned phrases (campaign)', extraPhrasesInput),
        saveListsBtn ? h('div', { class: 'bk-prose-actions' }, [saveListsBtn]) : null,
        status,
    ]);

    const element = h('div', { class: 'bk-prose-controls', dataset: { bkProseControls: 'true' } }, [
        polishSection,
        langCard,
        compact ? h('details', { class: 'bk-setup-extra bk-prose-extra' }, [
            h('summary', { class: 'bk-setup-extra-summary' }, [detailsSummaryLabel, icon('fa-chevron-down')]),
            h('div', { class: 'bk-setup-extra-body' }, [bansBody]),
        ]) : bansBody,
    ]);

    syncUi();
    return {
        element,
        value: () => snap(value),
        storyLanguage: () => ({ ...savedLang }),
        globalAllowNames: () => [...globalAllowed],
        set(next) {
            value = normaliseProseUi(next);
            syncUi();
        },
        setGlobal({ storyLanguage: nextLang, globalAllowNames: nextAllow } = {}) {
            if (nextLang !== undefined) {
                savedLang = normaliseLangUi(nextLang);
                draftLangMode = savedLang.mode;
                draftLangCustom = savedLang.custom;
            }
            if (nextAllow !== undefined) {
                globalAllowed = normaliseGlobalAllow(nextAllow);
            }
            syncUi();
        },
    };
}
