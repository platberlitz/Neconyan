import { button, clear, h, icon, sectionTitle } from '../ui.js';
import {
    DEFAULT_NARRATOR_COLOUR,
    DIALOGUE_THEME_NAMES as DIALOGUE_PALETTE_KEYS,
    MECHA_KRIS_DEFAULT_COLOUR,
    MECHA_KRIS_SPEAKER_KEY,
    contrastRatio,
    normalizeHexColour as normaliseHex,
    resolveSpeakerColours,
} from '../shared/dialogue-colours.js';

const PALETTE_LABELS = Object.freeze({
    pastel: 'Pastel',
    neon: 'Neon',
    earth: 'Earth',
    jewel: 'Jewel',
    muted: 'Muted',
    jade: 'Jade',
    forest: 'Forest',
    ocean: 'Ocean',
    sunset: 'Sunset',
    aurora: 'Aurora',
    warm: 'Warm',
    cool: 'Cool',
    berry: 'Berry',
    monochrome: 'Monochrome',
    protanopia: 'Protanopia-friendly',
    deuteranopia: 'Deuteranopia-friendly',
    tritanopia: 'Tritanopia-friendly',
    custom: 'Custom palette',
});

const MODE_OPTIONS = Object.freeze([
    ['off', 'Off'],
    ['names', 'Names'],
    ['speech', 'Speech'],
    ['both', 'Both'],
]);

const THEME_MODE_OPTIONS = Object.freeze([
    ['auto', 'Auto'],
    ['light', 'Light'],
    ['dark', 'Dark'],
]);

const ROLE_LABELS = Object.freeze({
    player: 'Player',
    gm: 'GM',
    party: 'Party',
    npc: 'NPC',
    narrator: 'Narrator',
});

const DEFAULT_STUDIO_SPEAKERS = Object.freeze([
    { key: 'pc', name: 'Pip', role: 'player' },
    { key: 'gm:beau', name: 'Beau', role: 'gm' },
    { key: 'gm:bella', name: 'Bella', role: 'gm' },
    { key: MECHA_KRIS_SPEAKER_KEY, name: 'Mecha-Kris', role: 'gm' },
]);

export function createDialogueColoursPanel({
    getUi,
    getValues,
    onDialogueField,
    onPaletteChange,
    getLookState,
    campaignId = null,
    saveSpeakerColours = null,
    onPreviewColours = null,
    say = () => {},
}) {
    const root = h('section', { class: 'bk-dialogue-panel', dataset: { bkDialoguePanel: 'true' } });
    let searchQuery = '';
    let localEntries = {};
    let busy = false;

    function currentEntries() {
        const lookState = getLookState?.() || {};
        if (campaignId && lookState.campaignColours?.campaignId === campaignId) {
            return { ...(lookState.campaignColours.entries || {}), ...localEntries };
        }
        return { ...localEntries };
    }

    function currentSpeakers() {
        const lookState = getLookState?.() || {};
        const list = Array.isArray(lookState.speakers) && lookState.speakers.length
            ? lookState.speakers
            : [...DEFAULT_STUDIO_SPEAKERS];
        const byKey = new Map(list.map(item => [item.key, item]));
        for (const fallback of DEFAULT_STUDIO_SPEAKERS) {
            if (!byKey.has(fallback.key)) byKey.set(fallback.key, fallback);
        }
        return [...byKey.values()];
    }

    function resolvedNow() {
        const lookState = getLookState?.() || {};
        const live = lookState.resolvedColours;
        const ui = getUi();
        const values = getValues();
        const surfaceHex = live?.surfaceHex || '#1e1c24';
        const isDarkSurface = live?.isDarkSurface ?? true;
        return resolveSpeakerColours({
            speakers: currentSpeakers(),
            storedEntries: currentEntries(),
            dialogue: values.dialogue,
            dialoguePalette: ui.dialoguePalette || {},
            surfaceHex,
            isDarkSurface,
        });
    }

    async function commitChanges(payload, notice) {
        if (busy) return;
        if (!campaignId || !saveSpeakerColours) {
            if (payload.resetAll) {
                if (payload.preserveLocked) {
                    const next = {};
                    for (const [key, entry] of Object.entries(localEntries)) {
                        if (entry?.locked) next[key] = entry;
                    }
                    localEntries = next;
                } else {
                    localEntries = {};
                }
            }
            for (const change of payload.changes || []) {
                if (change.baseColour === null && !change.locked && !change.keep) {
                    delete localEntries[change.key];
                } else {
                    const prev = localEntries[change.key] || {};
                    localEntries[change.key] = {
                        ...prev,
                        ...(change.baseColour !== undefined ? { baseColour: change.baseColour } : {}),
                        ...(change.locked !== undefined ? { locked: Boolean(change.locked) } : {}),
                        ...(change.keep !== undefined ? { keep: Boolean(change.keep) } : {}),
                        ...(change.name ? { name: change.name } : {}),
                    };
                }
            }
            onPreviewColours?.({ campaignId: null, revision: 0, entries: { ...localEntries } });
            say(notice || 'Updated preview dialogue colours.');
            render();
            return;
        }
        busy = true;
        try {
            const saved = await saveSpeakerColours(campaignId, payload);
            localEntries = { ...(saved?.entries || {}) };
            say(notice || 'Saved dialogue colours.');
        } catch (error) {
            say(error?.message || 'Could not save dialogue colours.');
        } finally {
            busy = false;
            render();
        }
    }

    function updatePalettePatch(patch) {
        const ui = getUi();
        const current = ui.dialoguePalette || {};
        onPaletteChange({
            narratorColour: patch.narratorColour !== undefined ? patch.narratorColour : current.narratorColour,
            custom: patch.custom !== undefined ? patch.custom : current.custom,
        });
    }

    function buildSpeakerRow(speaker, info) {
        const currentEntry = currentEntries()[speaker.key] || {};
        const locked = Boolean(info.locked || currentEntry.locked);
        const keep = Boolean(info.keep || currentEntry.keep);
        const displayHex = info.colour;
        const baseHex = info.baseColour || displayHex;
        const ratio = Number.isFinite(info.contrast) ? info.contrast : contrastRatio(displayHex, '#1e1c24');

        const picker = h('input', {
            type: 'color',
            class: 'bk-dialogue-color-input',
            value: baseHex,
            'aria-label': `Pick colour for ${speaker.name}`,
            onchange: event => {
                const hex = normaliseHex(event.target.value);
                if (!hex) return;
                void commitChanges({
                    changes: [{ key: speaker.key, name: speaker.name, baseColour: hex, keep: true, locked }],
                }, `Updated ${speaker.name} colour.`);
            },
        });

        const hexInput = h('input', {
            type: 'text',
            class: 'bk-dialogue-hex-input',
            value: baseHex,
            maxlength: 7,
            spellcheck: 'false',
            'aria-label': `Hex colour for ${speaker.name}`,
            onchange: event => {
                const hex = normaliseHex(event.target.value);
                if (!hex) {
                    event.target.value = baseHex;
                    say('Enter a 6-digit hex colour such as #4ade80.');
                    return;
                }
                void commitChanges({
                    changes: [{ key: speaker.key, name: speaker.name, baseColour: hex, keep: true, locked }],
                }, `Updated ${speaker.name} colour.`);
            },
        });

        const keepBtn = h('button', {
            type: 'button',
            class: 'bk-dialogue-chip',
            'aria-pressed': keep ? 'true' : 'false',
            title: 'Keep this colour when switching palettes',
            onclick: () => void commitChanges({
                changes: [{ key: speaker.key, name: speaker.name, baseColour: baseHex, keep: !keep, locked }],
            }, !keep ? `Kept ${speaker.name} colour.` : `Unkept ${speaker.name} colour.`),
        }, [h('span', { text: 'Keep' })]);

        const lockBtn = h('button', {
            type: 'button',
            class: 'bk-dialogue-chip',
            'aria-pressed': locked ? 'true' : 'false',
            title: 'Lock this colour against resets',
            onclick: () => void commitChanges({
                changes: [{ key: speaker.key, name: speaker.name, baseColour: baseHex, keep: !locked ? true : keep, locked: !locked }],
            }, !locked ? `Locked ${speaker.name} colour.` : `Unlocked ${speaker.name} colour.`),
        }, [icon(locked ? 'fa-lock' : 'fa-lock-open'), h('span', { text: locked ? 'Locked' : 'Lock' })]);

        const resetBtn = button('Reset', {
            className: 'bk-dialogue-reset-one',
            onclick: () => void commitChanges({
                changes: [{ key: speaker.key, name: speaker.name, baseColour: null, keep: false, locked: false }],
            }, speaker.key === MECHA_KRIS_SPEAKER_KEY
                ? `Reset Mecha-Kris to default (${MECHA_KRIS_DEFAULT_COLOUR}).`
                : `Reset ${speaker.name} to palette default.`),
        });

        const swatch = h('span', { class: 'bk-dialogue-swatch', 'aria-hidden': 'true' });
        swatch.style.setProperty('--bk-swatch', displayHex);

        const metaText = `${ROLE_LABELS[speaker.role] || 'Speaker'} · ${ratio.toFixed(1)}:1${info.adjusted ? ' · contrast-checked' : ''}`;
        return h('div', {
            class: 'bk-dialogue-row',
            dataset: { bkSpeakerRow: speaker.key },
        }, [
            h('div', { class: 'bk-dialogue-row-head' }, [
                swatch,
                h('div', { class: 'bk-dialogue-row-title' }, [
                    h('strong', { class: 'bk-dialogue-speaker-name', text: speaker.name }),
                    h('span', { class: 'bk-dialogue-speaker-meta', text: metaText }),
                ]),
            ]),
            h('div', { class: 'bk-dialogue-row-controls' }, [
                picker,
                hexInput,
                keepBtn,
                lockBtn,
                resetBtn,
            ]),
        ]);
    }

    function render() {
        const ui = getUi();
        const values = getValues();
        const dialogue = values.dialogue || {};
        const paletteConfig = ui.dialoguePalette || {};
        const resolved = resolvedNow();
        clear(root);

        root.append(
            sectionTitle('Dialogue colours', 'Colour speaker names and spoken dialogue per account and campaign, checked for contrast on dark and light surfaces.'),
        );

        const modeBar = h('div', { class: 'bk-studio-segments bk-dialogue-mode-bar', role: 'group', 'aria-label': 'Dialogue colour mode' },
            MODE_OPTIONS.map(([value, label]) => h('button', {
                type: 'button',
                class: 'bk-studio-segment',
                dataset: { bkDialogueModeOpt: value },
                'aria-pressed': dialogue.mode === value ? 'true' : 'false',
                onclick: () => onDialogueField('mode', value),
            }, [h('span', { text: label })])),
        );

        const paletteSelect = h('select', {
            class: 'bk-dialogue-select',
            'aria-label': 'Dialogue colour palette',
            onchange: event => onDialogueField('theme', event.target.value),
        }, DIALOGUE_PALETTE_KEYS.map(key => {
            const opt = h('option', { value: key, text: PALETTE_LABELS[key] || key });
            opt.selected = dialogue.theme === key;
            return opt;
        }));

        const themeModeBar = h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Palette lighting bias' },
            THEME_MODE_OPTIONS.map(([value, label]) => h('button', {
                type: 'button',
                class: 'bk-studio-segment',
                'aria-pressed': dialogue.themeMode === value ? 'true' : 'false',
                onclick: () => onDialogueField('themeMode', value),
            }, [h('span', { text: label })])),
        );

        const brightnessVal = Number.isFinite(Number(dialogue.brightness)) ? Number(dialogue.brightness) : 0;
        const brightnessSlider = h('input', {
            type: 'range',
            class: 'bk-studio-range bk-dialogue-slider',
            min: -100,
            max: 100,
            step: 5,
            value: brightnessVal,
            'aria-label': 'Dialogue colour brightness',
            oninput: event => onDialogueField('brightness', Number(event.target.value)),
        });

        const highlightToggle = h('button', {
            type: 'button',
            class: 'bk-studio-switch',
            'aria-pressed': dialogue.highlight ? 'true' : 'false',
            onclick: () => onDialogueField('highlight', !dialogue.highlight),
        }, [h('span', { text: 'Soft quote highlight' }), h('span', { class: 'bk-studio-switch-state', text: dialogue.highlight ? 'On' : 'Off' })]);

        const narratorToggle = h('button', {
            type: 'button',
            class: 'bk-studio-switch',
            'aria-pressed': dialogue.narrator ? 'true' : 'false',
            onclick: () => onDialogueField('narrator', !dialogue.narrator),
        }, [h('span', { text: 'Tint narration' }), h('span', { class: 'bk-studio-switch-state', text: dialogue.narrator ? 'On' : 'Off' })]);

        const narratorHex = normaliseHex(paletteConfig.narratorColour) || DEFAULT_NARRATOR_COLOUR;
        const narratorPicker = h('input', {
            type: 'color',
            class: 'bk-dialogue-color-input',
            value: narratorHex,
            'aria-label': 'Narrator dialogue colour',
            onchange: event => {
                const hex = normaliseHex(event.target.value);
                if (hex) updatePalettePatch({ narratorColour: hex });
            },
        });
        const narratorRow = h('div', { class: 'bk-dialogue-narrator-row' }, [
            narratorToggle,
            h('label', { class: 'bk-dialogue-inline-label' }, [
                h('span', { text: `Narrator (${resolved.narrator.contrast.toFixed(1)}:1)` }),
                narratorPicker,
            ]),
        ]);

        root.append(
            h('div', { class: 'bk-dialogue-controls' }, [
                h('div', { class: 'bk-dialogue-field' }, [h('span', { class: 'bk-dialogue-label', text: 'Apply colour to' }), modeBar]),
                h('div', { class: 'bk-dialogue-field' }, [h('span', { class: 'bk-dialogue-label', text: 'Palette' }), paletteSelect]),
                h('div', { class: 'bk-dialogue-field' }, [h('span', { class: 'bk-dialogue-label', text: 'Surface bias' }), themeModeBar]),
                h('div', { class: 'bk-dialogue-field' }, [
                    h('span', { class: 'bk-dialogue-label', text: `Brightness (${brightnessVal > 0 ? `+${brightnessVal}` : brightnessVal})` }),
                    brightnessSlider,
                ]),
                highlightToggle,
                narratorRow,
            ]),
        );

        if (dialogue.theme === 'custom') {
            const customList = Array.isArray(paletteConfig.custom) && paletteConfig.custom.length
                ? [...paletteConfig.custom]
                : ['#f59e0b', '#38bdf8', '#a78bfa', '#4ade80', '#fb7185', '#f97316', '#2dd4bf', '#e879f9'];
            const customRow = h('div', { class: 'bk-dialogue-custom-swatches' }, customList.map((hex, index) => h('input', {
                type: 'color',
                class: 'bk-dialogue-color-input',
                value: normaliseHex(hex) || '#f59e0b',
                'aria-label': `Custom palette slot ${index + 1}`,
                onchange: event => {
                    const nextHex = normaliseHex(event.target.value);
                    if (!nextHex) return;
                    const next = [...customList];
                    next[index] = nextHex;
                    updatePalettePatch({ custom: next });
                },
            })));
            root.append(h('div', { class: 'bk-dialogue-field' }, [
                h('span', { class: 'bk-dialogue-label', text: 'Custom 8-colour palette' }),
                customRow,
            ]));
        }

        const filterInput = h('input', {
            type: 'search',
            class: 'bk-dialogue-search',
            placeholder: 'Filter speakers (Beau, Mecha-Kris, Pip...)',
            value: searchQuery,
            'aria-label': 'Filter dialogue colour speakers',
            oninput: event => {
                searchQuery = String(event.target.value || '');
                renderList();
            },
        });

        const resetUnlockedBtn = button('Reset unlocked', {
            className: 'bk-dialogue-reset-btn',
            onclick: () => void commitChanges({ resetAll: true, preserveLocked: true }, 'Reset unlocked speaker colours.'),
        });
        const resetAllBtn = button('Reset all', {
            className: 'bk-dialogue-reset-btn',
            onclick: () => void commitChanges({ resetAll: true, preserveLocked: false }, 'Reset all speaker colours.'),
        });

        const listBox = h('div', { class: 'bk-dialogue-speaker-list' });
        const renderList = () => {
            clear(listBox);
            const q = searchQuery.trim().toLowerCase();
            const speakers = currentSpeakers().filter(item => !q
                || item.name.toLowerCase().includes(q)
                || item.key.toLowerCase().includes(q)
                || (ROLE_LABELS[item.role] || '').toLowerCase().includes(q));
            if (!speakers.length) {
                listBox.append(h('p', { class: 'bk-quiet', text: 'No speakers match that search.' }));
                return;
            }
            for (const speaker of speakers) {
                const info = resolved.speakers[speaker.key];
                if (info) listBox.append(buildSpeakerRow(speaker, info));
            }
        };
        renderList();

        root.append(
            h('div', { class: 'bk-dialogue-speakers-head' }, [
                filterInput,
                h('div', { class: 'bk-dialogue-bulk-actions' }, [resetUnlockedBtn, resetAllBtn]),
            ]),
        );
        if (!campaignId) {
            root.append(h('p', { class: 'bk-quiet bk-dialogue-scope-note', text: 'Previewing cast colours here. Open Table Studio inside a campaign to save per-speaker overrides for that adventure.' }));
        }
        root.append(listBox);
    }

    render();
    return {
        element: root,
        refresh: render,
    };
}
