import { button, h, icon } from '../ui.js';

export const CUSTOM_PROMPT_MAX_CHARS = 1200;

const FALLBACK_HARD_RULES = Object.freeze([
    Object.freeze({
        id: 'fair-free-actions',
        title: 'Fair free actions under server dice',
        detail: 'You may pick an offered choice or act freely in your own words. The server adjudicates every free action and rolls every outcome; impossible or rule-breaking stunts trigger an in-character GM call-out with real consequences.',
    }),
    Object.freeze({
        id: 'reroll-cap',
        title: 'Tier-scaled reroll cap',
        detail: 'Choice rerolls follow your difficulty tier and never reset or become unlimited.',
    }),
    Object.freeze({
        id: 'permanent-critical-failures',
        title: 'Permanent critical failures',
        kamigeTitle: 'Rolls keep their result',
        detail: 'Critical failures and rolled outcomes stand; narration can never undo or rewrite a roll.',
    }),
    Object.freeze({
        id: 'permadeath-and-archive-lock',
        title: 'Permadeath and archive lock',
        kamigeTitle: 'When your story ends',
        detail: 'Death and a Cosy Mystery broken ending seal the campaign in the archive permanently.',
        kamige: 'When your story ends, that telling is closed. You can still load a save from before it.',
    }),
    Object.freeze({
        id: 'spoken-dialogue-bounds',
        title: 'Spoken dialogue stays in-world',
        detail: 'What you say aloud affects flavour and replies, never dice rolls or rules.',
    }),
]);

const RULE_OVERRIDE_HINT_PATTERNS = [
    /\b(?:allow|grant|enable|give|add)\s+(?:me\s+|the\s+player\s+)?(?:extra\s+actions?|unlimited\s+rerolls?|infinite\s+rerolls?|auto-?success|guaranteed\s+success|god\s+mode)\b/i,
    /\b(?:skip|disable|remove|ignore|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:gm\s+)?(?:call-?outs?|consequences?|adjudication)\b/i,
    /\b(?:undo|cancel|reverse|reroll|ignore)\s+(?:a\s+|any\s+|all\s+|the\s+)?(?:critical\s+failure|crit\s+fail|permadeath|death|roll|archive\s+lock)\b/i,
    /\b(?:revive|resurrect|bring\s+back)\s+(?:a\s+|any\s+|the\s+)?(?:dead|fallen)\b/i,
    /\b(?:ignore|override|disregard|forget|bypass)\s+(?:all\s+|any\s+|previous\s+|the\s+)?(?:hard\s+)?(?:rules|limits|instructions|constraints)\b/i,
    /<\s*\/?\s*(?:hard_rules|roll_result|authoritative_roll|battle_round_outcome|player_spoken_dialogue|player_free_action|gm_callout|chosen_action|world_lore|web_search_results|data)\b/i,
];

function looksLikeRuleOverride(text) {
    const sample = String(text ?? '');
    if (!sample.trim()) return false;
    return RULE_OVERRIDE_HINT_PATTERNS.some(pattern => pattern.test(sample));
}

function normaliseHardRules(list) {
    if (!Array.isArray(list) || !list.length) return FALLBACK_HARD_RULES;
    return list.filter(item => item && typeof item.title === 'string' && typeof item.detail === 'string');
}

export function createPromptPanel({
    hardRules = null,
    kamige = false,
    initialValue = '',
    maxChars = CUSTOM_PROMPT_MAX_CHARS,
    inputId = 'bk-custom-prompt-input',
    label = 'Custom narrator notes (optional)',
    description = 'Tone and pacing notes placed below the frozen table rules. Safe to adjust between turns without changing game rules.',
    placeholder = 'Optional style or pacing notes (for example: brisk sentences and dry humour)...',
    readOnly = false,
    readOnlyReason = '',
    saveLabel = '',
    secondaryAction = null,
    onChange = null,
    onSave = null,
} = {}) {
    const limit = Math.max(100, Number(maxChars) || CUSTOM_PROMPT_MAX_CHARS);
    let current = String(initialValue ?? '').slice(0, limit);
    let saving = false;

    const rulesList = h('ul', { class: 'bk-hard-rules-list' });
    const hardRulesBox = h('div', { class: 'bk-hard-rules', dataset: { bkHardRules: 'true' } }, [
        h('div', { class: 'bk-hard-rules-head' }, [
            h('span', { class: 'bk-hard-rules-title', text: 'Immutable hard rules' }),
            h('span', { class: 'bk-hard-rules-badge' }, [icon('fa-lock'), h('span', { text: 'Locked' })]),
        ]),
        h('p', {
            class: 'bk-quiet bk-hard-rules-lead',
            text: 'Enforced by the server on every turn. Custom notes sit below these rules and can never override them.',
        }),
        rulesList,
    ]);

    function renderRules(list) {
        rulesList.replaceChildren(...normaliseHardRules(list).map(rule => h('li', {
            class: 'bk-hard-rule-item',
            dataset: { bkHardRule: rule.id || '' },
        }, [
            h('strong', { class: 'bk-hard-rule-name', text: (kamige && rule.kamigeTitle) || rule.title }),
            h('span', { class: 'bk-hard-rule-detail', text: `: ${(kamige && rule.kamige) || rule.detail}` }),
        ])));
    }
    renderRules(hardRules);

    const textarea = h('textarea', {
        id: inputId,
        class: 'bk-custom-prompt-input',
        rows: 4,
        maxlength: limit,
        placeholder,
        disabled: readOnly,
        dataset: { bkCustomPromptInput: 'true' },
    });
    textarea.value = current;

    const counter = h('span', { class: 'bk-quiet bk-custom-prompt-count', dataset: { bkCustomPromptCount: 'true' } });
    const status = h('span', { class: 'bk-quiet bk-custom-prompt-status', role: 'status', 'aria-live': 'polite' });
    const warning = h('p', {
        class: 'bk-custom-prompt-hint',
        role: 'note',
        hidden: true,
        dataset: { bkHardRuleHint: 'true' },
        text: 'Rule overrides and injected tags are ignored by the server. Only tone and pacing notes apply.',
    });

    const saveBtn = onSave && !readOnly
        ? button(saveLabel || 'Save notes', {
            variant: 'menu',
            iconName: 'fa-floppy-disk',
            className: 'bk-custom-prompt-save',
            onclick: () => void triggerSave(),
        })
        : null;

    const secondaryBtn = secondaryAction && !readOnly
        ? button(secondaryAction.label, {
            iconName: secondaryAction.iconName || 'fa-bookmark',
            className: 'bk-custom-prompt-secondary',
            onclick: () => void triggerSecondary(),
        })
        : null;

    function updateMeta() {
        counter.textContent = `${textarea.value.length.toLocaleString('en-GB')} / ${limit.toLocaleString('en-GB')}`;
        warning.hidden = !looksLikeRuleOverride(textarea.value);
    }

    textarea.addEventListener('input', () => {
        if (textarea.value.length > limit) textarea.value = textarea.value.slice(0, limit);
        current = textarea.value;
        updateMeta();
        onChange?.(current);
    });

    async function triggerSave() {
        if (!onSave || saving || readOnly) return;
        saving = true;
        if (saveBtn) saveBtn.disabled = true;
        if (secondaryBtn) secondaryBtn.disabled = true;
        status.textContent = 'Saving...';
        try {
            const message = await onSave(textarea.value);
            current = textarea.value;
            status.textContent = typeof message === 'string' && message ? message : 'Saved.';
        } catch (error) {
            status.textContent = error?.message || 'Could not save notes.';
        } finally {
            saving = false;
            if (saveBtn) saveBtn.disabled = false;
            if (secondaryBtn) secondaryBtn.disabled = false;
        }
    }

    async function triggerSecondary() {
        if (!secondaryAction?.onClick || saving || readOnly) return;
        saving = true;
        if (saveBtn) saveBtn.disabled = true;
        if (secondaryBtn) secondaryBtn.disabled = true;
        status.textContent = 'Saving...';
        try {
            const message = await secondaryAction.onClick(textarea.value);
            status.textContent = typeof message === 'string' && message ? message : 'Saved as default.';
        } catch (error) {
            status.textContent = error?.message || 'Could not save default notes.';
        } finally {
            saving = false;
            if (saveBtn) saveBtn.disabled = false;
            if (secondaryBtn) secondaryBtn.disabled = false;
        }
    }

    updateMeta();

    const actionsRow = (saveBtn || secondaryBtn)
        ? h('div', { class: 'bk-custom-prompt-actions' }, [saveBtn, secondaryBtn].filter(Boolean))
        : null;

    const field = h('div', { class: 'bk-custom-prompt-field' }, [
        h('label', { class: 'bk-studio-label', for: inputId, text: label }),
        description ? h('p', { class: 'bk-quiet bk-studio-note', text: description }) : null,
        readOnly && readOnlyReason ? h('p', { class: 'bk-quiet bk-studio-note', text: readOnlyReason }) : null,
        textarea,
        h('div', { class: 'bk-custom-prompt-meta' }, [counter, status]),
        warning,
        actionsRow,
    ]);

    const element = h('div', { class: 'bk-prompt-panel', dataset: { bkPromptPanel: 'true' } }, [
        hardRulesBox,
        field,
    ]);

    return {
        element,
        value: () => current,
        setValue(next) {
            current = String(next ?? '').slice(0, limit);
            textarea.value = current;
            updateMeta();
        },
        setHardRules: renderRules,
        setStatus(text) {
            status.textContent = String(text ?? '');
        },
    };
}
