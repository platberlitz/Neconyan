import { setImageSource } from '../../loaded-images.js';
import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { endingClassLabel, formatDate, lengthLabel, tierDisplayLabel } from '../shared/hall-labels.js';

function campaignCard(row, { kittyless, parked = false, onOpen, onLoadSave, onActivate, onRemove }) {
    const turn = Number.isInteger(row.turn) ? `Turn ${row.turn}` : '';
    const tierText = tierDisplayLabel(row.tier, { kittyless, continuedFromSave: Boolean(row.continuedFromSave) });
    const meta = [tierText, lengthLabel(row.length), turn, parked ? 'Waiting' : ''].filter(Boolean).join(' · ');
    const card = h('button', {
        type: 'button',
        class: parked ? 'bk-card bk-card-parked' : 'bk-card',
        dataset: { campaignId: row.id, bkParked: parked ? 'true' : 'false' },
        'aria-label': parked ? `Inspect waiting campaign ${row.title}` : `Continue ${row.title}`,
        onclick: () => onOpen(row.id),
    }, [
        h('span', { class: 'bk-card-icon' }, [icon(parked ? 'fa-hourglass-half' : 'fa-box-open')]),
        h('span', { class: 'bk-card-body' }, [
            h('strong', { class: 'bk-card-title', text: row.title }),
            h('span', { class: 'bk-card-meta', text: meta }),
        ]),
        h('span', { class: 'bk-card-go' }, [icon('fa-chevron-right')]),
    ]);
    const controls = [card];
    if (parked && onActivate) {
        controls.push(h('button', {
            type: 'button',
            class: 'menu_button bk-button bk-card-resume',
            dataset: { activateCampaignId: row.id },
            'aria-label': `Resume ${row.title}`,
            onclick: event => onActivate(row, event.currentTarget),
        }, [icon('fa-play'), h('span', { text: 'Resume' })]));
    }
    if (row.save?.canLoad && onLoadSave) {
        controls.push(h('button', {
            type: 'button',
            class: 'menu_button bk-icon-btn bk-card-load-save',
            dataset: { loadSaveCampaignId: row.id },
            'aria-label': `Load save for ${row.title}`,
            title: `Load save (Turn ${row.save.turn ?? 0})`,
            onclick: event => onLoadSave({
                id: row.id,
                title: row.title,
                tier: row.tier,
                save: row.save,
                isEnded: false,
            }, event.currentTarget),
        }, [icon('fa-rotate-left')]));
    }
    if (onRemove) {
        controls.push(h('button', {
            type: 'button',
            class: 'menu_button bk-icon-btn bk-card-delete',
            dataset: { deleteCampaignId: row.id },
            'aria-label': `Delete ${row.title}`,
            title: `Delete ${row.title}`,
            onclick: event => onRemove({
                id: row.id,
                title: row.title,
                status: row.status || 'active',
                seq: row.seq,
                save: row.save,
                continuedFromSave: row.continuedFromSave,
            }, event.currentTarget),
        }, [icon('fa-trash-can')]));
    }
    if (controls.length === 1) return card;
    return h('div', { class: 'bk-card-row' }, controls);
}

function spine(item, { kittyless, onOpen, onLoadSave, onRemove }) {
    const ending = item.ending?.class ? endingClassLabel(item.ending.class) : '';
    const tierNote = (item.tier === 'ironcat' && item.continuedFromSave)
        ? tierDisplayLabel(item.tier, { kittyless, continuedFromSave: true })
        : '';
    const date = formatDate(item.endedAt);
    const card = h('button', {
        type: 'button',
        class: 'bk-spine',
        dataset: { chronicleId: item.id, bkEnding: item.ending?.class || 'none' },
        'aria-label': `Read the Chronicle of ${item.title}`,
        onclick: () => onOpen(item.id),
    }, [
        h('span', { class: 'bk-spine-title', text: item.title }),
        h('span', { class: 'bk-spine-meta', text: [ending, tierNote, date].filter(Boolean).join(' · ') }),
    ]);
    const controls = [card];
    if (item.save?.canLoad && onLoadSave) {
        controls.push(h('button', {
            type: 'button',
            class: 'menu_button bk-icon-btn bk-spine-load-save',
            dataset: { loadSaveCampaignId: item.id },
            'aria-label': `Load save for ${item.title}`,
            title: `Load save (Turn ${item.save.turn ?? 0})`,
            onclick: event => onLoadSave({
                id: item.id,
                title: item.title,
                tier: item.tier,
                save: item.save,
                isEnded: true,
            }, event.currentTarget),
        }, [icon('fa-rotate-left')]));
    }
    if (onRemove) {
        controls.push(h('button', {
            type: 'button',
            class: 'menu_button bk-icon-btn bk-spine-delete',
            dataset: { deleteCampaignId: item.id },
            'aria-label': `Delete ${item.title}`,
            title: `Delete ${item.title}`,
            onclick: event => onRemove({
                id: item.id,
                title: item.title,
                status: 'archived',
                save: item.save,
                continuedFromSave: item.continuedFromSave,
            }, event.currentTarget),
        }, [icon('fa-trash-can')]));
    }
    if (controls.length === 1) return card;
    return h('div', { class: 'bk-spine-wrap' }, controls);
}

export function renderHall({ overview, archive, kittyless = false, actions }) {
    const active = Array.isArray(overview?.active) ? overview.active : [];
    const parked = Array.isArray(overview?.parked) ? overview.parked : [];
    const items = Array.isArray(archive?.items) ? archive.items : [];
    const limit = overview?.limits?.maxActiveCampaigns ?? 3;
    const full = active.length >= limit;

    const newGame = button('New game', {
        variant: 'primary',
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
                actions.workshop ? button('Workshop', { iconName: 'fa-wand-magic-sparkles', className: 'bk-workshop-open', onclick: () => actions.workshop() }) : null,
                actions.studio ? button('Table Studio', { iconName: 'fa-palette', className: 'bk-studio-open', onclick: () => actions.studio() }) : null,
                button('Close', { iconName: 'fa-xmark', className: 'bk-close', onclick: () => actions.close() }),
            ]),
        ]),
        full ? h('p', { class: 'bk-quiet bk-limit', text: `You have ${limit} campaigns in progress. Finish one to start another.` }) : null,
        sectionTitle('Continue'),
        active.length
            ? h('div', { class: 'bk-cards' }, active.map(row => campaignCard(row, {
                kittyless,
                onOpen: actions.openCampaign,
                onLoadSave: actions.loadSave,
                onRemove: actions.removeCampaign,
            })))
            : h('p', { class: 'bk-quiet bk-empty', text: 'No campaigns in progress.' }),
        parked.length ? sectionTitle('Waiting') : null,
        parked.length
            ? h('div', { class: 'bk-cards bk-cards-parked' }, parked.map(row => campaignCard(row, {
                kittyless,
                parked: true,
                onOpen: actions.openCampaign,
                onActivate: actions.activateCampaign,
                onLoadSave: actions.loadSave,
                onRemove: actions.removeCampaign,
            })))
            : null,
        sectionTitle('Hall of Records'),
        items.length
            ? h('div', { class: 'bk-rail', role: 'group', 'aria-label': 'Hall of Records' }, items.map(item => spine(item, {
                kittyless,
                onOpen: actions.openChronicle,
                onLoadSave: actions.loadSave,
                onRemove: actions.removeCampaign,
            })))
            : h('p', { class: 'bk-quiet bk-empty', text: 'Finished stories will rest here.' }),
    ]);
}
