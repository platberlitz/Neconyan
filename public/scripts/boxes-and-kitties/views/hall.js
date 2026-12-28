import { setImageSource } from '../../loaded-images.js';
import { button, h, heading, icon, inKamige, sectionTitle } from '../ui.js';
import { endingClassLabel, formatDate, lengthLabel, tierDisplayLabel } from '../shared/hall-labels.js';

const IGNORE = { 'data-i18n-ignore': 'true' };
const CAMPAIGN_WORDS = Object.freeze({
    icon: 'fa-dice-d20',
    title: 'Boxes & Kitties',
    subtitle: 'Dice-driven stories with real stakes. Every roll is final.',
    newGame: 'New game',
});

function rowControls(card, row, kind, ended, { onLoadSave, onRemove }, extra = []) {
    const controls = [card, ...extra];
    if (row.save?.canLoad && onLoadSave) {
        controls.push(h('button', {
            type: 'button',
            class: `menu_button bk-icon-btn bk-${kind}-load-save`,
            dataset: { loadSaveCampaignId: row.id },
            'aria-label': `Load save for ${row.title}`,
            title: row.save.slots ? 'Load save' : `Load save (Turn ${row.save.turn ?? 0})`,
            onclick: event => onLoadSave({ id: row.id, title: row.title, tier: row.tier, save: row.save, isEnded: ended }, event.currentTarget),
        }, [icon('fa-rotate-left')]));
    }
    if (onRemove) {
        controls.push(h('button', {
            type: 'button',
            class: `menu_button bk-icon-btn bk-${kind}-delete`,
            dataset: { deleteCampaignId: row.id },
            'aria-label': `Delete ${row.title}`,
            title: `Delete ${row.title}`,
            onclick: event => onRemove({
                id: row.id,
                title: row.title,
                status: ended ? 'archived' : row.status || 'active',
                seq: row.seq,
                save: row.save,
                continuedFromSave: row.continuedFromSave,
            }, event.currentTarget),
        }, [icon('fa-trash-can')]));
    }
    return controls.length === 1 ? card : h('div', { class: ended ? 'bk-spine-wrap' : 'bk-card-row' }, controls);
}

function campaignCard(row, { kittyless, words, parked = false, telling, onOpen, onActivate, ...actions }) {
    const turn = Number.isInteger(row.turn) ? `Turn ${row.turn}` : '';
    const tierText = tierDisplayLabel(row.tier, { kittyless, continuedFromSave: Boolean(row.continuedFromSave) });
    const meta = [telling, tierText, lengthLabel(row.length), turn, parked ? 'Waiting' : ''].filter(Boolean).join(' · ');
    const openLabel = parked
        ? (words.kamige ? `Inspect waiting kamige ${row.title}` : `Inspect waiting campaign ${row.title}`)
        : `Continue ${row.title}`;
    const card = h('button', {
        type: 'button',
        class: parked ? 'bk-card bk-card-parked' : 'bk-card',
        dataset: { campaignId: row.id, bkParked: parked ? 'true' : 'false' },
        'aria-label': telling ? `${openLabel}, ${telling}` : openLabel,
        onclick: () => onOpen(row.id),
    }, [
        h('span', { class: 'bk-card-icon' }, [icon(parked ? 'fa-hourglass-half' : 'fa-box-open')]),
        h('span', { class: 'bk-card-body' }, [
            h('strong', { class: 'bk-card-title', text: row.title, ...IGNORE }),
            h('span', { class: 'bk-card-meta', text: meta }),
        ]),
        h('span', { class: 'bk-card-go' }, [icon('fa-chevron-right')]),
    ]);
    return rowControls(card, row, 'card', false, actions, parked && onActivate ? [h('button', {
        type: 'button',
        class: 'menu_button bk-button bk-card-resume',
        dataset: { activateCampaignId: row.id },
        'aria-label': `Resume ${row.title}`,
        onclick: event => onActivate(row, event.currentTarget),
    }, [icon('fa-play'), h('span', { text: 'Resume' })])] : []);
}

/** The endings found in all tellings of a kamige, on its one row. */
function foundLine(found) {
    if (!found?.length) return null;
    const names = found.map(title => title ?? 'An ending from an earlier version').join(', ');
    return h('span', { class: 'bk-spine-meta bk-spine-found', text: found.length === 1 ? `1 ending found: ${names}` : `${found.length} endings found: ${names}` });
}

function spine(item, { kittyless, onOpen, onAlbum = null, ...actions }) {
    const ending = item.ending?.quiet ? item.ending.title : item.ending?.class ? endingClassLabel(item.ending.class, inKamige()) : '';
    const tierNote = (item.tier === 'ironcat' && item.continuedFromSave)
        ? tierDisplayLabel(item.tier, { kittyless, continuedFromSave: true })
        : '';
    const date = formatDate(item.endedAt);
    const card = h('button', {
        type: 'button',
        class: 'bk-spine',
        dataset: { chronicleId: item.id, bkEnding: item.ending?.quiet ? 'quiet' : item.ending?.class || 'none' },
        'aria-label': `Read the Chronicle of ${item.title}`,
        onclick: () => onOpen(item.id),
    }, [
        h('span', { class: 'bk-spine-title', text: item.title, ...IGNORE }),
        h('span', { class: 'bk-spine-meta', text: [ending, tierNote, date].filter(Boolean).join(' · ') }),
        foundLine(item.found),
    ]);
    return rowControls(card, item, 'spine', true, actions, item.kamigeId && onAlbum
        ? [button('Open its Album', { iconName: 'fa-images', className: 'bk-spine-album', onclick: () => onAlbum(item.kamigeId) })] : []);
}

export function renderHall({ overview, archive, kittyless = false, words = CAMPAIGN_WORDS, actions }) {
    const active = Array.isArray(overview?.active) ? overview.active : [];
    const parked = Array.isArray(overview?.parked) ? overview.parked : [];
    const byTitle = new Map();
    for (const row of [...active, ...parked]) {
        if (!byTitle.has(row.title)) byTitle.set(row.title, []);
        byTitle.get(row.title).push(row);
    }
    const tellings = new Map();
    for (const group of byTitle.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')) || a.id.localeCompare(b.id));
        group.forEach((row, index) => tellings.set(row.id, words.kamige ? `Telling ${index + 1}` : `Campaign ${index + 1}`));
    }
    const items = Array.isArray(archive?.items) ? archive.items : [];
    const limit = overview?.limits?.maxActiveCampaigns ?? 12;
    // The limit counts both kinds of game; this Hall lists one of them.
    const others = overview?.othersActive ?? 0;
    const full = active.length + others >= limit;
    const spineOf = item => spine(item, { kittyless, onOpen: actions.openChronicle, onAlbum: actions.album, onLoadSave: actions.loadSave, onRemove: actions.removeCampaign });
    const rail = h('div', { class: 'bk-rail', role: 'group', 'aria-label': 'Hall of Records' }, items.map(spineOf));
    let cursor = archive?.cursor;
    const failed = h('p', { class: 'bk-quiet', role: 'status', text: 'Could not load older games. Try again.' });
    const more = cursor && actions.moreArchive ? button('Load older', {
        iconName: 'fa-clock-rotate-left',
        className: 'bk-hall-more',
        onclick: async () => {
            more.disabled = true;
            const page = await actions.moreArchive(cursor).catch(() => null);
            failed.remove();
            if (page) {
                const added = (page.items || []).filter(item => !rail.querySelector(`[data-chronicle-id="${item.id}"]`)).map(spineOf);
                rail.append(...added);
                cursor = page.cursor;
                more.hidden = !cursor;
                const next = added[0] || rail.lastElementChild;
                if (!cursor) (next?.querySelector('.bk-spine') || next)?.focus({ preventScroll: true });
            } else more.after(failed);
            more.disabled = false;
        },
    }) : null;

    const newGame = button(words.newGame, {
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
        // With one button more, the title of the kamige Hall keeps a width of its own and the buttons wrap.
        h('header', { class: 'bk-hall-head', style: actions.make ? '--bk-t: 16rem' : null, dataset: { bkHasArt: heroImg ? 'true' : 'false' } }, [
            heroImg,
            h('span', { class: 'bk-hall-mark' }, [icon(words.icon)]),
            h('div', { class: 'bk-hall-titles' }, [
                heading(words.title, 1, 'bk-heading bk-hall-title'),
                h('p', { class: 'bk-quiet', text: words.subtitle }),
            ]),
            h('div', { class: 'bk-hall-actions' }, [
                newGame,
                actions.make ? button('Make a kamige', { iconName: 'fa-pen', className: 'bk-make-kamige', onclick: () => actions.make() }) : null,
                actions.album ? button('Album', { iconName: 'fa-images', className: 'bk-album-open', onclick: () => actions.album() }) : null,
                actions.workshop ? button('Workshop', { iconName: 'fa-wand-magic-sparkles', className: 'bk-workshop-open', onclick: () => actions.workshop() }) : null,
                actions.studio ? button('Table Studio', { iconName: 'fa-palette', className: 'bk-studio-open', onclick: () => actions.studio() }) : null,
                button('Close', { iconName: 'fa-xmark', className: 'bk-close', onclick: () => actions.close() }),
            ]),
        ]),
        full ? h('p', { class: 'bk-quiet bk-limit', text: others
            ? `You have ${limit} games in progress. Finish one to start another.`
            : (words.kamige ? `You have ${limit} kamige in progress. Finish one to start another.` : `You have ${limit} campaigns in progress. Finish one to start another.`) }) : null,
        sectionTitle('Continue'),
        active.length
            ? h('div', { class: 'bk-cards' }, active.map(row => campaignCard(row, {
                kittyless,
                words,
                telling: tellings.get(row.id),
                onOpen: actions.openCampaign,
                onLoadSave: actions.loadSave,
                onRemove: actions.removeCampaign,
            })))
            : h('p', { class: 'bk-quiet bk-empty', text: words.kamige ? 'No kamige in progress.' : 'No campaigns in progress.' }),
        parked.length ? sectionTitle('Waiting') : null,
        parked.length
            ? h('div', { class: 'bk-cards bk-cards-parked' }, parked.map(row => campaignCard(row, {
                kittyless,
                words,
                parked: true,
                telling: tellings.get(row.id),
                onOpen: actions.openCampaign,
                onActivate: actions.activateCampaign,
                onLoadSave: actions.loadSave,
                onRemove: actions.removeCampaign,
            })))
            : null,
        sectionTitle('Hall of Records'),
        items.length ? rail : h('p', { class: 'bk-quiet bk-empty', text: 'Finished stories will rest here.' }),
        more,
    ]);
}
