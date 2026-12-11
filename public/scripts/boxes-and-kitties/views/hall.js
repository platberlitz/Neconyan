import { setImageSource } from '../../loaded-images.js';
import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { endingClassLabel, formatDate, lengthLabel, tierLabel } from '../shared/hall-labels.js';

function campaignCard(row, { kittyless, onOpen }) {
    const turn = Number.isInteger(row.turn) ? `Turn ${row.turn}` : '';
    const meta = [tierLabel(row.tier, { kittyless }), lengthLabel(row.length), turn].filter(Boolean).join(' · ');
    return h('button', {
        type: 'button',
        class: 'bk-card',
        dataset: { campaignId: row.id },
        'aria-label': `Continue ${row.title}`,
        onclick: () => onOpen(row.id),
    }, [
        h('span', { class: 'bk-card-icon' }, [icon('fa-box-open')]),
        h('span', { class: 'bk-card-body' }, [
            h('strong', { class: 'bk-card-title', text: row.title }),
            h('span', { class: 'bk-card-meta', text: meta }),
        ]),
        h('span', { class: 'bk-card-go' }, [icon('fa-chevron-right')]),
    ]);
}

function spine(item, { onOpen }) {
    const ending = item.ending?.class ? endingClassLabel(item.ending.class) : '';
    const date = formatDate(item.endedAt);
    return h('button', {
        type: 'button',
        class: 'bk-spine',
        dataset: { chronicleId: item.id, bkEnding: item.ending?.class || 'none' },
        'aria-label': `Read the Chronicle of ${item.title}`,
        onclick: () => onOpen(item.id),
    }, [
        h('span', { class: 'bk-spine-title', text: item.title }),
        h('span', { class: 'bk-spine-meta', text: [ending, date].filter(Boolean).join(' · ') }),
    ]);
}

export function renderHall({ overview, archive, kittyless = false, actions }) {
    const active = Array.isArray(overview?.active) ? overview.active : [];
    const items = Array.isArray(archive?.items) ? archive.items : [];
    const limit = overview?.limits?.maxActiveCampaigns ?? 3;
    const full = active.length >= limit;

    const newGame = button('New game', {
        variant: 'menu',
        iconName: 'fa-plus',
        className: 'bk-new-game',
        disabled: full,
        onclick: () => actions.newGame(),
    });

    const heroUrl = (typeof window !== 'undefined' && window.innerWidth <= 768 && overview?.art?.heroPhoneUrl)
        ? overview.art.heroPhoneUrl
        : (overview?.art?.heroUrl || null);
    let heroImg = null;
    if (heroUrl) {
        heroImg = h('img', { class: 'bk-hall-art', alt: '', decoding: 'async', draggable: 'false' });
        setImageSource(heroImg, heroUrl);
    }

    return h('section', { class: 'bk-hall', 'aria-label': 'Hall' }, [
        h('header', { class: 'bk-hall-head', dataset: { bkHasArt: heroImg ? 'true' : 'false' } }, [
            heroImg,
            h('span', { class: 'bk-hall-mark' }, [icon('fa-dice-d20')]),
            h('div', { class: 'bk-hall-titles' }, [
                heading('Boxes & Kitties', 1, 'bk-heading bk-hall-title'),
                h('p', { class: 'bk-quiet', text: 'Dice-driven stories with real stakes. Every roll is final.' }),
            ]),
            h('div', { class: 'bk-hall-actions' }, [
                newGame,
                actions.artPacks ? button('Art Packs', { iconName: 'fa-images', className: 'bk-art-open', onclick: () => actions.artPacks() }) : null,
                actions.studio ? button('Table Studio', { iconName: 'fa-palette', className: 'bk-studio-open', onclick: () => actions.studio() }) : null,
                button('Close', { iconName: 'fa-xmark', className: 'bk-close', onclick: () => actions.close() }),
            ]),
        ]),
        full ? h('p', { class: 'bk-quiet bk-limit', text: `You have ${limit} campaigns in progress. Finish one to start another.` }) : null,
        sectionTitle('Continue'),
        active.length
            ? h('div', { class: 'bk-cards' }, active.map(row => campaignCard(row, { kittyless, onOpen: actions.openCampaign })))
            : h('p', { class: 'bk-quiet bk-empty', text: 'No campaigns in progress.' }),
        sectionTitle('Hall of Records'),
        items.length
            ? h('div', { class: 'bk-rail', role: 'group', 'aria-label': 'Hall of Records' }, items.map(item => spine(item, { onOpen: actions.openChronicle })))
            : h('p', { class: 'bk-quiet bk-empty', text: 'Finished stories will rest here.' }),
    ]);
}
