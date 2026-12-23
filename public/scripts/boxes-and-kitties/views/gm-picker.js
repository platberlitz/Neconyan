import { h, sectionTitle } from '../ui.js';
import { spriteUrl } from '../shared/gm-face.js';
import { keepLoadedImages } from '../../loaded-images.js';
import { reasonClause, storytellerNotice } from '../components/storyteller.js';
import { createWorkingCard } from '../components/working.js';

const CUSTOM_COPY = 'This character will run the table in their own voice. The rules stay the same for every GM.';
const NOTICE = 'Parts of this card read like instructions. They are used as description only and cannot change the rules.';
const POLL_MS = 1500;

function gmCard(gm, selected, onPick, { useArtPacks = true, genre = '', matchGmOutfitToGenre = true } = {}) {
    const isHouse = gm.kind === 'house' || gm.kind === 'bundled';
    const genrePreview = (isHouse && useArtPacks && matchGmOutfitToGenre && genre) ? gm.genrePreviews?.[genre]?.url : '';
    const gmSprites = (!useArtPacks && isHouse && gm.coreSprites) ? gm.coreSprites : gm.sprites;
    const portrait = spriteUrl(genrePreview || gm.portrait || gmSprites?.neutral);
    const adapting = gm.status === 'adapting';
    return h('button', {
        type: 'button',
        class: 'bk-gm-card',
        role: 'radio',
        'aria-checked': String(gm.id === selected),
        dataset: { bkGm: gm.id, bkFrame: gm.frame === 'portrait' ? 'portrait' : 'sprite', bkStatus: adapting ? 'adapting' : 'ready' },
        onclick: () => onPick(gm.id, 'activate'),
    }, [
        h('span', { class: 'bk-gm-card-art', 'aria-hidden': 'true' }, [
            portrait ? h('img', { class: 'bk-gm-card-portrait', src: portrait, alt: '', decoding: 'async', draggable: 'false' }) : null,
        ]),
        h('span', { class: 'bk-gm-card-body' }, [
            h('strong', { class: 'bk-gm-card-name', 'data-i18n-ignore': gm.kind === 'custom' ? 'true' : null, text: gm.displayName || gm.id }),
            adapting ? h('span', { class: 'bk-gm-card-status', text: 'Learning their voice' }) : null,
            gm.tagline ? h('span', { class: 'bk-gm-card-tagline', text: gm.tagline }) : null,
            gm.sample ? h('span', { class: 'bk-gm-card-sample', 'data-i18n-ignore': 'true', text: gm.sample }) : null,
            gm.notice ? h('span', { class: 'bk-gm-card-notice', text: NOTICE }) : null,
        ]),
    ]);
}

function avatarThumbnail(avatar, phone) {
    const url = `/api/boxes-and-kitties/avatar-thumbnail/${encodeURIComponent(avatar)}`;
    return phone ? `${url}?preset=mobile` : url;
}

function characterRow(character, onAdapt) {
    const phone = globalThis.document?.getElementById?.('bk-root')?.dataset?.bkDevice === 'phone';
    const thumb = avatarThumbnail(character.avatar, phone);
    return h('button', {
        type: 'button',
        class: 'bk-gm-character',
        dataset: { bkAvatar: character.avatar },
        onclick: () => onAdapt(character),
    }, [
        thumb ? h('img', { class: 'bk-gm-character-thumb', src: thumb, alt: '', decoding: 'async', loading: 'lazy', draggable: 'false' }) : null,
        h('span', { class: 'bk-gm-character-name', 'data-i18n-ignore': 'true', text: character.name }),
    ]);
}

export function createGmPicker({ gms, api, onPick, onSettings = null, useArtPacks = true, matchGmOutfitToGenre = true, genre = '', compact = false, selected: initial }) {
    const house = Array.isArray(gms?.house) ? gms.house : [];
    let custom = Array.isArray(gms?.custom) ? gms.custom : [];
    let artPacksEnabled = useArtPacks !== false;
    let outfitMatch = matchGmOutfitToGenre !== false;
    let previewGenre = String(genre || '').trim();
    const tabs = [
        { id: 'house', label: 'House GMs' },
        ...(api ? [{ id: 'mine', label: 'My GMs' }, { id: 'characters', label: 'Choose a character' }] : []),
    ];
    const all = () => [...house, ...custom];
    // The Campaign Builder starts from the build's own pick, which may be none.
    let selected = initial !== undefined
        ? (all().some(gm => gm.id === initial) ? initial : '')
        : all().some(gm => gm.id === gms?.defaultId) ? gms.defaultId : (all()[0]?.id || '');
    let tab = tabs[0].id;
    let cards = [];
    let characters = null;
    let filter = '';
    let busy = false;

    const list = h('div', { class: 'bk-gm-list', role: 'radiogroup', 'aria-label': 'Game Master' });
    const workingCard = createWorkingCard({ label: 'Adapting your Game Master...', compact: true });
    workingCard.setActive(false);
    const status = h('p', { class: 'bk-quiet bk-gm-status', role: 'status', 'aria-live': 'polite' });
    const noticeHost = h('div', { class: 'bk-gm-notice' });
    const tabButtons = tabs.map(item => h('button', {
        type: 'button',
        class: 'bk-gm-tab',
        role: 'tab',
        'aria-selected': String(item.id === tab),
        dataset: { bkGmTab: item.id },
        onclick: () => showTab(item.id),
    }, [h('span', { text: item.label })]));

    function current() {
        return all().find(gm => gm.id === selected) || null;
    }

    function pick(id, origin = 'programmatic') {
        selected = id;
        for (const card of cards) card.setAttribute('aria-checked', String(card.dataset.bkGm === id));
        drawNotice();
        onPick?.(current(), { origin });
    }

    // A custom GM whose voice could not be learned from a model keeps the house voice.
    function drawNotice() {
        const gm = current();
        const reason = gm?.kind === 'custom' && gm.status !== 'adapting' ? gm.voiceReason : null;
        const name = gm?.displayName || 'This Game Master';
        noticeHost.replaceChildren(...[reason ? storytellerNotice({ step: 'gm', reason }, {
            onSettings,
            text: `${name} speaks in the house voice for now, because ${reasonClause(reason, gm.voiceDetail)}.`,
        }) : null].filter(Boolean));
    }

    function showTab(id) {
        tab = id;
        for (const other of tabButtons) other.setAttribute('aria-selected', String(other.dataset.bkGmTab === tab));
        render();
    }

    function setStatus(text) {
        status.textContent = text || '';
    }

    function renderCards(items, empty) {
        const fresh = items.map(gm => gmCard(gm, selected, pick, { useArtPacks: artPacksEnabled, genre: previewGenre, matchGmOutfitToGenre: outfitMatch }));
        const previous = cards;
        cards = fresh;
        list.setAttribute('role', 'radiogroup');
        list.dataset.bkGmCount = String(fresh.length);
        list.replaceChildren(...(fresh.length ? fresh : [h('p', { class: 'bk-quiet bk-gm-empty', text: empty })]));
        keepLoadedImages(previous, fresh);
    }

    function renderCharacters() {
        cards = [];
        list.removeAttribute('role');
        if (!characters) {
            list.replaceChildren(h('p', { class: 'bk-quiet bk-gm-empty', text: 'Opening your characters.' }));
            void loadCharacters();
            return;
        }
        const needle = filter.trim().toLowerCase();
        const shown = characters.filter(item => !needle || item.name.toLowerCase().includes(needle));
        const search = h('input', {
            class: 'bk-input bk-gm-search',
            type: 'search',
            placeholder: 'Find a character',
            'aria-label': 'Find a character',
            value: filter,
            oninput: event => {
                filter = event.target.value;
                const rows = list.querySelector('.bk-gm-characters');
                const matching = characters.filter(item => !filter.trim() || item.name.toLowerCase().includes(filter.trim().toLowerCase()));
                rows?.replaceChildren(...matching.map(item => characterRow(item, adapt)));
            },
        });
        list.replaceChildren(...[
            h('p', { class: 'bk-quiet bk-gm-copy', text: CUSTOM_COPY }),
            characters.length > 8 ? search : null,
            characters.length
                ? h('div', { class: 'bk-gm-characters' }, shown.map(item => characterRow(item, adapt)))
                : h('p', { class: 'bk-quiet bk-gm-empty', text: 'You have no characters yet.' }),
        ].filter(Boolean));
    }

    function render() {
        if (tab === 'house') renderCards(house, '');
        else if (tab === 'mine') renderCards(custom, 'No characters run a table yet. Pick one under Choose a character.');
        else renderCharacters();
    }

    async function loadCharacters() {
        try {
            characters = await api.characters();
        } catch {
            characters = [];
            setStatus('Your characters could not be opened. Try again in a moment.');
        }
        if (tab === 'characters') renderCharacters();
    }

    function remember(gm) {
        custom = [gm, ...custom.filter(item => item.id !== gm.id)];
    }

    async function adapt(character) {
        if (busy) return;
        busy = true;
        workingCard.setActive(true);
        workingCard.setLabel(`Reading ${character.name}...`);
        setStatus('');
        try {
            const result = await api.adaptGm(character.avatar);
            remember(result.gm);
            selected = result.gm.id;
            showTab('mine');
            onPick?.(current(), { origin: 'activate' });
            drawNotice();
            if (result.gm.status === 'adapting') {
                workingCard.setLabel(`${character.name} is learning the table...`);
                void follow(result.gm.id);
            } else {
                workingCard.setActive(false);
                setStatus(`${character.name} is ready.`);
            }
        } catch (error) {
            workingCard.setActive(false);
            setStatus(error?.message || 'That character could not be read.');
        } finally {
            busy = false;
        }
    }

    // Waits for the voice to settle; the GM can be chosen while it does.
    async function follow(id) {
        for (;;) {
            await new Promise(resolve => setTimeout(resolve, POLL_MS));
            if (!element.isConnected) {
                workingCard.setActive(false);
                return;
            }
            let gm = null;
            try {
                gm = (await api.gm(id))?.gm;
            } catch (error) {
                // A dropped connection keeps waiting; a refusal stops.
                if (!error?.status) continue;
                workingCard.setActive(false);
                return;
            }
            if (!gm || gm.status === 'adapting') continue;
            remember(gm);
            if (tab === 'mine') render();
            drawNotice();
            workingCard.setActive(false);
            setStatus(`${gm.displayName} is ready.`);
            return;
        }
    }

    render();

    const element = h('div', { class: 'bk-field bk-gm-picker' }, [
        compact ? null : sectionTitle('Game Master'),
        compact ? null : h('p', { class: 'bk-quiet bk-gm-note', text: 'Your Game Master tells the story in their own voice. The rules stay the same for every GM.' }),
        h('div', { class: 'bk-gm-tabs', role: 'tablist', 'aria-label': 'Game Masters' }, tabButtons),
        list,
        workingCard.element,
        status,
        noticeHost,
    ]);

    drawNotice();
    for (const gm of custom) if (gm.status === 'adapting') void follow(gm.id);

    return Object.freeze({
        element,
        current,
        select: id => all().some(gm => gm.id === id) && pick(id),
        setUseArtPacks(enabled) {
            const next = enabled !== false;
            if (next === artPacksEnabled) return;
            artPacksEnabled = next;
            if (tab === 'house') render();
        },
        setGms(next) {
            house.splice(0, house.length, ...(next?.house || house));
            if (tab === 'house') render();
        },
        setOutfitPreview({ genre: nextGenre, matchGmOutfitToGenre: nextMatch } = {}) {
            const g = nextGenre !== undefined ? String(nextGenre || '').trim() : previewGenre;
            const m = nextMatch !== undefined ? nextMatch !== false : outfitMatch;
            if (g === previewGenre && m === outfitMatch) return;
            previewGenre = g;
            outfitMatch = m;
            if (tab === 'house') render();
        },
    });
}
