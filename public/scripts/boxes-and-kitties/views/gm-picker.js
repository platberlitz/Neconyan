import { h, sectionTitle } from '../ui.js';
import { spriteUrl } from '../shared/gm-face.js';
import { keepLoadedImages } from '../../loaded-images.js';

function gmCard(gm, selected, onPick) {
    const portrait = spriteUrl(gm.portrait || gm.sprites?.neutral);
    return h('button', {
        type: 'button',
        class: 'bk-gm-card',
        role: 'radio',
        'aria-checked': String(gm.id === selected),
        dataset: { bkGm: gm.id },
        onclick: () => onPick(gm.id),
    }, [
        h('span', { class: 'bk-gm-card-art', 'aria-hidden': 'true' }, [
            portrait ? h('img', { class: 'bk-gm-card-portrait', src: portrait, alt: '', decoding: 'async', draggable: 'false' }) : null,
        ]),
        h('span', { class: 'bk-gm-card-body' }, [
            h('strong', { class: 'bk-gm-card-name', text: gm.displayName || gm.id }),
            gm.tagline ? h('span', { class: 'bk-gm-card-tagline', text: gm.tagline }) : null,
            gm.sample ? h('span', { class: 'bk-gm-card-sample', 'data-i18n-ignore': 'true', text: gm.sample }) : null,
        ]),
    ]);
}

/**
 * The Game Master picker on the New game page. Tabs hold the house GMs and,
 * later, the player's own; every GM runs the same rules.
 */
export function createGmPicker({ gms, onPick }) {
    const tabs = [{ id: 'house', label: 'House GMs', items: Array.isArray(gms?.house) ? gms.house : [] }];
    const all = tabs.flatMap(tab => tab.items);
    let selected = all.some(gm => gm.id === gms?.defaultId) ? gms.defaultId : (all[0]?.id || '');
    let tab = tabs[0].id;

    const list = h('div', { class: 'bk-gm-list', role: 'radiogroup', 'aria-label': 'Game Master' });
    const tabButtons = tabs.map(item => h('button', {
        type: 'button',
        class: 'bk-gm-tab',
        role: 'tab',
        'aria-selected': String(item.id === tab),
        dataset: { bkGmTab: item.id },
        onclick: () => {
            tab = item.id;
            for (const other of tabButtons) other.setAttribute('aria-selected', String(other.dataset.bkGmTab === tab));
            renderList();
        },
    }, [h('span', { text: item.label })]));

    let cards = [];

    function pick(id) {
        selected = id;
        for (const card of cards) card.setAttribute('aria-checked', String(card.dataset.bkGm === id));
        onPick?.(current());
    }

    function renderList() {
        const items = tabs.find(item => item.id === tab)?.items || [];
        const fresh = items.map(gm => gmCard(gm, selected, pick));
        const previous = cards;
        cards = fresh;
        list.replaceChildren(...fresh);
        keepLoadedImages(previous, fresh);
    }

    function current() {
        return all.find(gm => gm.id === selected) || null;
    }

    renderList();

    const element = h('div', { class: 'bk-field bk-gm-picker' }, [
        sectionTitle('Game Master'),
        h('p', { class: 'bk-quiet bk-gm-note', text: 'Your Game Master tells the story in their own voice. The rules stay the same for every GM.' }),
        h('div', { class: 'bk-gm-tabs', role: 'tablist', 'aria-label': 'Game Masters' }, tabButtons),
        list,
    ]);

    return Object.freeze({ element, current });
}
