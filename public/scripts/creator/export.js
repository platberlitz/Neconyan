import { creatorPublicationCard } from './embedded-book.js';
import { element, button } from './fields.js';
import { readPackedCreatorValue } from './draft-pack.js';
import { rendered, translate } from './captions.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { uiText } from '../ui-text.js';

export function creatorCardExport(draft) {
    return creatorPublicationCard(draft, { ccv3: true });
}

export function downloadCreatorFile(text, filename) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const link = element('a'); link.href = url; link.download = filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCreatorJson(value, filename) {
    downloadCreatorFile(JSON.stringify(value, null, 2), filename);
}

/** Name a saved copy of damaged local recovery text after its draft where any of it can still be read; the previous copy gets its own prefix. */
export function creatorRecoveryFileName(text, now = new Date(), previous = false) {
    let label = '';
    try {
        const draft = JSON.parse(text)?.draft;
        const name = readPackedCreatorValue(draft, ['card', 'data', 'name']);
        const id = readPackedCreatorValue(draft, ['id']);
        label = typeof name === 'string' && name.trim() ? name : typeof id === 'string' ? id : '';
    } catch {
        label = /^\s*\{\s*"draft"\s*:\s*\{\s*"schema"\s*:\s*\d+\s*,\s*"id"\s*:\s*"([\w-]{1,64})"/.exec(String(text))?.[1] ?? '';
    }
    const slug = Array.from(label.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-')).slice(0, 60).join('').replace(/^-+|-+$/g, '').toLowerCase();
    const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    return `${[previous ? 'catelier-damaged-previous-recovery' : 'catelier-damaged-recovery', slug, date].filter(Boolean).join('-')}.json`;
}

/** The notice for damaged local recovery copies, which share Catelier's one status line, or '' when neither copy is damaged. */
export function creatorDamagedRecoveryNotice(current, previous) {
    if (current && previous) return 'The current and previous local recovery copies on this device are damaged and cannot be opened. Download each first to keep a copy as a file, then discard or clear it to remove it. Drafts saved to your account are not affected.';
    if (current) return 'The local recovery copy on this device is damaged and cannot be opened. Drafts saved to your account are not affected.';
    return previous ? 'The previous local recovery copy on this device is damaged and cannot be opened. Download it first to keep a copy as a file, then clear it to remove it. Drafts saved to your account are not affected.' : '';
}

/** The download button for a damaged local recovery copy names its copy only when both copies are damaged, so the two buttons differ. */
export function creatorDamagedRecoveryDownloadLabel(previous, bothDamaged) {
    if (!bothDamaged) return 'Download it first';
    return previous ? 'Download previous copy' : 'Download current copy';
}

export function renderCreatorPreview(workspace, main) {
    const draft = workspace.session.draft;
    const card = creatorCardExport(draft);
    main.append(element('h3', '', 'What leaves your draft'), element('p', 'creator-muted', uiText('The card contains the public fields below, its extensions and its portable lorebook. Your dossier, private notes, interview and draft history stay in Catelier. Linked book files and additional local links are not bundled into a character JSON file.')));
    const count = element('p', 'creator-muted', 'Count tokens using your selected tokenizer when you need an estimate. This is not a complete chat prompt.');
    const actionBar = element('div', 'creator-actions creator-actions--equal-wide');
    actionBar.append(
        button('Download character JSON', () => downloadCreatorJson(card, 'character.json'), true),
        button('Count public text tokens', () => workspace.run(async () => {
            const { getTokenCountAsync } = await import('../tokenizers.js');
            const text = ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions'].map(field => card.data[field] ?? '').join('\n');
            const tokens = await getTokenCountAsync(text);
            if (!count.isConnected) return;
            const i18n = globalThis.SillyTavern?.getContext?.();
            const size = formatLocaleSlots(translate('${0} · ${1}', 'scoped.creator.characters_and_tokens'),
                formatInterfaceCount('creator_characters', text.length, i18n), formatInterfaceCount('tokens_approx', tokens, i18n));
            rendered(count).textContent = formatLocaleSlots(translate('${0} in these public text fields.', 'scoped.creator.public_text_size'), size);
        })),
    );
    main.append(actionBar, count);
    const backup = element('details', 'creator-review-item creator-subdetails');
    backup.append(element('summary', '', 'Private draft backup'), element('p', 'creator-muted', 'This backup includes your dossier, private notes, portrait candidates, proposals and history. Keep it private.'), button('Download private draft backup', () => downloadCreatorJson({ format: 'neconyan-creator-backup', version: 1, draft: workspace.session.draft }, 'creator-private-draft.json')));
    main.append(backup);
    const display = element('pre', 'creator-preview'); display.textContent = JSON.stringify(card, null, 2);
    main.append(display);
}
