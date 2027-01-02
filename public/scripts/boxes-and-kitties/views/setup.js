import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { crowdNote } from '../shared/kamige-cast.js';
import { lengthLabel, ordered, tierLabel, tierNote } from '../shared/labels.js';
import { createGmPicker } from './gm-picker.js';
import { createPersonaPicker } from './persona-picker.js';
import { createPowersPanel } from './powers-panel.js';
import { createScenarioGallery } from './scenario-gallery.js';
import { surpriseCardForDraft } from './surprise-panel.js';
import { createLorebookPicker } from '../components/lore-picker.js';
import { storytellerField } from '../components/storyteller.js';
import { decisionPickerField } from '../components/decision-picker.js';
import { createPerfControl } from '../components/perf-control.js';
import { createPromptPanel } from '../components/prompt-panel.js';
import { createProseControls, normaliseProseUi } from '../components/prose-controls.js';
import { createStoryControls, normaliseStoryUi, personaModeField, personaModeOf } from '../components/story-controls.js';
import { createTropeGuardControls, normaliseTropeGuardUi } from '../components/trope-guard-controls.js';
import { createPager } from '../components/pager.js';
import { createSetupAdvance } from '../components/setup-advance.js';
import { createWorkingCard } from '../components/working.js';
import { editStylesButton, styleOptions } from '../components/room-style-controls.js';
import { putSettingsPatch } from '../components/settings-patch.js';

const TIER_ORDER = ['housecat', 'alley-cat', 'feral', 'ironcat'];
const LENGTH_ORDER = ['short', 'standard', 'long', 'epic'];
const ARCHETYPE_ORDER = ['bruiser', 'scout', 'scholar', 'face', 'tinkerer', 'survivor', 'trickster', 'guardian'];
const INTENSITY_ORDER = ['mild', 'dark', 'grim'];
// Tracker views the player can hide; never the rules.
const TRACKER_VIEWS = Object.freeze([
    { id: 'journal', label: 'Journal' },
    { id: 'clues', label: 'Clues' },
    { id: 'cast', label: 'Cast and relationships' },
    { id: 'map', label: 'Map' },
    { id: 'clock', label: 'In-world clock' },
]);
const INTENSITIES = Object.freeze({
    mild: { label: 'Mild', note: 'Peril and loss, kept off the page' },
    dark: { label: 'Dark', note: 'Death and cruelty, shown with care' },
    grim: { label: 'Grim', note: 'Nothing held back' },
});

function choiceGroup(name, label, options, selected, onPick, control = null, noteNode = null) {
    const group = h('div', { class: 'bk-options', role: 'radiogroup', 'aria-label': label, dataset: { bkGroup: name } });
    const buttons = options.map(option => h('button', {
        type: 'button',
        class: 'bk-option',
        role: 'radio',
        dataset: { bkOption: option.id, bkGroup: name },
        'aria-checked': String(option.id === selected),
        onclick: () => {
            for (const other of buttons) other.setAttribute('aria-checked', String(other === buttonFor(option.id)));
            onPick(option.id, { origin: 'activate' });
        },
    }, [
        h('span', { class: 'bk-option-label', text: option.label }),
        option.note ? h('span', { class: 'bk-option-note', text: option.note }) : null,
    ]));
    function buttonFor(id) {
        return buttons.find(item => item.dataset.bkOption === id);
    }
    group.append(...buttons);
    if (control) {
        control.select = id => {
            const target = buttonFor(id);
            if (!target) return false;
            for (const other of buttons) other.setAttribute('aria-checked', String(other === target));
            onPick(id, { origin: 'programmatic' });
            return true;
        };
    }
    return h('div', { class: 'bk-field' }, [sectionTitle(label), noteNode, group]);
}

// A build writes only what it is missing: 'Writing the rest of the world'.
function progressText(progress, rest = false) {
    const lead = rest ? 'Writing the rest of the world' : 'Writing the world';
    const waiting = rest ? `${lead}...` : 'Writing the world for this scenario...';
    if (!progress || progress.stage === 'queued') return waiting;
    if (progress.stage === 'done') return rest ? 'Setting the table...' : 'The world is ready. Setting the table...';
    const total = Number(progress.total) || 0;
    const done = Math.min(total, Number(progress.completed) || 0);
    return total ? `${lead}: ${done} of ${total} parts done` : waiting;
}

// Levelling (plan 9.8): off or a pace. Simple Mode hides it and Begin takes the default.
const LEVELLING = [{ id: 'off', label: 'Off', note: 'No levels' }, { id: 'slow', label: 'Slow', note: 'Fewer level-ups' }, { id: 'standard', label: 'Standard', note: 'The usual pace' }, { id: 'fast', label: 'Fast', note: 'More level-ups' }];
const simple = () => Boolean(document.documentElement?.classList?.contains('neconyan-simple-mode'));

const WEB_SEARCH_MODES = Object.freeze([
    { id: 'off', label: 'Off', note: 'No outbound web lookups' },
    { id: 'auto', label: 'Auto', note: 'Only when a scene calls for real-world detail' },
    { id: 'always', label: 'Always', note: 'Run a bounded lookup before each scene' },
]);

const WEB_SEARCH_LABELS = Object.freeze({ off: 'Off', auto: 'Auto', always: 'Always' });

export function renderSetup({ overview, rules, scenarios = null, genres = [], personas = null, notes = null, lorebooks = null, settings, storyteller = null, kittyless = false, api = null, kamige = null, activeProof = null, castGroups, signal = null, initialUseArtPacks = null, onUseArtPacksChange = null, initialMatchGmOutfit = null, onMatchGmOutfitChange = null, resume = null, recovery = [], actions }) {
    const listed = scenarios || { bundled: Array.isArray(overview?.scenarios) ? overview.scenarios : [], mine: [] };
    const genreById = new Map(genres.map(genre => [genre.id, genre]));
    const availableBooks = Array.isArray(lorebooks?.books) ? lorebooks.books : [];
    const maxLorebooks = Number(lorebooks?.maxAttached) || 6;
    const webStatus = overview?.webSearch || null;
    const savedWebMode = settings?.webSearch === 'auto' || settings?.webSearch === 'always' ? settings.webSearch : 'off';
    const savedChatroomEnabled = settings?.chatroomEnabled === true;
    const savedChatroomStyle = typeof settings?.chatroomStyle === 'string' && settings.chatroomStyle ? settings.chatroomStyle : 'in-world';
    const initialArtPacks = typeof initialUseArtPacks === 'boolean'
        ? initialUseArtPacks
        : (settings?.useArtPacks !== false);
    const initialMatchOutfit = typeof initialMatchGmOutfit === 'boolean'
        ? initialMatchGmOutfit
        : (settings?.matchGmOutfitToGenre !== false);
    const autoArtOf = value => ({
        backgrounds: value?.backgrounds === true,
        sprites: value?.sprites === true,
        limit: Number.isInteger(value?.limit) ? Math.max(1, Math.min(4, value.limit)) : 4,
    });
    const draft = {
        scenarioId: '',
        tier: settings?.defaultTier || 'alley-cat',
        length: settings?.defaultLength || 'standard',
        intensity: '',
        archetype: 'scout',
        name: '',
        accepted: false,
        gmInStory: false,
        levels: 'standard',
        chatroom: savedChatroomEnabled,
        chatroomStyle: savedChatroomStyle,
        personaMode: personaModeOf(settings),
        useArtPacks: initialArtPacks,
        matchGmOutfitToGenre: initialMatchOutfit,
        openingArt: settings?.openingArt === true,
        autoArtSettings: autoArtOf(settings?.autoArt),
        autoArt: Boolean(settings?.autoArt?.backgrounds || settings?.autoArt?.sprites),
        loreBooks: [],
        lorePathfinder: true,
        webSearch: savedWebMode,
        customPrompt: String(settings?.customPrompt || '').slice(0, Number(rules?.customPromptMaxChars) || 1200),
        artInstructions: String(settings?.artInstructions || '').slice(0, Number(rules?.artInstructionsMaxChars) || 240),
        prose: normaliseProseUi(settings?.prose),
        story: normaliseStoryUi(null, settings?.toneInstructionDefaults),
        tropeGuard: normaliseTropeGuardUi(settings?.tropeGuard),
        views: Object.fromEntries(TRACKER_VIEWS.map(view => [view.id, true])),
    };
    let card = null;
    let selectionVersion = 0;
    let beginning = false;
    let stockPowers = false;
    const opened = { ...draft, polishMode: draft.prose?.polishMode, groundedInline: draft.prose?.groundedInline === true, groundedInlineText: String(draft.prose?.groundedInlineText ?? '') };

    const error = h('p', { class: 'bk-error', role: 'alert', hidden: true });
    const progressCard = createWorkingCard({
        label: 'Writing the world for this scenario...',
        compact: true,
        className: 'bk-world-progress',
    });
    progressCard.setActive(false);
    const progress = progressCard.element;
    const artPrompt = h('div', { class: 'bk-art-hint', hidden: true });
    const terms = h('ul', { class: 'bk-terms' });
    const rulesHost = h('div', { class: 'bk-setup-rules' });
    let savedSettings = storyteller;
    const storytellerStatus = h('p', { class: 'bk-quiet bk-storyteller-status', role: 'status', 'aria-live': 'polite' });
    let decisionField = null;
    const narratorField = api ? storytellerField({
        api,
        read: () => savedSettings,
        adopt: next => {
            savedSettings = next;
            decisionField?.draw?.();
        },
        say: text => { storytellerStatus.textContent = text; },
        id: 'bk-setup-storyteller',
    }) : null;
    decisionField = api ? decisionPickerField({
        api,
        read: () => savedSettings,
        adopt: next => {
            savedSettings = next;
            narratorField?.draw?.();
        },
        decisionRules: rules?.decision ?? null,
        say: text => { storytellerStatus.textContent = text; },
        id: 'bk-setup-decision',
    }) : null;
    const openStoryteller = narratorField ? () => {
        wizardPager?.go(stepDefs.findIndex(step => step.id === 'gm'));
        narratorField.element.scrollIntoView({ block: 'center' });
        narratorField.focus();
    } : null;
    let wizardPager = null;
    const pagerNextButton = () => wizardPager?.element?.querySelector?.('.bk-pager-next') || null;
    let setupBody = null;
    const advance = createSetupAdvance({ root: () => setupBody, signal });

    const picker = createGmPicker({
        gms: overview?.gms,
        api,
        useArtPacks: draft.useArtPacks,
        matchGmOutfitToGenre: draft.matchGmOutfitToGenre,
        onPick: (_gm, meta) => {
            renderGmOutfitHint();
            refreshGmInStory();
            refreshTerms();
            advance.reveal([inStoryField, pagerNextButton], { origin: meta?.origin, key: 'gm:choice' });
        },
        onSettings: openStoryteller,
    });
    const begin = button('Begin', { variant: 'primary', iconName: kamige?.icon ?? 'fa-dice-d20', className: 'bk-begin', disabled: true });
    // Surprise Me borrows the lorebook and main character drawers while its tab is open.
    const srpSlot = h('div', { class: 'bk-srp-extras' });
    let surprising = false;
    let onStory = true;
    const gallery = createScenarioGallery({
        scenarios: listed,
        initialScenario: resume?.scenarioId,
        genres,
        api,
        kamige: Boolean(kamige),
        useArtPacks: draft.useArtPacks,
        onPick: (picked, meta) => {
            kamige?.show(picked);
            pickScenario(picked, meta);
        },
        onEdit: scenario => void openEditor(scenario),
        onBuild: api ? target => openBuilder(kamige && !target.id ? { ...target, kind: 'kamige' } : target) : null,
        onFromCard: api ? () => openCardStory() : null,
        onPlay: api ? id => playBuild(id) : null,
        srp: {
            slot: srpSlot,
            signal,
            onTab: on => { surprising = on; dock(); },
            context: async () => ({
                gmInStory: draft.gmInStory,
                castSelection: await invitedCast(),
                lore: draft.loreBooks.length ? { books: draft.loreBooks, pathfinder: draft.lorePathfinder } : undefined,
                persona: personaPicker.current() ? { id: personaPicker.current().id, noteIds: personaPicker.current().noteIds } : undefined,
            }),
            settings: () => savedSettings,
            adopt: next => {
                savedSettings = next;
                narratorField?.draw?.();
                decisionField?.draw?.();
            },
        },
    });

    const gmOutfitHint = h('div', { class: 'bk-gm-outfit-hint', hidden: true });
    const matchGmOutfitInput = h('input', {
        type: 'checkbox',
        id: 'bk-setup-match-gm-outfit',
        class: 'bk-accept-box',
        checked: draft.matchGmOutfitToGenre,
        onchange: event => {
            draft.matchGmOutfitToGenre = Boolean(event.target.checked);
            onMatchGmOutfitChange?.(draft.matchGmOutfitToGenre);
            picker.setOutfitPreview({ genre: card?.genre || '', matchGmOutfitToGenre: draft.matchGmOutfitToGenre });
            renderGmOutfitHint();
            refreshTerms();
        },
    });
    const matchGmOutfitRow = h('div', { class: 'bk-field bk-setup-gm-outfit' }, [
        h('label', { class: 'bk-accept', for: 'bk-setup-match-gm-outfit' }, [
            matchGmOutfitInput,
            h('span', { text: 'Match GM outfit to genre' }),
        ]),
        gmOutfitHint,
    ]);

    function renderGmOutfitHint() {
        const gm = picker.current();
        const genreId = card?.genre || '';
        const genreLabel = genreById.get(genreId)?.label || genreId || 'this genre';
        const isHouse = gm && (gm.kind === 'house' || gm.kind === 'bundled');
        gmOutfitHint.hidden = false;
        let text = '';
        let chapter = '';
        if (!draft.matchGmOutfitToGenre || genreId === 'open-table') text = 'Your Game Master keeps their classic outfit.';
        else if (!isHouse) text = 'Custom Game Masters keep their own portrait until you generate a genre outfit in Asset Studio.';
        else if (!draft.useArtPacks) text = 'Downloaded art is off, so your Game Master wears their classic outfit.';
        else {
            const name = gm.displayName || 'Your Game Master';
            if (genreId && gm.genrePreviews?.[genreId]?.url) text = `${name} wears their ${genreLabel} outfit.`;
            else if (genreId === 'cosy-mystery' && (gm.id === 'beau' || gm.id === 'bella')) text = `${name} wears their classic outfit for Cosy Mystery.`;
            else {
                text = `${name} wears their classic outfit until the ${genreLabel} art pack is downloaded.`;
                chapter = card?.art?.chapter || (genreId ? `genre-${genreId}` : '');
            }
        }
        gmOutfitHint.replaceChildren(...[
            h('span', { class: 'bk-quiet', text }),
            chapter && actions.artPacks ? button('Art Packs', { iconName: 'fa-images', className: 'bk-art-open', onclick: () => actions.artPacks(chapter) }) : null,
        ].filter(Boolean));
    }

    const useArtPacksInput = h('input', {
        type: 'checkbox',
        id: 'bk-setup-use-art-packs',
        class: 'bk-accept-box',
        checked: draft.useArtPacks,
        onchange: event => {
            draft.useArtPacks = Boolean(event.target.checked);
            onUseArtPacksChange?.(draft.useArtPacks);
            gallery.setUseArtPacks(draft.useArtPacks);
            picker.setUseArtPacks(draft.useArtPacks);
            renderArtPrompt();
            renderGmOutfitHint();
            refreshTerms();
            void saveGlobalPref({ useArtPacks: draft.useArtPacks });
        },
    });
    const useArtPacksRow = h('label', { class: 'bk-accept', for: 'bk-setup-use-art-packs' }, [
        useArtPacksInput,
        h('span', { text: 'Use downloaded art' }),
    ]);

    const storyGenders = new Map();
    const storyGenderRows = h('div', { hidden: true });
    function renderStoryGenders() {
        storyGenderRows.hidden = !card?.storyGenders;
        if (storyGenderRows.hidden) {
            storyGenderRows.replaceChildren();
            return;
        }
        if (!storyGenders.has(card.id)) {
            const saved = resume?.scenarioId === card.id ? resume.storyGenders : null;
            storyGenders.set(card.id, { ...card.storyGenders, ...saved });
        }
        const picked = storyGenders.get(card.id);
        const genders = { male: 'Male', female: 'Female', neutral: 'Neutral' };
        storyGenderRows.replaceChildren(
            ...Object.entries({ miso: 'Miso', taro: 'Taro', nori: 'Nori' }).map(([id, name]) => h('label', { class: 'bk-field' }, [
                h('span', { class: 'bk-field-label', text: name }),
                h('select', { onchange: event => { picked[id] = event.target.value; }, class: 'text_pole' },
                    Object.entries(genders).map(([value, text]) => h('option', { value, text, selected: picked[id] === value }))),
            ])),
            h('p', { class: 'bk-hint', text: 'This is for this game. Your choice on Home stays as it is.' }),
        );
    }

    const openingArtInput = h('input', {
        type: 'checkbox',
        id: 'bk-setup-opening-art',
        class: 'bk-accept-box',
        checked: draft.openingArt,
        onchange: event => {
            draft.openingArt = Boolean(event.target.checked);
            refreshTerms();
            void saveGlobalPref({ openingArt: draft.openingArt });
        },
    });
    const openingArtRow = h('label', { class: 'bk-accept', for: 'bk-setup-opening-art' }, [
        openingArtInput,
        h('span', { text: 'Draw the first scene (Quick Image Gen)' }),
    ]);

    const autoArtInput = h('input', {
        type: 'checkbox',
        id: 'bk-setup-auto-art',
        class: 'bk-accept-box',
        checked: draft.autoArt,
        onchange: event => {
            draft.autoArt = Boolean(event.target.checked);
            draft.autoArtSettings = { ...draft.autoArtSettings, backgrounds: draft.autoArt, sprites: draft.autoArt };
            refreshTerms();
            void saveGlobalPref(() => ({ autoArt: { backgrounds: draft.autoArt, sprites: draft.autoArt } }));
        },
    });
    const autoArtRow = h('label', { class: 'bk-accept', for: 'bk-setup-auto-art' }, [
        autoArtInput,
        h('span', { text: 'Create missing art as I play (up to 4 backgrounds plus up to 3 sprite expressions per turn; uses your Quick Image Gen provider, never delays turns)' }),
    ]);

    const tiers = ordered(rules?.tiers, TIER_ORDER).map(id => ({ id, label: tierLabel(id, { kittyless }), note: kamige?.tiers[id] ?? tierNote(id) }));
    const lengths = ordered(rules?.lengths, LENGTH_ORDER).map(id => ({ id, label: lengthLabel(id) }));
    const archetypes = ordered(rules?.archetypes, ARCHETYPE_ORDER).map(id => ({ id, label: rules.archetypes[id]?.label || id }));

    function allowedIntensities() {
        const allowed = genreById.get(card?.genre)?.content?.allowed;
        const list = Array.isArray(allowed) && allowed.length ? allowed : INTENSITY_ORDER;
        return INTENSITY_ORDER.filter(id => list.includes(id));
    }

    function pickScenario(picked, meta = null) {
        selectionVersion += 1;
        card = picked || null;
        draft.scenarioId = card?.id || '';
        gallery.showActiveBuild?.(card?.source === 'build' ? card.id : '');
        const locks = card?.locks || {};
        if (card && (locks.tier || kamige) && card.recommendedTier) draft.tier = card.recommendedTier;
        if (card && (locks.length || card.source === 'surprise') && card.length) draft.length = card.length;
        const allowed = allowedIntensities();
        const preferred = card?.content?.intensity || genreById.get(card?.genre)?.content?.defaultIntensity;
        draft.intensity = allowed.includes(preferred) ? preferred : allowed[0];
        powersPanel.reset();
        sheetEditor?.reset();
        picker.setOutfitPreview({ genre: card?.genre || '', matchGmOutfitToGenre: draft.matchGmOutfitToGenre });
        renderStoryGenders();
        renderArtPrompt();
        renderGmOutfitHint();
        renderRules();
        refreshGmInStory();
        refreshTerms();
        refreshBegin();
        if (card && meta?.origin === 'activate') {
            advance.reveal([useArtPacksRow, pagerNextButton], { origin: 'activate', key: 'story:scenario' });
        }
    }

    function renderArtPrompt() {
        const chapter = card?.art?.chapter || '';
        const installed = Boolean(card?.art?.chapterInstalled);
        if (!actions.artPacks || !chapter || installed) {
            artPrompt.hidden = true;
            artPrompt.replaceChildren();
            return;
        }
        const genreLabel = genreById.get(card?.genre)?.label || card?.genre || 'this genre';
        artPrompt.hidden = false;
        artPrompt.replaceChildren(
            h('span', { class: 'bk-quiet', text: `Extra scenes and portraits are available for ${genreLabel}.` }),
            button('Art Packs', { iconName: 'fa-images', className: 'bk-art-open', onclick: () => actions.artPacks(chapter) }),
        );
    }

    function renderRules() {
        const locks = card?.locks || {};
        const tierOptions = locks.tier ? tiers.filter(item => item.id === draft.tier) : tiers;
        const lengthOptions = locks.length ? lengths.filter(item => item.id === draft.length) : lengths;
        const intensityOptions = allowedIntensities().map(id => ({ id, label: INTENSITIES[id].label, note: INTENSITIES[id].note }));
        let lengthGroup = null;
        let intensityGroup = null;
        const tierGroup = choiceGroup('tier', 'Choose a difficulty', tierOptions, draft.tier, (id, meta) => {
            draft.tier = id;
            refreshTerms();
            powersPanel.setTier(id);
            advance.reveal([lengthGroup, intensityGroup, pagerNextButton], { origin: meta?.origin, key: 'rules:tier' });
        });
        lengthGroup = choiceGroup('length', 'Length', lengthOptions, draft.length, (id, meta) => {
            draft.length = id;
            refreshTerms();
            advance.reveal([intensityGroup, pagerNextButton], { origin: meta?.origin, key: 'rules:length' });
        });
        intensityGroup = choiceGroup('intensity', 'Content level', intensityOptions, draft.intensity, (id, meta) => {
            draft.intensity = id;
            refreshTerms();
            advance.reveal([pagerNextButton], { origin: meta?.origin, key: 'rules:intensity' });
        });
        rulesHost.replaceChildren(tierGroup, lengthGroup, intensityGroup);
    }

    let globalSave = Promise.resolve();
    let pendingGlobalSaves = 0;
    const currentRoomStyles = () => (Array.isArray(savedSettings?.chatroomStyles) ? savedSettings.chatroomStyles : []);
    const isRoomStyleMissing = () => savedSettings?.chatroomStyleMissing === true;
    const roomStyleName = () => currentRoomStyles().find(entry => entry.id === draft.chatroomStyle)?.label || 'In-World';
    let syncGlobalControls = () => {};

    function useGlobals(values) {
        draft.webSearch = values.webSearch === 'auto' || values.webSearch === 'always' ? values.webSearch : 'off';
        draft.chatroom = values.chatroomEnabled === true;
        draft.chatroomStyle = typeof values.chatroomStyle === 'string' && values.chatroomStyle ? values.chatroomStyle : 'in-world';
        draft.useArtPacks = values.useArtPacks !== false;
        draft.openingArt = values.openingArt === true;
        draft.autoArtSettings = autoArtOf(values.autoArt);
        draft.autoArt = Boolean(draft.autoArtSettings.backgrounds || draft.autoArtSettings.sprites);
        onUseArtPacksChange?.(draft.useArtPacks);
        syncGlobalControls();
    }

    function takeGlobals() {
        const values = savedSettings?.values;
        if (pendingGlobalSaves !== 1 || !values) return;
        useGlobals(values);
        refreshTerms();
    }

    function saveGlobalPref(patch, statusNode = null) {
        if (!api?.putSettings) return Promise.resolve();
        pendingGlobalSaves += 1;
        const run = async () => {
            try {
                if (!savedSettings && api.settings) savedSettings = await api.settings().catch(() => null);
                if (!savedSettings) return;
                savedSettings = await putSettingsPatch(api, savedSettings, patch);
                takeGlobals();
                if (statusNode) statusNode.textContent = '';
            } catch (failure) {
                if (failure?.data?.settings) {
                    savedSettings = failure.data.settings;
                    takeGlobals();
                }
                if (statusNode) statusNode.textContent = failure?.message || 'That setting could not be saved.';
            } finally {
                pendingGlobalSaves = Math.max(0, pendingGlobalSaves - 1);
            }
        };
        globalSave = globalSave.then(run, run);
        return globalSave;
    }

    // The global Chatroom setting, and any extra build characters not in this library.
    function roomTerms() {
        const room = card?.build?.chatroom;
        if (!draft.chatroom) return [];
        return [
            `Chatroom: on, ${roomStyleName()}. One more model call a turn.`,
            isRoomStyleMissing() ? 'The Chatroom style you picked was deleted, so new posts use In-World until you pick another.' : '',
            room?.left?.length ? `Not in your library, so not in the Chatroom: ${room.left.join(', ')}.` : '',
        ].filter(Boolean);
    }

    function linkedGm() {
        const gm = picker.current();
        const name = gm?.kind === 'custom' && gm.displayName?.normalize('NFKC').trim().toLowerCase();
        return card?.houseFaces?.find(person => person.id === gm?.id || person.name.toLowerCase() === name);
    }
    const extraCompanion = () => draft.gmInStory && !linkedGm();

    function refreshGmInStory() {
        const linked = linkedGm();
        inStory.disabled = Boolean(linked);
        inStory.checked = Boolean(linked) || draft.gmInStory;
        inStoryNote.textContent = linked?.id === 'mecha-kris'
            ? 'Mecha-Kris is already in this story.'
            : linked ? `${linked.name} is already in this story.` : gmStoryHelp;
        castPicker?.setAuthoredCompanion(draft.gmInStory && !linked);
    }

    function refreshTerms() {
        const companion = extraCompanion();
        const mainCount = (draft.castSelection?.starters || 0) + Number(companion);
        const crowd = kamige ? crowdNote(draft.castSelection?.count) : mainCount > 3
            ? `Large main cast (${mainCount} main characters): best with a state-of-the-art model and significantly raises prompt token cost. Three fight in battle while the rest wait at camp (swappable at act breaks).`
            : '';
        terms.replaceChildren(...[
            h('li', { text: `Scenario: ${card?.title || 'None chosen'}` }),
            ...(Array.isArray(card?.startingAllies) && card.startingAllies.length > 0
                ? [h('li', {
                    text: `Starting ${card.startingAllies.length === 1 ? 'ally' : 'allies'}: ${card.startingAllies.map(a => (a.about ? `${a.name} (${a.about})` : a.name)).join('; ')}`,
                })]
                : []),
            h('li', { text: `Difficulty: ${tierLabel(draft.tier, { kittyless })}` }),
            h('li', { text: `Length: ${lengthLabel(draft.length)}` }),
            h('li', { text: `Content level: ${INTENSITIES[draft.intensity]?.label || 'Mild'}` }),
            h('li', { text: card?.picks?.gm
                ? 'Game Master: chosen by the surprise'
                : `Game Master: ${picker.current()?.displayName || 'the house Game Master'}` }),
            companion ? h('li', { text: 'Your Game Master travels with you and can fall like anyone else.' }) : null,
            draft.personaMode === 'brief' ? h('li', { text: 'Write for me: Brief reactions. The Game Master can write short spoken lines and reactions for your character (choices and rules stay locked).' }) : null,
            draft.personaMode === 'full' ? h('li', { text: 'Write for me: Full character. The Game Master writes your dialogue, actions and thoughts until your next choice (choices and rules stay locked).' }) : null,
            draft.openingArt ? h('li', { text: 'Draw the first scene: queued in the background with Quick Image Gen.' }) : null,
            draft.autoArt ? h('li', { text: 'Auto art: fills missing backgrounds (up to 4 per story) and missing expression sprites (Library first, up to 3 new per turn) via Quick Image Gen.' }) : null,
            draft.loreBooks.length ? h('li', { text: `Lorebooks: ${draft.loreBooks.join(', ')} (read-only)` }) : null,
            draft.webSearch !== 'off' ? h('li', { text: `Web Search: ${WEB_SEARCH_LABELS[draft.webSearch] || 'Off'}` }) : null,
            ...roomTerms().map(text => h('li', { text })),
            draft.castSelection?.count > 0 ? h('li', {
                text: draft.castSelection.starters > 0
                    ? `Invited library cast: ${draft.castSelection.count} character${draft.castSelection.count === 1 ? '' : 's'} (${draft.castSelection.starters} main from turn 1, ${draft.castSelection.guests} guest${draft.castSelection.guests === 1 ? '' : 's'}; read-only snapshot).`
                    : draft.castSelection.count === 1
                        ? 'Invited library cast: 1 guest (read-only snapshot; rotates in automatically).'
                        : `Invited library cast: ${draft.castSelection.count} guests (read-only snapshot; rotates in automatically, with one prioritised guest).`,
            }) : null,
            crowd ? h('li', { class: 'bk-setup-large-cast-warn', text: crowd }) : null,
            h('li', { text: kamige?.saves ?? 'You can save once. Load that save as often as you like, even after the adventure ends. A roll already made stays the same.' }),
            h('li', { text: kamige?.rolls ?? 'Every roll is final. Rerolls follow the difficulty you chose.' }),
            h('li', { text: kamige?.ending ?? 'The ending is permanent. Play again starts a separate copy from the beginning or your saved checkpoint.' }),
            ...(kamige?.notes ?? []),
        ].filter(Boolean));
    }

    function refreshBegin() {
        const named = Boolean(personaPicker.current() || draft.name.trim());
        const ready = Boolean(!beginning && draft.scenarioId && named && draft.accepted);
        begin.disabled = !ready;
        begin.setAttribute('aria-disabled', String(!ready));
    }

    const nameInput = h('input', {
        type: 'text',
        class: 'text_pole bk-input',
        id: 'bk-setup-name',
        maxlength: '200',
        autocomplete: 'off',
        placeholder: 'A name for your character',
        oninput: event => {
            draft.name = event.target.value;
            refreshBegin();
        },
    });

    const archetypeControl = {};
    let archetypeField = null;
    const personaPicker = createPersonaPicker({
        personas,
        notes,
        api,
        onChange: (chosen, meta) => {
            nameField.hidden = Boolean(chosen);
            refreshBegin();
            advance.reveal(
                chosen ? [archetypeField, pagerNextButton] : [nameField, archetypeField],
                { origin: meta?.origin, key: 'character:persona' },
            );
        },
        onSuggest: id => archetypeControl.select?.(id),
    });
    const powersPanel = createPowersPanel({
        api,
        kittyless,
        signal,
        onSettings: openStoryteller,
        context: () => {
            const chosen = personaPicker.current();
            return {
                card,
                tier: draft.tier,
                persona: chosen ? { id: chosen.id, noteIds: chosen.noteIds, spriteChoice: chosen.spriteChoice, ...(chosen.campaignNotes ? { campaignNotes: chosen.campaignNotes } : {}) } : null,
                lore: draft.loreBooks.length ? { books: [...draft.loreBooks], pathfinder: draft.lorePathfinder } : null,
            };
        },
    });
    const nameField = h('label', { class: 'bk-field', for: 'bk-setup-name', hidden: Boolean(personaPicker.current()) }, [
        h('span', { class: 'bk-field-label', text: 'Name' }),
        nameInput,
    ]);

    const tick = h('input', {
        type: 'checkbox',
        id: 'bk-setup-accept',
        class: 'bk-accept-box',
        onchange: event => {
            draft.accepted = event.target.checked;
            refreshBegin();
            if (event.target.checked) {
                advance.reveal(begin, { origin: 'activate', key: 'terms:accept' });
            }
        },
    });

    const inStory = h('input', {
        type: 'checkbox',
        id: 'bk-setup-gm-story',
        class: 'bk-accept-box',
        onchange: event => {
            draft.gmInStory = event.target.checked;
            castPicker?.setAuthoredCompanion(extraCompanion());
            refreshTerms();
        },
    });
    const lorePathfinderBox = h('input', {
        type: 'checkbox', id: 'bk-setup-lore-pathfinder', class: 'bk-accept-box', checked: draft.lorePathfinder,
        onchange: () => { draft.lorePathfinder = lorePathfinderBox.checked; },
    });
    const lorePathfinderRow = h('label', { class: 'bk-accept bk-lore-pathfinder', for: 'bk-setup-lore-pathfinder', hidden: true }, [
        lorePathfinderBox,
        h('span', { text: lorebooks?.pathfinderAvailable ? 'Use Pawthfinder smart lore retrieval' : 'Use Pawthfinder when available (falls back to keyword scan)' }),
    ]);
    const lorePicker = availableBooks.length ? createLorebookPicker({
        books: availableBooks, max: maxLorebooks, idPrefix: 'bk-setup-lore', selected: draft.loreBooks,
        title: sectionTitle('Lorebooks (optional)'), footer: lorePathfinderRow, dataset: { bkLorePicker: 'true' },
        onChange: next => { draft.loreBooks = next; lorePathfinderRow.hidden = !next.length; refreshTerms(); },
    }) : null;
    const loreField = lorePicker?.element || null;
    if (lorePicker) lorePathfinderRow.hidden = !draft.loreBooks.length;

    const webControl = {};
    const webSaveStatus = h('p', { class: 'bk-quiet', role: 'status', 'aria-live': 'polite' });
    const webSearchNote = webStatus?.ready
        ? `Neconyan Web Search is ready (${webStatus.provider}). Applies across all Boxes & Kitties campaigns; persona details and private notes are never searched.`
        : 'Neconyan Web Search is currently off. Turn on a search provider in Neconyan settings to run live web lookups across Boxes & Kitties campaigns.';
    const webSearchField = h('div', {
        class: 'bk-field bk-web-search-picker',
        dataset: { bkWebSearchPicker: 'true', bkWebReady: webStatus?.ready ? 'true' : 'false' },
    }, [
        choiceGroup('webSearch', 'Web Search (optional)', WEB_SEARCH_MODES, draft.webSearch, (id, meta) => {
            draft.webSearch = id;
            refreshTerms();
            if (meta?.origin === 'activate') void saveGlobalPref({ webSearch: id }, webSaveStatus);
        }, webControl, h('p', { class: 'bk-quiet bk-web-status', text: webSearchNote })),
        webSaveStatus,
    ]);

    const levelControl = {};
    const levelField = h('div', { class: 'bk-field' }, [
        choiceGroup('levelling', 'Levelling', LEVELLING, draft.levels, id => { draft.levels = id; }, levelControl),
        h('p', { class: 'bk-quiet', text: 'You grow from milestones: each act you finish, a hard fight won, a mystery solved. The rules decide; the story shows it.' }),
    ]);

    // Global Chatroom setting across Boxes & Kitties campaigns.
    const roomSaveStatus = h('p', { class: 'bk-quiet', role: 'status', 'aria-live': 'polite' });
    const roomBox = h('input', {
        type: 'checkbox', id: 'bk-setup-chatroom', class: 'bk-accept-box',
        checked: draft.chatroom,
        onchange: () => {
            draft.chatroom = roomBox.checked;
            refreshTerms();
            void saveGlobalPref({ chatroomEnabled: draft.chatroom }, roomSaveStatus);
        },
    });
    const roomStyleSelect = h('select', {
        id: 'bk-setup-chatroom-style',
        class: 'bk-select bk-studio-style-select',
        'aria-label': 'Chatroom style',
        onchange: () => {
            if (!roomStyleSelect.value) return;
            draft.chatroomStyle = roomStyleSelect.value;
            refreshTerms();
            void saveGlobalPref({ chatroomStyle: draft.chatroomStyle }, roomSaveStatus);
        },
    });
    const roomStyleMissingNote = h('p', {
        class: 'bk-quiet',
        text: 'The Chatroom style you picked was deleted, so new posts use In-World until you pick another.',
        hidden: true,
    });
    const roomEditStyles = api ? editStylesButton('bk-btn bk-btn-ghost', () => ({
        api,
        current: draft.chatroomStyle,
        useLabel: 'Use this style',
        onUse: style => {
            draft.chatroomStyle = style;
            refreshTerms();
            void saveGlobalPref({ chatroomStyle: style }, roomSaveStatus);
        },
        onChange: async () => {
            const fresh = await Promise.resolve(api.settings?.()).catch(() => null);
            if (fresh?.values) {
                savedSettings = fresh;
                draft.chatroomStyle = typeof fresh.values.chatroomStyle === 'string' && fresh.values.chatroomStyle ? fresh.values.chatroomStyle : 'in-world';
                syncGlobalControls();
                refreshTerms();
            }
        },
    }), text => { roomSaveStatus.textContent = text; }) : null;
    const roomStyleRow = currentRoomStyles().length || api
        ? h('div', { class: 'bk-field' }, [
            h('label', { class: 'bk-field-label', for: 'bk-setup-chatroom-style', text: 'Chatroom style' }),
            h('div', { class: 'bk-studio-style-row' }, [roomStyleSelect, roomEditStyles].filter(Boolean)),
            roomStyleMissingNote,
        ])
        : null;
    syncGlobalControls = () => {
        webControl.select?.(draft.webSearch);
        roomBox.checked = draft.chatroom;
        useArtPacksInput.checked = draft.useArtPacks !== false;
        openingArtInput.checked = draft.openingArt === true;
        autoArtInput.checked = draft.autoArt === true;
        if (roomStyleRow) {
            const list = currentRoomStyles();
            const missing = isRoomStyleMissing();
            roomStyleSelect.replaceChildren(...styleOptions(list, missing));
            roomStyleSelect.value = missing ? '' : draft.chatroomStyle;
            roomStyleSelect.disabled = !list.length;
            roomStyleMissingNote.hidden = !missing;
        }
    };
    syncGlobalControls();
    const roomField = h('div', { class: 'bk-field' }, [
        h('label', { class: 'bk-accept', for: 'bk-setup-chatroom' }, [roomBox, h('span', { text: 'Turn on the Chatroom' })]),
        h('p', { class: 'bk-quiet', text: 'The people of your story react to each turn on a page of their own. One more model call a turn, and nothing they say changes the story. This setting applies across all Boxes & Kitties campaigns and can be changed anytime in the table menu or Table Studio.' }),
        roomStyleRow,
        roomSaveStatus,
    ].filter(Boolean));

    const viewsField = h('div', { class: 'bk-field bk-view-toggles' }, [
        sectionTitle('What the table shows'),
        h('p', { class: 'bk-quiet', text: 'Switch off any view you would rather not see. The rules stay the same.' }),
        h('div', { class: 'bk-view-toggle-list', role: 'group', 'aria-label': 'What the table shows' }, TRACKER_VIEWS.map(view => h('label', { class: 'bk-accept', for: `bk-setup-view-${view.id}` }, [
            h('input', {
                type: 'checkbox',
                id: `bk-setup-view-${view.id}`,
                class: 'bk-accept-box',
                checked: true,
                dataset: { bkView: view.id },
                onchange: event => { draft.views[view.id] = event.target.checked; },
            }),
            h('span', { text: view.label }),
        ]))),
    ]);

    const gmStoryHelp = 'They walk beside you and can lend a hand a few times. They get hurt, and they can die. They know only what you know.';
    const inStoryNote = h('p', { class: 'bk-quiet bk-gm-story-note', text: gmStoryHelp });
    const inStoryField = h('div', { class: 'bk-gm-story' }, [
        h('label', { class: 'bk-accept', for: 'bk-setup-gm-story' }, [
            inStory,
            h('span', { text: 'Put your Game Master in the story' }),
        ]),
        inStoryNote,
    ]);

    const writeForPlayerField = personaModeField({
        id: 'bk-setup-persona-mode',
        mode: draft.personaMode,
        note: 'Rolls and rules stay locked. You can switch this in Table Studio later.',
        onPick: next => {
            draft.personaMode = next;
            refreshTerms();
        },
    });

    begin.addEventListener('click', async () => {
        if (begin.disabled || !card) return;
        error.hidden = true;
        beginning = true;
        refreshBegin();
        // A sheet still compiling: the second press begins with the setting's own powers.
        if (!(await powersPanel.settle()) && !stockPowers) {
            stockPowers = true;
            error.textContent = 'Your powers are still being written. Wait for them, or press Begin again to start with the setting\'s own powers.';
            error.hidden = false;
            beginning = false;
            refreshBegin();
            return;
        }
        let castSelection;
        try {
            castSelection = await invitedCast();
        } catch (failure) {
            error.textContent = failure.message;
            error.hidden = false;
            beginning = false;
            refreshBegin();
            return;
        }
        const chosen = personaPicker.current();
        const body = {
            tier: draft.tier,
            length: draft.length,
            ...(draft.intensity ? { intensity: draft.intensity } : {}),
            character: { name: (chosen?.name || draft.name).trim().slice(0, 200), archetype: draft.archetype },
            ...(chosen ? { persona: { id: chosen.id, noteIds: chosen.noteIds, spriteChoice: chosen.spriteChoice, ...(chosen.campaignNotes ? { campaignNotes: chosen.campaignNotes } : {}) } } : {}),
            accept: true,
            ...(picker.current() ? { gm: picker.current().id } : {}),
            ...(draft.gmInStory ? { gmInStory: true } : {}),
            ...(card.storyGenders ? { storyGenders: storyGenders.get(card.id) } : {}),
            ...(simple() ? {} : { levels: draft.levels === 'off' ? { enabled: false } : { pace: draft.levels, ...(card.source === 'build' ? { startLevel: draft.startLevel } : {}) }, chatroom: draft.chatroom }),
            writeForPlayer: draft.personaMode !== 'off',
            personaMode: draft.personaMode,
            matchGmOutfitToGenre: Boolean(draft.matchGmOutfitToGenre),
            ...(draft.openingArt ? { openingArt: { background: true, gm: !/^(house|bundled)$/.test(picker.current()?.kind) } } : {}),
            ...(powersPanel.draftId() ? { powersDraftId: powersPanel.draftId(), powersRevision: powersPanel.revision() } : {}),
            ...(sheetEditor ? await sheetEditor.forBegin() : {}),
            castSelection,
            ...(draft.loreBooks.length ? { lore: { books: [...draft.loreBooks], pathfinder: draft.lorePathfinder } } : {}),
            webSearch: draft.webSearch,
            customPrompt: draft.customPrompt,
            prose: draft.prose,
            story: draft.story,
            tropeGuard: draft.tropeGuard,
            views: { ...draft.views },
        };
        try {
            await globalSave;
            if (api?.putSettings && savedSettings) {
                // Only the notes edited here; a failed save keeps Setup open with them.
                const cur = savedSettings.values || {};
                const patch = {};
                for (const key of ['artInstructions', 'customPrompt']) if (draft[key] !== opened[key] && draft[key] !== String(cur[key] || '')) patch[key] = draft[key];
                const polish = draft.prose?.polishMode;
                const gInline = draft.prose?.groundedInline === true;
                const gInlineText = typeof draft.prose?.groundedInlineText === 'string' ? draft.prose.groundedInlineText : '';
                const prosePatch = {};
                if (polish && polish !== opened.polishMode && polish !== (cur.prose?.polishMode || 'auto')) prosePatch.polishMode = polish;
                if (gInline !== opened.groundedInline && gInline !== (cur.prose?.groundedInline === true)) prosePatch.groundedInline = gInline;
                if (gInlineText !== opened.groundedInlineText && gInlineText !== String(cur.prose?.groundedInlineText ?? '')) prosePatch.groundedInlineText = gInlineText;
                if (Object.keys(prosePatch).length) patch.prose = prosePatch;
                if (Object.keys(patch).length) {
                    savedSettings = await putSettingsPatch(api, savedSettings, patch).catch(failure => {
                        if (failure?.data?.settings) savedSettings = failure.data.settings;
                        throw new Error(`Your notes were not saved: ${failure?.message || 'try again'}`);
                    });
                }
            }
            if (card.source === 'build') {
                if (!card.draftId) throw new Error('This build is not ready to play yet. Open it again from the Maker.');
                // A complete build's world is ready: no model writes it.
                progressCard.setActive(true);
                progressCard.setLabel(card.build?.missing ? progressText(null, true) : 'Setting the table...');
                await actions.beginSurprise(card.draftId, body, step => { progressCard.setLabel(progressText(step, true)); });
            } else if (card.source === 'bundled' || card.prebuilt) {
                progressCard.setActive(true);
                progressCard.setLabel('Setting the table...');
                await actions.begin({ scenarioId: draft.scenarioId, ...body });
            } else if (card.source === 'surprise') {
                progressCard.setActive(true);
                progressCard.setLabel(progressText(null));
                await actions.beginSurprise(card.draftId, body, step => { progressCard.setLabel(progressText(step)); });
            } else {
                progressCard.setActive(true);
                progressCard.setLabel(progressText(null));
                await actions.beginDraft(draft.scenarioId, body, step => { progressCard.setLabel(progressText(step)); });
            }
            progressCard.setActive(false);
        } catch (failure) {
            progressCard.setActive(false);
            error.textContent = failure?.message || 'The story could not begin. Try again.';
            error.hidden = false;
        } finally {
            beginning = false;
            refreshBegin();
        }
    });

    const promptPanel = createPromptPanel({
        hardRules: rules?.hardRules,
        kamige: Boolean(kamige),
        initialValue: draft.customPrompt,
        maxChars: rules?.customPromptMaxChars,
        inputId: 'bk-setup-custom-prompt',
        label: 'Custom narrator notes (optional)',
        description: 'Optional tone and pacing notes for this story. Frozen hard rules always take priority.',
        onChange: value => {
            draft.customPrompt = value;
            refreshTerms();
        },
    });
    const promptField = h('div', { class: 'bk-field bk-setup-prompt' }, [
        sectionTitle('Rules & narrator notes'),
        promptPanel.element,
    ]);

    const artInstructionsInput = h('textarea', {
        id: 'bk-setup-art-instructions',
        class: 'bk-input',
        rows: '2',
        maxlength: String(Number(rules?.artInstructionsMaxChars) || 240),
        placeholder: 'Optional global Quick Image Gen instructions (e.g. watercolour ink wash, warm candlelight)...',
        oninput: event => {
            draft.artInstructions = event.target.value;
        },
    });
    artInstructionsInput.value = draft.artInstructions;
    const artInstructionsField = h('div', { class: 'bk-field bk-setup-prompt' }, [
        sectionTitle('Image generation instructions (global)'),
        h('p', { class: 'bk-quiet', text: 'Shared across active campaigns for Quick Image Gen backgrounds and sprites.' }),
        artInstructionsInput,
    ]);

    async function saveSetupToneDefault(toneId, text) {
        if (!api?.putSettings) return {};
        return (await saveSetupGlobal({ toneInstructionDefaults: { [toneId]: text } }))?.values?.toneInstructionDefaults ?? {};
    }

    const storyPanel = createStoryControls({
        catalog: rules?.story ?? null,
        initial: draft.story,
        toneDefaults: savedSettings?.values?.toneInstructionDefaults ?? settings?.toneInstructionDefaults ?? {},
        mode: 'setup',
        idPrefix: 'bk-setup-story',
        onChange: next => {
            draft.story = next;
        },
        onSaveToneDefault: api?.putSettings ? saveSetupToneDefault : null,
    });
    const storyField = h('div', { class: 'bk-field bk-setup-story' }, [
        sectionTitle('Story & prose'),
        storyPanel.element,
    ]);

    async function saveSetupGlobal(patch) {
        savedSettings = await putSettingsPatch(api, savedSettings, patch).catch(failure => {
            savedSettings = failure.data?.settings ?? savedSettings;
            throw failure;
        });
        return savedSettings;
    }

    const prosePanel = createProseControls({
        initial: draft.prose,
        orchestration: settings?.orchestration || 'swift',
        compact: true,
        idPrefix: 'bk-setup-prose',
        proseDefaults: savedSettings?.proseDefaults ?? null,
        storyLanguage: savedSettings?.values?.storyLanguage ?? settings?.storyLanguage ?? null,
        globalAllowNames: savedSettings?.values?.globalAllowNames ?? settings?.globalAllowNames ?? [],
        onChange: next => {
            draft.prose = next;
        },
        onSaveGlobal: api?.putSettings ? saveSetupGlobal : null,
    });
    const proseField = h('div', { class: 'bk-field bk-setup-prose' }, [
        sectionTitle('Prose polish & banned names'),
        prosePanel.element,
    ]);

    const tropeGuardPanel = createTropeGuardControls({
        value: draft.tropeGuard,
        onChange: next => {
            draft.tropeGuard = next;
        },
    });
    const tropeGuardField = h('div', { class: 'bk-field bk-setup-trope-guard' }, [
        sectionTitle('Trope Guard (optional)'),
        tropeGuardPanel.node,
    ]);

    const perfField = h('div', { class: 'bk-field bk-setup-perf' }, [
        sectionTitle('Performance'),
        createPerfControl({ signal }).element,
    ]);

    function extraDrawer(title, key, content) {
        if (!content) return null;
        return h('details', { class: 'bk-setup-extra', dataset: { bkSetupExtra: key } }, [
            h('summary', { class: 'bk-setup-extra-summary' }, [
                h('span', { text: title }),
                icon('fa-chevron-down'),
            ]),
            h('div', { class: 'bk-setup-extra-body' }, [content]),
        ]);
    }

    const castPickerHost = h('div', { class: 'bk-setup-cast-host' });
    const castPickerBadge = h('span', { class: 'bk-setup-cast-badge', text: '' });
    let castPickerMounted = false;
    let castPicker = null;
    const castPickerDrawer = h('details', {
        class: 'bk-setup-extra bk-setup-cast-drawer',
        dataset: { bkSetupExtra: 'cast' },
        ontoggle: () => {
            if (!castPickerDrawer.open || castPickerMounted) return;
            castPickerMounted = true;
            import('../components/cast-picker.js').then(mod => {
                if (signal?.aborted) return;
                const pickerInstance = castPicker = mod.createCastPicker({
                    api,
                    signal,
                    hasAuthoredCompanion: extraCompanion(),
                    initialSelection: draft.castSelection?.id ?? null,
                    novel: Boolean(kamige),
                    written: () => kamige && card?.source === 'bundled',
                    onChange: next => {
                        if (castPicker !== pickerInstance) return;
                        // An emptied list keeps its id, so Play knows who was taken out.
                        draft.castSelection = { ...next, id: next.id || draft.castSelection?.id };
                        castPickerBadge.textContent = next && next.count > 0 ? `${next.count} selected` : '';
                        refreshTerms();
                    },
                });
                castPickerHost.replaceChildren(pickerInstance.element);
            }).catch(() => {
                castPickerMounted = false;
            });
        },
    }, [
        h('summary', { class: 'bk-setup-extra-summary' }, [
            h('span', { text: 'Invite characters from your library (optional)' }),
            castPickerBadge,
            icon('fa-chevron-down'),
        ]),
        h('div', { class: 'bk-setup-extra-body' }, [castPickerHost]),
    ]);
    /** Who is invited, once a choice still saving has landed. */
    async function invitedCast() {
        await castPicker?.saved();
        const { id, revision, manifestHash } = draft.castSelection ?? {};
        return id ? { id, revision, manifestHash } : undefined;
    }
    /** Another list takes over, and an open picker starts again from it. */
    function useCast(cast) {
        draft.castSelection = cast;
        castPickerBadge.textContent = cast?.count ? `${cast.count} selected` : '';
        castPickerMounted = false;
        castPicker = null;
        castPickerHost.replaceChildren();
        castPickerDrawer.dispatchEvent(new Event('toggle'));
    }
    const loreDrawer = extraDrawer('Lorebooks (optional)', 'lore', loreField);
    const docked = [loreDrawer, castPickerDrawer].filter(Boolean).map(node => [node, h('i', { hidden: true })]);
    function dock() {
        for (const [node, mark] of docked) {
            if (surprising && onStory) {
                if (!mark.parentNode) node.replaceWith(mark);
                srpSlot.append(node);
            } else mark.replaceWith(node);
        }
    }

    archetypeField = choiceGroup('archetype', 'Archetype', archetypes, draft.archetype, (id, meta) => {
        draft.archetype = id;
        advance.reveal([powersPanel.element, pagerNextButton], { origin: meta?.origin, key: 'character:archetype' });
    }, archetypeControl);

    // The 'Character sheet' step (plan 8.4) loads its editor the first time it opens.
    const sheetHost = h('div');
    let sheetEditor = null;
    async function openSheet() {
        if (!sheetEditor) {
            const { createSheetEditor } = await import('./sheet-editor.js');
            sheetEditor ??= createSheetEditor({
                api,
                context: () => {
                    const chosen = personaPicker.current();
                    return {
                        ensureDraft: () => powersPanel.ensureDraft(),
                        persona: chosen ? { id: chosen.id, noteIds: chosen.noteIds, ...(chosen.campaignNotes ? { campaignNotes: chosen.campaignNotes } : {}) } : null,
                        tier: draft.tier,
                        archetypeLabel: archetypes.find(item => item.id === draft.archetype)?.label,
                        powers: powersPanel.names(),
                    };
                },
            });
            sheetHost.replaceChildren(sheetEditor.element);
        }
        await sheetEditor.open();
    }

    const stepDefs = [
        {
            id: 'story',
            label: 'Story',
            nodes: [sectionTitle('Scenario'), gallery.element, storyGenderRows, useArtPacksRow, openingArtRow, autoArtRow, artPrompt],
        },
        {
            id: 'gm',
            label: 'Game Master',
            nodes: [
                picker.element,
                matchGmOutfitRow,
                inStoryField,
                writeForPlayerField,
                narratorField ? h('div', { class: 'bk-setup-storyteller' }, [
                    narratorField.element,
                    decisionField ? decisionField.element : null,
                    storytellerStatus,
                ].filter(Boolean)) : null,
            ].filter(Boolean),
        },
        {
            id: 'character',
            label: 'Character',
            nodes: [
                sectionTitle('Who are you playing?'),
                personaPicker.element,
                nameField,
                archetypeField,
                powersPanel.element,
                castPickerDrawer,
            ],
        },
        {
            id: 'sheet',
            label: 'Character sheet',
            nodes: [sheetHost],
        },
        {
            id: 'rules',
            label: 'Rules',
            nodes: [
                rulesHost,
                h('div', { class: 'bk-setup-extras' }, [
                    kamige ? extraDrawer('Kamige', 'kamige', kamige.element) : null,
                    extraDrawer('Story & prose', 'story', storyField),
                    extraDrawer('Prose, polish & banned names', 'prose', proseField),
                    extraDrawer('Trope Guard (optional)', 'trope-guard', tropeGuardField),
                    loreDrawer,
                    extraDrawer('Web Search (optional)', 'web', webSearchField),
                    simple() || kamige ? null : extraDrawer('Levelling', 'levels', levelField),
                    simple() ? null : extraDrawer('Chatroom (optional)', 'chatroom', roomField),
                    extraDrawer('What the table shows', 'views', viewsField),
                    extraDrawer('Rules & narrator notes', 'prompt', promptField),
                    extraDrawer('Image generation instructions', 'art-instructions', artInstructionsField),
                    extraDrawer('Performance', 'perf', perfField),
                ].filter(Boolean)),
            ],
        },
        {
            id: 'terms',
            label: 'Begin',
            nodes: [
                sectionTitle('The terms'),
                terms,
                h('label', { class: 'bk-accept', for: 'bk-setup-accept' }, [
                    tick,
                    h('span', { text: kamige?.accept ?? 'I understand this campaign cannot be rewound and its ending is permanent' }),
                ]),
                error,
                progress,
                h('div', { class: 'bk-setup-actions' }, [begin]),
            ],
        },
    ];

    const stepButtons = stepDefs.map((step, index) => h('button', {
        type: 'button',
        class: 'bk-wizard-step',
        dataset: { bkSetupStep: step.id, bkStepIndex: String(index) },
        'aria-current': index === 0 ? 'step' : 'false',
        onclick: () => wizardPager.go(index),
    }, [
        h('span', { class: 'bk-wizard-num', text: String(index + 1) }),
        h('span', { class: 'bk-wizard-label', text: step.label }),
    ]));

    const wizardSteps = h('nav', { class: 'bk-wizard-steps', 'aria-label': 'Setup steps' }, stepButtons);
    wizardPager = createPager({
        label: 'Setup steps',
        className: 'bk-setup-pager',
        lazy: false,
        showDots: false,
        prevLabel: 'Back',
        nextLabel: 'Next',
        bindKeys: false,
        items: stepDefs.map(step => ({
            key: step.id,
            kind: step.id,
            label: step.label,
            render: () => h('div', { class: 'bk-setup-step', dataset: { bkSetupStepPanel: step.id } }, step.nodes),
        })),
        onChange: index => {
            onStory = index === 0;
            dock();
            if (stepDefs[index]?.id === 'sheet') void openSheet();
            stepButtons.forEach((btn, idx) => btn.setAttribute('aria-current', idx === index ? 'step' : 'false'));
            advance.scrollStepTop(wizardSteps);
        },
    });

    setupBody = h('div', { class: 'bk-setup-body' }, [
        wizardSteps,
        wizardPager.element,
    ]);
    const editorHost = h('div', { class: 'bk-setup-body', hidden: true });
    let builder = null;

    function closeEditor() {
        editorHost.hidden = true;
        editorHost.replaceChildren();
        setupBody.hidden = false;
        gallery.element.scrollIntoView?.({ block: 'start' });
    }

    async function openEditor(scenario) {
        if (!api) return;
        const { renderScenarioEditor } = await import('./scenario-editor.js');
        const editor = renderScenarioEditor({
            scenario,
            genres,
            rules,
            api,
            activeProof,
            signal,
            onCancel: closeEditor,
            onSaved: async detail => {
                closeEditor();
                const saved = detail?.scenario;
                if (!saved?.id) return;
                await gallery.showMine(saved.id);
                gallery.setStatus(`${saved.title} was saved.`);
            },
        });
        editorHost.replaceChildren(editor);
        setupBody.hidden = true;
        editorHost.hidden = false;
        editorHost.scrollIntoView?.({ block: 'start' });
        editor.querySelector('[data-bk-scn-field="title"]')?.focus({ preventScroll: true });
    }

    // The Campaign Builder loads on first press and takes the wizard's place, like the editor.
    async function openBuilder(target) {
        const { openBuilder: open } = await import('../builder/index.js');
        const view = await open({
            api,
            target,
            gms: overview?.gms,
            genres,
            rules,
            personas,
            notes,
            lorebooks,
            settings: () => savedSettings,
            adoptSettings: next => {
                savedSettings = next;
                narratorField?.draw?.();
                decisionField?.draw?.();
            },
            signal,
            onClose: id => {
                builder = null;
                editorHost.hidden = true;
                editorHost.replaceChildren();
                setupBody.hidden = false;
                if (!playing) void gallery.showBuild(id);
            },
            // The bar's 'Play': the builder closes once the setup is ready.
            onPlay: id => {
                playing = true;
                return playBuild(id, () => view.bkBuilder.close()).finally(() => { playing = false; });
            },
        });
        builder = view.bkBuilder;
        editorHost.replaceChildren(view);
        setupBody.hidden = true;
        editorHost.hidden = false;
        editorHost.scrollIntoView?.({ block: 'start' });
        const focus = view.querySelector('.bk-bld-findings:not([hidden]) .bk-bld-rest') ?? view.querySelector('.bk-bld-tab[aria-selected="true"]');
        focus?.focus({ preventScroll: true });
    }

    // 'Make from a character': the card's choices take the wizard's place, then its build opens in the builder.
    async function openCardStory(card = null) {
        const [{ createCardStory }, { loadBuilderStyles }] = await Promise.all([import('./card-story.js'), import('../builder/index.js')]);
        await loadBuilderStyles();
        const { mode, custom } = savedSettings?.values?.storyLanguage ?? {};
        editorHost.replaceChildren(createCardStory({
            api,
            card,
            castGroups,
            kind: kamige ? 'kamige' : 'campaign',
            language: mode === 'custom' ? custom : mode === 'en-us' ? 'American English' : 'British English',
            signal,
            onMade: id => openBuilder({ id }),
            onClose: () => {
                editorHost.hidden = true;
                editorHost.replaceChildren();
                setupBody.hidden = false;
                section.querySelector('.bk-scn-from-card')?.focus({ preventScroll: true });
            },
        }));
        setupBody.hidden = true;
        editorHost.hidden = false;
        editorHost.scrollIntoView?.({ block: 'start' });
        editorHost.querySelector('.bk-bld-title')?.focus({ preventScroll: true });
    }

    // 'Play' on a campaign build (plan 1.9): the build becomes the scenario and
    // step 2 opens with its Party and Table choices, all still editable.
    let playing = false;
    async function playBuild(id, done = null) {
        await invitedCast();
        const [view, read, freshSettings] = await Promise.all([
            api.createDraft({ buildId: id, castSelectionId: draft.castSelection?.id || undefined }).catch(error => {
                if (error?.code === 'unknown_cast_selection') useCast(null);
                throw error;
            }),
            api.call('GET', `/builds/${id}`),
            api.settings ? api.settings().catch(() => null) : Promise.resolve(null),
        ]);
        if (freshSettings?.values) {
            savedSettings = freshSettings;
            useGlobals(freshSettings.values);
        }
        const made = view.draft;
        const setup = read?.build?.setup || {};
        const scenario = made.scenario || {};
        draft.tier = setup.tier || scenario.recommendedTier || draft.tier;
        draft.length = setup.length || scenario.length || draft.length;
        if (setup.gm) picker.select(setup.gm);
        inStory.checked = draft.gmInStory = setup.gmInStory === true;
        if (setup.persona?.id) personaPicker.select(setup.persona.id, setup.persona.noteIds);
        const books = setup.lore?.books || [];
        draft.loreBooks = availableBooks.map(book => book.name).filter(name => books.includes(name)).slice(0, maxLorebooks);
        draft.lorePathfinder = lorePathfinderBox.checked = setup.lore?.pathfinder !== false;
        lorePicker?.syncSelection(draft.loreBooks);
        lorePathfinderRow.hidden = draft.loreBooks.length === 0;
        const lv = setup.levels || {};
        levelControl.select?.(lv.enabled === false ? 'off' : lv.pace || 'standard');
        draft.startLevel = lv.startLevel || 1;
        useCast(made.build?.cast || null);
        const { focus, bonds } = read?.build?.brief?.kamige ?? {};
        pickScenario({ ...scenario, id, source: 'build', draftId: made.id, build: made.build, art: made.art, storyGenders: made.storyGenders, locks: {}, focus, bonds: focus !== 'mystery' || bonds === true });
        kamige?.show(card);
        done?.();
        wizardPager.go(made.storyGenders ? 0 : 1);
    }

    const previous = resume?.previous;
    const restoredBuild = previous?.build?.id === resume?.scenarioId && previous?.build;
    const selected = restoredBuild
        ? { ...previous.scenario, id: previous.build.id, source: 'build', draftId: previous.id, build: previous.build, art: previous.art, storyGenders: previous.storyGenders, locks: {}, focus: resume.focus, bonds: resume.bonds }
        : surpriseCardForDraft(previous) || gallery.current();
    pickScenario(selected);
    if (resume) {
        kamige?.show(card);
        if (resume.gm) picker.select(resume.gm);
        if (resume.persona?.id) personaPicker.select(resume.persona.id, resume.persona.noteIds);
        nameInput.value = draft.name = String(resume.name ?? '').slice(0, 200);
        draft.gmInStory = resume.gmInStory === true;
        if (archetypes.some(item => item.id === resume.archetype)) archetypeControl.select?.(resume.archetype);
        if (!card?.locks?.tier && tiers.some(item => item.id === resume.tier)) draft.tier = resume.tier;
        if (!card?.locks?.length && lengths.some(item => item.id === resume.length)) draft.length = resume.length;
        if (allowedIntensities().includes(resume.intensity)) draft.intensity = resume.intensity;
        if (restoredBuild) draft.startLevel = resume.startLevel;
        if (resume.cast?.id && Array.isArray(resume.cast.items)) {
            const { id, revision, manifestHash, items } = resume.cast;
            const starters = items.filter(item => item.role === 'starter').length;
            useCast({ id, revision, manifestHash, count: items.length, starters, guests: items.length - starters });
        }
        castPickerDrawer.open = resume.castOpen === true;
        refreshGmInStory();
        renderRules();
        refreshTerms();
        refreshBegin();
    }

    const section = h('section', { class: 'bk-setup', 'aria-label': kamige?.title ?? 'New game' }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            heading(kamige?.title ?? 'New game', 2, 'bk-heading bk-page-title'),
            actions.assetStudio ? button('Prepare cast & sprites', { iconName: 'fa-wand-magic-sparkles', className: 'bk-asset-studio-open', onclick: () => actions.assetStudio() }) : null,
        ]),
        ...recovery.map(text => h('p', { class: 'bk-setup-recovery', role: 'status', text })),
        setupBody,
        editorHost,
    ]);
    // `target` is a build to go back to, or { card } from the library.
    section.bkMake = target => (target?.card ? openCardStory(target.card) : openBuilder(target ? { id: target } : { kind: 'kamige' }));
    section.bkRestoreStep = () => {
        const step = stepDefs.findIndex(entry => entry.id === resume?.step);
        if (step > 0) wizardPager.go(step, { instant: true });
    };
    section.bkReadSetup = () => {
        const { scenarioId, name, gmInStory, archetype, tier, length, intensity, startLevel } = draft;
        const persona = personaPicker.current();
        return {
            scenarioId, name, gmInStory, archetype, tier, length, intensity, startLevel,
            storyGenders: storyGenders.get(scenarioId),
            gm: picker.current()?.id,
            persona: persona ? { id: persona.id, noteIds: persona.noteIds } : null,
            draftId: card?.draftId,
            focus: card?.focus,
            bonds: card?.bonds,
            castId: draft.castSelection?.id,
            castOpen: castPickerDrawer.open,
            step: wizardPager.current()?.key,
            inBuilder: Boolean(builder),
            builderId: builder?.state.build.id,
        };
    };
    section.bkRefreshArt = () => {
        const version = selectionVersion;
        const preserve = Boolean(card && (card.source === 'build' || card.source === 'surprise' || card.draftId));
        const keepId = preserve ? undefined : (card ? card.id : '');
        return Promise.all([
            api?.overview(),
            gallery.refresh(keepId, true, () => version === selectionVersion && !preserve),
        ]).then(([fresh]) => {
            picker.setGms(fresh?.gms);
            if (version !== selectionVersion) return;
            const refreshed = gallery.current();
            if (!preserve && card && keepId === card.id && refreshed && refreshed.id === card.id) {
                card = { ...card, ...refreshed };
                draft.scenarioId = card.id;
            }
            renderArtPrompt();
            renderGmOutfitHint();
        }).catch(() => {});
    };
    return section;
}
