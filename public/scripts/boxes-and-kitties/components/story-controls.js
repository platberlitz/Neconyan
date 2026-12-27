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

const hint = (text, extra = '', rest = {}) => h('p', { class: `bk-quiet bk-studio-note${extra}`, text, ...rest });
const FOCUS_NOTE = ' bk-story-focus-note';
const field = (label, id, kids, extra = ' bk-story-focus-field', rest = {}) => h('div', { class: `bk-studio-field${extra}`, ...rest }, [h('label', { class: 'bk-studio-label', for: id, text: label }), ...kids]);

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
    const help = hint(undefined, FOCUS_NOTE);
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
    return field('Write for me', id, [select, help], ' bk-story-focus-field bk-setup-persona-voice');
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

// A change holds only what was pressed; switches, tone texts and tones (on or off) go by id.
function merge(a, b) {
    const all = { ...a, ...b };
    for (const key of ['switches', 'toneInstructions', 'tones']) if (a[key] && b[key]) all[key] = { ...a[key], ...b[key] };
    return all;
}

const pickTones = (was, change = {}) => [...was.filter(id => change[id] !== false), ...Object.keys(change).filter(id => change[id] && !was.includes(id))];
const changed = (story, change) => normaliseStoryUi({ ...merge(story, change), tones: pickTones(story.tones, change.tones) });
const TWO_TONES = 'Two tones are on. Turn one off to choose another.';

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
    let pressed = {};
    let sending = {};
    let tooMany;
    let waiting = 0;
    let queue = Promise.resolve();

    const status = hint(undefined, ' bk-story-status', { role: 'status', 'aria-live': 'polite' });

    function builtIn(id) {
        return String(toneById[id]?.defaultInstruction || '');
    }

    function effectiveText(id) {
        if (isDefaultsOnly) return savedDefaults[id] || builtIn(id);
        return value.toneInstructions[id] || builtIn(id);
    }

    // A press waits for the save before it. Once nothing waits, the controls show what was saved.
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

    const unsaved = () => savesStory && Object.keys(pressed).length > 0;

    function press(change) {
        value = changed(value, change);
        pressed = merge(pressed, change);
    }

    async function persistCampaign(change) {
        press(change);
        syncUi();
        onChange?.(cloneStory(value));
        if (!savesStory) return;
        return enqueue(async () => {
            status.textContent = 'Saving...';
            try {
                await saveStory();
                status.textContent = tooMany ? TWO_TONES : 'Saved for this story; applies from the next turn.';
            } catch (error) {
                status.textContent = error?.message || 'Story settings could not be saved.';
            }
        });
    }

    async function saveStory() {
        tooMany = false;
        if (!unsaved()) return;
        sending = pressed;
        pressed = {};
        try {
            await onSaveCampaign(story => {
                if (!sending.tones) return sending;
                const picked = pickTones(story?.tones ?? [], sending.tones);
                tooMany = picked.length > 2;
                return { ...sending, tones: picked.slice(0, 2) };
            });
        } catch (error) {
            pressed = merge(sending, pressed);
            throw error;
        } finally {
            sending = {};
        }
    }

    function setStory(story) {
        const next = normaliseStoryUi(story);
        if (JSON.stringify(next) === JSON.stringify(saved)) return;
        saved = next;
        value = changed(changed(saved, sending), pressed);
        syncUi();
    }

    function restore() {
        const lost = value;
        value = saved;
        pressed = {};
        for (const entry of typed) entry.giveBack(lost[entry.key]);
        if (lost.toneInstructions[selectedTone] !== saved.toneInstructions[selectedTone]) shown = null;
        syncUi();
        onChange?.(cloneStory(value));
    }

    // What a failed save gives back stays in its field, marked, until saved or given up.
    const typed = [];
    function typedField(key, input, read) {
        const mark = hint('Not saved yet.', '', { hidden: true, dataset: { bkUnsaved: 'true' } });
        let byHand = false;
        let kept = false;
        const put = text => { if (document.activeElement !== input) input.value = String(text || ''); };
        const send = () => {
            const next = read();
            if (kept && (next === null || next === value[key])) {
                entry.drop();
                return void syncUi();
            }
            if (next === null || next === value[key]) return;
            kept = false;
            byHand = true;
            void persistCampaign({ [key]: next });
        };
        input.addEventListener('change', send);
        // Enter tries the same words once more.
        input.addEventListener('keydown', event => { if (event.key === 'Enter' && kept) send(); });
        const entry = {
            key,
            mark,
            drop() { byHand = kept = false; },
            giveBack(text) {
                if (!byHand || text === saved[key]) return;
                kept = true;
                put(text);
            },
            // Greyed out, it cannot be tried again.
            sync() {
                if (!kept) put(value[key]);
                mark.hidden = !kept || input.disabled;
            },
        };
        typed.push(entry);
        return entry;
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
                void persistCampaign({ [key]: !value[key] });
            },
        }, [h('span', { class: 'bk-studio-flag-knob', 'aria-hidden': 'true' }), h('span', { class: 'bk-story-flag-state' })]);
        return {
            btn,
            node: field(label, btn.id, [btn, hint(noteText)], ' bk-story-mode-field', { dataset: { bkField: `story.${key}` } }),
        };
    }

    const nsfwControl = makeSwitch('nsfwMode', 'NSFW Mode', 'Explicit adult prose once intimacy begins. Guides choices too; off in new stories.');
    const goonerControl = makeSwitch('goonerMode', 'Gooner Mode', 'Over-the-top erotic comedy immediately. Independent of NSFW Mode; off in new stories.');

    const focusSelect = h('select', {
        id: `${idPrefix}-focus`,
        class: 'bk-select bk-story-select',
        dataset: { bkStoryFocus: 'true' },
        disabled: readOnly,
        onchange: event => {
            void persistCampaign({ focus: event.target.value });
        },
    }, focuses.map(f => h('option', { value: f.id, text: f.label })));
    const focusSummary = hint(undefined, FOCUS_NOTE);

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
        });
        const entry = typedField(key, number, read);
        const custom = field(customLabel, number.id, [number, entry.mark], undefined, { hidden: true });
        const select = h('select', {
            id: `${idPrefix}-${key}`,
            class: 'bk-select bk-story-select',
            dataset: { bkStoryPace: key },
            disabled: readOnly,
            onchange: event => {
                const picked = presets.find(p => p[0] === event.target.value);
                if (picked && picked.length > 2) {
                    entry.drop();
                    void persistCampaign({ [key]: picked[2] });
                    return;
                }
                custom.hidden = false;
                if (!number.value) number.value = String(value[key] || unset);
                number.focus();
            },
        }, presets.map(p => h('option', { value: p[0], text: p[1] })));
        return {
            node: field(label, select.id, [select, custom]),
            sync() {
                const id = document.activeElement === number ? 'custom' : preset(value[key]);
                select.value = id;
                entry.sync();
                custom.hidden = id !== 'custom' && entry.mark.hidden;
            },
        };
    }

    const lengthControl = pace('targetWords', 'Turn length', LENGTHS, 'Words per turn', 80, 1600, 300);
    const depthControl = pace('minExchanges', 'Dialogue depth', DEPTHS, 'Exchanges per turn', 1, 30, 8);
    const paceNote = hint(undefined, FOCUS_NOTE, { dataset: { bkStoryPaceNote: 'true' } });

    let lenState = campaignLength ? { ...campaignLength } : null;
    let campaignLengthNode = null;
    let syncCampaignLength = () => {};
    if (isCampaign && lenState) {
        const lenNote = hint(undefined, FOCUS_NOTE, { dataset: { bkCampaignLengthNote: 'true' }, role: 'status' });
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
                    lenState = { ...lenState, ...(updated || { current: next }) };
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
        campaignLengthNode = field('Campaign length', lenSelect.id, [lenSelect, lenNote], undefined, { dataset: { bkField: 'campaign.length' } });
    }

    function tick(id, dataset, words, change) {
        const input = h('input', {
            type: 'checkbox',
            id: `${idPrefix}-${id}`,
            class: 'bk-accept-box',
            dataset,
            disabled: readOnly,
            onchange: event => void persistCampaign(change(Boolean(event.target.checked))),
        });
        return { input, node: h('label', { class: 'bk-accept bk-story-switch-row', for: input.id }, [input, h('span', { class: 'bk-story-switch-text' }, words)]) };
    }

    const switchBoxes = switches.map(sw => ({
        id: sw.id,
        ...tick(`sw-${sw.id}`, { bkStorySwitch: sw.id }, [
            h('strong', { text: sw.label }),
            sw.summary ? h('span', { class: 'bk-quiet', text: ` - ${sw.summary}` }) : null,
        ], on => ({ switches: { [sw.id]: on } })),
    }));

    const styled = tick('styled', { bkStoryStyled: 'true' }, [
        h('strong', { text: 'Style clues and objects' }),
        ' - ',
        h('span', { class: 'bk-quiet', text: 'Open letters, maps and clues as interactive objects. Plain text is always available.' }),
    ], on => ({ styledObjects: on }));

    const replyButtons = [['written', 'Written'], ['quick', 'Quick']].map(([id, label]) => h('button', {
        type: 'button',
        class: 'bk-studio-segment',
        dataset: { bkValue: id },
        disabled: readOnly,
        onclick: () => {
            if (value.dialogueReplies !== id) void persistCampaign({ dialogueReplies: id });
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
                const on = !value.tones.includes(tone.id);
                if (on && value.tones.length >= 2) {
                    status.textContent = TWO_TONES;
                    return;
                }
                // Unsaved text keeps the box.
                if (on && isSaved() && !toneActions.querySelector(':disabled')) selectedTone = tone.id;
                void persistCampaign({ tones: { [tone.id]: on } });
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
                const nextText = typedTone();
                const nextMap = { ...value.toneInstructions };
                if (nextText && nextText !== builtIn(selectedTone)) nextMap[selectedTone] = nextText;
                else delete nextMap[selectedTone];
                value = { ...value, toneInstructions: nextMap };
                onChange?.(cloneStory(value));
            }
            updateEditorMeta();
        },
    });
    const toneMeta = hint(undefined, ' bk-story-tone-meta');

    // An emptied box asks for the built-in wording.
    const typedTone = () => clean(toneTextarea.value, maxTone);
    const isSaved = () => (typedTone() || clean(builtIn(selectedTone), maxTone)) === clean(effectiveText(selectedTone), maxTone);

    function updateEditorMeta() {
        const mine = savedDefaults[selectedTone];
        const own = isDefaultsOnly ? mine : value.toneInstructions[selectedTone];
        const badge = !isSaved() ? 'Not saved yet'
            : !own || own === builtIn(selectedTone) ? 'Built-in default'
                : isDefaultsOnly ? 'Saved as your default'
                    : own === mine ? 'Using your saved default' : 'Custom for this story';
        toneMeta.textContent = `${badge} · ${typedTone().length}/${maxTone} characters`;
    }

    // Typed text stays until it is saved.
    let shown = '';
    function syncEditor(forceValue = false) {
        const kept = editToneSelect.value === selectedTone && toneTextarea.value !== shown;
        editToneSelect.value = selectedTone;
        if (forceValue || !kept || isSaved()) shown = toneTextarea.value = effectiveText(selectedTone);
        updateEditorMeta();
    }

    const toneText = (id, text) => ({ toneInstructions: { [id]: text && text !== builtIn(id) ? text : null } });

    const saveToneForCampaign = () => persistCampaign(toneText(selectedTone, typedTone()));

    async function saveToneAsDefault() {
        const args = [selectedTone, typedTone()];
        await enqueue(() => saveDefault(...args));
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
                press(toneText(id, text));
                if (savesStory) await saveStory();
                onChange?.(cloneStory(value));
            }
            status.textContent = isBuiltIn
                ? `${label} default reset to built-in for future stories.`
                : `${label} saved as your default for future stories.`;
        } catch (error) {
            status.textContent = !defaultSaved ? error?.message || 'Tone default could not be saved.'
                : isBuiltIn ? `${label} default reset to built-in, but this story could not be updated.`
                    : `${label} saved as your default, but this story could not be updated.`;
            if (!defaultSaved && unsaved()) status.append(' Story settings could not be saved.');
        }
    }

    async function resetToneInstruction() {
        toneTextarea.value = builtIn(selectedTone);
        if (isDefaultsOnly) await saveToneAsDefault();
        else await persistCampaign(toneText(selectedTone));
        syncEditor(true);
    }

    // One tone text at a time: the three buttons wait for it, the switches do not.
    async function toneAction(run, { currentTarget: pressed }) {
        const wait = on => { for (const node of toneActions.querySelectorAll('button')) node.disabled = on; };
        wait(true);
        if (!typedTone()) toneTextarea.value = builtIn(selectedTone);
        await run();
        wait(false);
        syncEditor();
        if (document.activeElement === document.body) pressed.focus({ preventScroll: true });
    }

    const act = (text, iconName, className, bkStoryAction, run) => button(text, { iconName, className, dataset: { bkStoryAction }, onclick: event => toneAction(run, event) });
    const toneActions = h('div', { class: 'bk-story-tone-actions' }, [
        isCampaign && !readOnly ? act('Save for this story', 'fa-check', 'bk-story-btn-campaign', 'save-campaign', saveToneForCampaign) : null,
        typeof onSaveToneDefault === 'function' && (!readOnly || isDefaultsOnly) ? act('Save as my default', 'fa-bookmark', 'bk-story-btn-default', 'save-default', saveToneAsDefault) : null,
        !readOnly || isDefaultsOnly ? act('Reset to built-in', 'fa-rotate-left', 'bk-story-btn-reset', 'reset-tone', resetToneInstruction) : null,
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
    });
    const noteEntry = typedField('note', noteInput, () => (isCampaign ? clean(noteInput.value, maxNote) : null));

    const editorBody = h('div', { class: 'bk-story-editor-body' }, [
        field('Tone to edit', editToneSelect.id, [editToneSelect], ''),
        field('Tone instructions', toneTextarea.id, [toneTextarea, toneMeta], ''),
        toneActions,
        !isDefaultsOnly ? field('Extra tone note (this story only)', noteInput.id, [noteInput, noteEntry.mark], ' bk-story-note-field') : null,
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
        styled.input.checked = value.styledObjects !== false;
        for (const node of replyButtons) node.setAttribute('aria-pressed', String(node.dataset.bkValue === value.dialogueReplies));
        for (const item of toneButtons) {
            const idx = value.tones.indexOf(item.id);
            const on = idx >= 0;
            item.btn.setAttribute('aria-pressed', String(on));
            item.rank.hidden = !on;
            item.rank.textContent = idx === 0 ? 'Main' : (idx === 1 ? 'Second' : '');
        }
        noteInput.disabled = readOnly || value.tones.length === 0;
        noteEntry.sync();
        syncEditor(false);
    }

    const lengths = [
        readOnly ? hint('This story is sealed in the archive. Its settings can no longer be changed.') : null,
        campaignLengthNode,
        h('div', { class: 'bk-story-modes-grid' }, [lengthControl.node, depthControl.node]),
        paceNote,
    ];
    const element = h('div', { class: 'bk-story-controls', dataset: { bkStoryControls: 'true', bkStoryMode: mode } }, isDefaultsOnly ? [
        hint('NSFW Mode, Gooner Mode, scene focus, story switches, and active tones are chosen per story and always start off in new stories.'),
        editorBody,
        status,
    ] : (lengthOnly ? [
        ...lengths,
        status,
    ] : [
        ...lengths,
        h('div', { class: 'bk-story-modes-grid' }, [nsfwControl.node, goonerControl.node]),
        field('Scene focus', focusSelect.id, [focusSelect, focusSummary]),
        h('div', { class: 'bk-studio-field bk-story-switches-field' }, [
            h('span', { class: 'bk-studio-label', text: 'Story switches' }),
            h('div', { class: 'bk-story-switches-list' }, [...switchBoxes.map(s => s.node), styled.node]),
        ]),
        isCampaign ? h('div', { class: 'bk-studio-field', dataset: { bkField: 'story.dialogueReplies' } }, [
            h('span', { class: 'bk-studio-label', text: 'Dialogue replies' }),
            h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Dialogue replies' }, replyButtons),
            hint('Written asks the storyteller for each reply in a talk. Quick shows the prepared reply at once.'),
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
        setStory,
    };
}
