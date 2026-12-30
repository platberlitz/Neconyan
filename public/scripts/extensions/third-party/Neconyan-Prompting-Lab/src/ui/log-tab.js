import { formatInterfaceCount, formatLocaleSlots } from '../../../../../localization-format.js';
import { getContext } from '../host.js';
import { element, emptyState, errorMessage, field, replace, statusRegion, button, translate } from '../dom.js';
import { isLogRecordingEnabled, setLogRecordingEnabled } from '../log.js';
import { getSettings, isSettingsReadOnly, updateSettings } from '../settings.js';
import * as storage from '../storage.js';

const SHOWN_ENTRIES = 50;
const SUMMARY_SECTIONS = 6;

const KIND_LABEL = Object.freeze({
    continue: 'Continue',
    impersonate: 'Impersonation',
    swipe: 'Swipe',
    regenerate: 'Regenerate',
    quiet: 'Background request',
});

function formatWhen(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? String(value ?? '')
        : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/** Mean total and the sections that cost the most, across recorded prompts. */
export function summarizeLog(entries, { topSections = SUMMARY_SECTIONS } = {}) {
    const totals = entries.map(entry => entry.total).filter(total => total > 0);
    const meanTotal = totals.length
        ? Math.round(totals.reduce((sum, total) => sum + total, 0) / totals.length)
        : 0;
    const perSection = new Map();
    for (const entry of entries) {
        for (const section of entry.sections) {
            const slot = perSection.get(section.id) ?? { id: section.id, label: section.label, tokens: 0, appearances: 0 };
            slot.tokens += section.tokens;
            slot.appearances += 1;
            slot.label = slot.label || section.label;
            perSection.set(section.id, slot);
        }
    }
    const sections = [...perSection.values()]
        .map(slot => ({ ...slot, mean: Math.round(slot.tokens / Math.max(1, slot.appearances)) }))
        .sort((left, right) => right.mean - left.mean)
        .slice(0, Math.max(0, topSections));
    return { count: entries.length, meanTotal, sections };
}

export function createLogTab({ tokenLog }) {
    let root = null;
    let status = null;
    let enableInput = null;
    let retentionInput = null;
    let summaryHost = null;
    let listHost = null;
    let reloadEpoch = 0;

    function renderSummary(entries) {
        if (!entries.length) {
            replace(summaryHost);
            return;
        }
        const summary = summarizeLog(entries);
        const locale = getContext();
        const rows = element('div', { className: 'sbpl-log-summary-rows' });
        const row = (label, value, section = false) => {
            const node = element('div', { className: 'sbpl-readout-row' });
            node.append(
                element('span', { className: 'sbpl-readout-label', text: label, attributes: section ? { 'data-i18n-ignore': '' } : {} }),
                element('span', { className: 'sbpl-readout-value', text: value, attributes: { 'data-i18n-ignore': '' } }),
            );
            return node;
        };
        rows.append(
            row('Recorded prompts', String(summary.count)),
            row('Average prompt size', formatInterfaceCount('tokens', summary.meanTotal, locale)),
            ...summary.sections.map(section => row(section.label || section.id, formatInterfaceCount('tokens_avg', section.mean, locale), true)),
        );
        replace(
            summaryHost,
            element('p', { className: 'sbpl-field-label', text: 'Across everything recorded' }),
            rows,
        );
    }

    function renderList(entries) {
        if (!entries.length) {
            replace(listHost, emptyState(
                'Nothing recorded yet.',
                'Turn recording on, then send a message in any chat. Each reply shows up here with the token cost of every prompt section.',
            ));
            return;
        }
        const locale = getContext();
        const translate = locale?.translate ?? (english => english);
        const items = entries.slice(0, SHOWN_ENTRIES).map((entry) => {
            const details = element('details', { className: 'sbpl-log-entry' });
            const summary = element('summary');
            summary.append(
                element('span', { className: 'sbpl-log-when', text: formatWhen(entry.at) }),
                element('span', { className: 'sbpl-log-name', text: entry.characterName || entry.api, attributes: { 'data-i18n-ignore': '' } }),
                entry.kind === 'normal'
                    ? element('span', { className: 'sbpl-log-kind', text: translate('Reply', 'scoped.prompting_lab.kind_reply'), attributes: { 'data-i18n': 'scoped.prompting_lab.kind_reply' } })
                    : element('span', { className: 'sbpl-log-kind', text: KIND_LABEL[entry.kind] ?? entry.kind }),
                element('span', {
                    className: 'sbpl-log-total',
                    attributes: { 'data-i18n-ignore': '' },
                    text: formatInterfaceCount(entry.estimated ? 'tokens_estimated' : 'tokens', entry.total, locale),
                }),
            );
            details.append(summary);
            const list = element('ul', { className: 'sbpl-log-sections' });
            [...entry.sections]
                .sort((left, right) => right.tokens - left.tokens)
                .forEach(section => list.append(element('li', {
                    attributes: { 'data-i18n-ignore': '' },
                    text: formatLocaleSlots(translate('${0}: ${1}', 'scoped.log.section_tokens'),
                        section.label || section.id, formatInterfaceCount('tokens', section.tokens, locale)),
                })));
            if (entry.wiEntryCount) {
                list.append(element('li', {
                    className: 'sbpl-log-wi',
                    text: entry.wiEntryCount === 1
                        ? translate('1 lorebook entry activated')
                        : formatLocaleSlots(translate('${0} lorebook entries activated'), entry.wiEntryCount),
                }));
            }
            if (!entry.sections.length) {
                list.append(element('li', { text: 'No section breakdown was available for this prompt.' }));
            }
            details.append(list);
            return details;
        });
        const nodes = [...items];
        if (entries.length > SHOWN_ENTRIES) {
            nodes.push(element('p', {
                className: 'sbpl-field-hint',
                text: `The newest ${SHOWN_ENTRIES} of ${entries.length} recorded prompts are shown. Older ones still count toward the averages above.`,
            }));
        }
        replace(listHost, ...nodes);
    }

    async function reload() {
        const epoch = ++reloadEpoch;
        let entries;
        try {
            entries = await storage.listLog();
        } catch (error) {
            if (epoch === reloadEpoch && status) {
                status.textContent = `Recorded prompts could not be loaded: ${errorMessage(error)}`;
            }
            return;
        }
        if (epoch !== reloadEpoch || !root) {
            return;
        }
        renderSummary(entries);
        renderList(entries);
    }

    function syncControls() {
        if (enableInput) {
            enableInput.checked = isLogRecordingEnabled();
        }
        if (retentionInput && document.activeElement !== retentionInput) {
            retentionInput.value = String(getSettings().logRetention);
        }
    }

    function build() {
        root = element('div', { className: 'sbpl-log-tab' });
        const readOnly = isSettingsReadOnly();
        const settings = getSettings();
        status = statusRegion('');

        enableInput = element('input', { className: 'sbpl-checkbox', attributes: { type: 'checkbox' } });
        enableInput.checked = isLogRecordingEnabled();
        enableInput.addEventListener('change', () => {
            setLogRecordingEnabled(enableInput.checked);
            tokenLog.setEnabled(enableInput.checked);
            status.textContent = enableInput.checked
                ? 'Recording is on, on this device. Each reply you send will be added here.'
                : 'Recording is off on this device. Nothing new will be added.';
        });
        const enableChoice = element('label', { className: 'sbpl-field sbpl-field-inline' });
        enableChoice.append(enableInput, element('span', {
            className: 'sbpl-field-label',
            text: 'Record where the tokens of real replies go',
        }), element('span', {
            className: 'sbpl-field-hint',
            text: 'A per-device switch: it never syncs to your other devices.',
        }));

        retentionInput = element('input', {
            className: 'text_pole sbpl-input',
            attributes: { type: 'number', min: '10', max: '2000', step: '1' },
        });
        retentionInput.value = String(settings.logRetention);
        retentionInput.disabled = readOnly;
        retentionInput.addEventListener('change', () => {
            const next = updateSettings({ logRetention: Number(retentionInput.value) });
            retentionInput.value = String(next.logRetention);
            status.textContent = `Keeping the newest ${next.logRetention} recorded prompts.`;
            void storage.pruneLog(next.logRetention).then(() => reload()).catch(() => {});
        });

        const clear = button('Delete everything recorded', async () => {
            const confirmed = globalThis.confirm?.(translate('Delete every recorded prompt? The recording switch is not changed.'));
            if (!confirmed) {
                return;
            }
            try {
                await storage.clearLog();
                status.textContent = 'Deleted everything recorded.';
                await reload();
            } catch (error) {
                status.textContent = `The recorded prompts could not be deleted: ${errorMessage(error)}`;
            }
        });

        summaryHost = element('div', { className: 'sbpl-log-summary' });
        listHost = element('div', { className: 'sbpl-log-list' });

        root.append(
            element('p', {
                className: 'sbpl-settings-note',
                text: 'Only section names and token counts are stored: never the prompt text itself. Dry runs and Prompting Lab’s own captures are not recorded.',
            }),
            enableChoice,
            field('Recorded prompts kept', retentionInput, {
                hint: 'Older recordings are removed to save space.',
            }),
            summaryHost,
            listHost,
            clear,
            status,
        );
        return root;
    }

    return {
        render() {
            if (!root) {
                build();
                void reload();
            }
            return root;
        },
        refresh() {
            if (!root) {
                return;
            }
            syncControls();
            tokenLog.sync();
            void reload();
        },
        dispose() {
            reloadEpoch++;
            root?.remove();
            root = null;
        },
    };
}
