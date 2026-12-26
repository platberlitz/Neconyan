// The save list of a kamige: twenty places of the player's own and four the game keeps.
import { Popup, POPUP_TYPE } from '../../popup.js';
import { activeList, ask, makeRequestId, withParking } from '../components/save-load-dialog.js';
import { mountMore } from '../components/kamige-more.js';
import { button, h, icon } from '../ui.js';

const AUTO_NAMES = Object.freeze({
    chapter: 'Start of the chapter',
    lock: 'Before the route choice',
    finale: 'Before the finale',
    before: 'Before your last load',
});
const nameOf = ({ slot }) => AUTO_NAMES[slot] ?? `Slot ${slot}`;
const when = at => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Opens the list. With `view`, the table's own, a press saves there; with `id` it loads.
 * @returns {Promise<{saved?: boolean, loaded?: boolean, id?: string, error?: Error}>}
 */
export async function openSaves({ api, view = null, id = view.id, activeCampaigns = [], maxActive = 12, trigger = null }) {
    const path = `/campaigns/${encodeURIComponent(id)}/saves`;
    let shelf;
    try {
        shelf = await api.call('GET', path);
    } catch (error) {
        return { error };
    }
    const outcome = {};
    const list = h('ul', { class: 'bk-saves-list' });
    const status = h('p', { class: 'bk-saves-status', role: 'status', 'aria-live': 'polite' });
    const question = (lead, more, extra = null) => h('div', { id: 'bk-load-confirm', class: 'bk-load-confirm' }, [
        h('h3', { class: 'bk-load-confirm-title', text: lead }),
        more ? h('p', { class: 'bk-load-confirm-lead', text: more }) : null,
        extra,
    ]);

    async function save({ slot, saved }, control) {
        if (saved && !await ask(question('Replace this save?', 'What was in the slot is gone after this.'), 'Replace', control)) return;
        shelf = await api.call('POST', `/campaigns/${encodeURIComponent(id)}/save`, {
            seq: view.state?.seq ?? 0, slot, replace: Boolean(saved), requestId: makeRequestId('save'), confirm: true,
        });
        outcome.saved = true;
        draw(slot);
        status.textContent = 'Saved. You can load it any time, even after the story ends.';
    }

    async function load({ slot }, control) {
        const parkList = activeList(activeCampaigns, id, shelf.liveId);
        const requestId = makeRequestId('load');
        const { result, error } = await withParking({
            parkList,
            needsPark: !shelf.liveId && parkList.length >= maxActive,
            trigger: control,
            build: (park, needsPark) => ({
                wrap: question('Load this save?', [
                    shelf.ended ? 'The ending you reached is kept.' : 'Where you are now is kept as \'Before your last load\'.',
                    'A roll already made stays the same.',
                ].join(' '), park),
                okButton: needsPark ? 'Park & load save' : 'Load save',
            }),
            send: park => api.loadCampaignFromSave(id, { slot, currentId: shelf.liveId, currentSeq: shelf.liveSeq, requestId, confirm: true, ...park }),
        });
        if (error) throw error;
        if (!result) return;
        Object.assign(outcome, { loaded: true, id: result.id });
        void popup.completeCancelled();
    }

    async function remove(entry, control) {
        if (!await ask(question('Delete this save?', 'What was in the slot is gone after this.'), 'Delete', control)) return;
        shelf = await api.call('DELETE', `${path}/${entry.slot}`);
        draw(entry.slot);
        status.textContent = `${nameOf(entry)} is empty.`;
    }

    async function run(task, entry, control) {
        if (list.ariaBusy === 'true') return;
        list.ariaBusy = 'true';
        status.textContent = '';
        try {
            await task(entry, control);
        } catch (error) {
            status.textContent = error?.message || 'That did not go through. Try again.';
        } finally {
            list.ariaBusy = 'false';
        }
    }

    function row(entry) {
        const { slot, saved } = entry;
        const main = h('button', {
            type: 'button',
            class: 'menu_button bk-save-slot',
            dataset: { bkSlot: slot },
            onclick: event => void run(view ? save : load, entry, event.currentTarget),
        }, [
            saved?.picture ? h('img', { class: 'bk-save-picture', src: saved.picture, alt: '', loading: 'lazy' }) : h('span', { class: 'bk-save-picture' }, [icon(saved ? 'fa-book-open' : 'fa-plus')]),
            h('span', { class: 'bk-save-copy' }, [
                h('strong', { text: nameOf(entry) }),
                saved ? h('span', { class: 'bk-save-scene' }, [h('span', { text: `Chapter ${saved.chapter}` }), h('span', { text: saved.sceneTitle, 'data-i18n-ignore': 'true' })]) : h('span', { text: 'Empty' }),
                saved ? h('span', { class: 'bk-save-date', text: when(saved.savedAt), 'data-i18n-ignore': 'true' }) : null,
            ]),
        ]);
        const bin = saved ? button('', {
            iconName: 'fa-trash-can',
            className: 'bk-save-delete',
            onclick: event => void run(remove, entry, event.currentTarget),
        }) : null;
        bin?.setAttribute('aria-label', `Delete ${nameOf(entry)}`);
        return h('li', {}, [main, bin]);
    }

    function draw(focus = null) {
        list.replaceChildren(...shelf.slots.filter(entry => (view ? !entry.auto : entry.saved)).map(row));
        if (!list.children.length && !shelf.notice) list.append(h('li', {}, [h('p', { text: 'There is no save yet.' })]));
        if (focus) (list.querySelector(`[data-bk-slot="${focus}"]`) ?? list.querySelector('button'))?.focus({ preventScroll: true });
    }

    draw();
    status.textContent = shelf.notice ?? '';
    const page = h('div', { id: 'bk-saves', class: 'bk-saves' }, [
        h('h3', { text: view ? 'Save' : 'Load save' }),
        status,
        list,
    ]);
    const popup = new Popup(page, POPUP_TYPE.TEXT, '', { okButton: 'Close', allowVerticalScrolling: true });
    const shown = popup.show();
    const more = mountMore(page, document.getElementById('bk-root'), list);
    await shown;
    more.destroy();
    if (!outcome.loaded && trigger?.isConnected) trigger.focus?.();
    return outcome;
}
