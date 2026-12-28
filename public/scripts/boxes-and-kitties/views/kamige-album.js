// The Album: what was found in every kamige, over all its tellings, and forgetting it.
import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { pictureButton } from '../components/picture-view.js';
import { button, h, heading } from '../ui.js';
import { storyName } from './ending.js';

const OWN = Object.freeze({ 'data-i18n-ignore': 'true' });
const REFUSED = Object.freeze(['still_ending', 'nothing_to_forget', 'album_damaged']);
const UNREADABLE = 'Couldn\'t open the Album. Nothing in it has been lost. Try again.';

const said = text => h('p', { class: 'bk-quiet', text });
const part = words => h('div', { class: 'bk-album-part', role: 'heading', 'aria-level': '3' }, typeof words === 'string' ? [h('span', { text: words })] : words);
const foundIn = entry => entry.damaged || entry.download || entry.endings.length + entry.early.length + entry.pictures.length > 0;

function endingRow({ title, opens, archiveId, older = [] }, openChronicle) {
    const name = title ? { ...OWN, text: title } : { text: 'An ending from an earlier version' };
    return h('li', {}, [
        archiveId
            ? h('button', { type: 'button', class: 'bk-album-ending', onclick: () => openChronicle(archiveId) }, [h('span', name)])
            : h('span', { class: 'bk-album-ending', ...name }),
        ...older.map(entry => h('button', {
            type: 'button',
            class: 'bk-album-ending bk-album-older',
            text: `Also in telling ${entry.telling}`,
            onclick: () => openChronicle(entry.archiveId),
        })),
        opens ? h('strong', { class: 'bk-album-opens', text: 'Opens in your next telling' }) : null,
        opens ? said('Start this kamige from the beginning to see it. An older save keeps to what it knew when you began.') : null,
    ]);
}

function moment(picture) {
    const gone = () => said('This picture has gone missing. The moment still counts.');
    return h('li', {}, [picture.url ? pictureButton(picture, '', gone) : gone()]);
}

function forgetButton(entry, forget) {
    return entry.canForget ? button('Forget earlier tellings', {
        iconName: 'fa-eraser',
        className: 'bk-album-forget',
        onclick: event => forget(entry, event.currentTarget),
    }) : null;
}

const retry = onclick => button('Try again', { iconName: 'fa-rotate-right', onclick });

function kamigeEntry(entry, { openChronicle, forget, reload, tried, rebuild }) {
    if (entry.damaged) {
        return h('section', { class: 'bk-album-kamige', dataset: { kamigeId: entry.id } }, [
            h('h2', { class: 'bk-heading', ...OWN, tabindex: '-1', text: entry.title || '' }),
            said(UNREADABLE),
            retry(() => reload(entry.id)),
            // A second failure says the file itself is damaged, so asking again leads nowhere.
            tried.has(entry.id) ? button('Rebuild this Album', { iconName: 'fa-screwdriver-wrench', className: 'bk-album-rebuild', onclick: event => rebuild(entry, event.currentTarget) }) : null,
        ]);
    }
    const { endings, early, stories, pictures } = entry;
    const known = endings.filter(ending => ending.title).length;
    const found = foundIn(entry);
    return h('section', { class: 'bk-album-kamige', dataset: { kamigeId: entry.id } }, [
        h('h2', { class: 'bk-heading', ...OWN, tabindex: '-1', text: entry.title || '' }),
        part([
            h('span', { text: 'Endings' }),
            known ? h('span', { class: 'bk-album-count', text: `${known} of ${entry.total}` }) : null,
        ]),
        known && known >= entry.total ? said('All of them. Good cat.') : null,
        endings.length ? h('ul', {}, endings.map(ending => endingRow(ending, openChronicle))) : said('No endings yet. The first one is the hardest to avoid.'),
        early.length ? part('Ended early') : null,
        early.length ? h('ul', {}, early.map(ending => endingRow(ending, openChronicle))) : null,
        found ? part('Stories finished') : null,
        found ? (stories.length ? h('ul', {}, stories.map(story => h('li', { text: storyName(story) }))) : said('No story finished yet.')) : null,
        found ? part('Special moments') : null,
        found && entry.download ? h('p', { class: 'bk-quiet bk-album-download', text: 'This story\'s pictures are an optional download. To get them, go back to the Hall, open the Workshop, then Packs, and look under Story pictures.' }) : null,
        pictures.length ? h('ul', { class: 'bk-album-moments' }, pictures.map(moment)) : null,
        found && !entry.download && !pictures.length ? said('No special moments yet. They come up while you play.') : null,
        entry.loops ? null : said('This kamige doesn\'t carry anything from one telling to the next. The endings you find are still kept here.'),
        forgetButton(entry, forget),
    ]);
}

/** Asks first, with the way back as the button already chosen. */
async function ask(id, trigger, title, text, okButton, cancelButton) {
    const popup = new Popup(h('div', {}, [heading(title, 3), h('p', { text })]), POPUP_TYPE.CONFIRM, '', { okButton, cancelButton, defaultResult: POPUP_RESULT.NEGATIVE });
    popup.dlg.id = id;
    popup.dlg.querySelector('.popup-controls')?.setAttribute('data-bk-pair', 'true');
    const shown = popup.show();
    popup.cancelButton?.focus({ preventScroll: true });
    if (await shown === POPUP_RESULT.AFFIRMATIVE) return true;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    return false;
}

/** `album` is null when it could not be read. `focus` names the kamige to begin at. */
export function renderAlbum({ album, api, focus = '', actions }) {
    const status = h('p', { class: 'bk-album-status', role: 'status' });
    const list = h('div', { class: 'bk-album-list' });
    const tried = new Set();

    async function forget(entry, trigger) {
        if (!await ask('bk-forget-confirm', trigger, `Forget your earlier tellings of '${entry.title}'?`,
            'This empties its Album, and your next telling will remember nothing. Stories that you opened will close again, and Skip will treat every line as unread. Your saves stay, and so does a game in progress. You can\'t undo this.',
            'Forget them', 'Keep them')) return;
        trigger.disabled = true;
        try {
            await api.call('POST', `/kamige/${encodeURIComponent(entry.id)}/forget`, { confirm: true });
        } catch (error) {
            trigger.disabled = false;
            status.textContent = REFUSED.includes(error?.code) ? error.message : 'Couldn\'t forget these tellings, so nothing has changed. Try again.';
            return;
        }
        await reload();
        status.textContent = `Forgotten. '${entry.title}' will start as if you'd never met.`;
        back.focus({ preventScroll: true });
    }

    async function rebuild(entry, trigger) {
        if (!await ask('bk-rebuild-confirm', trigger, 'Rebuild this Album from the finished games still on this device?',
            'Anything found in games you\'ve deleted won\'t come back. The damaged file is kept.', 'Rebuild this Album', 'Cancel')) return;
        trigger.disabled = true;
        try {
            await api.call('POST', `/kamige/${encodeURIComponent(entry.id)}/rebuild`, { confirm: true });
        } catch {
            trigger.disabled = false;
            status.textContent = UNREADABLE;
            return;
        }
        await reload(entry.id);
    }

    const titleOf = id => [...list.querySelectorAll('.bk-album-kamige')].find(place => place.dataset.kamigeId === id)?.querySelector('h2');

    async function reload(id = '') {
        if (id) tried.add(id);
        draw(await api.call('GET', '/kamige/album').catch(() => null));
        if (id) (titleOf(id) ?? back).focus({ preventScroll: true });
    }

    function draw(found) {
        status.textContent = '';
        if (!found) {
            status.textContent = UNREADABLE;
            return void list.replaceChildren(retry(() => reload()));
        }
        const shared = { openChronicle: actions.openChronicle, forget, reload, tried, rebuild };
        if (found.kamige.some(foundIn)) return void list.replaceChildren(...found.kamige.map(entry => kamigeEntry(entry, shared)));
        list.replaceChildren(
            said('Nothing here yet. Finish a kamige, and its ending will be waiting for you.'),
            ...found.kamige.filter(entry => entry.canForget).map(entry => h('section', { class: 'bk-album-kamige' }, [
                h('h2', { class: 'bk-heading', ...OWN, text: entry.title || '' }),
                forgetButton(entry, forget),
            ])),
        );
    }

    const back = button('Back to the Hall', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() });
    draw(album);
    const element = h('section', { class: 'bk-album', 'aria-label': 'Album' }, [
        h('header', { class: 'bk-page-head' }, [back]),
        heading('Album', 1, 'bk-heading bk-page-title'),
        said('Every ending, story and special moment you\'ve found. Loading an older save or deleting a finished game doesn\'t take anything away.'),
        status,
        list,
    ]);
    const start = focus && titleOf(focus);
    return {
        element,
        begin() {
            if (!start) return;
            start.scrollIntoView({ block: 'start' });
            start.focus({ preventScroll: true });
        },
    };
}
