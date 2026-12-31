import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { button, h, icon } from '../ui.js';
import { lengthLabel } from '../shared/labels.js';
import { BUILD_FILE_MAX_BYTES, createBuilderApi, isBuildFile } from '../builder/api-builder.js';
import { createSurprisePanel } from './surprise-panel.js';

const ART = Object.freeze({
    'cosy-mystery': 'bg-cm-tea-shop',
    'gothic-horror': 'bg-gh-manor-gate',
    'high-fantasy': 'bg-hf-royal-road',
    'post-apocalypse': 'bg-pa-overpass-ruin',
    'romance': 'bg-cm-tea-shop',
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

// What the gallery says of a build, in a campaign and in a kamige.
const WORDS = Object.freeze({
    campaign: {
        badge: 'Campaign build',
        untitled: 'Untitled campaign build',
        gone: 'The campaign build',
        limit: count => `You have ${count} campaign builds, the most the game keeps. Delete one you no longer need, then try again.`,
        noMaker: 'The Campaign Builder could not open. Try again.',
        noOpen: 'That campaign build could not be opened. Try again.',
        noPlay: 'That campaign build could not be played. Try again.',
        noDelete: 'That campaign build could not be deleted. Try again.',
        nothing: 'Nothing here yet. Customise a bundled scenario or import a file to start your collection.',
        elsewhere: title => `${title} was imported. It is a kamige, so it is in Kamige Maker.`,
    },
    kamige: {
        badge: 'Kamige build',
        untitled: 'Untitled kamige',
        gone: 'The kamige',
        limit: count => `You have ${count} builds, campaigns and kamige together, the most the game keeps. Delete one you no longer need, then try again.`,
        noMaker: 'The Kamige Maker could not open. Try again.',
        noOpen: 'That kamige could not be opened. Try again.',
        noPlay: 'That kamige could not be played. Try again.',
        noDelete: 'That kamige could not be deleted. Try again.',
        nothing: 'Nothing here yet. Make a kamige or import a file to start your collection.',
        elsewhere: title => `${title} was imported. It is a campaign, so it is in Boxes & Kitties.`,
    },
});

function artFor(genreId) {
    return ART[genreId] ? `/img/boxes-and-kitties/core/${ART[genreId]}.webp` : '';
}

function slug(text) {
    return String(text || 'scenario').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'scenario';
}

const simpleMode = () => Boolean(globalThis.document?.documentElement?.classList?.contains('neconyan-simple-mode'));

// Bundled scenarios are read-only (Customise copies them); nothing is written until Begin.
// onBuild opens the builder: { id }, { scenarioId } ('Build out') or {} (new). onPlay plays a build.
export function createScenarioGallery({ scenarios, initialScenario, genres = [], api = null, onPick, onEdit, onBuild = null, onFromCard = null, onPlay = null, useArtPacks = true, srp = {}, kamige = false }) {
    const words = WORDS[kamige ? 'kamige' : 'campaign'];
    let bundled = Array.isArray(scenarios?.bundled) ? scenarios.bundled : [];
    let mine = Array.isArray(scenarios?.mine) ? scenarios.mine : [];
    let artPacksEnabled = useArtPacks !== false;
    const limits = scenarios?.limits || {};
    const genreLabels = new Map(genres.map(genre => [genre.id, genre]));
    let tab = mine.some(card => card.id === initialScenario) ? 'mine' : 'bundled';
    let selected = [...bundled, ...mine].find(card => card.id === initialScenario)?.id || bundled[0]?.id || mine[0]?.id || '';
    let activeBuild = '';
    let confirming = '';
    let busy = false;
    let surpriseCard = null;
    let drawn = false;
    const builder = api && onBuild ? createBuilderApi(api, kamige ? 'kamige' : '') : null;
    let builds = [];
    let buildLimit = 40;
    const tabs = TABS.filter(item => (kamige ? builder : api) || item.id !== 'surprise');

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
        kamige ? null : button('Make your own', { iconName: 'fa-pen-nib', className: 'bk-scn-make', onclick: () => onEdit?.(null) }),
        button('Import a file', { iconName: 'fa-file-import', className: 'bk-scn-import', onclick: () => fileInput.click() }),
        builder ? button(kamige ? 'Make a kamige' : 'Build a campaign', { iconName: 'fa-cubes-stacked', className: 'bk-scn-build', hidden: true, onclick: () => startBuild() }) : null,
        builder && onFromCard ? button('Make from a character', { iconName: 'fa-address-card', className: 'bk-scn-from-card', hidden: true, onclick: () => startBuild(onFromCard) }) : null,
    ]) : null;
    // Mine only.
    const buildButtons = toolbar?.querySelectorAll('.bk-scn-build, .bk-scn-from-card') ?? [];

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

    function announce(text) {
        setStatus(text);
        status.scrollIntoView?.({ block: 'center' });
    }

    function genreText(card) {
        const genre = card.storyGenreLabel || genreLabels.get(card.genre)?.label || card.genre;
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

    // Sealed builds kept from Surprise Me, listed again under its card (plan 2.2).
    const kept = builder ? h('section', { class: 'bk-srp-set bk-srp-result bk-srp-kept', 'aria-label': 'Kept surprises', hidden: true }) : null;
    const surprise = api && !kamige ? createSurprisePanel({
        genres,
        api,
        setStatus,
        describe: { hue: hueStyle, art: artImage, meta: genreText },
        context: srp.context,
        settings: srp.settings,
        adopt: srp.adopt ?? null,
        slot: srp.slot,
        signal: srp.signal ?? null,
        kept,
        onBuild: builder ? async spec => {
            const made = await builder.create({ origin: 'surprise', ...spec });
            await onBuild({ id: made.build.id });
        } : null,
        onKeep: builder ? async draftId => {
            await api.call('POST', `/builds/from-draft/${draftId}`, {});
            await loadBuilds();
        } : null,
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

    // Surprise Me for kamige loads when its tab is first opened.
    const drawnHost = kamige && builder ? h('div', { class: 'bk-srp', hidden: true }, kept) : null;

    async function openDrawn() {
        if (drawn || !drawnHost) return;
        drawn = true;
        const form = await import('./kamige-surprise.js').catch(() => null);
        if (!form) {
            drawn = false;
            return setStatus('Surprise Me could not open. Try again.');
        }
        drawnHost.prepend(...form.kamigeSurpriseForm(body => void buildWork(async () => {
            await srp.context?.();
            const { build } = await builder.create(body);
            await loadBuilds();
            await onBuild({ id: build.id, finish: true });
        }, 'The surprise could not be drawn. Try again.')));
    }

    function pick(id, origin = 'programmatic') {
        activeBuild = '';
        selected = id;
        confirming = '';
        render();
        onPick?.(current(), { origin });
    }

    function showActiveBuild(id) {
        activeBuild = id || '';
        if (!activeBuild) return;
        selected = activeBuild;
        confirming = '';
        tab = 'mine';
        srp.onTab?.(false);
        for (const other of tabButtons) other.setAttribute('aria-selected', String(other.dataset.bkScnTab === tab));
        render();
        void loadBuilds();
    }

    function showTab(id) {
        if (id !== 'mine') activeBuild = '';
        tab = id;
        confirming = '';
        srp.onTab?.(id === 'surprise');
        for (const other of tabButtons) other.setAttribute('aria-selected', String(other.dataset.bkScnTab === tab));
        render();
        if (tab === 'surprise') void openDrawn();
        if (tab === 'surprise' && surpriseCard && selected !== surpriseCard.id) {
            selected = surpriseCard.id;
            onPick?.(surpriseCard, { origin: 'programmatic' });
        }
    }

    async function loadBuilds() {
        if (!builder) return;
        const was = JSON.stringify(builds);
        try {
            const listed = await builder.list();
            builds = Array.isArray(listed?.builds) ? listed.builds : [];
            buildLimit = Number(listed?.limits?.builds) || buildLimit;
        } catch {
            // Mine keeps its scenarios meanwhile.
        }
        // A redraw drops a press already under way.
        render(tab === 'mine' && JSON.stringify(builds) !== was);
    }

    async function refresh(keepId = selected, quiet = false, stillCurrent = () => true) {
        if (!api) return;
        void loadBuilds();
        if (kamige) return;
        const fresh = await api.scenarios();
        bundled = Array.isArray(fresh?.bundled) ? fresh.bundled : bundled;
        mine = Array.isArray(fresh?.mine) ? fresh.mine : [];
        const current = stillCurrent();
        const wanted = current ? keepId : selected;
        const build = activeBuild && wanted === activeBuild;
        if (!build) activeBuild = '';
        selected = build || wanted === ''
            ? wanted
            : all().some(card => card.id === wanted) || (surpriseCard && wanted === surpriseCard.id) ? wanted : (bundled[0]?.id || '');
        render();
        if (current && !quiet) onPick?.(current(), { origin: 'programmatic' });
    }

    async function guarded(work, failure) {
        if (busy) return;
        busy = true;
        list.setAttribute('aria-busy', 'true');
        try {
            await work();
        } catch (error) {
            announce(!(error instanceof TypeError) && error?.message || failure);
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

    function buildWork(work, failure) {
        return guarded(async () => {
            await work();
        }, failure);
    }

    function startBuild(open = () => onBuild({})) {
        if (builds.length >= buildLimit) {
            setStatus(words.limit(buildLimit));
            return;
        }
        void buildWork(open, words.noMaker);
    }

    function toggleOut(id) {
        confirming = confirming === `out:${id}` ? '' : `out:${id}`;
        render();
    }

    function buildOut(scenarioId, sealed) {
        confirming = '';
        void buildWork(() => onBuild({ scenarioId, sealed }), words.noMaker);
    }

    const shownList = () => (tab === 'surprise' ? kept : list);

    /** Puts a question in the place of a card's buttons, and the focus in it. */
    function askInCard(key) {
        confirming = key;
        render();
        shownList().querySelector('.bk-scn-album :is(button, a)')?.focus();
    }

    function closeQuestion() {
        const at = [...shownList().querySelectorAll('.bk-scn-card')].findIndex(card => card.querySelector('.bk-scn-album'));
        confirming = '';
        render();
        shownList().querySelectorAll('.bk-scn-card')[at]?.querySelector('button:enabled')?.focus();
    }

    function removeBuild(entry, album = null) {
        const key = `build:${entry.id}`;
        if (!album && confirming !== key) {
            confirming = key;
            render();
            shownList().querySelector(`[data-bk-build-delete="${entry.id}"]`)?.focus();
            return;
        }
        void buildWork(async () => {
            try {
                await builder.remove(entry.id, album);
            } catch (error) {
                if (error?.code !== 'album_choice') throw error;
                askInCard(`album:${entry.id}`);
                return;
            }
            confirming = '';
            await loadBuilds();
            setStatus(`${entry.title || words.gone} was deleted.`);
        }, words.noDelete);
    }

    /** Asked inside the card, in the place of its buttons. */
    const question = (title, lines, buttons) => h('div', { class: 'bk-scn-album', role: 'group', 'aria-label': title }, [
        h('strong', { text: title }),
        ...lines.filter(Boolean).map(text => h('p', { text })),
        actionRow([...buttons, button('Cancel', { className: 'bk-scn-action', onclick: closeQuestion })], buttons.length === 1),
    ]);

    const exportLink = (entry, label) => h('a', {
        class: 'bk-button bk-button-quiet bk-scn-action',
        href: builder.exportUrl(entry.id),
        download: `${slug(entry.title || words.untitled)}.bk-build.json`,
        'data-bk-build-export': entry.id,
    }, [icon('fa-file-export'), h('span', { text: label })]);

    const QUESTIONS = {
        // The Album outlives the kamige unless it is forgotten with it.
        album: entry => question('Forget its Album too?', ['If you keep it, the endings you found stay in your Album. If you forget it, they go with the kamige.'], [
            button('Keep it', { className: 'bk-scn-action', onclick: () => removeBuild(entry, 'keep') }),
            button('Forget it', { className: 'bk-scn-action', onclick: () => removeBuild(entry, 'forget') }),
        ]),
        // Only here do sealed words leave the server readable.
        file: entry => question('Export the sealed story?', [
            'The file is not sealed. Anybody who opens it in a text editor can read the whole story, with its secrets and endings.',
            kamige && 'It also holds the names of any characters you invited, so whoever imports it knows whom to invite.',
        ], [exportLink(entry, 'Export anyway')]),
        open: entry => question('Open a copy to build on?', ['The copy shows every scene, answer, route and ending. The sealed kamige and its Album stay as they are.', entry.origin !== 'surprise' && 'If it came from a campaign, that campaign\'s secrets show too.'], [
            button('Open a copy', { variant: 'primary', className: 'bk-scn-action', 'data-bk-build-unseal': entry.id, onclick: () => openCopy(entry) }),
        ]),
    };

    function openCopy(entry) {
        void buildWork(async () => {
            const made = await builder.duplicate(entry.id, { open: true });
            confirming = '';
            await loadBuilds();
            await onBuild({ id: made.build.id });
        }, 'The copy could not be made. Try again.');
    }

    function makeKamige(entry) {
        void buildWork(async () => {
            setStatus('Making a kamige from it.');
            const made = await builder.duplicate(entry.id, { as: 'kamige' });
            announce([`${made.build.title || WORDS.kamige.untitled} is in Kamige Maker, under Mine. This campaign build is unchanged.`, ...made.notices ?? []].join(' '));
        }, 'The kamige could not be made. Try again.');
    }

    function keep(entry) {
        void buildWork(async () => {
            await builder.keep(entry.id);
            await loadBuilds();
            setStatus('Kept. Find it under Kept surprises and in Mine.');
        }, 'The surprise could not be kept. Try again.');
    }

    // A kamige that is not ready opens in its Maker, which says what is missing.
    async function play(entry) {
        try {
            await onPlay(entry.id);
        } catch (error) {
            if (!kamige || !error?.body?.problems?.length) throw error;
            await onBuild({ id: entry.id, refused: error });
        }
    }

    function duplicateBuild(entry) {
        void buildWork(async () => {
            setStatus('Making your copy.');
            const made = await builder.duplicate(entry.id);
            await loadBuilds();
            setStatus(`${made?.build?.title || 'Your copy'} is in Mine.`);
        }, 'The copy could not be made. Try again.');
    }

    async function importBuild(raw) {
        const made = await builder.importFile(raw);
        showTab('mine');
        await loadBuilds();
        if ((made?.build?.kind === 'kamige') !== kamige) return setStatus(words.elsewhere(made?.build?.title || words.untitled));
        const notes = [made?.notices, made?.missingBooks?.length ? [`Lorebooks you do not have: ${made.missingBooks.join(', ')}.`] : []].flat().filter(Boolean);
        setStatus([`${made?.build?.title || words.gone} was imported.`, ...notes.map(note => (/[.!?]$/.test(note) ? note : `${note}.`))].join(' '));
    }

    function importFile(file) {
        fileInput.value = '';
        if (!file) return;
        void guarded(async () => {
            if (file.size > Math.max(limits.importBytes || 0, builder ? BUILD_FILE_MAX_BYTES : 0)) {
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
            if (builder && isBuildFile(raw)) {
                await importBuild(raw);
                return;
            }
            if (kamige) {
                setStatus('That file is not a kamige.');
                return;
            }
            if (limits.importBytes && file.size > limits.importBytes) {
                setStatus('That file is too large to be a scenario.');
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

    function buildCard(entry) {
        const confirmingThis = confirming === `build:${entry.id}`;
        const title = entry.title || words.untitled;
        const meta = entry.genre || entry.length ? genreText(entry) : '';
        const open = () => void buildWork(() => onBuild({ id: entry.id }), words.noOpen);
        const actions = [
            onPlay ? button('Play', {
                variant: 'primary',
                iconName: 'fa-dice-d20',
                className: 'bk-scn-action',
                'data-bk-build-play': entry.id,
                disabled: kamige ? entry.readOnly : !entry.playable,
                title: kamige || entry.playable ? null : 'Write the premise first',
                onclick: () => void buildWork(() => play(entry), words.noPlay),
            }) : null,
            button('Edit', { iconName: 'fa-pen', className: 'bk-scn-action', 'data-bk-build-edit': entry.id, disabled: entry.readOnly, onclick: open }),
            button('Duplicate', { iconName: 'fa-clone', className: 'bk-scn-action', 'data-bk-build-copy': entry.id, disabled: entry.readOnly, onclick: () => duplicateBuild(entry) }),
            entry.loose ? button('Keep this surprise', { iconName: 'fa-box-archive', className: 'bk-scn-action', 'data-bk-build-keep': entry.id, onclick: () => keep(entry) }) : null,
            kamige && entry.sealed && !entry.loose
                ? button('Build it with me', { iconName: 'fa-cubes-stacked', className: 'bk-scn-action', 'data-bk-build-open': entry.id, disabled: entry.readOnly, onclick: () => askInCard(`open:${entry.id}`) })
                : null,
            kamige || simpleMode() ? null : button('Make a kamige from this', { iconName: 'fa-book-open', className: 'bk-scn-action', 'data-bk-build-kamige': entry.id, disabled: entry.readOnly, onclick: () => makeKamige(entry) }),
            simpleMode() || entry.readOnly ? null : entry.sealed
                ? button('Export', { iconName: 'fa-file-export', className: 'bk-scn-action', 'data-bk-build-export-ask': entry.id, onclick: () => askInCard(`file:${entry.id}`) })
                : exportLink(entry, 'Export'),
            button(confirmingThis ? 'Delete for good' : 'Delete', {
                iconName: 'fa-trash-can',
                className: 'bk-scn-action bk-scn-delete',
                'data-bk-build-delete': entry.id,
                'data-bk-confirming': confirmingThis ? 'true' : null,
                onclick: () => removeBuild(entry),
            }),
        ].filter(Boolean);
        return h('div', { class: 'bk-scn-card', dataset: { buildId: entry.id, bkSource: 'build' } }, [
            h('button', {
                type: 'button',
                class: 'bk-scn-pick',
                dataset: { bkBuild: entry.id },
                style: hueStyle(entry.genre),
                disabled: entry.readOnly,
                onclick: open,
            }, [
                h('span', { class: 'bk-scn-art', 'aria-hidden': 'true' }, [artImage(entry.genre)]),
                h('span', { class: 'bk-scn-body' }, [
                    h('strong', { class: 'bk-scn-title', 'data-i18n-ignore': 'true', text: title }),
                    meta ? h('span', { class: 'bk-scn-meta', text: meta }) : null,
                    h('span', { class: 'bk-scn-badges' }, [
                        h('span', { class: 'bk-badge', text: words.badge }),
                        entry.sealed ? ' ' : null,
                        entry.sealed ? h('span', { class: 'bk-badge', text: 'Sealed' }) : null,
                    ]),
                    entry.pitch || entry.description ? h('span', { class: 'bk-scn-pitch', 'data-i18n-ignore': 'true', text: entry.description || entry.pitch }) : null,
                    h('span', { class: 'bk-scn-note', dataset: { bkBuildProgress: entry.id }, text: entry.readOnly ? entry.notice || '' : [entry.progress?.label || 'Brief only', entry.plays ? `Played ${entry.plays === 1 ? 'once' : `${entry.plays} times`}` : ''].filter(Boolean).join('. ') }),
                ]),
            ]),
            (([kind, id]) => id === entry.id && QUESTIONS[kind]?.(entry))(confirming.split(':')) || actionRow(actions),
        ]);
    }

    // 4+ actions: equal two-column grid; fewer keep the row.
    function actionRow(actions, grid = actions.length > 3) {
        return h('div', { class: 'bk-scn-actions', dataset: grid ? { bkGrid: 'true' } : null }, actions);
    }

    function card(entry) {
        if (entry.bkBuild) return buildCard(entry);
        const mineCard = entry.source === 'user';
        const note = mineCard
            ? (entry.prebuilt ? 'World ready' : 'The world is written when you begin')
            : '';
        const actions = api && !kamige ? (mineCard
            ? [
                button('Edit', { iconName: 'fa-pen', className: 'bk-scn-action', 'data-bk-scn-edit': entry.id, onclick: () => void edit(entry) }),
                builder ? button('Build out', {
                    iconName: 'fa-layer-group',
                    className: 'bk-scn-action',
                    'data-bk-scn-build': entry.id,
                    'aria-expanded': entry.prebuilt ? String(confirming === `out:${entry.id}`) : null,
                    // A copy of a bundled adventure keeps its secrets unless asked.
                    onclick: () => (entry.prebuilt ? toggleOut(entry.id) : buildOut(entry.id)),
                }) : null,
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
        if (confirming === `out:${entry.id}`) {
            actions.push(button('Show me the secrets of this adventure', { iconName: 'fa-eye', className: 'bk-scn-action', 'data-bk-scn-reveal': entry.id, onclick: () => buildOut(entry.id, false) }));
            actions.push(button('Keep the secrets sealed', { iconName: 'fa-lock', className: 'bk-scn-action', 'data-bk-scn-seal': entry.id, onclick: () => buildOut(entry.id, true) }));
        }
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
                    entry.pitch ? h('span', { class: 'bk-scn-pitch', 'data-i18n-ignore': mineCard ? 'true' : null, text: entry.description || entry.pitch }) : null,
                    alliesText ? h('span', { class: 'bk-scn-ally', text: alliesText }) : null,
                    note ? h('span', { class: 'bk-scn-note', text: note }) : null,
                ]),
            ]),
            actions.length ? actionRow(actions.filter(Boolean)) : null,
        ]);
    }

    function render(cards = true) {
        const surprising = tab === 'surprise';
        list.hidden = surprising;
        if (toolbar) toolbar.hidden = surprising;
        for (const item of buildButtons) item.hidden = tab !== 'mine';
        if (surprise) surprise.element.hidden = !surprising;
        if (drawnHost) drawnHost.hidden = !surprising;
        if (kept) {
            const sealed = builds.filter(item => item.sealed && item.origin === 'surprise');
            const group = (text, items, note) => (items.length ? [h('p', { class: 'bk-field-label', text }), ...items.map(buildCard), ...note ? [h('p', { class: 'bk-quiet', text: note })] : []] : []);
            kept.hidden = !sealed.length;
            kept.replaceChildren(
                ...group('Your surprise', sealed.filter(item => item.loose), 'A new surprise replaces it, unless you keep it or play it first.'),
                ...group('Kept surprises', sealed.filter(item => !item.loose)),
            );
        }
        if (surprising) return;
        // Builds beside scenarios, newest first.
        const mineItems = [...mine, ...builds.map(item => ({ ...item, bkBuild: true }))]
            .map((item, at) => ({ item, at }))
            .sort((a, b) => String(b.item.updatedAt ?? '').localeCompare(String(a.item.updatedAt ?? '')) || a.at - b.at)
            .map(({ item }) => item);
        const items = tab === 'mine' ? mineItems : bundled;
        tabLabels[1].textContent = mineItems.length ? `Mine (${mineItems.length})` : 'Mine';
        if (!cards) return;
        const previous = [...list.childNodes];
        const nextNodes = items.length
            ? items.map(card)
            : [h('p', { class: 'bk-quiet bk-scn-empty', text: words.nothing })];
        keepLoadedImages(previous, nextNodes);
        list.replaceChildren(...nextNodes);
    }

    const element = h('div', { class: 'bk-scn-gallery' }, [
        h('div', { class: 'bk-gm-tabs', role: 'tablist', 'aria-label': 'Scenarios', hidden: !api }, tabButtons),
        toolbar,
        api ? fileInput : null,
        list,
        surprise?.element,
        drawnHost,
        status,
    ]);
    render();
    void loadBuilds();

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
        showActiveBuild,
        showMine(id) {
            showTab('mine');
            return refresh(id);
        },
        /** Back from the builder: Mine, card in view. */
        async showBuild(id) {
            showTab('mine');
            await loadBuilds();
            const target = id ? list.querySelector(`[data-bk-build="${id}"]`) : null;
            target?.scrollIntoView?.({ block: 'nearest' });
            target?.focus?.({ preventScroll: true });
        },
    };
}
