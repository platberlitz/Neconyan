import { getCurrentLocale, t, translate } from '../i18n.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { button, clear, h, setButtonPressed } from '../notebooks/dom.js';
import { Popup, POPUP_TYPE } from '../popup.js';
import { shownError } from '../shown-error.js';
import { listLitterbox, litterboxRequest } from './api.js';
import { confirmLoss, lossText } from './dialogs.js';
import { applyRestoreAnswer } from './links.js';
import { downloadRow, restoreRow } from './restore.js';
import { timerRow } from './timer-row.js';
import { litterboxToast } from './toast.js';
import { formatSize, groupRows, kindIcon, kindName, LITTERBOX_FILTERS, lossOf, rowDetails } from './wording.js';

const SEARCH_FROM = 8;
const counted = (family, count, ...others) => formatInterfaceCount(family, count, { translate, getCurrentLocale }, ...others);
const nameOf = row => row.label || kindName(row.kind);

export class LitterboxScreen {
    #filter = 'all';
    #query = '';
    #list = null;
    #rows = [];
    #busy = false;
    #request = 0;
    #popup = null;

    constructor() {
        this.timer = timerRow({ onSaved: () => this.reload() });
        this.filters = h('div', { class: 'nn-litterbox-buttons nn-litterbox-filters', role: 'group', 'aria-label': t`Show` });
        this.search = h('input', { type: 'search', class: 'text_pole nn-litterbox-search', placeholder: t`Search by name`, 'aria-label': t`Search by name`, hidden: true });
        this.search.addEventListener('input', () => void this.#searchFor(this.search.value));
        this.notice = h('p', { class: 'nn-litterbox-notice', hidden: true });
        this.body = h('div', { class: 'nn-litterbox-list' });
        this.size = h('p', { 'data-i18n-ignore': '' });
        this.empty = button(t`Empty Litterbox`, () => void this.#emptyAll(), { icon: 'fa-trash-can' });
        this.timeMachine = h('div', { class: 'nn-litterbox-line' }, h('p', { text: t`Looking for an older version of something you still have?` }), button(t`Open Time Machine`, () => void this.#leaveFor(() => document.getElementById('sbctm-menu-item')?.click())));
        this.root = h('div', { class: 'nn-litterbox' },
            h('h3', { id: 'nn-litterbox-title', text: t`Litterbox` }),
            h('p', { class: 'nn-litterbox-lead', text: t`Things you delete wait here. Restore one, or it is deleted for good when its time is up.` }),
            this.notice, this.timer.element, this.filters, this.search, this.body,
            h('footer', { class: 'nn-litterbox-footer' },
                h('div', { class: 'nn-litterbox-line' }, this.size, this.empty), this.timeMachine,
                h('div', { class: 'nn-litterbox-line' }, h('p', { text: t`Notes have their own Trash inside Notebooks.` }), button(t`Open Notebooks`, () => void this.#leaveFor(async () => (await import('../notebooks/notes-app.js')).openNotes())))));
    }

    async open() {
        this.#popup = new Popup(this.root, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true, okButton: t`Close` });
        this.#popup.dlg.classList.add('nn-litterbox-dialog');
        this.#popup.dlg.setAttribute('aria-labelledby', 'nn-litterbox-title');
        this.timeMachine.hidden = !document.getElementById('sbctm-menu-item');
        const shown = this.#popup.show();
        this.#say(t`Fetching the Litterbox...`);
        void this.reload();
        try { await shown; } finally {
            this.#request++;
            this.timer.stop();
        }
    }

    async close() {
        await this.#popup?.completeCancelled();
    }

    async #leaveFor(open) {
        await this.close();
        await open();
    }

    get #kinds() {
        return LITTERBOX_FILTERS.find(([id]) => id === this.#filter)?.[2];
    }

    /** Fetches the list again, as many rows as were on show. */
    async reload(atLeast = this.#rows.length) {
        const request = ++this.#request;
        try {
            let list = await listLitterbox({ kind: this.#kinds });
            const rows = [...list.items];
            while (rows.length < Math.min(atLeast, list.total) && list.items.length) {
                list = await listLitterbox({ kind: this.#kinds, offset: rows.length });
                rows.push(...list.items);
            }
            if (request !== this.#request) return;
            this.#list = list;
            this.#rows = rows;
            this.#draw();
            await this.#finishRestores(list.restored);
        } catch (error) {
            if (request !== this.#request) return;
            console.error('[Litterbox] The list could not load', error);
            this.#say(t`Could not load the Litterbox. Check that the server is running, then try again.`, button(t`Try again`, () => {
                this.#say(t`Fetching the Litterbox...`);
                void this.reload();
            }));
        }
    }

    /** Restores whose links an earlier page never got to save. */
    async #finishRestores(answers) {
        for (const answer of answers ?? []) {
            try { await applyRestoreAnswer(answer); } catch (error) { console.error('[Litterbox] The links of a restored item are still waiting', error); }
        }
    }

    #say(text, ...extra) {
        clear(this.body).append(h('div', { class: 'nn-litterbox-state', role: 'status' }, h('p', { text }), extra));
    }

    async #searchFor(value) {
        this.#query = value.trim().toLocaleLowerCase();
        // A name further down must be found too, so the rest is fetched first.
        if (this.#query && this.#rows.length < this.#list.total) await this.reload(this.#list.total);
        else this.#draw();
    }

    #draw() {
        const list = this.#list;
        const all = Object.values(list.kinds).reduce((total, count) => total + count, 0);
        this.notice.hidden = list.enabled && !list.settings.unreadable;
        this.notice.textContent = list.enabled ? t`Your timer could not be read, so nothing is deleted. Choose it again.`
            : t`The Litterbox is switched off on this server, so deletes are permanent. Items already here can still be restored.`;
        const shown = LITTERBOX_FILTERS.map(([id, label, kinds]) => [id, label, kinds.reduce((total, kind) => total + (list.kinds[kind] ?? 0), 0)]).filter(([id, , count]) => count || id === this.#filter);
        this.filters.hidden = !all || (shown.length < 2 && this.#filter === 'all');
        const current = this.filters.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
        clear(this.filters).append(...[['all', 'All', all], ...shown].map(([id, label, count]) => {
            const choice = button(label, () => this.#show(id), { pressed: id === this.#filter });
            choice.dataset.filter = id;
            choice.append(h('small', { text: String(count) }));
            return choice;
        }));
        if (current) this.filters.querySelector(`[data-filter="${current}"]`)?.focus();
        this.search.hidden = all <= SEARCH_FROM;
        this.size.textContent = t`The Litterbox is using ${formatSize(list.bytes)}.`;
        this.empty.hidden = !all;
        if (!all) return this.#say(t`The Litterbox is empty. Anything you delete lands here first, so a slip of the paw can be undone.`);
        const rows = this.#query ? this.#rows.filter(row => nameOf(row).toLocaleLowerCase().includes(this.#query)) : this.#rows;
        if (!rows.length) return this.#say(t`Nothing here matches.`);
        clear(this.body).append(...groupRows(rows).map(group => group.rows.length > 1 ? this.#group(group.rows) : this.#row(group.rows[0])));
        if (!this.#query && this.#rows.length < list.total) this.body.append(button(t`Show more`, () => void this.reload(this.#rows.length + 1), { className: 'nn-litterbox-more' }));
        this.#setBusy(this.#busy);
    }

    #show(id) {
        this.#filter = id;
        this.#rows = [];
        for (const choice of this.filters.children) setButtonPressed(choice, choice.dataset.filter === id);
        void this.reload();
    }

    #group(rows) {
        return h('section', { class: 'nn-litterbox-group' },
            h('div', { class: 'nn-litterbox-line' }, h('h4', { text: counted('litterbox_together', rows.length), 'data-i18n-ignore': '' }),
                button(t`Restore all`, event => void this.#restoreAll(rows, event.currentTarget), { icon: 'fa-rotate-left' })),
            rows.map(row => this.#row(row)));
    }

    #row(row) {
        const unreadable = row.state === 'unreadable';
        const name = nameOf(row);
        // The spoken labels hold a name, so the localiser must not read them again. The visible words are translated here.
        const restore = unreadable ? button(t`Download files`, () => void downloadRow(row), { icon: 'fa-download', userText: true })
            : button(translate('Restore', 'scoped.litterbox.restore'), event => void this.#restore(row, event.currentTarget), { icon: 'fa-rotate-left', className: 'notes-primary', userText: true });
        restore.setAttribute('aria-label', unreadable ? t`Download the files of ${name}` : formatLocaleSlots(translate('Restore ${0}', 'scoped.litterbox.restore_named'), name));
        const remove = button(t`Delete now`, () => void this.#delete(row), { userText: true });
        remove.setAttribute('aria-label', formatLocaleSlots(translate('Delete ${0} now', 'scoped.litterbox.delete_now_named'), name));
        return h('article', { class: 'nn-litterbox-row', dataset: { litterboxItem: row.id } },
            h('i', { class: `fa-solid ${kindIcon(row.kind)}`, 'aria-hidden': 'true' }),
            h('div', { class: 'nn-litterbox-text' },
                h('strong', { text: name, 'data-i18n-ignore': '' }),
                h('p', { text: rowDetails(row).split(' · ').map(part => part.replaceAll(' ', '\u00a0')).join(' · '), 'data-i18n-ignore': '' }),
                row.dueSince ? h('span', { class: 'nn-litterbox-badge', text: t`Deleting soon` }) : null),
            h('div', { class: 'nn-litterbox-actions' }, restore, remove));
    }

    #setBusy(busy) {
        this.#busy = busy;
        this.root.setAttribute('aria-busy', String(busy));
        for (const element of this.root.querySelectorAll('.nn-litterbox-list button, .nn-litterbox-footer button')) element.disabled = busy;
    }

    async #work(work, trigger = null, working = '') {
        if (this.#busy) return;
        const label = trigger?.querySelector('span');
        this.#setBusy(true);
        if (label) label.textContent = working;
        try { await work(); } finally {
            await this.reload();
            this.#setBusy(false);
            // The pressed row is gone, so the keyboard goes on from the list.
            if (this.root.isConnected && !this.root.contains(document.activeElement)) (this.body.querySelector('button') ?? this.root.querySelector('button'))?.focus();
        }
    }

    #restore(row, trigger) {
        return this.#work(() => restoreRow(row, { findRow: id => this.#rows.find(other => other.id === id), beforeOpen: () => this.close() }), trigger, t`Restoring...`);
    }

    #restoreAll(rows, trigger) {
        return this.#work(async () => {
            let restored = 0;
            for (const row of rows) if (await restoreRow(row, { quiet: true, findRow: id => this.#rows.find(other => other.id === id) })) restored++;
            if (restored === rows.length) litterboxToast(counted('litterbox_restored', restored));
            else litterboxToast(t`${restored} of ${rows.length} restored. The rest are still in the Litterbox.`, { type: 'warning' });
        }, trigger, t`Restoring...`);
    }

    #sureToLose(row) {
        const loss = lossOf({ kind: row.kind, label: row.kind === 'unreadable' ? '' : row.label, chats: row.counts?.chats ?? 0 });
        return confirmLoss({ title: loss.title, text: lossText(loss), action: t`Delete for good` });
    }

    async #delete(row) {
        if (this.#busy || !await this.#sureToLose(row)) return;
        await this.#work(async () => {
            try {
                await litterboxRequest('/delete', { id: row.id });
                window.dispatchEvent(new Event('neconyan:litterbox-purged'));
            } catch (error) {
                if (error.code === 'LITTERBOX_ITEM_GONE') return;
                console.error('[Litterbox] Delete failed', error);
                litterboxToast(error.code ? shownError(error) : t`Could not delete ${nameOf(row)}. Try again.`, { type: 'error' });
            }
        });
    }

    /** Names every item on this list, also those not fetched yet. Anything deleted meanwhile on another device stays. */
    async #emptyAll() {
        if (this.#busy) return;
        let everything;
        try { everything = this.#filter === 'all' ? this.#list : await listLitterbox(); } catch { return void this.reload(); }
        const sure = await confirmLoss({
            title: t`Empty the Litterbox?`, text: counted('litterbox_empty', everything.ids.length, formatSize(everything.bytes)), action: t`Empty Litterbox`,
        });
        if (!sure) return;
        await this.#work(async () => {
            try {
                const { kept } = await litterboxRequest('/empty', { ids: everything.ids });
                window.dispatchEvent(new Event('neconyan:litterbox-purged'));
                if (kept) litterboxToast(counted('litterbox_not_deleted', kept), { type: 'warning' });
            } catch (error) {
                console.error('[Litterbox] Emptying failed', error);
                litterboxToast(t`The Litterbox could not be emptied. Try again.`, { type: 'error' });
            }
        });
    }
}
