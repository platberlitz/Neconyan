import { button, h, icon } from '../ui.js';

const FOCUS_IDS = ['none', 'everydayMagic', 'quiet', 'keepsakes', 'bargains', 'farce'];
const SWITCH_IDS = ['friction', 'warningSigns', 'callbacks'];
const TONE_IDS = ['comedy', 'angst', 'romance', 'fluff', 'melodrama', 'dryWit', 'grit', 'whimsy', 'darkHumour'];

const LENGTHS = [['concise', 'Concise', 100], ['standard', 'Standard', null], ['long', 'Long', 500], ['extended', 'Extended', 800], ['custom', 'Custom']];
const DEPTHS = [['standard', 'Standard', 0], ['rich', 'Rich', 12], ['extended', 'Extended', 20], ['custom', 'Custom']];
const CAMPAIGN_LENGTHS = [['short', 'Short', 16], ['standard', 'Standard', 30], ['long', 'Long', 48], ['epic', 'Epic', 72]];

function clean(text, max) {
    return String(text ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function whole(value, min, max) {
    const n = Number(value);
    return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function turnLengthText(targetWords, minExchanges) {
    const floor = minExchanges * 20;
    const words = targetWords ? Math.max(targetWords, floor) : floor;
    return [
        words ? `About ${words} words.` : 'The Game Master sets the length of each turn.',
        targetWords && floor > targetWords ? 'Raised to fit the exchanges.' : '',
        minExchanges ? `At least ${minExchanges} exchanges means ${minExchanges * 2} spoken lines.` : '',
    ].filter(Boolean).join(' ');
}

const PERSONA_MODES = [
    ['off', 'Off', 'Off: I write my own lines.'],
    ['brief', 'Brief reactions', 'Brief reactions: a short reply or gesture.'],
    ['full', 'Full character', 'Full character: write my dialogue, actions and thoughts until my next choice.'],
];

export function campaignLengthState(view) {
    const st = view?.state;
    if (!st) return null;
    return {
        current: st.length || view?.frozen?.length || 'standard',
        starting: view?.frozen?.length || null,
        canEdit: Boolean(st.canEditLength),
        pastTurnCap: Boolean(st.pastTurnCap),
        turn: Number(st.turn) || 0,
        turnCap: Number(st.limits?.turnCap ?? view?.frozen?.limits?.turnCap) || 30,
    };
}

export function personaModeOf(source) {
    if (PERSONA_MODES.some(m => m[0] === source?.personaMode)) return source.personaMode;
    return source?.writeForPlayer === true ? 'brief' : 'off';
}

export function personaModeField({ id, mode = 'off', disabled = false, note = '', onPick }) {
    let current = mode;
    const help = h('p', { class: 'bk-quiet bk-studio-note bk-story-focus-note' });
    const show = () => { help.textContent = [PERSONA_MODES.find(m => m[0] === select.value)?.[2], note].filter(Boolean).join(' '); };
    const select = h('select', {
        id,
        class: 'bk-select bk-story-select',
        disabled,
        dataset: { bkPersonaMode: 'true' },
        onchange: async () => {
            const next = select.value;
            show();
            select.disabled = true;
            try {
                await onPick?.(next);
                current = next;
            } catch {
                select.value = current;
                show();
            } finally {
                select.disabled = disabled;
            }
        },
    }, PERSONA_MODES.map(m => h('option', { value: m[0], text: m[1] })));
    select.value = current;
    show();
    return h('div', { class: 'bk-studio-field bk-story-focus-field bk-setup-persona-voice' }, [
        h('label', { class: 'bk-studio-label', for: id, text: 'Write for me' }),
        select,
        help,
    ]);
}

export function normaliseStoryUi(input, defaults = null) {
    const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
    const sw = (src.switches && typeof src.switches === 'object') ? src.switches : {};
    const tones = [];
    for (const id of Array.isArray(src.tones) ? src.tones : []) {
        if (TONE_IDS.includes(id) && !tones.includes(id) && tones.length < 2) tones.push(id);
    }
    const rawMap = src.toneInstructions && typeof src.toneInstructions === 'object'
        ? src.toneInstructions
        : (defaults && typeof defaults === 'object' ? defaults : {});
    const toneInstructions = {};
    for (const id of TONE_IDS) {
        const text = clean(rawMap[id], 320);
        if (text) toneInstructions[id] = text;
    }
    return {
        nsfwMode: Boolean(src.nsfwMode),
        goonerMode: Boolean(src.goonerMode),
        focus: FOCUS_IDS.includes(src.focus) ? src.focus : 'none',
        switches: {
            friction: Boolean(sw.friction),
            warningSigns: Boolean(sw.warningSigns),
            callbacks: Boolean(sw.callbacks),
        },
        tones,
        toneInstructions,
        note: clean(src.note, 160),
        targetWords: whole(src.targetWords, 80, 1600),
        minExchanges: whole(src.minExchanges, 0, 30) ?? 0,
        styledObjects: src.styledObjects !== false,
        dialogueReplies: src.dialogueReplies === 'quick' ? 'quick' : 'written',
    };
}

function cloneStory(v) {
    return { ...v, switches: { ...v.switches }, tones: [...v.tones], toneInstructions: { ...v.toneInstructions } };
}

const wireStory = v => ({ ...cloneStory(v), toneInstructions: Object.fromEntries(TONE_IDS.map(id => [id, v.toneInstructions[id] || null])) });

export function createStoryControls({
    catalog = null,
    initial = null,
    toneDefaults = null,
    mode = 'campaign',
    readOnly = false,
    lengthOnly = false,
    idPrefix = 'bk-story',
    campaignLength = null,
    onChange = null,
    onSaveCampaign = null,
    onSaveToneDefault = null,
} = {}) {
    const focuses = Array.isArray(catalog?.focuses) ? catalog.focuses : FOCUS_IDS.map(id => ({ id, label: id, summary: '' }));
    const switches = Array.isArray(catalog?.switches) ? catalog.switches : SWITCH_IDS.map(id => ({ id, label: id, summary: '' }));
    const tones = Array.isArray(catalog?.tones) ? catalog.tones : TONE_IDS.map(id => ({ id, label: id, subtitle: '', defaultInstruction: '' }));
    const toneById = Object.fromEntries(tones.map(t => [t.id, t]));
    const focusById = Object.fromEntries(focuses.map(f => [f.id, f]));
    const maxTone = Number(catalog?.limits?.toneInstructionChars) || 320;
    const maxNote = Number(catalog?.limits?.toneNoteChars) || 160;
    const isDefaultsOnly = mode === 'defaults';
    const isCampaign = mode === 'campaign';
    const savesStory = isCampaign && typeof onSaveCampaign === 'function';

    let savedDefaults = {};
    for (const id of TONE_IDS) {
        const t = clean(toneDefaults?.[id], maxTone);
        if (t && t !== toneById[id]?.defaultInstruction) savedDefaults[id] = t;
    }
    let value = normaliseStoryUi(initial, mode === 'setup' ? savedDefaults : null);
    let selectedTone = value.tones[0] || tones[0]?.id || 'comedy';
    let saved = value;
    let waiting = 0;
    let savingDefault = false;
    let queue = Promise.resolve();

    const status = h('p', { class: 'bk-quiet bk-studio-note bk-story-status', role: 'status', 'aria-live': 'polite' });

    function builtIn(id) {
        return String(toneById[id]?.defaultInstruction || '');
    }

    function effectiveText(id) {
        if (isDefaultsOnly) return savedDefaults[id] || builtIn(id);
        return value.toneInstructions[id] || builtIn(id);
    }

    // A press made while a save is on its way waits for it rather than being lost.
    // Once nothing waits, the controls go back to what was saved, whichever save failed.
    function enqueue(run) {
        waiting += 1;
        lock(true);
        const save = async () => {
            try {
                await run();
            } finally {
                waiting -= 1;
                if (!waiting) {
                    lock(false);
                    if (unsaved()) restore();
                }
            }
        };
        return queue = (waiting > 1 ? queue.then(save) : save()).catch(console.error);
    }

    const unsaved = () => savesStory && value !== saved;

    async function persistCampaign(next, notice = 'Saved for this story; applies from the next turn.') {
        value = normaliseStoryUi(next);
        syncUi();
        onChange?.(cloneStory(value));
        if (!savesStory) return;
        return enqueue(async () => {
            status.textContent = 'Saving...';
            try {
                status.textContent = await saveStory() || notice;
            } catch (error) {
                status.textContent = error?.message || 'Story settings could not be saved.';
            }
        });
    }

    async function saveStory() {
        const sent = value;
        const msg = await onSaveCampaign(wireStory(sent));
        saved = sent;
        return msg;
    }

    function restore() {
        value = saved;
        syncUi();
        onChange?.(cloneStory(value));
    }

    function lock(on) {
        editToneSelect.disabled = on;
        toneTextarea.disabled = on || (readOnly && !isDefaultsOnly);
    }

    function makeSwitch(key, label, noteText) {
        const btn = h('button', {
            type: 'button',
            id: `${idPrefix}-${key}`,
            class: 'bk-studio-flag bk-story-flag',
            role: 'switch',
            dataset: { bkStoryToggle: key },
            disabled: readOnly,
            onclick: () => {
                void persistCampaign({ ...value, [key]: !value[key] });
            },
        }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-story-flag-state' })]);
        return {
            btn,
            node: h('div', { class: 'bk-studio-field bk-story-mode-field', dataset: { bkField: `story.${key}` } }, [
                h('label', { class: 'bk-studio-label', for: `${idPrefix}-${key}`, text: label }),
                btn,
                h('p', { class: 'bk-quiet bk-studio-note', text: noteText }),
            ]),
        };
    }

    const nsfwControl = makeSwitch('nsfwMode', 'NSFW Mode', 'Explicit adult prose once intimacy begins. Guides choices too; off on new campaigns.');
    const goonerControl = makeSwitch('goonerMode', 'Gooner Mode', 'Over-the-top erotic comedy immediately. Independent of NSFW Mode; off on new campaigns.');

    const focusSelect = h('select', {
        id: `${idPrefix}-focus`,
        class: 'bk-select bk-story-select',
        dataset: { bkStoryFocus: 'true' },
        disabled: readOnly,
        onchange: event => {
            if (readOnly) return;
            void persistCampaign({ ...value, focus: event.target.value });
        },
    }, focuses.map(f => h('option', { value: f.id, text: f.label })));
    const focusSummary = h('p', { class: 'bk-quiet bk-studio-note bk-story-focus-note' });

    function pace(key, label, presets, customLabel, min, max, unset) {
        const preset = v => (presets.find(p => p[2] === v) || presets[presets.length - 1])[0];
        const read = () => whole(Math.round(number.value), min, max);
        const number = h('input', {
            type: 'number',
            id: `${idPrefix}-${key}-custom`,
            class: 'bk-input bk-story-note-input',
            min: String(min),
            max: String(max),
            inputmode: 'numeric',
            dataset: { bkStoryPace: `${key}-custom` },
            disabled: readOnly,
            oninput: () => {
                const n = read();
                if (n !== null) paceNote.textContent = turnLengthText(key === 'targetWords' ? n : value.targetWords, key === 'minExchanges' ? n : value.minExchanges);
            },
            onchange: () => {
                const n = read();
                if (n !== null) void persistCampaign({ ...value, [key]: n });
            },
        });
        const custom = h('div', { class: 'bk-studio-field bk-story-focus-field', hidden: true }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-${key}-custom`, text: customLabel }),
            number,
        ]);
        const select = h('select', {
            id: `${idPrefix}-${key}`,
            class: 'bk-select bk-story-select',
            dataset: { bkStoryPace: key },
            disabled: readOnly,
            onchange: event => {
                const picked = presets.find(p => p[0] === event.target.value);
                if (picked && picked.length > 2) {
                    void persistCampaign({ ...value, [key]: picked[2] });
                    return;
                }
                custom.hidden = false;
                if (!number.value) number.value = String(value[key] || unset);
                number.focus();
            },
        }, presets.map(p => h('option', { value: p[0], text: p[1] })));
        return {
            node: h('div', { class: 'bk-studio-field bk-story-focus-field' }, [
                h('label', { class: 'bk-studio-label', for: `${idPrefix}-${key}`, text: label }),
                select,
                custom,
            ]),
            sync() {
                const id = preset(value[key]);
                select.value = id;
                custom.hidden = id !== 'custom';
                if (document.activeElement !== number) number.value = value[key] ? String(value[key]) : '';
            },
        };
    }

    const lengthControl = pace('targetWords', 'Turn length', LENGTHS, 'Words per turn', 80, 1600, 300);
    const depthControl = pace('minExchanges', 'Dialogue depth', DEPTHS, 'Exchanges per turn', 1, 30, 8);
    const paceNote = h('p', { class: 'bk-quiet bk-studio-note bk-story-focus-note', dataset: { bkStoryPaceNote: 'true' } });

    let lenState = campaignLength ? { ...campaignLength } : null;
    let campaignLengthNode = null;
    let syncCampaignLength = () => {};
    if (isCampaign && lenState) {
        const lenNote = h('p', { class: 'bk-quiet bk-studio-note bk-story-focus-note', dataset: { bkCampaignLengthNote: 'true' }, role: 'status' });
        const lenSelect = h('select', {
            id: `${idPrefix}-campaign-length`,
            class: 'bk-select bk-story-select',
            dataset: { bkCampaignLength: 'true' },
            onchange: async () => {
                const next = lenSelect.value;
                const prev = lenState.current;
                if (readOnly || !lenState.canEdit || next === prev) {
                    lenSelect.value = prev;
                    return;
                }
                lenSelect.disabled = true;
                try {
                    const updated = await lenState.onSave?.(next);
                    if (updated) lenState = { ...lenState, ...updated };
                    else lenState = { ...lenState, current: next };
                    status.textContent = lenState.pastTurnCap
                        ? `Campaign length set to ${CAMPAIGN_LENGTHS.find(l => l[0] === lenState.current)?.[1] || lenState.current}. Turn ${lenState.turn} is past the new cap.`
                        : 'Campaign length saved.';
                } catch (error) {
                    lenSelect.value = prev;
                    status.textContent = error?.message || 'Could not change campaign length right now.';
                } finally {
                    syncCampaignLength();
                }
            },
        }, CAMPAIGN_LENGTHS.map(([id, label, cap]) => h('option', { value: id, text: `${label} (${cap}-turn cap)` })));
        syncCampaignLength = () => {
            const cur = CAMPAIGN_LENGTHS.find(l => l[0] === lenState.current) || CAMPAIGN_LENGTHS[1];
            const start = CAMPAIGN_LENGTHS.find(l => l[0] === lenState.starting);
            const cap = Number(lenState.turnCap) || cur[2];
            lenSelect.value = cur[0];
            lenSelect.disabled = readOnly || !lenState.canEdit;
            lenNote.classList.toggle('bk-story-length-warn', Boolean(lenState.pastTurnCap));
            if (readOnly) lenNote.textContent = 'Sealed in the archive.';
            else if (lenState.pastTurnCap) lenNote.textContent = `Turn ${lenState.turn} is already past the ${cap}-turn cap for ${cur[1]}. No instant loss; the finale opens on the next turn.`;
            else if (!lenState.canEdit) lenNote.textContent = 'Can only be changed between turns (not during battle, conversation or writing).';
            else if (start && start[0] !== cur[0]) lenNote.textContent = `Started as ${start[1]}; live override active (${cap}-turn cap). Spent rerolls stay spent.`;
            else lenNote.textContent = `Between turns only (${cap}-turn cap). Spent rerolls stay spent.`;
        };
        campaignLengthNode = h('div', { class: 'bk-studio-field bk-story-focus-field', dataset: { bkField: 'campaign.length' } }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-campaign-length`, text: 'Campaign length' }),
            lenSelect,
            lenNote,
        ]);
    }

    const switchBoxes = switches.map(sw => {
        const input = h('input', {
            type: 'checkbox',
            id: `${idPrefix}-sw-${sw.id}`,
            class: 'bk-accept-box',
            dataset: { bkStorySwitch: sw.id },
            disabled: readOnly,
            onchange: event => {
                void persistCampaign({ ...value, switches: { ...value.switches, [sw.id]: Boolean(event.target.checked) } });
            },
        });
        return {
            id: sw.id,
            input,
            node: h('label', { class: 'bk-accept bk-story-switch-row', for: `${idPrefix}-sw-${sw.id}` }, [
                input,
                h('span', { class: 'bk-story-switch-text' }, [
                    h('strong', { text: sw.label }),
                    sw.summary ? h('span', { class: 'bk-quiet', text: ` - ${sw.summary}` }) : null,
                ]),
            ]),
        };
    });

    const styledBox = h('input', {
        type: 'checkbox',
        id: `${idPrefix}-styled`,
        class: 'bk-accept-box',
        dataset: { bkStoryStyled: 'true' },
        disabled: readOnly,
        onchange: event => {
            void persistCampaign({ ...value, styledObjects: Boolean(event.target.checked) });
        },
    });
    const styledRow = h('label', { class: 'bk-accept bk-story-switch-row', for: `${idPrefix}-styled` }, [
        styledBox,
        h('span', { class: 'bk-story-switch-text' }, [
            h('strong', { text: 'Style clues and objects' }),
            ' - ',
            h('span', { class: 'bk-quiet', text: 'Open letters, maps and clues as interactive objects. Plain text is always available.' }),
        ]),
    ]);

    const replyButtons = [['written', 'Written'], ['quick', 'Quick']].map(([id, label]) => h('button', {
        type: 'button',
        class: 'bk-studio-segment',
        dataset: { bkValue: id },
        disabled: readOnly,
        onclick: () => {
            if (value.dialogueReplies !== id) void persistCampaign({ ...value, dialogueReplies: id });
        },
    }, [h('span', { text: label })]));

    const toneButtons = tones.map(tone => {
        const rank = h('span', { class: 'bk-story-tone-rank', hidden: true });
        const btn = h('button', {
            type: 'button',
            class: 'bk-story-tone-chip',
            dataset: { bkStoryTone: tone.id },
            disabled: readOnly,
            onclick: () => {
                const idx = value.tones.indexOf(tone.id);
                if (idx >= 0) {
                    const nextTones = value.tones.filter(id => id !== tone.id);
                    void persistCampaign({ ...value, tones: nextTones });
                    return;
                }
                if (value.tones.length >= 2) {
                    status.textContent = 'Two tones are on. Turn one off to choose another.';
                    return;
                }
                selectedTone = tone.id;
                void persistCampaign({ ...value, tones: [...value.tones, tone.id] });
            },
        }, [h('span', { class: 'bk-story-tone-name', text: tone.label }), rank]);
        return { id: tone.id, btn, rank };
    });

    const editToneSelect = h('select', {
        id: `${idPrefix}-edit-tone`,
        class: 'bk-select bk-story-select',
        dataset: { bkStoryEditTone: 'true' },
        onchange: event => {
            selectedTone = event.target.value;
            syncEditor(true);
        },
    }, tones.map(t => h('option', { value: t.id, text: `${t.label}${t.subtitle ? ` - ${t.subtitle}` : ''}` })));

    const toneTextarea = h('textarea', {
        id: `${idPrefix}-tone-text`,
        class: 'bk-custom-prompt-input bk-prose-textarea bk-story-textarea',
        rows: 3,
        maxlength: String(maxTone),
        disabled: readOnly && !isDefaultsOnly,
        dataset: { bkStoryToneText: 'true' },
        oninput: () => {
            if (mode === 'setup') {
                const nextText = clean(toneTextarea.value, maxTone);
                const nextMap = { ...value.toneInstructions };
                if (nextText && nextText !== builtIn(selectedTone)) nextMap[selectedTone] = nextText;
                else delete nextMap[selectedTone];
                value = { ...value, toneInstructions: nextMap };
                onChange?.(cloneStory(value));
            }
            updateEditorMeta();
        },
    });
    const toneMeta = h('p', { class: 'bk-quiet bk-studio-note bk-story-tone-meta' });

    function updateEditorMeta() {
        const current = clean(toneTextarea.value, maxTone);
        const def = builtIn(selectedTone);
        const saved = savedDefaults[selectedTone] || '';
        const badge = isDefaultsOnly
            ? (saved ? 'Saved as your default' : 'Built-in default')
            : (value.toneInstructions[selectedTone] && value.toneInstructions[selectedTone] !== def
                ? (value.toneInstructions[selectedTone] === saved ? 'Using your saved default' : 'Custom for this story')
                : 'Built-in default');
        toneMeta.textContent = `${badge} · ${current.length}/${maxTone} characters`;
    }

    // Text typed for this tone stays in the box until it is saved.
    let shown = '';
    function syncEditor(forceValue = false) {
        const typed = editToneSelect.value === selectedTone && toneTextarea.value !== shown;
        editToneSelect.value = selectedTone;
        if (forceValue || !typed) shown = toneTextarea.value = effectiveText(selectedTone);
        updateEditorMeta();
    }

    function withToneText(id, text) {
        const nextMap = { ...value.toneInstructions };
        if (text && text !== builtIn(id)) nextMap[id] = text;
        else delete nextMap[id];
        return { ...value, toneInstructions: nextMap };
    }

    async function saveToneForCampaign() {
        const text = clean(toneTextarea.value, maxTone);
        await persistCampaign(withToneText(selectedTone, text), `${toneById[selectedTone]?.label || 'Tone'} instruction saved for this story.`);
        syncEditor(true);
    }

    async function saveToneAsDefault() {
        // The text is locked until it is saved, so a second press has nothing new to say.
        if (savingDefault) return;
        savingDefault = true;
        const id = selectedTone;
        const text = clean(toneTextarea.value, maxTone);
        await enqueue(() => saveDefault(id, text));
        savingDefault = false;
    }

    async function saveDefault(id, text) {
        const label = toneById[id]?.label || 'Tone';
        const isBuiltIn = !text || text === builtIn(id);
        let defaultSaved = false;
        status.textContent = 'Saving default...';
        try {
            const nextDefaults = await onSaveToneDefault(id, isBuiltIn ? null : text);
            defaultSaved = true;
            if (nextDefaults && typeof nextDefaults === 'object') savedDefaults = { ...nextDefaults };
            else if (isBuiltIn) delete savedDefaults[id];
            else savedDefaults[id] = text;
            if (!isDefaultsOnly && !readOnly) {
                value = normaliseStoryUi(withToneText(id, isBuiltIn ? '' : text));
                if (savesStory) await saveStory();
                onChange?.(cloneStory(value));
            }
            status.textContent = isBuiltIn
                ? `${label} default reset to built-in for future campaigns.`
                : `${label} saved as your default for future campaigns.`;
            syncEditor(true);
        } catch (error) {
            status.textContent = defaultSaved
                ? `${label} saved as your default, but this campaign could not be updated.`
                : error?.message || 'Tone default could not be saved.';
            if (!defaultSaved && unsaved()) status.append(' Story settings could not be saved.');
        }
    }

    async function resetToneInstruction() {
        toneTextarea.value = builtIn(selectedTone);
        if (isDefaultsOnly) {
            await saveToneAsDefault();
            return;
        }
        await persistCampaign(withToneText(selectedTone, ''), `${toneById[selectedTone]?.label || 'Tone'} reset to built-in for this story.`);
        syncEditor(true);
    }

    const toneActions = h('div', { class: 'bk-story-tone-actions' }, [
        isCampaign && !readOnly ? button('Save for this story', {
            iconName: 'fa-check',
            className: 'bk-story-btn-campaign',
            dataset: { bkStoryAction: 'save-campaign' },
            onclick: () => void saveToneForCampaign(),
        }) : null,
        typeof onSaveToneDefault === 'function' && (!readOnly || isDefaultsOnly) ? button('Save as my default', {
            iconName: 'fa-bookmark',
            className: 'bk-story-btn-default',
            dataset: { bkStoryAction: 'save-default' },
            onclick: () => void saveToneAsDefault(),
        }) : null,
        !readOnly || isDefaultsOnly ? button('Reset to built-in', {
            iconName: 'fa-rotate-left',
            className: 'bk-story-btn-reset',
            dataset: { bkStoryAction: 'reset-tone' },
            onclick: () => void resetToneInstruction(),
        }) : null,
    ].filter(Boolean));

    const noteInput = h('input', {
        type: 'text',
        id: `${idPrefix}-note`,
        class: 'bk-input bk-story-note-input',
        maxlength: String(maxNote),
        placeholder: 'Optional short tone note (only active when 1 or 2 tones are on)',
        dataset: { bkStoryNote: 'true' },
        disabled: readOnly,
        oninput: () => {
            if (mode === 'setup') {
                value = { ...value, note: clean(noteInput.value, maxNote) };
                onChange?.(cloneStory(value));
            }
        },
        onchange: () => {
            if (isCampaign && !readOnly) void persistCampaign({ ...value, note: clean(noteInput.value, maxNote) }, 'Tone note saved for this story.');
        },
    });

    const editorBody = h('div', { class: 'bk-story-editor-body' }, [
        h('div', { class: 'bk-studio-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-edit-tone`, text: 'Tone to edit' }),
            editToneSelect,
        ]),
        h('div', { class: 'bk-studio-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-tone-text`, text: 'Tone instructions' }),
            toneTextarea,
            toneMeta,
        ]),
        toneActions,
        !isDefaultsOnly ? h('div', { class: 'bk-studio-field bk-story-note-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-note`, text: 'Extra tone note (campaign only)' }),
            noteInput,
        ]) : null,
    ].filter(Boolean));

    function syncUi() {
        for (const [key, ctrl] of [['nsfwMode', nsfwControl], ['goonerMode', goonerControl]]) {
            const on = Boolean(value[key]);
            ctrl.btn.setAttribute('aria-checked', String(on));
            ctrl.btn.querySelector('.bk-story-flag-state').textContent = on ? 'On' : 'Off';
        }
        focusSelect.value = value.focus;
        focusSummary.textContent = focusById[value.focus]?.summary || '';
        lengthControl.sync();
        depthControl.sync();
        syncCampaignLength();
        paceNote.textContent = turnLengthText(value.targetWords, value.minExchanges);
        for (const item of switchBoxes) item.input.checked = Boolean(value.switches[item.id]);
        styledBox.checked = value.styledObjects !== false;
        for (const node of replyButtons) node.setAttribute('aria-pressed', String(node.dataset.bkValue === value.dialogueReplies));
        for (const item of toneButtons) {
            const idx = value.tones.indexOf(item.id);
            const on = idx >= 0;
            item.btn.setAttribute('aria-pressed', String(on));
            item.rank.hidden = !on;
            item.rank.textContent = idx === 0 ? 'Main' : (idx === 1 ? 'Second' : '');
        }
        noteInput.disabled = readOnly || value.tones.length === 0;
        if (document.activeElement !== noteInput) noteInput.value = value.note;
        syncEditor(false);
    }

    const element = h('div', { class: 'bk-story-controls', dataset: { bkStoryControls: 'true', bkStoryMode: mode } }, isDefaultsOnly ? [
        h('p', { class: 'bk-quiet bk-studio-note', text: 'NSFW Mode, Gooner Mode, scene focus, story switches, and active tones are chosen per campaign and always start off on new campaigns.' }),
        editorBody,
        status,
    ] : (lengthOnly ? [
        readOnly ? h('p', { class: 'bk-quiet bk-studio-note', text: 'This campaign is sealed in the archive. Story settings can no longer be changed.' }) : null,
        campaignLengthNode,
        h('div', { class: 'bk-story-modes-grid' }, [lengthControl.node, depthControl.node]),
        paceNote,
        status,
    ] : [
        readOnly ? h('p', { class: 'bk-quiet bk-studio-note', text: 'This campaign is sealed in the archive. Story settings can no longer be changed.' }) : null,
        campaignLengthNode,
        h('div', { class: 'bk-story-modes-grid' }, [lengthControl.node, depthControl.node]),
        paceNote,
        h('div', { class: 'bk-story-modes-grid' }, [nsfwControl.node, goonerControl.node]),
        h('div', { class: 'bk-studio-field bk-story-focus-field' }, [
            h('label', { class: 'bk-studio-label', for: `${idPrefix}-focus`, text: 'Scene focus' }),
            focusSelect,
            focusSummary,
        ]),
        h('div', { class: 'bk-studio-field bk-story-switches-field' }, [
            h('span', { class: 'bk-studio-label', text: 'Story switches' }),
            h('div', { class: 'bk-story-switches-list' }, [...switchBoxes.map(s => s.node), styledRow]),
        ]),
        isCampaign ? h('div', { class: 'bk-studio-field', dataset: { bkField: 'story.dialogueReplies' } }, [
            h('span', { class: 'bk-studio-label', text: 'Dialogue replies' }),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Dialogue replies' }, replyButtons),
            h('p', { class: 'bk-quiet bk-studio-note', text: 'Written asks the storyteller for each reply in a talk. Quick shows the prepared reply at once.' }),
        ]) : null,
        h('div', { class: 'bk-studio-field bk-story-tones-field' }, [
            h('span', { class: 'bk-studio-label', text: 'Tones (choose up to 2)' }),
            h('div', { class: 'bk-story-tones-grid', role: 'group', 'aria-label': 'Story tones' }, toneButtons.map(t => t.btn)),
        ]),
        h('details', { class: 'bk-setup-extra bk-story-editor-drawer', dataset: { bkStoryEditor: 'true' } }, [
            h('summary', { class: 'bk-setup-extra-summary' }, [
                h('span', { text: 'Edit tone instructions' }),
                icon('fa-chevron-down'),
            ]),
            h('div', { class: 'bk-setup-extra-body' }, [editorBody]),
        ]),
        status,
    ]).filter(Boolean));

    syncUi();

    return {
        element,
        value: () => cloneStory(value),
        setCampaignLength(next) {
            if (!lenState || !next) return;
            lenState = { ...lenState, ...next };
            syncCampaignLength();
        },
    };
}
