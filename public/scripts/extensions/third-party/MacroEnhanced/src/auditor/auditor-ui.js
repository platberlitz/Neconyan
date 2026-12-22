/**
 * The Cache Audit card on This chat. It scans what prompt assembly re-evaluates
 * every generation and lists the macros that break the caching discount.
 */
import { button, el, fillParts, helpButton } from '../dom.js';
import { formatLocaleSlots } from '../../../../../localization-format.js';
import { uiText } from '../../../../../ui-text.js';
import { hostT, shownError, translate } from '../localize.js';
import { getSettings, saveSettings } from '../settings.js';
import { isVolatileClass, runAudit } from './audit.js';
import { renderMacroText } from '../ui/macro-text.js';

const VERDICT_TEXT = {
    costly: 'Costs money every generation because it sits inside the cached prefix.',
    harmless: 'Below the cache breakpoints, so it is harmless.',
    'no-caching': 'Caching looks off or unknown. It would cost money if caching were on.',
    baked: 'Already baked into one of your messages.',
    friendly: 'Cache-friendly by design.',
};

const SOURCE_KIND_TEXT = {
    preset: () => translate('preset', 'scoped.macro_enhanced.source_preset'),
    card: () => translate('card', 'scoped.macro_enhanced.source_card'),
    persona: () => translate('persona', 'scoped.macro_enhanced.source_persona'),
    lore: () => translate('lore', 'scoped.macro_enhanced.source_lore'),
    chat: () => translate('chat', 'scoped.macro_enhanced.source_chat'),
};

/** Where a finding or note comes from, with names as written. */
function sourceText({ caption, values }) {
    return formatLocaleSlots(translate(caption), ...values.map(value => value ?? translate('(unnamed)')));
}

function noteText(note) {
    const values = note.source ? [sourceText(note.source), shownError(note.error)] : note.values;
    return formatLocaleSlots(translate(note.caption), ...values);
}

function whyText(part) {
    return part.via
        ? formatLocaleSlots(translate('via ${0}', 'scoped.macro_enhanced.via'), part.via)
        : translate(part.caption);
}

/** The finding with its texts in the reader's language. The report itself keeps the English of /me-audit. */
function findingForWindow(finding) {
    return {
        ...finding,
        sourceKind: SOURCE_KIND_TEXT[finding.sourceKind]?.() ?? finding.sourceKind,
        sourceLabel: sourceText(finding.source),
        why: finding.whyParts.map(whyText).join('; '),
    };
}

/** One message per sentence, each translated by the page. */
function describeConfig(config) {
    if (config.source === 'server') {
        return [
            config.cachingAtDepth === null
                ? 'Server settings: caching depth off.'
                : `Server settings: caching depth ${config.cachingAtDepth}.`,
            config.enableSystemPromptCache ? 'System-prompt cache: on.' : 'System-prompt cache: off.',
            config.extendedTTL ? 'Cache lifetime: one hour.' : 'Cache lifetime: five minutes.',
            ...(config.lastModifiedMs
                ? [`The config.yaml changed ${new Date(config.lastModifiedMs).toLocaleString()}; the server uses it after a restart.`]
                : []),
        ];
    }
    if (config.source === 'manual') {
        return [`Using your manual caching depth: ${config.cachingAtDepth}.`];
    }
    return ['Caching settings unknown (the server config is admin-only). Set a manual depth for precise verdicts.'];
}

function fixFor(finding) {
    const translate = globalThis.SillyTavern?.getContext?.()?.translate ?? (text => text);
    const name = String(finding.name ?? '').toLowerCase();
    if (name === 'time') {
        return formatLocaleSlots(translate('Fix: Use ${0} for a coarse time that changes a few times a day.', 'scoped.macro_audit.fix_time'), '{{timeofday}}');
    }
    if (name === 'date') {
        return formatLocaleSlots(translate('Fix: Use ${0} or ${1} when a date only needs to change once a day.', 'scoped.macro_audit.fix_date'), '{{season}}', '{{daily}}');
    }
    if (name === 'random') {
        return formatLocaleSlots(translate('Fix: Use ${0} or ${1} so the pick stays stable.', 'scoped.macro_audit.fix_random'), '{{listpick}}', '{{rollonce}}');
    }
    if (name === 'roll') {
        return formatLocaleSlots(translate('Fix: Use ${0} so the roll is saved once per chat.', 'scoped.macro_audit.fix_roll'), '{{rollonce}}');
    }
    return formatLocaleSlots(translate('Fix: Wrap the changing part in ${0}, ${1} or ${2}, or move it below the cache breakpoint.', 'scoped.macro_audit.fix_other'), '{{freeze}}', '{{sticky}}', '{{daily}}');
}

function renderFindingCard(finding) {
    const card = el('article', 'me-audit-card');
    const head = el('div', 'me-audit-card-head');
    head.appendChild(el('span', 'me-pill me-pill-quiet', finding.sourceKind));
    head.appendChild(renderMacroText(`{{${finding.name}}}${finding.count > 1 ? ` ×${finding.count}` : ''}`, { tag: 'code', className: 'me-mt me-audit-macro' }));
    card.appendChild(head);
    const source = el('p', 'me-audit-source', finding.sourceLabel);
    source.setAttribute('data-i18n-ignore', '');
    card.appendChild(source);
    card.appendChild(el('p', 'me-audit-verdict', VERDICT_TEXT[finding.verdict] ?? finding.verdict));
    if (finding.why) {
        card.appendChild(el('p', 'me-audit-why', finding.why));
    }
    if (finding.verdict !== 'harmless' && finding.verdict !== 'friendly') {
        const fix = el('p', 'me-audit-fix', fixFor(finding));
        fix.setAttribute('data-i18n-ignore', '');
        card.appendChild(fix);
    }
    return card;
}

function renderResults(container, report) {
    container.replaceChildren();
    container.appendChild(fillParts(el('p', 'me-audit-config'), describeConfig(report.config), ' '));

    const problems = report.findings.filter(finding => isVolatileClass(finding.cls));
    const friendly = report.findings.filter(finding => !isVolatileClass(finding.cls));

    if (!problems.length) {
        container.appendChild(el('p', 'me-audit-clean', 'No cache-breaking macros found. Nice and byte-stable.'));
    } else {
        container.appendChild(el('h4', 'me-audit-result-title', problems.length === 1
            ? uiText('1 cache-breaking finding')
            : formatLocaleSlots(uiText('${0} cache-breaking findings'), problems.length)));
        for (const finding of problems) {
            container.appendChild(renderFindingCard(findingForWindow(finding)));
        }
    }

    if (friendly.length) {
        const names = [...new Set(friendly.map(finding => `{{${finding.name}}}`))].join(', ');
        container.appendChild(el('p', 'me-section-note', hostT`Cache-friendly by design: ${names}`));
    }
    for (const note of report.noteParts) {
        container.appendChild(el('p', 'me-section-note', hostT`Note: ${noteText(note)}`));
    }
    container.appendChild(el('p', 'me-footnote',
        'Depth verdicts are estimates; prompt injections and summaries can shift message depth slightly. The same report is available as text with /me-audit.'));
}

/**
 * @param {HTMLElement} container
 * @param {object} hooks
 * @param {() => (text: string) => string} [hooks.makeSandboxEvaluate]
 * @param {() => void} [hooks.onHelp]
 */
export function renderAuditorTab(container, { makeSandboxEvaluate, onHelp } = {}) {
    container.replaceChildren();

    const depthLabel = el('label', 'me-field me-audit-depth-label');
    depthLabel.appendChild(el('span', 'me-field-label', 'Manual caching depth'));
    const depthInput = document.createElement('input');
    depthInput.type = 'number';
    depthInput.min = '0';
    depthInput.className = 'text_pole me-audit-depth';
    depthInput.placeholder = 'for example 2';
    const savedDepth = getSettings().auditor?.manualCachingAtDepth;
    depthInput.value = Number.isInteger(savedDepth) ? String(savedDepth) : '';
    depthInput.setAttribute('aria-label', 'Manual caching depth');
    depthInput.addEventListener('change', () => {
        const parsed = Number.parseInt(depthInput.value, 10);
        getSettings().auditor.manualCachingAtDepth = Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
        saveSettings();
    });
    depthLabel.appendChild(depthInput);
    depthLabel.appendChild(el('span', 'me-field-hint', 'Used only when the server settings cannot be read.'));
    container.appendChild(depthLabel);

    const actions = el('div', 'me-actions');
    const runButton = button('menu_button menu_button_primary', 'Run cache audit', async () => {
        runButton.disabled = true;
        results.replaceChildren(el('p', 'me-section-note', 'Auditing…'));
        try {
            const report = await runAudit({ sandboxEvaluate: makeSandboxEvaluate?.() });
            renderResults(results, report);
        } catch (error) {
            results.replaceChildren(el('div', 'me-warning', hostT`Audit failed: ${shownError(error)}`));
        } finally {
            runButton.disabled = false;
        }
    });
    actions.appendChild(runButton);
    if (onHelp) {
        actions.appendChild(helpButton('Why prompt caching matters', onHelp));
    }
    container.appendChild(actions);

    const results = el('div', 'me-audit-results');
    container.appendChild(results);
}
