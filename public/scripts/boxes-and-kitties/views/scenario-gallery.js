import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { button, h, icon } from '../ui.js';
import { lengthLabel } from '../shared/labels.js';
import { createSurprisePanel } from './surprise-panel.js';

const ART = Object.freeze({
    'cosy-mystery': 'bg-cm-tea-shop',
    'gothic-horror': 'bg-gh-manor-gate',
    'high-fantasy': 'bg-hf-royal-road',
    'post-apocalypse': 'bg-pa-overpass-ruin',
    'pirate-seas': 'bg-ps-ship-deck',
    'space-opera': 'bg-so-command-bridge',
    'survival-wilderness': 'bg-sw-lake-shore',
    'urban-fantasy': 'bg-uf-subway-platform',
});

const TABS = Object.freeze([
    { id: 'bundled', label: 'Bundled' },
    { id: 'mine', label: 'Mine' },
    { id: 'surprise', label: 'Surprise Me' },
]);

function artFor(genreId) {
    return ART[genreId] ? `/img/boxes-and-kitties/core/${ART[genreId]}.webp` : '';
}

function slug(text) {
    return String(text || 'scenario').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'scenario';
}

// Bundled scenarios are read-only (Customise copies them); nothing is written until Begin.
export function createScenarioGallery({ scenarios, genres = [], api = null, onPick, onEdit, useArtPacks = true, srp = {} }) {
    let bundled = Array.isArray(scenarios?.bundled) ? scenarios.bundled : [];
    let mine = Array.isArray(scenarios?.mine) ? scenarios.mine : [];
    let artPacksEnabled = useArtPacks !== false;
    const limits = scenarios?.limits || {};
    const genreLabels = new Map(genres.map(genre => [genre.id, genre]));
    let tab = 'bundled';
    let selected = bundled[0]?.id || mine[0]?.id || '';
    let confirming = '';
    let busy = false;
    let surpriseCard = null;
    const tabs = TABS.filter(item => api || item.id !== 'surprise');

    const list = h('div', { class: 'bk-scn-list', role: 'radiogroup', 'aria-label': 'Scenario' });
    const status = h('p', { class: 'bk-quiet bk-scn-status', role: 'status', 'aria-live': 'polite' });
    const tabLabels = tabs.map(item => h('span', { text: item.label }));
    const tabButtons = tabs.map((item, index) => h('button', {
        type: 'button',
        class: 'bk-gm-tab',
        role: 'tab',
        'aria-selected': String(item.id === tab),
        dataset: { bkScnTab: item.id },
        onclick: () => showTab(item.id),
    }, [tabLabels[index]]));

    const fileInput = h('input', {
        type: 'file',
        class: 'bk-scn-file',
        accept: '.json,application/json',
        hidden: true,
        onchange: event => void importFile(event.target.files?.[0]),
    });
    const toolbar = api ? h('div', { class: 'bk-scn-toolbar' }, [
        button('Make your own', { iconName: 'fa-pen-nib', className: 'bk-scn-make', onclick: () => onEdit?.(null) }),
        button('Import a file', { iconName: 'fa-file-import', className: 'bk-scn-import', onclick: () => fileInput.click() }),
        fileInput,
    ]) : null;

    function all() {
        return [...bundled, ...mine];
    }

    function current() {
        if (surpriseCard && selected === surpriseCard.id) return surpriseCard;
        return all().find(card => card.id === selected) || null;
    }

    function setStatus(text) {
        status.textContent = text || '';
    }

    function genreText(card) {
        const genre = genreLabels.get(card.genre)?.label || card.genre;
        const secondary = card.secondaryGenre ? genreLabels.get(card.secondaryGenre)?.label || card.secondaryGenre : '';
        return [secondary ? `${genre} with ${secondary}` : genre, lengthLabel(card.length)].filter(Boolean).join(' · ');
    }

    function hueStyle(genreId) {
        const hue = genreLabels.get(genreId)?.atmosphere?.hue;
        return Number.isFinite(hue) ? `--bk-scn-hue: ${hue}` : null;
    }

    function artImage(genreId, entry = null) {
        const isPhone = typeof window !== 'undefined' && window.innerWidth <= 768;
        const art = artPacksEnabled
            ? ((isPhone && entry?.art?.coverPhoneUrl)
                || entry?.art?.coverUrl
                || entry?.art?.bgUrl
                || artFor(genreId))
            : artFor(genreId);
        if (!art) return null;
        const image = h('img', { class: 'bk-scn-art-img', alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
        setImageSource(image, art);
        return image;
    }

    const surprise = api ? createSurprisePanel({
        genres,
        api,
        setStatus,
        describe: { hue: hueStyle, art: artImage, meta: genreText },
        context: srp.context,
        settings: srp.settings,
        adopt: srp.adopt ?? null,
        slot: srp.slot,
        signal: srp.signal ?? null,
        onCard: drawn => {
            const wasSurprise = Boolean(surpriseCard) && selected === surpriseCard.id;
            surpriseCard = drawn;
            if (drawn) {
                selected = drawn.id;
                onPick?.(drawn, { origin: 'activate' });
            } else if (wasSurprise) {
                selected = '';
                onPick?.(null, { origin: 'programmatic' });
            }
        },
    }) : null;

    function pick(id, origin = 'programmatic') {
        selected = id;
        confirming = '';
        render();
        onPick?.(current(), { origin });
    }

    function showTab(id) {
        tab = id;
        confirming = '';
        srp.onTab?.(id === 'surprise');
        for (const other of tabButtons) other.setAttribute('aria-selected', String(other.dataset.bkScnTab === tab));
        render();
        if (tab === 'surprise' && surpriseCard && selected !== surpriseCard.id) {
            selected = surpriseCard.id;
            onPick?.(surpriseCard, { origin: 'programmatic' });
        }
    }

    async function refresh(keepId = selected, quiet = false) {
        if (!api) return;
        const fresh = await api.scenarios();
        bundled = Array.isArray(fresh?.bundled) ? fresh.bundled : bundled;
        mine = Array.isArray(fresh?.mine) ? fresh.mine : [];
        selected = all().some(card => card.id === keepId) || (surpriseCard && keepId === surpriseCard.id) ? keepId : (bundled[0]?.id || '');
        render();
        if (!quiet) onPick?.(current(), { origin: 'programmatic' });
    }

    async function guarded(work, failure) {
        if (busy) return;
        busy = true;
        list.setAttribute('aria-busy', 'true');
        try {
            await work();
        } catch (error) {
            setStatus(error?.message || failure);
        } finally {
            busy = false;
            list.removeAttribute('aria-busy');
        }
    }

    function customise(card) {
        return guarded(async () => {
            setStatus('Making your copy.');
            const made = await api.copyScenario(card.id);
            showTab('mine');
            await refresh(made?.scenario?.id);
            setStatus(`${made?.scenario?.title || 'Your copy'} is in Mine.`);
            onEdit?.(made?.scenario || null);
        }, 'The copy could not be made. Try again.');
    }

    function edit(card) {
        return guarded(async () => {
            const detail = await api.scenario(card.id);
            onEdit?.(detail?.scenario || null);
        }, 'That scenario could not be opened. Try again.');
    }

    function remove(card) {
        if (confirming !== card.id) {
            confirming = card.id;
            render();
            list.querySelector(`[data-bk-scn-delete="${card.id}"]`)?.focus();
            return;
        }
        void guarded(async () => {
            await api.deleteScenario(card.id);
            confirming = '';
            await refresh(selected === card.id ? '' : selected);
            setStatus(`${card.title} was deleted.`);
        }, 'That scenario could not be deleted. Try again.');
    }

    function importFile(file) {
        fileInput.value = '';
        if (!file) return;
        void guarded(async () => {
            if (limits.importBytes && file.size > limits.importBytes) {
                setStatus('That file is too large to be a scenario.');
                return;
            }
            let raw;
            try {
                raw = JSON.parse(await file.text());
            } catch {
                setStatus('That file is not a scenario.');
                return;
            }
            const made = await api.importScenario(raw);
            showTab('mine');
            await refresh(made?.scenario?.id);
            const trimmed = Array.isArray(made?.advisories) && made.advisories.length > 0;
            setStatus(trimmed
                ? `${made.scenario.title} was imported. Parts the game does not use were left out.`
                : `${made?.scenario?.title || 'The scenario'} was imported.`);
        }, 'That file could not be imported.');
    }

    function card(entry) {
        const mineCard = entry.source === 'user';
        const note = mineCard
            ? (entry.prebuilt ? 'World ready' : 'The world is written when you begin')
            : '';
        const actions = api ? (mineCard
            ? [
                button('Edit', { iconName: 'fa-pen', className: 'bk-scn-action', 'data-bk-scn-edit': entry.id, onclick: () => void edit(entry) }),
                h('a', {
                    class: 'bk-button bk-button-quiet bk-scn-action',
                    href: api.scenarioExportUrl(entry.id),
                    download: `${slug(entry.title)}.bk-scenario.json`,
                    'data-bk-scn-export': entry.id,
                }, [icon('fa-file-export'), h('span', { text: 'Export' })]),
                button(confirming === entry.id ? 'Delete for good' : 'Delete', {
                    iconName: 'fa-trash-can',
                    className: 'bk-scn-action bk-scn-delete',
                    'data-bk-scn-delete': entry.id,
                    'data-bk-confirming': confirming === entry.id ? 'true' : null,
                    onclick: () => remove(entry),
                }),
            ]
            : [button('Customise', { iconName: 'fa-pen-to-square', className: 'bk-scn-action', 'data-bk-scn-copy': entry.id, onclick: () => void customise(entry) })])
            : [];
        const alliesText = Array.isArray(entry.startingAllies) && entry.startingAllies.length > 0
            ? `Starts with: ${entry.startingAllies.map(a => a.name).join(', ')}`
            : '';
        return h('div', { class: 'bk-scn-card', dataset: { scenarioId: entry.id, bkSource: entry.source || 'bundled' } }, [
            h('button', {
                type: 'button',
                class: 'bk-scn-pick',
                role: 'radio',
                'aria-checked': String(entry.id === selected),
                dataset: { bkScenario: entry.id },
                style: hueStyle(entry.genre),
                onclick: () => pick(entry.id, 'activate'),
            }, [
                h('span', { class: 'bk-scn-art', 'aria-hidden': 'true' }, [artImage(entry.genre, entry)]),
                h('span', { class: 'bk-scn-body' }, [
                    h('strong', { class: 'bk-scn-title', 'data-i18n-ignore': mineCard ? 'true' : null, text: entry.title }),
                    h('span', { class: 'bk-scn-meta', text: genreText(entry) }),
                    entry.pitch ? h('span', { class: 'bk-scn-pitch', 'data-i18n-ignore': mineCard ? 'true' : null, text: entry.pitch }) : null,
                    alliesText ? h('span', { class: 'bk-scn-ally', text: alliesText }) : null,
                    note ? h('span', { class: 'bk-scn-note', text: note }) : null,
                ]),
            ]),
            actions.length ? h('div', { class: 'bk-scn-actions' }, actions) : null,
        ]);
    }

    function render() {
        const surprising = tab === 'surprise';
        list.hidden = surprising;
        if (toolbar) toolbar.hidden = surprising;
        if (surprise) surprise.element.hidden = !surprising;
        if (surprising) return;
        const items = tab === 'mine' ? mine : bundled;
        tabLabels[1].textContent = mine.length ? `Mine (${mine.length})` : 'Mine';
        const previous = [...list.childNodes];
        const nextNodes = items.length
            ? items.map(card)
            : [h('p', { class: 'bk-quiet bk-scn-empty', text: 'Nothing here yet. Customise a bundled scenario or import a file to start your collection.' })];
        keepLoadedImages(previous, nextNodes);
        list.replaceChildren(...nextNodes);
    }

    const element = h('div', { class: 'bk-scn-gallery' }, [
        h('div', { class: 'bk-gm-tabs', role: 'tablist', 'aria-label': 'Scenarios' }, tabButtons),
        toolbar,
        list,
        surprise?.element,
        status,
    ]);
    render();

    return {
        element,
        current,
        refresh,
        setStatus,
        setUseArtPacks(enabled) {
            const next = enabled !== false;
            if (next === artPacksEnabled) return;
            artPacksEnabled = next;
            render();
            surprise?.refreshArt?.();
        },
        showMine(id) {
            showTab('mine');
            return refresh(id);
        },
    };
}
