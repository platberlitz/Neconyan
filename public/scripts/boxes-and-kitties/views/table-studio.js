import { POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { button, clear, h, icon, sectionTitle } from '../ui.js';
import { plaque } from '../components/plaque.js';
import { tray } from '../components/tray.js';
import { secondWinds } from '../components/sheet.js';
import { speechPill } from '../components/speech.js';
import { actSpeakPill, freeActionPill } from '../components/action-composer.js';
import { concurrencyField, storytellerField } from '../components/storyteller.js';
import { decisionPickerField } from '../components/decision-picker.js';
import { createPerfControl } from '../components/perf-control.js';
import { createPromptPanel } from '../components/prompt-panel.js';
import { createProseControls } from '../components/prose-controls.js';
import { createTropeGuardControls } from '../components/trope-guard-controls.js';
import { createLookEditor } from '../components/look-editor.js';
import { createDialogueColoursPanel } from '../components/dialogue-colours.js';
import { renderBubble } from '../components/bubble.js';
import { classifyBubbleToneDetail, isAutoComicEnabled } from '../shared/bubble-tone.js';
import {
    DEFAULT_DESKTOP_PRESET,
    DEFAULT_PHONE_PRESET,
    PRESET_LABELS,
    PRESET_SUMMARIES,
    UI_FIELDS,
    UI_GROUPS,
    UI_PRESETS,
    UI_PROFILE_LIMIT,
    UI_PROFILE_NAME_MAX,
    UI_SCHEMA,
    checkProfileName,
    isCustomised,
    lookStyleOf,
    overridesFor,
    presetForDevice,
    resetGroup,
    resolveUi,
    safeUi,
    stripLookStyle,
} from '../shared/ui-schema.js';

const SAVE_DELAY_MS = 400;

const GROUP_LABELS = Object.freeze({
    stage: 'Stage',
    type: 'Type',
    bubble: 'Bubbles',
    plaques: 'Plaques',
    widgets: 'Widgets',
    surface: 'Surface',
    battle: 'Battle',
});

const PRESET_NOTES = PRESET_SUMMARIES;
const PREVIEW_GMS = Object.freeze([
    {
        id: 'beau',
        name: 'Beau',
        sprite: 'img/boxes-and-kitties/core/gm-beau-neutral.webp',
        line: 'Rain needles the lantern quay, my lord. The gate guard squints up at the bell tower, hand on his whistle (´• ω •`)ゞ',
        lines: {
            normal: 'Rain needles the lantern quay, my lord. The gate guard squints up at the bell tower, hand on his whistle (´• ω •`)ゞ',
            exclaim: 'Watch out, my lord! The gate bell is about to ring!! (>_<)',
            question: 'Wait... did the ferryman just slip the lantern key into your coat?',
            whisper: '(Keep low behind the rain barrel, my lord... two guards just turned the corner.)',
        },
    },
    {
        id: 'bella',
        name: 'Bella',
        sprite: 'img/boxes-and-kitties/core/gm-bella-neutral.webp',
        line: 'Rain needles the lantern quay. The gate guard checks the bell tower and keeps his hand on the whistle. Two exits remain.',
        lines: {
            normal: 'Rain needles the lantern quay. The gate guard checks the bell tower and keeps his hand on the whistle. Two exits remain.',
            exclaim: 'Move now! The harbour chain is rising!',
            question: 'Which gate did the ferryman unlock before midnight?',
            whisper: '(Stay quiet. The guard stops for breath every six seconds.)',
        },
    },
    {
        id: 'mecha-kris',
        name: 'Mecha-Kris',
        sprite: 'api/boxes-and-kitties/art/asset/gm-mecha-kris-neutral',
        line: 'Rain on the lantern quay. The gate guard is watching the bell tower, hand on the whistle. Uh, do not sprint yet, man.',
        lines: {
            normal: 'Rain on the lantern quay. The gate guard is watching the bell tower, hand on the whistle. Uh, do not sprint yet, man.',
            exclaim: 'Whoa, duck!! That lantern hook just swung loose!',
            question: 'Wait, did that guard actually see us or is he just squinting at a seagull?',
            whisper: '(Psst... keep your boots off the wet planks, man.)',
        },
    },
]);

const PREVIEW_TONES = Object.freeze([
    { id: 'normal', label: 'Normal' },
    { id: 'exclaim', label: 'Shout !' },
    { id: 'question', label: 'Question ?' },
    { id: 'whisper', label: 'Whisper' },
]);

const FIELD_LABELS = Object.freeze({
    stage: {
        height: 'Scene height',
        fit: 'Picture fit',
        scrim: 'Caption shade',
        vignette: 'Vignette',
        spriteScale: 'Character size',
        spriteBias: 'Character side',
        spriteBaseline: 'Character baseline',
        portraitFrame: 'Portrait frame',
        ornaments: 'Ornaments',
        persona: 'Persona sprite',
        props: 'Stage props',
    },
    type: {
        font: 'Story face',
        size: 'Text size',
        lineHeight: 'Line spacing',
        measure: 'Line length',
        voiceStyling: 'Voice styling',
        flow: 'Reading flow',
    },
    bubble: {
        theme: 'Bubble style',
        autoComic: 'Match the line',
    },
    plaques: {
        layout: 'Choice layout',
        stakes: 'Stakes',
        seal: 'Seal',
        odds: 'Odds readout',
        diceTheatre: 'Dice theatre',
        speech: 'Spoken line control',
        freeAction: 'Own action control',
    },
    widgets: {
        vitals: 'Health and Resolve',
        secondWinds: 'Second Winds',
        clocks: 'Clocks',
        people: 'People',
        persona: 'Persona badge',
        sceneTags: 'Scene tags',
        rerollCounter: 'Reroll counter',
        statuses: 'Conditions',
    },
    surface: {
        tint: 'Page tint',
        tintStrength: 'Tint strength',
        density: 'Density',
        corners: 'Corners',
        shadow: 'Shadow',
        genreAtmosphere: 'Genre atmosphere',
        grain: 'Paper grain',
        motion: 'Stage animations',
    },
    battle: {
        layout: 'Battle layout',
        partyStrip: 'Party strip',
        report: 'Battle report',
        harm: 'Harm readout',
        deck: 'Deck grouping',
        enemies: 'Enemy display',
    },
});

const VALUE_LABELS = Object.freeze({
    'smart-centre': 'Smart centre',
    'storybook-serif': 'Storybook Serif',
    'crisp-sans': 'Crisp Sans',
    follow: 'Follow app',
    'exact-and-band': '64%, Hard',
    'band-only': 'Likely',
    'dice-formula': 'Roll 64 or under',
    'animated-die': 'Animated die',
    'crisp-stamp': 'Crisp stamp',
    'two-column': 'Two columns',
    tap: 'On tap',
    off: 'Off',
    exact: 'Exact numbers',
    bars: 'Bars only',
    list: 'One list',
    pages: 'Book pages',
    scroll: 'Classic scroll',
    storybook: 'Storybook',
    'classic-vn': 'Classic VN',
    'crisp-pill': 'Crisp Pill',
    'comic-manga': 'Comic / Manga',
    parchment: 'Parchment',
    auto: 'Auto',
    always: 'Always',
    show: 'Show',
    plain: 'Plain text',
    on: 'On',
});

const FIELD_NOTES = Object.freeze({
    'stage.persona': 'Auto shows your Persona sprite when you speak and beside the speaker where space fits. Always keeps it on stage when the layout allows. Off hides the stage figure and keeps your name badge.',
    'stage.props': 'Show safe HTML posters, letters, and clues on stage, or keep them as plain text.',
    'surface.motion': 'Follow device motion settings, or turn off stage and battle animations.',
    'type.flow': 'Book pages show one speaker per page. Classic scroll lists the whole story down one column.',
    'bubble.autoComic': 'Default on in Comic / Manga. Choose On to turn automatic shout, question, whisper, and thought cues on in any bubble style.',
    'widgets.rerollCounter': 'The reroll counter always stays in view or in the sheet.',
    'plaques.layout': 'Two columns apply on wide screens only.',
    'plaques.speech': 'Phones always keep the pill.',
    'plaques.freeAction': 'Always available. Phones use the Act or speak sheet; wide screens choose a pill or inline bar.',
    'plaques.odds': 'The ruling card always shows the exact target.',
    'battle.harm': 'Every intent, your Health and Guard, and who is down always stay in view.',
    'battle.partyStrip': 'On phones the party stays one tap away.',
});

const SAMPLE_CHOICES = Object.freeze([
    { id: 'sample-a', kind: 'act', text: 'Slip past the gate guard while the bell rings', skill: 'stealth', risk: 'moderate', chance: 64, band: 'hard', target: 64, stakes: ['harm'], reward: ['progress'] },
    { id: 'sample-b', kind: 'act', text: 'Ask the ferryman what he saw last night', skill: 'persuade', risk: 'low', chance: 82, band: 'easy', target: 82, stakes: ['time'], reward: ['info'] },
    { id: 'sample-c', kind: 'act', text: 'Climb the old bell tower in the rain', skill: 'athletics', risk: 'deadly', chance: 31, band: 'hard', target: 31, stakes: ['harm'], reward: ['loot'] },
]);

const SAMPLE_TURN = Object.freeze({ roll: 41, target: 64, skill: 'stealth', outcome: 'SUCCESS', effects: [] });

function valueLabel(value) {
    if (typeof value === 'boolean') return value ? 'On' : 'Off';
    if (VALUE_LABELS[value]) return VALUE_LABELS[value];
    const text = String(value).replace(/-/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function numberText(rule, value) {
    if (rule.words?.includes(value)) return valueLabel(value);
    return Number.isInteger(rule.step) ? String(value) : Number(value).toFixed(2);
}

export async function renderTableStudio({ api, look, webSearchStatus = null, campaignId = '', perf = 'rich', kittyless = false, signal, focus = '', actions }) {
    let current = look.get();
    let campaignOwn = Boolean(campaignId && current.campaignId === campaignId && current.campaignUi);
    let deviceOwn = Boolean(!campaignOwn && current.device);
    let ui = safeUi(campaignOwn ? current.campaignUi : (current.device ?? current.ui));
    let editDevice = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 768px)')?.matches ? 'phone' : 'desktop';
    let previewMode = 'dialogue';
    let previewGmId = 'beau';
    let previewTone = 'normal';
    let profiles = [];
    let saveTimer = 0;
    let dirty = false;
    let saving = Promise.resolve();
    let decisionRules = null;
    let decisionStatus = null;
    let rulesMeta = null;
    let storyteller = null;
    let activeCampaign = null;
    let activeSeq = 0;

    const status = h('p', { class: 'bk-quiet bk-studio-status', role: 'status', 'aria-live': 'polite' });
    const narrator = storytellerField({
        api,
        read: () => ({ revision: look.get().revision, values: look.get().values, storyteller }),
        adopt: saved => {
            look.adopt(saved);
            if (saved?.storyteller) storyteller = saved.storyteller;
            if (saved?.decisionStatus) decisionStatus = saved.decisionStatus;
            decisionPicker.draw();
        },
        say: text => say(text),
        id: 'bk-studio-storyteller',
    });
    const concurrency = concurrencyField({
        api,
        read: () => ({ revision: look.get().revision, values: look.get().values }),
        adopt: saved => look.adopt(saved),
        say: text => say(text),
        id: 'bk-studio-concurrency',
    });
    const decisionPicker = decisionPickerField({
        api,
        read: () => ({ revision: look.get().revision, values: look.get().values, storyteller, decisionStatus }),
        adopt: saved => {
            look.adopt(saved);
            if (saved?.storyteller) storyteller = saved.storyteller;
            if (saved?.decisionStatus) decisionStatus = saved.decisionStatus;
            narrator.draw();
        },
        decisionRules: () => decisionRules,
        say: text => say(text),
        beforeSave: () => flush(),
        id: 'bk-studio-decision',
    });
    const lookName = h('strong', { class: 'bk-studio-look-name' });
    const targetBar = h('div', { class: 'bk-studio-target', role: 'group', 'aria-label': 'Layout target device' });
    const presets = h('div', { class: 'bk-studio-presets', role: 'group', 'aria-label': 'Layout' });
    const surfaceGroups = h('div', { class: 'bk-studio-groups' });
    const stageTypeGroups = h('div', { class: 'bk-studio-groups' });
    const choicesGroups = h('div', { class: 'bk-studio-groups' });
    const looks = h('div', { class: 'bk-studio-looks' });
    const previewBox = h('div', { class: 'bk-studio-preview', 'aria-label': 'Preview', role: 'region' });
    const deviceSwitch = button('This device uses its own look', {
        iconName: 'fa-mobile-screen',
        className: 'bk-studio-device',
        'aria-pressed': deviceOwn ? 'true' : 'false',
        onclick: () => toggleDevice(),
    });
    const campaignSwitch = campaignId ? button('This adventure uses its own look', {
        iconName: 'fa-book-open',
        className: 'bk-studio-campaign-scope',
        'aria-pressed': campaignOwn ? 'true' : 'false',
        onclick: () => void toggleCampaignScope(),
    }) : null;
    const lookEditor = createLookEditor({
        style: lookStyleOf(ui),
        onChange: nextStyle => {
            const cleanBase = stripLookStyle(ui);
            const hasStyle = Boolean(nextStyle.enabled || nextStyle.css.trim());
            const nextUi = hasStyle ? { ...cleanBase, style: nextStyle } : cleanBase;
            if (nextStyle.enabled) look.safeBypass?.(false);
            apply(nextUi);
        },
        onSafeBypass: () => {
            look.safeBypass?.(true);
            syncStudioSafeButton();
            say('Custom CSS paused for this session.');
        },
        onResetCss: () => void resetCustomCss(),
    });
    const dialogueColours = createDialogueColoursPanel({
        getUi: () => ui,
        getValues: () => resolveUi(ui, { device: editDevice }),
        onDialogueField: (key, value) => change('dialogue', key, value),
        onPaletteChange: nextPalette => {
            const base = { ...ui };
            const hasValues = Boolean(nextPalette?.narratorColour || (Array.isArray(nextPalette?.custom) && nextPalette.custom.length));
            if (hasValues) base.dialoguePalette = nextPalette;
            else delete base.dialoguePalette;
            apply(base);
        },
        getLookState: () => look.get(),
        campaignId,
        saveSpeakerColours: (id, payload) => look.saveSpeakerColours?.(id, payload),
        onPreviewColours: data => {
            look.draw({ campaignColours: data });
            drawPreview();
        },
        say,
    });
    const studioSafeBtn = button('Safe look', {
        iconName: 'fa-shield-halved',
        className: 'bk-studio-safe-look-btn',
        hidden: !lookStyleOf(ui).enabled,
        onclick: () => void resetCustomCss(),
    });
    function syncStudioSafeButton() {
        const style = lookStyleOf(ui);
        const bypassed = Boolean(look.get()?.safeBypass);
        studioSafeBtn.hidden = !style.enabled || bypassed;
    }
    const fileInput = h('input', {
        type: 'file',
        accept: '.json,application/json',
        class: 'bk-studio-file',
        hidden: true,
        'aria-hidden': 'true',
        tabindex: '-1',
        onchange: event => void importFile(event.target.files?.[0]),
    });

    const perfControl = createPerfControl({
        signal,
        onChange: () => {
            look.draw({});
            render();
        },
    });
    const promptHost = h('div', { class: 'bk-studio-prompt-host' });
    const proseHost = h('div', { class: 'bk-studio-prose-host' });
    const tropeGuardHost = h('div', { class: 'bk-studio-trope-guard-host' });
    const personaVoiceHost = h('div', { class: 'bk-studio-persona-voice-host' });
    const artPacksHost = h('div', { class: 'bk-studio-art-packs-host' });
    const decisionHost = h('div', { class: 'bk-studio-decision-host' }, [decisionPicker.element]);

    const STUDIO_TABS = [
        { id: 'layout', label: 'Layout' },
        { id: 'table', label: 'Table' },
        { id: 'notes', label: 'Notes' },
        { id: 'stage-type', label: 'Stage & text' },
        { id: 'choices-widgets', label: 'Choices & widgets' },
        { id: 'looks', label: 'Saved looks' },
    ];
    let activeTab = focus === 'storyteller' ? 'table' : 'layout';
    const studioPanels = {
        layout: h('div', { class: 'bk-studio-panel', role: 'tabpanel', dataset: { bkStudioPanel: 'layout' } }, [
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'layout' } }, [
                h('div', { class: 'bk-studio-group-head' }, [
                    sectionTitle('Layout'),
                    button('Reset all', { iconName: 'fa-rotate-left', className: 'bk-studio-reset-all', onclick: () => void resetAll() }),
                ]),
                targetBar,
                presets,
                h('div', { class: 'bk-studio-scope-switches' }, [campaignSwitch, deviceSwitch].filter(Boolean)),
            ]),
            surfaceGroups,
        ]),
        table: h('div', { class: 'bk-studio-panel', role: 'tabpanel', dataset: { bkStudioPanel: 'table' } }, [
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'storyteller' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Storyteller')]),
                narrator.element,
                concurrency.element,
            ]),
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'persona-voice' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Persona voice')]),
                personaVoiceHost,
            ]),
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'art-packs' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Downloaded art')]),
                artPacksHost,
            ]),
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'decision' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Decision checks')]),
                decisionHost,
            ]),
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'performance' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Performance')]),
                perfControl.element,
            ]),
        ]),
        notes: h('div', { class: 'bk-studio-panel', role: 'tabpanel', dataset: { bkStudioPanel: 'notes' } }, [
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'prose' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Prose, polish and banned names')]),
                proseHost,
            ]),
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'trope-guard' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Trope Guard')]),
                tropeGuardHost,
            ]),
            h('section', { class: 'bk-studio-group', dataset: { bkGroup: 'prompt' } }, [
                h('div', { class: 'bk-studio-group-head' }, [sectionTitle('Rules & narrator notes')]),
                promptHost,
            ]),
        ]),
        'stage-type': h('div', { class: 'bk-studio-panel', role: 'tabpanel', dataset: { bkStudioPanel: 'stage-type' } }, [
            stageTypeGroups,
            dialogueColours.element,
        ]),
        'choices-widgets': h('div', { class: 'bk-studio-panel', role: 'tabpanel', dataset: { bkStudioPanel: 'choices-widgets' } }, [
            choicesGroups,
        ]),
        looks: h('div', { class: 'bk-studio-panel', role: 'tabpanel', dataset: { bkStudioPanel: 'looks' } }, [
            looks,
            lookEditor.element,
        ]),
    };
    const studioTabButtons = STUDIO_TABS.map(tabDef => h('button', {
        type: 'button',
        class: 'bk-gm-tab bk-studio-tab',
        role: 'tab',
        dataset: { bkStudioTab: tabDef.id },
        'aria-selected': String(tabDef.id === activeTab),
        onclick: () => setStudioTab(tabDef.id),
    }, [h('span', { text: tabDef.label })]));
    const studioTabBar = h('div', { class: 'bk-gm-tabs bk-studio-tabs', role: 'tablist', 'aria-label': 'Table Studio sections' }, studioTabButtons);

    function setStudioTab(id) {
        if (!studioPanels[id]) return;
        activeTab = id;
        for (const btn of studioTabButtons) btn.setAttribute('aria-selected', String(btn.dataset.bkStudioTab === id));
        for (const [key, panel] of Object.entries(studioPanels)) panel.hidden = key !== id;
        if (id === 'choices-widgets' && previewMode !== 'choices') {
            previewMode = 'choices';
            if (previewBox.childElementCount) drawPreview();
        }
    }
    setStudioTab(activeTab);

    const element = h('section', { class: 'bk-studio', 'aria-labelledby': 'bk-studio-title' }, [
        h('header', { class: 'bk-studio-top' }, [
            button('Back', { iconName: 'fa-arrow-left', className: 'bk-studio-back', onclick: () => leave() }),
            h('div', { class: 'bk-studio-heading' }, [
                h('h1', { id: 'bk-studio-title', class: 'bk-heading', text: 'Table Studio' }),
                lookName,
            ]),
            h('div', { class: 'bk-studio-top-actions' }, [
                studioSafeBtn,
                actions.assetStudio ? button('Sprite & Background Studio', { iconName: 'fa-wand-magic-sparkles', className: 'bk-asset-studio-open', onclick: () => actions.assetStudio() }) : null,
                actions.artPacks ? button('Art Packs', { iconName: 'fa-images', className: 'bk-art-open', onclick: () => actions.artPacks() }) : null,
            ]),
        ]),
        h('div', { class: 'bk-studio-body' }, [
            h('div', { class: 'bk-studio-preview-holder' }, [previewBox]),
            h('div', { class: 'bk-studio-controls' }, [
                status,
                studioTabBar,
                ...Object.values(studioPanels),
            ]),
        ]),
        fileInput,
    ]);

    function say(text) {
        status.textContent = text;
    }

    function drawn() {
        return look.get().drawn || { values: resolveUi(ui), capped: {} };
    }

    function withKeptStyle(base) {
        const next = { ...base };
        const style = lookStyleOf(ui);
        if (style.enabled || style.css) next.style = style;
        if (ui.dialoguePalette) next.dialoguePalette = ui.dialoguePalette;
        return next;
    }

    function apply(next, { save = true } = {}) {
        ui = safeUi(next);
        if (campaignOwn && campaignId) look.draw({ campaignId, campaignUi: ui });
        else if (deviceOwn) look.draw({ device: ui });
        else look.draw({ ui });
        render();
        if (save && (campaignOwn || !deviceOwn)) queueSave();
    }

    function activePresetFor(device = editDevice) {
        return presetForDevice(ui, device);
    }

    function change(group, key, value) {
        if (group === 'plaques') previewMode = 'choices';
        const preset = activePresetFor(editDevice);
        const values = resolveUi(ui, { device: editDevice });
        values[group] = { ...values[group], [key]: value };
        const nextOverrides = overridesFor(preset, values);
        if (editDevice === 'phone') {
            apply(withKeptStyle({
                schema: UI_SCHEMA,
                preset: ui.desktopPreset || ui.preset,
                desktopPreset: ui.desktopPreset || ui.preset,
                phonePreset: preset,
                profileId: null,
                overrides: ui.overrides || {},
                phoneOverrides: nextOverrides,
            }));
            return;
        }
        apply(withKeptStyle({
            schema: UI_SCHEMA,
            preset,
            desktopPreset: preset,
            phonePreset: ui.phonePreset || DEFAULT_PHONE_PRESET,
            profileId: null,
            overrides: nextOverrides,
            phoneOverrides: ui.phoneOverrides || {},
        }));
    }

    function pickPreset(id) {
        if (editDevice === 'phone') {
            apply(withKeptStyle({
                schema: UI_SCHEMA,
                preset: ui.desktopPreset || ui.preset,
                desktopPreset: ui.desktopPreset || ui.preset,
                phonePreset: id,
                profileId: null,
                overrides: ui.overrides || {},
                phoneOverrides: {},
            }));
            say(`Phone layout set to ${PRESET_LABELS[id]}.`);
            return;
        }
        apply(withKeptStyle({
            schema: UI_SCHEMA,
            preset: id,
            desktopPreset: id,
            phonePreset: ui.phonePreset || DEFAULT_PHONE_PRESET,
            profileId: null,
            overrides: {},
            phoneOverrides: ui.phoneOverrides || {},
        }));
        say(`Desktop layout set to ${PRESET_LABELS[id]}.`);
    }

    function copyTargetLayout() {
        const sourcePreset = activePresetFor(editDevice);
        const sourceOverrides = editDevice === 'phone' ? (ui.phoneOverrides || {}) : (ui.overrides || {});
        if (editDevice === 'phone') {
            apply(withKeptStyle({
                schema: UI_SCHEMA,
                preset: sourcePreset,
                desktopPreset: sourcePreset,
                phonePreset: sourcePreset,
                profileId: null,
                overrides: structuredClone(sourceOverrides),
                phoneOverrides: structuredClone(sourceOverrides),
            }));
            say(`Copied ${PRESET_LABELS[sourcePreset]} to Desktop.`);
            return;
        }
        apply(withKeptStyle({
            schema: UI_SCHEMA,
            preset: sourcePreset,
            desktopPreset: sourcePreset,
            phonePreset: sourcePreset,
            profileId: null,
            overrides: structuredClone(sourceOverrides),
            phoneOverrides: structuredClone(sourceOverrides),
        }));
        say(`Copied ${PRESET_LABELS[sourcePreset]} to Phone.`);
    }

    function queueSave() {
        window.clearTimeout(saveTimer);
        dirty = true;
        say('Saving...');
        saveTimer = window.setTimeout(() => {
            saveTimer = 0;
            dirty = false;
            saving = saving.then(() => save()).catch(() => undefined);
        }, SAVE_DELAY_MS);
    }

    async function save() {
        const state = look.get();
        dirty = false;
        try {
            if (campaignOwn && campaignId) {
                await api.putCampaignLook(campaignId, ui);
                look.setCampaignLook?.(campaignId, ui);
                say('Saved for this adventure.');
                return;
            }
            const settings = await api.putUi(state.revision, ui);
            look.adopt(settings);
            say('Saved.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                ui = safeUi(look.get().ui);
                render();
                say('Your look changed on another device. Showing the latest.');
                return;
            }
            say(error?.message || 'That look could not be saved.');
        }
    }

    async function flush() {
        if (saveTimer || dirty) {
            window.clearTimeout(saveTimer);
            saveTimer = 0;
            dirty = false;
            if (campaignOwn || !deviceOwn) saving = saving.then(() => save()).catch(() => undefined);
        }
        await saving;
    }

    async function setSpokenLore(next) {
        await flush();
        try {
            look.adopt(await api.putSettings(look.get().revision, { spokenLinesWakeLore: next }));
            say(next ? 'Spoken lines can wake lore entries.' : 'Spoken lines no longer wake lore entries.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                say('Your settings changed on another device. Showing the latest.');
            } else {
                say(error?.message || 'That setting could not be saved.');
            }
        }
        groupSections();
    }

    async function setWebSearch(next) {
        await flush();
        try {
            look.adopt(await api.putSettings(look.get().revision, { webSearch: next }));
            say(next === 'off' ? 'Default Web Search turned off.' : `Default Web Search set to ${next}.`);
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                say('Your settings changed on another device. Showing the latest.');
            } else {
                say(error?.message || 'That setting could not be saved.');
            }
        }
        groupSections();
    }

    function webSearchField() {
        const current = ['off', 'auto', 'always'].includes(look.get().values?.webSearch) ? look.get().values.webSearch : 'off';
        const ready = Boolean(webSearchStatus?.ready);
        const provider = webSearchStatus?.provider && webSearchStatus.provider !== 'off' ? webSearchStatus.provider : '';
        const note = ready
            ? `Neconyan Web Search is ready (${provider}). Used only when a campaign enables it; persona details are never searched.`
            : 'Neconyan Web Search is currently off. Configure a search provider in Neconyan settings to run live web lookups.';
        return h('div', {
            class: 'bk-studio-field',
            dataset: { bkField: 'webSearch.default', bkCapped: 'false', bkWebReady: ready ? 'true' : 'false' },
        }, [
            h('span', { class: 'bk-studio-label', text: 'Default campaign Web Search' }),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Default campaign Web Search' }, [
                { id: 'off', label: 'Off' },
                { id: 'auto', label: 'Auto' },
                { id: 'always', label: 'Always' },
            ].map(option => h('button', {
                type: 'button',
                class: 'bk-studio-segment',
                dataset: { bkValue: option.id },
                'aria-pressed': option.id === current ? 'true' : 'false',
                onclick: () => void setWebSearch(option.id),
                text: option.label,
            }))),
            h('p', { class: 'bk-quiet bk-studio-note bk-web-status', text: note }),
        ]);
    }

    function loreField() {
        const value = look.get().values?.spokenLinesWakeLore !== false;
        return h('div', { class: 'bk-studio-field', dataset: { bkField: 'lore.spokenLinesWakeLore', bkCapped: 'false' } }, [
            h('span', { class: 'bk-studio-label', text: 'Spoken lines can wake lore entries' }),
            h('button', {
                type: 'button',
                class: 'bk-studio-flag',
                role: 'switch',
                'aria-checked': value ? 'true' : 'false',
                'aria-label': 'Spoken lines can wake lore entries',
                onclick: () => void setSpokenLore(!value),
            }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { text: value ? 'On' : 'Off' })]),
            h('p', { class: 'bk-quiet bk-studio-note', text: 'A name you say aloud can bring up a lore entry. The line itself never goes into the lore.' }),
        ]);
    }

    async function leave() {
        await flush();
        actions.back?.();
    }

    async function toggleCampaignScope() {
        if (!campaignId) return;
        await flush();
        campaignOwn = !campaignOwn;
        if (campaignSwitch) campaignSwitch.setAttribute('aria-pressed', campaignOwn ? 'true' : 'false');
        try {
            if (campaignOwn) {
                await api.putCampaignLook(campaignId, ui);
                look.setCampaignLook?.(campaignId, ui);
                say('This adventure now keeps its own look.');
            } else {
                await api.putCampaignLook(campaignId, null);
                look.setCampaignLook?.(campaignId, null);
                const latest = look.get();
                deviceOwn = Boolean(latest.device);
                deviceSwitch.setAttribute('aria-pressed', deviceOwn ? 'true' : 'false');
                ui = safeUi(latest.device ?? latest.ui);
                say('This adventure follows your usual look again.');
            }
        } catch (error) {
            campaignOwn = !campaignOwn;
            if (campaignSwitch) campaignSwitch.setAttribute('aria-pressed', campaignOwn ? 'true' : 'false');
            say(error?.message || 'Could not update the adventure look.');
        }
        render();
    }

    async function resetCustomCss() {
        await flush();
        try {
            await look.resetCustomCss?.(campaignId);
            ui = stripLookStyle(ui);
            render();
            say('Custom CSS cleared. Safe look restored.');
        } catch (error) {
            say(error?.message || 'Could not reset custom CSS.');
        }
    }

    function toggleDevice() {
        if (campaignOwn) {
            say('Turn off the adventure-only look first to set a device look.');
            return;
        }
        deviceOwn = !deviceOwn;
        deviceSwitch.setAttribute('aria-pressed', deviceOwn ? 'true' : 'false');
        if (deviceOwn) {
            look.draw({ device: ui });
            say('This device now keeps its own look.');
        } else {
            look.draw({ device: null });
            ui = safeUi(look.get().ui);
            say('This device follows your account look again.');
        }
        render();
    }

    async function resetAll() {
        const defaultName = editDevice === 'phone' ? PRESET_LABELS[DEFAULT_PHONE_PRESET] : PRESET_LABELS[DEFAULT_DESKTOP_PRESET];
        const ok = await actions.confirm?.({
            title: 'Reset the whole look?',
            text: `Every group goes back to defaults (${defaultName} for ${editDevice === 'phone' ? 'Phone' : 'Desktop'}).`,
            ok: 'Reset',
        });
        if (ok === false) return;
        apply(resetGroup(ui, null));
        say('Look reset.');
    }

    function renderTargetBar() {
        clear(targetBar);
        const copyLabel = editDevice === 'phone' ? 'Copy to Desktop' : 'Copy to Phone';
        targetBar.append(
            h('div', { class: 'bk-studio-segments bk-studio-target-tabs', role: 'group', 'aria-label': 'Edit layout for', dataset: { bkPair: 'true' } }, [
                h('button', {
                    type: 'button',
                    class: 'bk-studio-segment bk-studio-target-btn',
                    dataset: { bkTarget: 'phone' },
                    'aria-pressed': editDevice === 'phone' ? 'true' : 'false',
                    onclick: () => { editDevice = 'phone'; render(); },
                }, [icon('fa-mobile-screen'), h('span', { text: 'Phone' })]),
                h('button', {
                    type: 'button',
                    class: 'bk-studio-segment bk-studio-target-btn',
                    dataset: { bkTarget: 'desktop' },
                    'aria-pressed': editDevice === 'desktop' ? 'true' : 'false',
                    onclick: () => { editDevice = 'desktop'; render(); },
                }, [icon('fa-desktop'), h('span', { text: 'Desktop' })]),
            ]),
            button(copyLabel, {
                iconName: 'fa-copy',
                className: 'bk-studio-copy-target',
                onclick: () => copyTargetLayout(),
            }),
        );
    }

    function presetWireframe(id) {
        return h('span', {
            class: 'bk-studio-wireframe',
            dataset: { bkWirePreset: id, bkWireDevice: editDevice },
            'aria-hidden': 'true',
        }, [
            h('span', { class: 'bk-wire-bg' }),
            h('span', { class: 'bk-wire-badge' }),
            h('span', { class: 'bk-wire-actor-b' }),
            h('span', { class: 'bk-wire-actor' }),
            h('span', { class: 'bk-wire-pips' }, [h('span'), h('span')]),
            h('span', { class: 'bk-wire-box' }, [
                h('span', { class: 'bk-wire-tag' }),
                h('span', { class: 'bk-wire-lines' }, [h('span'), h('span')]),
            ]),
            h('span', { class: 'bk-wire-dock' }),
        ]);
    }

    function presetButtons() {
        clear(presets);
        const activePreset = activePresetFor(editDevice);
        for (const id of UI_PRESETS) {
            presets.append(h('button', {
                type: 'button',
                class: 'bk-studio-preset',
                dataset: { bkPreset: id, bkTargetDevice: editDevice },
                'aria-pressed': activePreset === id ? 'true' : 'false',
                onclick: () => pickPreset(id),
            }, [
                presetWireframe(id),
                h('strong', { text: PRESET_LABELS[id] }),
                h('span', { class: 'bk-quiet', text: PRESET_NOTES[id] }),
            ]));
        }
    }

    function choiceField(group, key, rule, value) {
        return h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': FIELD_LABELS[group][key] }, rule.values.map(option => h('button', {
            type: 'button',
            class: 'bk-studio-segment',
            dataset: { bkValue: String(option) },
            'aria-pressed': option === value ? 'true' : 'false',
            onclick: () => change(group, key, option),
        }, [valueLabel(option)])));
    }

    function numberField(group, key, rule, value) {
        const word = rule.words?.includes(value);
        const output = h('output', { class: 'bk-studio-number', text: numberText(rule, value) });
        const slider = h('input', {
            type: 'range',
            class: 'bk-studio-range',
            min: String(rule.min),
            max: String(rule.max),
            step: String(rule.step),
            value: String(word ? rule.min : value),
            disabled: word,
            'aria-label': FIELD_LABELS[group][key],
            oninput: event => { output.textContent = numberText(rule, Number(event.target.value)); },
            onchange: event => change(group, key, Number(event.target.value)),
        });
        const parts = [slider, output];
        if (rule.words?.length) {
            parts.unshift(h('button', {
                type: 'button',
                class: 'bk-studio-segment bk-studio-word',
                'aria-pressed': word ? 'true' : 'false',
                onclick: () => change(group, key, word ? Math.round((rule.min + rule.max) / 2) : rule.words[0]),
            }, [valueLabel(rule.words[0])]));
        }
        return h('div', { class: 'bk-studio-slider' }, parts);
    }

    function flagField(group, key, value) {
        return h('button', {
            type: 'button',
            class: 'bk-studio-flag',
            role: 'switch',
            'aria-checked': value ? 'true' : 'false',
            'aria-label': FIELD_LABELS[group][key],
            onclick: () => change(group, key, !value),
        }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { text: value ? 'On' : 'Off' })]);
    }

    function field(group, key, rule, value, capped) {
        const id = `${group}.${key}`;
        const control = rule.kind === 'choice'
            ? choiceField(group, key, rule, value)
            : rule.kind === 'number' ? numberField(group, key, rule, value) : flagField(group, key, value);
        const note = capped[id] || FIELD_NOTES[id];
        return h('div', { class: 'bk-studio-field', dataset: { bkField: id, bkCapped: capped[id] ? 'true' : 'false' } }, [
            h('span', { class: 'bk-studio-label', text: FIELD_LABELS[group][key] }),
            control,
            note ? h('p', { class: 'bk-quiet bk-studio-note', text: note }) : null,
        ]);
    }

    function groupSections() {
        clear(surfaceGroups);
        clear(stageTypeGroups);
        clear(choicesGroups);
        const values = resolveUi(ui, { device: editDevice });
        const activeOverrides = editDevice === 'phone' ? (ui.phoneOverrides || {}) : (ui.overrides || {});
        const capped = drawn().capped || {};
        const groupHost = {
            surface: surfaceGroups,
            stage: stageTypeGroups,
            type: stageTypeGroups,
            bubble: stageTypeGroups,
            plaques: choicesGroups,
            widgets: choicesGroups,
            battle: choicesGroups,
        };
        for (const group of UI_GROUPS) {
            if (group === 'dialogue') continue;
            const changed = Object.keys(activeOverrides?.[group] || {}).length > 0;
            const host = groupHost[group] || choicesGroups;
            host.append(h('section', { class: 'bk-studio-group', dataset: { bkGroup: group } }, [
                h('div', { class: 'bk-studio-group-head' }, [
                    sectionTitle(GROUP_LABELS[group]),
                    button('Reset', {
                        iconName: 'fa-rotate-left',
                        className: 'bk-studio-reset',
                        disabled: !changed,
                        onclick: () => { apply(resetGroup(ui, group, editDevice)); say(`${GROUP_LABELS[group]} reset.`); },
                    }),
                ]),
                h('div', { class: 'bk-studio-fields' }, [
                    ...Object.entries(UI_FIELDS[group]).map(([key, rule]) => field(group, key, rule, values[group][key], capped)),
                    group === 'plaques' ? loreField() : null,
                    group === 'plaques' ? webSearchField() : null,
                ].filter(Boolean)),
            ]));
        }
        decisionPicker.draw();
    }

    function drawPreview() {
        const activePreset = activePresetFor(editDevice);
        const values = resolveUi(ui, { device: editDevice });
        const bubbleTheme = values.bubble?.theme || 'storybook';
        const autoComic = values.bubble?.autoComic || 'auto';
        const comicActive = isAutoComicEnabled({ theme: bubbleTheme, autoComic });
        const previewGm = PREVIEW_GMS.find(entry => entry.id === previewGmId) || PREVIEW_GMS[0];
        const sampleText = previewGm.lines?.[previewTone] || previewGm.line;
        const sampleTag = previewTone === 'whisper' ? 'aside' : 'say';
        const sampleTone = classifyBubbleToneDetail({
            kind: 'line',
            tag: sampleTag,
            role: 'gm',
            text: sampleText,
        });
        const previewTones = h('div', { class: 'bk-studio-segments bk-studio-preview-tones', role: 'group', 'aria-label': 'Preview line tone' }, PREVIEW_TONES.map(entry => h('button', {
            type: 'button',
            class: 'bk-studio-segment bk-studio-preview-mode',
            dataset: { bkPreviewTone: entry.id },
            'aria-pressed': previewTone === entry.id ? 'true' : 'false',
            onclick: () => { previewMode = 'dialogue'; previewTone = entry.id; drawPreview(); },
            text: entry.label,
        })));
        const previewBar = h('div', { class: 'bk-studio-preview-bar' }, [
            h('span', {
                class: 'bk-quiet bk-studio-preview-label',
                text: `${editDevice === 'phone' ? 'Phone' : 'Desktop'} · ${PRESET_LABELS[activePreset]}`,
            }),
            h('div', { class: 'bk-studio-preview-controls' }, [
                h('div', { class: 'bk-studio-segments bk-studio-preview-gms', role: 'group', 'aria-label': 'Preview Game Master' }, PREVIEW_GMS.map(entry => h('button', {
                    type: 'button',
                    class: 'bk-studio-segment bk-studio-preview-mode',
                    dataset: { bkPreviewGm: entry.id },
                    'aria-pressed': previewGm.id === entry.id ? 'true' : 'false',
                    onclick: () => { previewGmId = entry.id; drawPreview(); },
                    text: entry.name,
                }))),
                h('div', { class: 'bk-studio-segments bk-studio-preview-modes', role: 'group', 'aria-label': 'Preview page', dataset: { bkPair: 'true' } }, [
                    h('button', {
                        type: 'button',
                        class: 'bk-studio-segment bk-studio-preview-mode',
                        dataset: { bkPreviewToggle: 'dialogue' },
                        'aria-pressed': previewMode === 'dialogue' ? 'true' : 'false',
                        onclick: () => { previewMode = 'dialogue'; drawPreview(); },
                        text: 'Dialogue',
                    }),
                    h('button', {
                        type: 'button',
                        class: 'bk-studio-segment bk-studio-preview-mode',
                        dataset: { bkPreviewToggle: 'choices' },
                        'aria-pressed': previewMode === 'choices' ? 'true' : 'false',
                        onclick: () => { previewMode = 'choices'; drawPreview(); },
                        text: 'Choices',
                    }),
                ]),
            ]),
        ]);
        const actorImg = !kittyless
            ? h('img', {
                class: 'bk-studio-actor-img',
                src: previewGm.sprite,
                alt: '',
                'aria-hidden': 'true',
                decoding: 'async',
            })
            : null;
        const dialogueCard = renderBubble({
            kind: 'line',
            tag: sampleTag,
            role: 'gm',
            speakerId: `gm:${previewGm.id}`,
            speakerKey: `gm:${previewGm.id}`,
            speakerName: previewGm.name,
            roleLabel: 'Game Master',
            portraitUrl: previewGm.sprite,
            isCatArt: true,
            text: sampleText,
            quoteSpeech: true,
            tone: sampleTone.tone,
            toneMixed: sampleTone.mixed,
        }, {
            kittyless,
            bubbleTheme,
            autoComic: comicActive,
        });
        dialogueCard.classList.add('bk-studio-bubble');
        const previewActions = editDevice === 'phone'
            ? [
                actSpeakPill({ disabled: true, showSpeech: values.plaques.speech !== 'hidden' }),
                button('Reroll choices', { iconName: 'fa-rotate', className: 'bk-reroll', disabled: true }),
            ]
            : [
                values.plaques.freeAction === 'bar'
                    ? h('div', { class: 'bk-free-action-bar' }, [
                        h('span', { class: 'bk-free-action-input bk-quiet', text: 'Describe your own move...' }),
                    ])
                    : freeActionPill({ disabled: true }),
                values.plaques.speech === 'bar'
                    ? h('div', { class: 'bk-say-bar' }, [
                        h('span', { class: 'bk-say-input bk-quiet', text: 'Words your character says aloud' }),
                    ])
                    : (values.plaques.speech === 'hidden' ? null : speechPill({ disabled: true })),
                button('Reroll choices', { iconName: 'fa-rotate', className: 'bk-reroll', disabled: true }),
            ].filter(Boolean);
        const choicesCard = h('div', { class: 'bk-studio-choices-box' }, [
            h('p', { class: 'bk-choices-title', text: 'Your move' }),
            h('div', { class: 'bk-reroll-row' }, previewActions),
            h('div', { class: 'bk-plaques', role: 'group', 'aria-label': 'Sample choices' }, SAMPLE_CHOICES.map((choice, index) => {
                const node = plaque(choice, { state: 'rest' });
                node.dataset.bkChoiceIndex = String(index + 1);
                return node;
            })),
        ]);
        const partyPips = h('div', { class: 'bk-studio-party-pips', 'aria-hidden': 'true' }, [
            h('span', { class: 'bk-pip-tile' }, [
                h('span', { class: 'bk-pip-mono', text: 'P' }),
                h('span', { class: 'bk-pip-bar' }, [h('span', { class: 'bk-pip-fill', style: 'width: 78%' })]),
            ]),
            h('span', { class: 'bk-pip-tile' }, [
                h('span', { class: 'bk-pip-mono', text: 'B' }),
                h('span', { class: 'bk-pip-bar' }, [h('span', { class: 'bk-pip-fill', style: 'width: 100%' })]),
            ]),
        ]);
        const frame = h('div', {
            class: 'bk-studio-stage-frame bk-custom-look-scope',
            dataset: {
                bkLookScope: 'preview',
                bkPreviewDevice: editDevice,
                bkPreviewLayout: activePreset,
                bkPreviewMode: previewMode,
            },
        }, [
            h('div', { class: 'bk-studio-stage-scene' }, [
                h('div', { class: 'bk-stage-tint', 'aria-hidden': 'true' }),
                h('div', { class: 'bk-stage-plate bk-studio-scene-pill' }, [
                    h('h2', { class: 'bk-scene-title', text: 'The Lantern Quay' }),
                    h('p', { class: 'bk-scene-location', text: 'Harbour gate, after the last bell' }),
                ]),
                actorImg ? h('div', { class: 'bk-studio-stage-actor', 'aria-hidden': 'true' }, [actorImg]) : null,
                partyPips,
            ]),
            h('div', { class: 'bk-studio-stage-pane' }, [
                previewMode === 'dialogue' ? dialogueCard : choicesCard,
                h('div', { class: 'bk-studio-stage-pager', 'aria-hidden': 'true' }, [
                    h('span', { class: 'bk-quiet', text: previewMode === 'dialogue' ? 'Page 1 of 3' : 'Choices' }),
                    h('span', { class: 'bk-studio-stage-next', text: previewMode === 'dialogue' ? 'Next' : 'Log' }),
                ]),
            ]),
        ]);
        const next = h('div', {
            class: 'bk-studio-sample',
            dataset: {
                bkPreset: activePreset,
                bkFont: values.type.font,
                bkPreviewDevice: editDevice,
            },
        }, [
            previewBar,
            frame,
            previewTones,
            h('div', { class: 'bk-strip bk-studio-strip', 'aria-label': 'At a glance' }, [
                h('span', { class: 'bk-strip-vitals', dataset: { bkWidget: 'vitals', bkSurface: 'false' }, text: 'Health 9 of 12' }),
                h('span', { class: 'bk-strip-clock', dataset: { bkWidget: 'clocks', bkSurface: 'false' }, text: 'Doom 2 of 6' }),
                h('span', { class: 'bk-strip-reroll', dataset: { bkWidget: 'reroll-counter' }, text: '1 reroll left' }),
            ]),
            tray(SAMPLE_TURN),
            h('div', { class: 'bk-studio-sheet' }, [secondWinds({ secondWinds: 2 }, 'standard', { secondWinds: 3 })]),
        ]);
        clear(previewBox);
        previewBox.append(next);
    }

    async function loadProfiles() {
        try {
            const result = await api.uiProfiles();
            profiles = Array.isArray(result?.profiles) ? result.profiles : [];
        } catch (error) {
            if (error?.name !== 'AbortError') say(error?.message || 'Saved looks could not load.');
        }
    }

    async function askName(title, value = '') {
        const answer = await callGenericPopup(title, POPUP_TYPE.INPUT, value, { okButton: 'Save', cancelButton: 'Cancel', rows: 1 });
        if (typeof answer !== 'string') return null;
        try {
            return checkProfileName(answer);
        } catch (error) {
            say(error.message);
            return null;
        }
    }

    async function saveLook() {
        const name = await askName(`Name this look (up to ${UI_PROFILE_NAME_MAX} characters)`, PRESET_LABELS[activePresetFor(editDevice)]);
        if (!name) return;
        try {
            const result = await api.createUiProfile(name, ui);
            profiles = result.profiles || profiles;
            say(`Saved '${name}'.`);
            renderLooks();
        } catch (error) {
            say(error?.message || 'That look could not be saved.');
        }
    }

    async function useLook(profile) {
        try {
            const file = await api.uiProfile(profile.id);
            apply({ ...safeUi(file.ui), profileId: profile.id });
            say(`Using '${profile.name}'.`);
        } catch (error) {
            say(error?.message || 'That look could not load.');
        }
    }

    async function renameLook(profile) {
        const name = await askName('Rename this look', profile.name);
        if (!name) return;
        try {
            const result = await api.updateUiProfile(profile.id, { name });
            profiles = result.profiles || profiles;
            renderLooks();
            say(`Renamed to '${name}'.`);
        } catch (error) {
            say(error?.message || 'That look could not be renamed.');
        }
    }

    async function duplicateLook(profile) {
        try {
            const result = await api.duplicateUiProfile(profile.id);
            profiles = result.profiles || profiles;
            renderLooks();
            say(`Duplicated as '${result.profile?.name || 'copy'}'.`);
        } catch (error) {
            say(error?.message || 'That look could not be duplicated.');
        }
    }

    async function deleteLook(profile) {
        const ok = await actions.confirm?.({ title: `Delete '${profile.name}'?`, text: 'Your table keeps its current look.', ok: 'Delete' });
        if (ok === false) return;
        try {
            const result = await api.deleteUiProfile(profile.id);
            profiles = result.profiles || [];
            if (result.settings) look.adopt(result.settings);
            if (!deviceOwn) ui = safeUi(look.get().ui);
            render();
            say(`Deleted '${profile.name}'.`);
        } catch (error) {
            say(error?.message || 'That look could not be deleted.');
        }
    }

    async function importFile(file) {
        fileInput.value = '';
        if (!file) return;
        try {
            const text = await file.text();
            const result = await api.importUiProfile(JSON.parse(text));
            profiles = result.profiles || profiles;
            renderLooks();
            say(`Imported '${result.profile?.name || 'look'}'.`);
        } catch (error) {
            say(error instanceof SyntaxError ? 'That file is not a Boxes & Kitties look.' : error?.message || 'That look could not be imported.');
        }
    }

    function renderLooks() {
        clear(looks);
        const full = profiles.length >= UI_PROFILE_LIMIT;
        const list = profiles.length
            ? h('ul', { class: 'bk-studio-look-list' }, profiles.map(profile => h('li', { class: 'bk-studio-look', dataset: { bkProfile: profile.id, bkInUse: ui.profileId === profile.id ? 'true' : 'false' } }, [
                h('div', { class: 'bk-studio-look-text' }, [
                    h('strong', { text: profile.name }),
                    h('span', { class: 'bk-quiet', text: [PRESET_LABELS[profile.preset] || '', profile.hasCustomCss ? 'Custom CSS' : ''].filter(Boolean).join(' · ') }),
                ]),
                h('div', { class: 'bk-studio-look-actions' }, [
                    button('Use', { iconName: 'fa-check', className: 'bk-studio-use', onclick: () => void useLook(profile) }),
                    button('Duplicate', { iconName: 'fa-copy', className: 'bk-studio-duplicate', disabled: full, 'aria-label': `Duplicate ${profile.name}`, onclick: () => void duplicateLook(profile) }),
                    button('Rename', { iconName: 'fa-pen', className: 'bk-studio-rename', 'aria-label': `Rename ${profile.name}`, onclick: () => void renameLook(profile) }),
                    h('a', {
                        class: 'menu_button bk-button bk-studio-export',
                        href: api.uiProfileExportUrl(profile.id),
                        download: '',
                        'aria-label': `Export ${profile.name}`,
                    }, [icon('fa-file-export'), h('span', { text: 'Export' })]),
                    button('Delete', { iconName: 'fa-trash-can', className: 'bk-studio-delete', 'aria-label': `Delete ${profile.name}`, onclick: () => void deleteLook(profile) }),
                ]),
            ])))
            : h('p', { class: 'bk-quiet', text: 'No saved looks yet.' });
        looks.append(
            h('div', { class: 'bk-studio-group-head' }, [
                sectionTitle('Saved looks'),
                h('span', { class: 'bk-quiet bk-studio-count', text: `${profiles.length} of ${UI_PROFILE_LIMIT}` }),
            ]),
            list,
            h('div', { class: 'bk-studio-look-tools', dataset: { bkPair: 'true' } }, [
                button('Save this look', { variant: 'primary', iconName: 'fa-floppy-disk', className: 'bk-studio-save', disabled: full, onclick: () => void saveLook() }),
                button('Import a look', { iconName: 'fa-file-import', className: 'bk-studio-import', dataset: { bkPeer: 'true' }, disabled: full, onclick: () => fileInput.click() }),
            ]),
        );
        if (full) {
            looks.append(h('p', { class: 'bk-quiet', text: `You can keep ${UI_PROFILE_LIMIT} looks. Delete one to save another.` }));
        }
    }

    function render() {
        const activePreset = activePresetFor(editDevice);
        const name = PRESET_LABELS[activePreset] || PRESET_LABELS[DEFAULT_DESKTOP_PRESET];
        const tag = editDevice === 'phone' ? 'Phone' : 'Desktop';
        const scopeTag = campaignOwn ? 'Adventure · ' : (deviceOwn ? 'Device · ' : '');
        lookName.textContent = isCustomised(ui, editDevice) ? `${scopeTag}${tag}: ${name} (customised)` : `${scopeTag}${tag}: ${name}`;
        syncStudioSafeButton();
        lookEditor.setStyle(lookStyleOf(ui));
        renderTargetBar();
        presetButtons();
        groupSections();
        dialogueColours.refresh();
        drawPreview();
        renderLooks();
    }

    async function saveDefaultCustomPrompt(next) {
        await flush();
        try {
            const saved = await api.putSettings(look.get().revision, { customPrompt: String(next ?? '') });
            look.adopt(saved);
            say('Default narrator notes saved.');
            return 'Default narrator notes saved.';
        } catch (error) {
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                const retry = await api.putSettings(look.get().revision, { customPrompt: String(next ?? '') });
                look.adopt(retry);
                say('Default narrator notes saved.');
                return 'Default narrator notes saved.';
            }
            throw error;
        }
    }

    async function saveCampaignCustomPrompt(next) {
        if (!campaignId || !api.putTable) return saveDefaultCustomPrompt(next);
        const adoptCampaign = payload => {
            if (payload?.campaign) {
                activeCampaign = payload.campaign;
            } else if (payload?.state) {
                activeCampaign = { ...(activeCampaign || {}), state: payload.state };
            }
            const nextSeq = Number(payload?.seq ?? payload?.state?.seq ?? payload?.campaign?.state?.seq);
            if (Number.isFinite(nextSeq) && nextSeq > 0) activeSeq = nextSeq;
        };
        try {
            adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, customPrompt: String(next ?? '') }));
            say('Campaign narrator notes saved.');
            return 'Campaign narrator notes saved.';
        } catch (error) {
            if (error?.code === 'stale_seq') {
                adoptCampaign(await api.campaign(campaignId));
                adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, customPrompt: String(next ?? '') }));
                say('Campaign narrator notes saved.');
                return 'Campaign narrator notes saved.';
            }
            throw error;
        }
    }

    async function saveDefaultWriteForPlayer(next) {
        await flush();
        const enabled = Boolean(next);
        try {
            look.adopt(await api.putSettings(look.get().revision, { writeForPlayer: enabled }));
            say(enabled ? 'Default persona voice turned on for new campaigns.' : 'Default persona voice turned off.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                look.adopt(await api.putSettings(look.get().revision, { writeForPlayer: enabled }));
                say(enabled ? 'Default persona voice turned on for new campaigns.' : 'Default persona voice turned off.');
                return;
            }
            say(error?.message || 'That setting could not be saved.');
        }
    }

    async function saveCampaignWriteForPlayer(next) {
        if (!campaignId || !api.putTable) return saveDefaultWriteForPlayer(next);
        const enabled = Boolean(next);
        const adoptCampaign = payload => {
            if (payload?.campaign) {
                activeCampaign = payload.campaign;
            } else if (payload?.state) {
                activeCampaign = { ...(activeCampaign || {}), state: payload.state };
            }
            const nextSeq = Number(payload?.seq ?? payload?.state?.seq ?? payload?.campaign?.state?.seq);
            if (Number.isFinite(nextSeq) && nextSeq > 0) activeSeq = nextSeq;
        };
        try {
            adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, writeForPlayer: enabled }));
            say(enabled ? 'Game Master can write short persona lines from the next turn.' : 'Game Master will no longer write lines for your persona.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'stale_seq') {
                adoptCampaign(await api.campaign(campaignId));
                adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, writeForPlayer: enabled }));
                say(enabled ? 'Game Master can write short persona lines from the next turn.' : 'Game Master will no longer write lines for your persona.');
                return;
            }
            say(error?.message || 'That setting could not be saved.');
        }
    }

    function mountPersonaVoice(savedSettings) {
        const isCampaign = Boolean(activeCampaign && campaignId);
        const isSealed = isCampaign && activeCampaign.state?.status !== 'active';
        let current = isCampaign
            ? Boolean(activeCampaign.state?.table?.writeForPlayer)
            : Boolean(savedSettings?.values?.writeForPlayer ?? look.get().values?.writeForPlayer);
        const toggle = h('input', {
            type: 'checkbox',
            id: 'bk-studio-write-for-player',
            class: 'bk-accept-box',
            checked: current,
            disabled: isSealed,
            onchange: async event => {
                const next = Boolean(event.target.checked);
                toggle.disabled = true;
                try {
                    await (isCampaign ? saveCampaignWriteForPlayer(next) : saveDefaultWriteForPlayer(next));
                    current = next;
                } catch {
                    toggle.checked = current;
                } finally {
                    toggle.disabled = isSealed;
                }
            },
        });
        const noteText = isSealed
            ? 'This campaign is sealed in the archive. Persona voice can no longer be changed.'
            : (isCampaign
                ? 'Applies from the next turn and is noted in the Chronicle. Choices, rolls, damage and deaths stay locked to the rules.'
                : 'Default for new campaigns (off by default). Lets the Game Master write short spoken lines and small reactions for your character.');
        personaVoiceHost.replaceChildren(
            h('div', { class: 'bk-studio-field bk-studio-persona-voice' }, [
                h('label', { class: 'bk-accept', for: 'bk-studio-write-for-player' }, [
                    toggle,
                    h('span', { text: 'Game Master writes for your persona' }),
                ]),
                h('p', { class: 'bk-quiet bk-studio-note', text: noteText }),
            ]),
        );
    }

    async function saveDefaultUseArtPacks(next) {
        await flush();
        const enabled = Boolean(next);
        try {
            look.adopt(await api.putSettings(look.get().revision, { useArtPacks: enabled }));
            say(enabled ? 'Downloaded art will match new campaigns automatically.' : 'Downloaded art turned off for new campaigns.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                look.adopt(await api.putSettings(look.get().revision, { useArtPacks: enabled }));
                say(enabled ? 'Downloaded art will match new campaigns automatically.' : 'Downloaded art turned off for new campaigns.');
                return;
            }
            say(error?.message || 'That setting could not be saved.');
            throw error;
        }
    }

    async function saveCampaignUseArtPacks(next) {
        if (!campaignId || !api.putTable) return saveDefaultUseArtPacks(next);
        const enabled = Boolean(next);
        const adoptCampaign = payload => {
            if (payload?.campaign) {
                activeCampaign = payload.campaign;
            } else if (payload?.state) {
                activeCampaign = { ...(activeCampaign || {}), state: payload.state };
            }
            const nextSeq = Number(payload?.seq ?? payload?.state?.seq ?? payload?.campaign?.state?.seq);
            if (Number.isFinite(nextSeq) && nextSeq > 0) activeSeq = nextSeq;
        };
        try {
            adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, useArtPacks: enabled }));
            say(enabled ? 'Downloaded art packs enabled for this campaign.' : 'Downloaded art packs disabled for this campaign.');
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (error?.code === 'stale_seq') {
                adoptCampaign(await api.campaign(campaignId));
                adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, useArtPacks: enabled }));
                say(enabled ? 'Downloaded art packs enabled for this campaign.' : 'Downloaded art packs disabled for this campaign.');
                return;
            }
            say(error?.message || 'That setting could not be saved.');
            throw error;
        }
    }

    function mountArtPacks(savedSettings) {
        const isCampaign = Boolean(activeCampaign && campaignId);
        const isSealed = isCampaign && activeCampaign.state?.status !== 'active';
        let current = isCampaign
            ? (activeCampaign.state?.table?.useArtPacks !== false)
            : ((savedSettings?.values?.useArtPacks ?? look.get().values?.useArtPacks) !== false);
        const toggle = h('input', {
            type: 'checkbox',
            id: 'bk-studio-use-art-packs',
            class: 'bk-accept-box',
            checked: current,
            disabled: isSealed,
            onchange: async event => {
                const next = Boolean(event.target.checked);
                toggle.disabled = true;
                try {
                    await (isCampaign ? saveCampaignUseArtPacks(next) : saveDefaultUseArtPacks(next));
                    current = next;
                } catch {
                    toggle.checked = current;
                } finally {
                    toggle.disabled = isSealed;
                }
            },
        });
        const noteText = isSealed
            ? 'This campaign is sealed in the archive. Downloaded art can no longer be changed.'
            : (isCampaign
                ? 'Applies to this campaign. Automatically matches installed art packs to scenes, companions and foes; explicit Asset Studio choices stay intact.'
                : 'Default for new campaigns (on by default). Automatically matches installed art packs to scenes, companions and foes.');
        artPacksHost.replaceChildren(
            h('div', { class: 'bk-studio-field bk-studio-art-packs' }, [
                h('label', { class: 'bk-accept', for: 'bk-studio-use-art-packs' }, [
                    toggle,
                    h('span', { text: 'Use downloaded art' }),
                ]),
                h('p', { class: 'bk-quiet bk-studio-note', text: noteText }),
            ]),
        );
    }

    async function saveDefaultProse(next) {
        await flush();
        try {
            const saved = await api.putSettings(look.get().revision, { prose: next });
            look.adopt(saved);
            say('Default prose settings saved.');
            return 'Default prose settings saved.';
        } catch (error) {
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                const retry = await api.putSettings(look.get().revision, { prose: next });
                look.adopt(retry);
                say('Default prose settings saved.');
                return 'Default prose settings saved.';
            }
            throw error;
        }
    }

    async function saveCampaignProse(next) {
        if (!campaignId || !api.putTable) return saveDefaultProse(next);
        const adoptCampaign = payload => {
            if (payload?.campaign) {
                activeCampaign = payload.campaign;
            } else if (payload?.state) {
                activeCampaign = { ...(activeCampaign || {}), state: payload.state };
            }
            const nextSeq = Number(payload?.seq ?? payload?.state?.seq ?? payload?.campaign?.state?.seq);
            if (Number.isFinite(nextSeq) && nextSeq > 0) activeSeq = nextSeq;
        };
        try {
            adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, prose: next }));
            say('Campaign prose settings saved.');
            return 'Campaign prose settings saved.';
        } catch (error) {
            if (error?.code === 'stale_seq') {
                adoptCampaign(await api.campaign(campaignId));
                adoptCampaign(await api.putTable(campaignId, { seq: activeSeq, prose: next }));
                say('Campaign prose settings saved.');
                return 'Campaign prose settings saved.';
            }
            throw error;
        }
    }

    function mountProsePanel(savedSettings) {
        const isCampaign = Boolean(activeCampaign && campaignId);
        const isSealed = isCampaign && activeCampaign.state?.status !== 'active';
        const initial = isCampaign
            ? activeCampaign.state?.table?.prose
            : (savedSettings?.values?.prose ?? look.get().values?.prose);
        const orchestration = savedSettings?.values?.orchestration ?? look.get().values?.orchestration ?? 'swift';
        const panel = createProseControls({
            initial,
            orchestration,
            readOnly: isSealed,
            compact: false,
            idPrefix: 'bk-studio-prose',
            saveLabel: isCampaign ? 'Save campaign prose settings' : 'Save default prose settings',
            onSave: isCampaign ? saveCampaignProse : saveDefaultProse,
        });
        proseHost.replaceChildren(panel.element);
    }

    async function saveDefaultTropeGuard(next) {
        await flush();
        try {
            const saved = await api.putSettings(look.get().revision, { tropeGuard: next });
            look.adopt(saved);
            say('Default Trope Guard settings saved.');
            return saved?.values?.tropeGuard ?? next;
        } catch (error) {
            if (error?.code === 'settings_conflict' && error.data?.settings) {
                look.adopt(error.data.settings);
                const retry = await api.putSettings(look.get().revision, { tropeGuard: next });
                look.adopt(retry);
                say('Default Trope Guard settings saved.');
                return retry?.values?.tropeGuard ?? next;
            }
            throw error;
        }
    }

    async function saveCampaignTropeGuard(next) {
        if (!campaignId || !api.putTable) return saveDefaultTropeGuard(next);
        const adoptCampaign = payload => {
            if (payload?.campaign) {
                activeCampaign = payload.campaign;
            } else if (payload?.state) {
                activeCampaign = { ...(activeCampaign || {}), state: payload.state };
            }
            const nextSeq = Number(payload?.seq ?? payload?.state?.seq ?? payload?.campaign?.state?.seq);
            if (Number.isFinite(nextSeq) && nextSeq > 0) activeSeq = nextSeq;
        };
        try {
            const result = await api.putTable(campaignId, { seq: activeSeq, tropeGuard: next });
            adoptCampaign(result);
            say('Campaign Trope Guard settings saved.');
            return activeCampaign?.state?.table?.tropeGuard ?? next;
        } catch (error) {
            if (error?.code === 'stale_seq') {
                adoptCampaign(await api.campaign(campaignId));
                const retry = await api.putTable(campaignId, { seq: activeSeq, tropeGuard: next });
                adoptCampaign(retry);
                say('Campaign Trope Guard settings saved.');
                return activeCampaign?.state?.table?.tropeGuard ?? next;
            }
            throw error;
        }
    }

    function mountTropeGuardPanel(savedSettings) {
        const isCampaign = Boolean(activeCampaign && campaignId);
        const isSealed = isCampaign && activeCampaign.state?.status !== 'active';
        const initial = isCampaign
            ? activeCampaign.state?.table?.tropeGuard
            : (savedSettings?.values?.tropeGuard ?? look.get().values?.tropeGuard);
        const panel = createTropeGuardControls({
            value: initial,
            readOnly: isSealed,
            saveLabel: isCampaign ? 'Save campaign Trope Guard' : 'Save default Trope Guard',
            onSave: isCampaign ? saveCampaignTropeGuard : saveDefaultTropeGuard,
        });
        tropeGuardHost.replaceChildren(panel.node);
    }

    function mountPromptPanel(savedSettings) {
        const isCampaign = Boolean(activeCampaign && campaignId);
        const isSealed = isCampaign && activeCampaign.state?.status !== 'active';
        const initialValue = isCampaign
            ? String(activeCampaign.state?.table?.customPrompt ?? '')
            : String(savedSettings?.values?.customPrompt ?? look.get().values?.customPrompt ?? '');
        const panel = createPromptPanel({
            hardRules: rulesMeta?.hardRules,
            initialValue,
            maxChars: rulesMeta?.customPromptMaxChars,
            inputId: 'bk-custom-prompt-input',
            label: isCampaign ? 'Campaign narrator notes (optional)' : 'Default narrator notes (optional)',
            description: isCampaign
                ? 'Adjust tone, wording and pacing for this campaign. Frozen hard rules stay locked and cannot be changed.'
                : 'Default tone, wording and pacing notes for new campaigns. Frozen hard rules always take priority.',
            readOnly: isSealed,
            readOnlyReason: isSealed ? 'This campaign is sealed in the archive. Narrator notes can no longer be changed.' : '',
            saveLabel: isCampaign ? 'Save campaign notes' : 'Save default notes',
            onSave: isCampaign ? saveCampaignCustomPrompt : saveDefaultCustomPrompt,
            secondaryAction: isCampaign && !isSealed ? {
                label: 'Save as default',
                iconName: 'fa-bookmark',
                onClick: saveDefaultCustomPrompt,
            } : null,
        });
        promptHost.replaceChildren(panel.element);
    }

    signal?.addEventListener('abort', () => window.clearTimeout(saveTimer), { once: true });
    const [loadedRules, loadedSettings, loadedCampaign] = await Promise.all([
        Promise.resolve(api.rules?.()).catch(() => null),
        Promise.resolve(api.settings?.()).catch(() => null),
        campaignId ? Promise.resolve(api.campaign?.(campaignId)).catch(() => null) : Promise.resolve(null),
        loadProfiles(),
    ]);
    rulesMeta = loadedRules;
    decisionRules = loadedRules?.decision ?? null;
    storyteller = loadedSettings?.storyteller ?? null;
    decisionStatus = loadedSettings?.decisionStatus ?? null;
    activeCampaign = loadedCampaign?.campaign || loadedCampaign || null;
    activeSeq = Number(activeCampaign?.state?.seq) || 0;
    mountPersonaVoice(loadedSettings);
    mountArtPacks(loadedSettings);
    mountProsePanel(loadedSettings);
    mountTropeGuardPanel(loadedSettings);
    mountPromptPanel(loadedSettings);
    render();
    narrator.draw();
    concurrency.draw();
    decisionPicker.draw();
    if (focus === 'storyteller') {
        requestAnimationFrame(() => {
            narrator.element.scrollIntoView({ block: 'center' });
            narrator.focus();
        });
    }
    if (perf === 'lite' && ui.preset === 'storybook-folio' && !isCustomised(ui)) {
        say(`This device runs Boxes & Kitties in Lite. ${PRESET_LABELS['tactical-minimal']} is the lightest look.`);
    }
    element.dataset.bkKittyless = kittyless ? 'true' : 'false';
    return element;
}
