import { getRequestHeaders, refreshCsrfToken } from '../script.js';
import { getCurrentUserHandle } from './user.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { getCurrentLocale, localizeMessage, t, translate } from './i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from './localization-format.js';
import { shownError } from './shown-error.js';
import { ROLEPLAY_REVIEW_EVENT, takePendingRoleplayReview } from './roleplay-recovery-route.js';

const PAGE_SIZE = 50;
const TOOLS_FROM = 7;
const CONFIRM_NAMES = 5;

const counted = (sense, count) => formatInterfaceCount(sense, count, { getCurrentLocale, translate });

const KIND_LABELS = {
    character: () => t`Character card`,
    group: () => t`Group`,
    chat: () => t`Chat`,
    'group-chat': () => t`Group chat`,
};

const CHANGE_LABELS = {
    edited: () => t`Edited in place`,
    copied: () => t`Replaced with a copy`,
    replaced: () => t`Replaced with different contents`,
};

const PROBLEMS = {
    busy: [() => translate('In use', 'scoped.chat_recovery.in_use'), () => t`Wait for the reply or save to finish, then check again.`],
    'unfinished-save': [() => t`Unfinished save`, () => t`Reload Neconyan so it can finish or undo the save, then check again.`],
    missing: [() => translate('Missing', 'scoped.chat_recovery.missing'), () => t`Put the file back in its folder, or delete the chat or card in Neconyan. Repair cannot recreate it.`],
    'too-large': [() => t`Too large`, () => t`Restore a smaller copy from a backup, then check again.`],
    unsafe: [() => t`Link or shortcut`, () => t`Replace it with a normal copy of the file, then check again.`],
    changing: [() => t`Still changing`, () => t`Wait for the copy or sync to finish, then check again.`],
    unreadable: [() => t`Unreadable`, () => t`Check the file's permissions, then check again.`],
    moved: [() => t`Moved here`, () => t`Undo the rename, or use 'Repair the whole library instead' below.`],
    damaged: [() => t`Damaged`, () => t`Repair will not accept this file. Restore it from a backup or the original copy, then check again.`],
};

const FILTERS = [
    ['all', () => translate('All', 'scoped.chat_recovery.filter_all')],
    ['character', () => translate('Cards', 'scoped.chat_recovery.cards')],
    ['group', () => t`Groups`],
    ['chat', () => t`Chats`],
];

function rowKind(row) {
    if (row.kind === 'chat') return row.group ? 'group-chat' : 'chat';
    return row.kind;
}

function formatSize(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '';
    if (value < 1024) return t`${value} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let size = value / 1024;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
        size /= 1024;
        unit += 1;
    }
    const rounded = size >= 100 ? Math.round(size) : Math.round(size * 10) / 10;
    return `${rounded.toLocaleString()} ${units[unit]}`;
}

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

/** A name or path the person chose: a chat called 'Missing' stays 'Missing' in every language. */
function ownText(className, text) {
    const node = element('span', className);
    node.setAttribute('data-i18n-ignore', '');
    node.textContent = text;
    return node;
}

// The shared menu-button display rule overrides the browser's hidden attribute.
const visible = (node, value) => {
    node.hidden = !value;
    node.style.display = value ? '' : 'none';
};

function activateStylesheet() {
    const stylesheet = document.querySelector('link[href*="css/neconyan-recovery.css"]');
    if (stylesheet && stylesheet.rel !== 'stylesheet') stylesheet.rel = 'stylesheet';
}

export function mountRoleplayRecovery(container) {
    if (!(container instanceof HTMLElement) || document.getElementById('sb-roleplay-recovery')) return;
    activateStylesheet();
    const owner = getCurrentUserHandle();
    const card = element('section', 'sb-admin-card sb-recovery-card');
    card.id = 'sb-roleplay-recovery';
    card.setAttribute('aria-labelledby', 'sb-roleplay-recovery-title');
    const title = element('strong', '', 'Repair transferred data');
    title.id = 'sb-roleplay-recovery-title';
    const intro = element('p', 'sb-admin-card-copy', 'Chats and cards that were changed outside Neconyan stay protected until you accept them. Review the changed files, then repair only the ones you choose.');

    const button = (text, primary = false) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = primary ? 'menu_button menu_button_primary' : 'menu_button';
        element.textContent = text;
        element.style.minHeight = '44px';
        return element;
    };

    const assertOwner = () => {
        if (getCurrentUserHandle() !== owner) throw new Error(t`The account changed. Reload before repairing.`);
    };
    const request = async (route, body = {}) => {
        const response = await fetchWithCsrfRetry(`/api/roleplay/recovery/${route}`, () => {
            assertOwner();
            return {
                method: 'POST',
                headers: { ...getRequestHeaders(), 'X-Neconyan-Account': owner },
                body: JSON.stringify(body),
            };
        }, { refreshCsrfToken });
        const result = await response.json().catch(() => null);
        if (!response.ok) {
            throw Object.assign(new Error(result?.error || t`The check could not be completed.`), {
                code: result?.code,
                stale: Array.isArray(result?.stale) ? result.stale : [],
                needed: Number.isFinite(result?.needed) ? result.needed : null,
            });
        }
        return result;
    };

    /* Selective review */
    const review = element('div', 'sb-recovery-review');
    const actions = element('div', 'sb-import-action-row sb-recovery-actions');
    const start = button('Review changed files', true);
    start.dataset.recoveryAction = 'review';
    const widen = button('Check the whole library');
    widen.dataset.recoveryAction = 'library';
    visible(widen, false);
    actions.append(start, widen);

    const progressBox = element('div', 'sb-recovery-progress');
    const progress = element('progress');
    progress.max = 1;
    progress.value = 0;
    progress.setAttribute('aria-label', 'Review progress');
    const progressLabel = element('span', 'sb-recovery-progress-label');
    progressBox.append(progress, progressLabel);
    visible(progressBox, false);

    const status = element('div', 'sb-recovery-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const results = element('div', 'sb-recovery-results');
    visible(results, false);
    const heading = element('h4', 'sb-recovery-heading');
    heading.tabIndex = -1;
    const summary = element('p', 'sb-recovery-summary');
    const pendingNote = element('p', 'sb-recovery-note');
    pendingNote.setAttribute('role', 'note');
    visible(pendingNote, false);

    const group = element('fieldset', 'sb-recovery-group');
    const legend = element('legend', 'sb-recovery-legend', 'Changed outside Neconyan');
    const groupHint = element('p', 'sb-recovery-hint', 'Repair accepts each file you choose exactly as it is now. Neconyan backs up those files and their tracking records first. Files you leave unticked stay protected and keep refusing replies until they are repaired.');
    const tools = element('div', 'sb-recovery-tools');
    const allLabel = element('label', 'sb-recovery-all');
    const all = element('input');
    all.type = 'checkbox';
    allLabel.append(all, element('span', '', 'Select all shown'));
    const search = element('input', 'text_pole sb-recovery-search');
    search.type = 'search';
    search.placeholder = 'Filter by name or folder';
    search.setAttribute('aria-label', 'Filter changed files');
    const filterBar = element('div', 'sb-recovery-filters');
    filterBar.setAttribute('role', 'group');
    filterBar.setAttribute('aria-label', 'Show file types');
    const filterButtons = FILTERS.map(([value, label]) => {
        const chip = element('button', 'sb-recovery-filter', label());
        chip.type = 'button';
        chip.dataset.filter = value;
        chip.setAttribute('aria-pressed', String(value === 'all'));
        filterBar.append(chip);
        return chip;
    });
    tools.append(allLabel, search, filterBar);
    const list = element('ul', 'sb-recovery-list');
    list.setAttribute('aria-label', 'Changed files');
    const listEmpty = element('p', 'sb-recovery-hint', 'No changed files match this filter.');
    visible(listEmpty, false);
    const more = button('Show more');
    more.classList.add('sb-recovery-more');
    visible(more, false);
    group.append(legend, groupHint, tools, list, listEmpty, more);

    const attention = element('section', 'sb-recovery-attention');
    attention.setAttribute('aria-labelledby', 'sb-recovery-attention-title');
    const attentionTitle = element('h5', 'sb-recovery-subheading', 'Needs attention');
    attentionTitle.id = 'sb-recovery-attention-title';
    const attentionHint = element('p', 'sb-recovery-hint', 'Repair cannot accept these files as they are. Nothing here will be changed.');
    const attentionList = element('ul', 'sb-recovery-list sb-recovery-attention-list');
    attention.append(attentionTitle, attentionHint, attentionList);

    const footer = element('div', 'sb-recovery-footer');
    const tally = element('span', 'sb-recovery-tally');
    tally.setAttribute('aria-live', 'polite');
    const proceed = button('Back up selected and repair', true);
    proceed.dataset.recoveryAction = 'confirm';
    footer.append(tally, proceed);

    const confirm = element('div', 'sb-recovery-confirm');
    confirm.setAttribute('role', 'group');
    confirm.setAttribute('aria-labelledby', 'sb-recovery-confirm-title');
    const confirmTitle = element('strong', 'sb-recovery-confirm-title');
    confirmTitle.id = 'sb-recovery-confirm-title';
    confirmTitle.tabIndex = -1;
    const confirmCopy = element('p', 'sb-recovery-hint');
    const confirmNames = element('ul', 'sb-recovery-names');
    const confirmActions = element('div', 'sb-import-action-row sb-recovery-confirm-actions');
    const accept = button('Repair', true);
    accept.dataset.recoveryAction = 'accept';
    const cancel = button('Cancel');
    confirmActions.append(accept, cancel);
    confirm.append(confirmTitle, confirmCopy, confirmNames, confirmActions);
    visible(confirm, false);

    results.append(heading, summary, pendingNote, group, attention, footer, confirm);

    const done = element('div', 'sb-recovery-done');
    done.setAttribute('role', 'group');
    done.setAttribute('aria-labelledby', 'sb-recovery-done-title');
    const doneTitle = element('strong', 'sb-recovery-done-title');
    doneTitle.id = 'sb-recovery-done-title';
    doneTitle.tabIndex = -1;
    const doneCopy = element('p', 'sb-recovery-hint');
    const doneBackup = element('p', 'sb-recovery-path');
    const doneActions = element('div', 'sb-import-action-row');
    const reloadNow = button('Reload Neconyan', true);
    const again = button('Check again');
    doneActions.append(reloadNow, again);
    done.append(doneTitle, doneCopy, doneBackup, doneActions);
    visible(done, false);

    review.append(actions, progressBox, status, results, done);

    // Whole-library fallback, unchanged apart from living in its own disclosure.
    const fallback = element('details', 'sb-recovery-fallback');
    const fallbackSummary = element('summary', 'sb-recovery-fallback-summary', 'Repair the whole library instead');
    const description = element('p', 'sb-admin-card-copy', t`Use this when many files were copied in at once, or when the review above cannot repair what is wrong. It backs up every chat, character card, group and tracking record, then accepts all the files currently on disk. Old tabs and unfinished replies cannot save over them. Reload afterwards.`);
    const prevention = element('p', 'sb-admin-card-copy', 'For future transfers, use Import Folder or Import Backup ZIP instead of copying files into a running installation.');
    const fallbackActions = element('div', 'sb-import-action-row');
    const check = button('Check transferred data');
    const repair = button('Back up and repair', true);
    visible(repair, false);
    const reload = button('Reload repaired account', true);
    visible(reload, false);
    fallbackActions.append(check, repair, reload);
    const fallbackStatus = element('div', 'sb-recovery-status sb-recovery-fallback-status');
    fallbackStatus.setAttribute('role', 'status');
    fallback.append(fallbackSummary, description, prevention, fallbackActions, fallbackStatus);

    card.append(title, intro, review, fallback);
    container.append(card);

    /* Review state */
    let current = null;
    let run = 0;
    let selected = new Set();
    let filter = 'all';
    let query = '';
    let shown = PAGE_SIZE;
    let working = false;
    let staleIds = new Set();
    let focusedOn = null;

    const setStatus = (text, tone = '') => {
        status.textContent = text;
        status.dataset.tone = tone;
    };

    const candidates = () => current?.candidates ?? [];
    const filtered = () => {
        const needle = query.trim().toLocaleLowerCase();
        return candidates().filter(row => {
            if (filter !== 'all' && row.kind !== filter) return false;
            if (!needle) return true;
            return [row.name, row.context, row.path].some(value => String(value ?? '').toLocaleLowerCase().includes(needle));
        });
    };
    const selectedRows = () => candidates().filter(row => selected.has(row.id));
    const selectedBytes = () => selectedRows().reduce((total, row) => total + (Number(row.size) || 0), 0);
    const blocked = () => working || Boolean(current?.pending) || Boolean(current?.accepted);

    const updateSelection = () => {
        const rows = filtered();
        const picked = rows.filter(row => selected.has(row.id)).length;
        all.checked = rows.length > 0 && picked === rows.length;
        all.indeterminate = picked > 0 && picked < rows.length;
        all.disabled = blocked() || rows.length === 0;
        const total = candidates().length;
        const count = selected.size;
        tally.textContent = count
            ? t`${count} of ${total} selected, about ${formatSize(selectedBytes())} to back up`
            : t`None of ${total} selected`;
        proceed.disabled = blocked() || count === 0;
        for (const input of list.querySelectorAll('input[type="checkbox"]')) {
            input.checked = selected.has(input.value);
            input.disabled = blocked();
        }
    };

    const detailLine = row => {
        const detail = element('span', 'sb-recovery-detail');
        const size = formatSize(row.size ?? NaN);
        if (size) detail.append(element('span', 'sb-recovery-size', size));
        if (row.path) detail.append(ownText('sb-recovery-file', row.path));
        return detail;
    };

    const rowTop = (row, ...chips) => {
        const top = element('span', 'sb-recovery-row-top');
        top.append(ownText('sb-recovery-name', row.name || row.path || ''), element('span', 'sb-recovery-chip', KIND_LABELS[rowKind(row)]?.() ?? ''), ...chips);
        return top;
    };

    const renderCandidate = row => {
        const item = element('li', 'sb-recovery-row');
        item.dataset.kind = rowKind(row);
        item.dataset.id = row.id;
        const stale = staleIds.has(row.id);
        if (stale) item.dataset.stale = 'true';
        const label = element('label', 'sb-recovery-pick');
        const input = element('input');
        input.type = 'checkbox';
        input.value = row.id;
        input.checked = selected.has(row.id);
        input.disabled = blocked();
        const body = element('span', 'sb-recovery-row-body');
        body.append(rowTop(row));
        if (row.context) body.append(ownText('sb-recovery-context', row.context));
        body.append(element('span', 'sb-recovery-reason', stale ? t`Changed again after the review` : CHANGE_LABELS[row.change]?.() ?? ''));
        body.append(detailLine(row));
        label.append(input, body);
        item.append(label);
        return item;
    };

    const renderList = () => {
        const rows = filtered();
        list.replaceChildren(...rows.slice(0, shown).map(renderCandidate));
        visible(listEmpty, rows.length === 0 && candidates().length > 0);
        const remaining = rows.length - Math.min(shown, rows.length);
        more.textContent = t`Show ${Math.min(remaining, PAGE_SIZE)} more of ${remaining}`;
        visible(more, remaining > 0);
        updateSelection();
    };

    const renderAttention = rows => {
        attentionList.replaceChildren(...rows.map(row => {
            const [label, step] = PROBLEMS[row.problem] ?? [() => t`Needs attention`, () => t`Check the file, then check again.`];
            const item = element('li', 'sb-recovery-row sb-recovery-row-attention');
            item.dataset.kind = rowKind(row);
            item.dataset.problem = row.problem;
            item.append(rowTop(row, element('span', 'sb-recovery-chip sb-recovery-chip-problem', label())));
            if (row.context) item.append(ownText('sb-recovery-context', row.context));
            if (row.reason) item.append(element('span', 'sb-recovery-reason', row.reason));
            item.append(element('span', 'sb-recovery-step', step()), detailLine(row));
            return item;
        }));
        visible(attention, rows.length > 0);
    };

    const renderReview = (report, { preselect = false } = {}) => {
        current = report;
        staleIds = new Set();
        const ids = new Set(report.candidates.map(row => row.id));
        selected = preselect ? new Set(ids) : new Set([...selected].filter(id => ids.has(id)));
        if (report.accepted || report.pending) selected = new Set();
        filter = 'all';
        query = '';
        search.value = '';
        shown = PAGE_SIZE;
        const kinds = new Set(report.candidates.map(row => row.kind));
        for (const chip of filterButtons) {
            chip.setAttribute('aria-pressed', String(chip.dataset.filter === 'all'));
            // Only offer a type when the list holds it, and drop the row of buttons when there is one type.
            visible(chip, kinds.size > 1 && (chip.dataset.filter === 'all' || kinds.has(chip.dataset.filter)));
        }
        visible(filterBar, kinds.size > 1);
        const counts = report.counts ?? {};
        heading.textContent = report.focus ? 'Review of this chat' : 'Review of the whole library';
        const parts = [counted('recovery_files_checked', counts.tracked ?? 0)];
        if (counts.candidates) parts.push(counted('recovery_changed', counts.candidates));
        if (counts.attention) parts.push(counted('recovery_need_attention', counts.attention));
        if (counts.healthy) parts.push(counted('recovery_unchanged', counts.healthy));
        if (counts.untracked) parts.push(counted('recovery_untracked', counts.untracked));
        if (!report.focus && counts.candidates && report.trackedBytes) parts.push(t`A whole-library repair would back up about ${formatSize(report.trackedBytes)}.`);
        summary.textContent = parts.join(' ');
        pendingNote.textContent = report.pending
            ? 'An unfinished save is still waiting in this account, so nothing can be repaired here yet. Reload Neconyan to let it finish. If this keeps appearing, use \'Repair the whole library instead\' below.'
            : '';
        visible(pendingNote, Boolean(report.pending));
        visible(group, report.candidates.length > 0);
        visible(tools, report.candidates.length >= TOOLS_FROM);
        visible(footer, report.candidates.length > 0);
        visible(confirm, false);
        renderAttention(report.attention ?? []);
        renderList();
        visible(results, true);
        visible(done, false);
        visible(widen, Boolean(report.focus));
        start.textContent = 'Check again';
        if (report.candidates.length) {
            setStatus(counted('recovery_can_repair', report.candidates.length));
        } else if (report.attention?.length) {
            setStatus('Review finished. Nothing here can be repaired by accepting it.');
        } else if (report.focus) {
            setStatus('Nothing in this chat needs repair. If it still will not open, check the whole library.', 'success');
        } else {
            setStatus('Nothing needs repair. Every protected file matches its tracking record.', 'success');
        }
    };

    const setWorking = value => {
        working = value;
        start.disabled = value;
        widen.disabled = value;
        search.disabled = value;
        for (const chip of filterButtons) chip.disabled = value;
        accept.disabled = value;
        cancel.disabled = value;
        check.disabled = value;
        repair.disabled = value;
        card.setAttribute('aria-busy', String(value));
        if (current) updateSelection();
    };

    const showProgress = report => {
        const total = Number(report?.progress?.total) || 0;
        const checked = Number(report?.progress?.checked) || 0;
        visible(progressBox, true);
        if (total > 0) {
            progress.max = total;
            progress.value = Math.min(checked, total);
            progressLabel.textContent = t`Checked ${checked} of ${total} files`;
        } else {
            progress.removeAttribute('value');
            progressLabel.textContent = 'Listing protected files...';
        }
    };

    const startReview = async (focus = null, { preselect = false } = {}) => {
        const mine = ++run;
        setWorking(true);
        visible(done, false);
        visible(actions, true);
        visible(confirm, false);
        // Rows from the last review would be out of date while this one runs.
        visible(results, false);
        setStatus(focus ? 'Checking the files for this chat...' : 'Checking protected files. Chats keep working while this runs.');
        showProgress(null);
        try {
            let report = await request('review', focus ? { focus } : {});
            while (report.status === 'running') {
                if (mine !== run || !card.isConnected) return;
                showProgress(report);
                report = await request('review/status', { review: report.review });
            }
            if (mine !== run || !card.isConnected) return;
            if (report.status === 'failed') throw new Error(report.error || t`The review could not finish. Check again.`);
            visible(progressBox, false);
            setWorking(false);
            renderReview(report, { preselect });
            heading.focus({ preventScroll: true });
        } catch (error) {
            if (mine !== run) return;
            visible(progressBox, false);
            setWorking(false);
            setStatus(shownError(error) || t`The review could not finish. Check again.`, 'error');
        }
    };

    const openConfirm = () => {
        const rows = selectedRows();
        if (!rows.length || blocked()) return;
        confirmTitle.textContent = counted('recovery_question', rows.length);
        confirmCopy.textContent = t`Neconyan will back up these files and their tracking records, about ${formatSize(selectedBytes())}, then accept their current contents. Old tabs and unfinished replies that saw the earlier versions cannot save over them. Everything you did not choose stays exactly as it is.`;
        const names = rows.slice(0, CONFIRM_NAMES).map(row => element('li', '', [row.name, KIND_LABELS[rowKind(row)]?.()].filter(Boolean).join(', ')));
        if (rows.length > CONFIRM_NAMES) names.push(element('li', 'sb-recovery-hint', t`and ${rows.length - CONFIRM_NAMES} more`));
        confirmNames.replaceChildren(...names);
        accept.textContent = counted('recovery_button', rows.length);
        visible(confirm, true);
        confirmTitle.focus();
    };

    const acceptSelection = async () => {
        if (!current || !selected.size) return;
        const select = [...selected];
        setWorking(true);
        setStatus(counted('recovery_backing_up', select.length));
        try {
            const receipt = await request('accept', { review: current.review, select });
            current.accepted = receipt;
            setWorking(false);
            visible(results, false);
            // The finished panel carries its own Check again button.
            visible(actions, false);
            doneTitle.textContent = counted('recovery_repaired', receipt.accepted);
            doneCopy.textContent = 'Their current contents are now trusted. Reload Neconyan before opening them, so no tab keeps an old copy. Files you did not choose are still protected.';
            doneBackup.textContent = t`Backup of ${formatSize(receipt.bytes)} saved in ${receipt.backup}`;
            visible(done, true);
            setStatus('Repair complete.', 'success');
            doneTitle.focus();
        } catch (error) {
            setWorking(false);
            visible(confirm, false);
            if (error.code === 'ROLEPLAY_RECOVERY_CHANGED') {
                staleIds = new Set(error.stale);
                renderList();
                setStatus([shownError(error), staleIds.size ? t`Files marked as changed again were edited after the review.` : ''].filter(Boolean).join(' '), 'error');
            } else if (error.code === 'ROLEPLAY_RECOVERY_SPACE') {
                setStatus([shownError(error), error.needed ? t`Free about ${formatSize(error.needed)} on this device, then try again.` : ''].filter(Boolean).join(' '), 'error');
            } else {
                setStatus(shownError(error) || t`The repair could not be completed. Check again to see what changed.`, 'error');
            }
            start.focus({ preventScroll: true });
        }
    };

    start.addEventListener('click', () => void startReview(focusedOn));
    widen.addEventListener('click', () => {
        focusedOn = null;
        void startReview(null);
    });
    again.addEventListener('click', () => void startReview(focusedOn));
    reloadNow.addEventListener('click', () => location.reload());
    proceed.addEventListener('click', openConfirm);
    cancel.addEventListener('click', () => {
        visible(confirm, false);
        proceed.focus();
    });
    accept.addEventListener('click', () => void acceptSelection());
    list.addEventListener('change', event => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== 'checkbox') return;
        if (input.checked) selected.add(input.value);
        else selected.delete(input.value);
        visible(confirm, false);
        updateSelection();
    });
    all.addEventListener('change', () => {
        for (const row of filtered()) {
            if (all.checked) selected.add(row.id);
            else selected.delete(row.id);
        }
        visible(confirm, false);
        renderList();
    });
    search.addEventListener('input', () => {
        query = search.value;
        shown = PAGE_SIZE;
        renderList();
    });
    filterBar.addEventListener('click', event => {
        const chip = event.target instanceof Element ? event.target.closest('.sb-recovery-filter') : null;
        if (!chip) return;
        filter = chip.dataset.filter;
        shown = PAGE_SIZE;
        for (const other of filterButtons) other.setAttribute('aria-pressed', String(other === chip));
        renderList();
    });
    more.addEventListener('click', () => {
        const next = list.children.length;
        shown += PAGE_SIZE;
        renderList();
        list.children[next]?.querySelector('input')?.focus();
    });

    const takeRequest = () => {
        const pending = takePendingRoleplayReview();
        if (!pending) return;
        focusedOn = pending.focus ?? null;
        void startReview(focusedOn, { preselect: Boolean(focusedOn) });
    };
    const onReviewRequest = () => {
        if (!card.isConnected) {
            document.removeEventListener(ROLEPLAY_REVIEW_EVENT, onReviewRequest);
            return;
        }
        takeRequest();
    };
    document.addEventListener(ROLEPLAY_REVIEW_EVENT, onReviewRequest);
    takeRequest();

    /* Whole-library repair */
    let report = null;
    const busy = value => {
        check.disabled = value;
        repair.disabled = value;
        start.disabled = value || working;
    };

    check.addEventListener('click', async () => {
        busy(true);
        visible(repair, false);
        fallbackStatus.textContent = 'Checking saved files...';
        try {
            report = await request('check');
            const counts = report.counts;
            const lines = [t`Chats checked: ${counts.chats}. Character cards: ${counts.characters}. Groups: ${counts.groups}.`];
            if (report.pending) lines.push(t`An unfinished operation will be archived. Repair keeps the files currently on disk.`);
            if (report.issues.length) {
                lines.push(...report.issues.map(item => `${item.file}: ${localizeMessage(item.reason)}`));
                lines.push(t`Resolve the files listed above, then check again. Nothing has been changed.`);
            }
            if (report.skipped.length) {
                lines.push(counted('recovery_leave_out', report.skipped.length));
                lines.push(...report.skipped.map(item => `${item.file}: ${localizeMessage(item.reason)}`));
            }
            if (report.warnings.length) lines.push(...report.warnings.map(item => `${item.file}: ${localizeMessage(item.reason)}`));
            if (report.lastRepair) {
                lines.push(formatLocaleSlots(translate('Last repair: ${0}', 'scoped.chat_recovery.last_repair'), report.lastRepair.repairedAt),
                    formatLocaleSlots(translate('Backup: ${0}', 'scoped.chat_recovery.backup_file'), report.lastRepair.backup));
            }
            fallbackStatus.textContent = lines.join('\n');
            visible(repair, report.canRepair);
            visible(reload, !!report.lastRepair);
        } catch (error) {
            fallbackStatus.textContent = shownError(error);
        } finally {
            busy(false);
        }
    });

    repair.addEventListener('click', async () => {
        if (!report?.token) return;
        busy(true);
        fallbackStatus.textContent = t`Backing up files and repairing tracking records. This continues if you close the page.`;
        try {
            const result = await request('repair', { token: report.token });
            const lines = [t`Repair complete. Reload before opening or saving chats.`];
            if (result.skipped) lines.push(counted('recovery_left_out', result.skipped));
            lines.push(formatLocaleSlots(translate('Backup: ${0}', 'scoped.chat_recovery.backup_file'), result.backup));
            fallbackStatus.textContent = lines.join('\n');
            visible(repair, false);
            visible(reload, true);
        } catch (error) {
            fallbackStatus.textContent = [shownError(error), t`Check transferred data again to see whether the repair completed.`].join('\n');
        } finally {
            busy(false);
        }
    });

    reload.addEventListener('click', () => location.reload());
}
