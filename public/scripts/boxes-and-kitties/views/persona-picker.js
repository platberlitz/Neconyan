import { button, h, icon } from '../ui.js';
import { keepLoadedImages, setImageSource } from '../../loaded-images.js';
import { createWorkingCard } from '../components/working.js';
import { reasonClause } from '../components/storyteller.js';

const NEW_ID = 'new';
const FROZEN_COPY = 'This is a copy for this campaign. Changing the persona later will not change this story.';
// A cap of null or 0 means no limit (the server keeps campaign notes whole).
const DEFAULT_CAPS = Object.freeze({ campaignNotes: null });
const PRESET_NAME_MAX = 60;

function phoneLayout() {
    return globalThis.document?.getElementById?.('bk-root')?.dataset?.bkDevice === 'phone';
}

function thumbnail(persona) {
    const url = String(persona?.portraitUrl || '');
    if (!url) return '';
    return phoneLayout() ? `${url}${url.includes('?') ? '&' : '?'}preset=mobile` : url;
}

// The first ticked note with a portrait, else the persona's avatar.
export function previewPortrait(persona, noteIds) {
    const ticked = new Set(noteIds || []);
    const note = (persona?.notes || []).find(item => ticked.has(item.id) && item.portraitUrl);
    return note ? { from: 'note', url: note.portraitUrl } : { from: 'persona', url: thumbnail(persona) };
}

// lite: the Campaign Builder's form, a persona and its Scenario Notes only (what a build keeps).
export function createPersonaPicker({ personas = null, notes = null, api = null, onChange, onSuggest, lite = false, initial = undefined }) {
    const list = Array.isArray(personas?.personas) ? personas.personas : [];
    const caps = { ...DEFAULT_CAPS, ...(personas?.caps || {}) };
    // null means every note on the persona can be equipped.
    const maxNotes = Number(personas?.maxNotes) > 0 ? Number(personas.maxNotes) : Infinity;
    const notesCap = Number(caps.campaignNotes) > 0 ? Number(caps.campaignNotes) : 0;
    const fitNotes = text => (notesCap ? String(text).slice(0, notesCap) : String(text));
    const notesCount = () => (notesCap ? `${campaignNotes.length} / ${notesCap}` : `${campaignNotes.length} characters`);
    let presets = Array.isArray(notes?.notes) ? notes.notes : [];
    const start = initial !== undefined ? initial?.id : personas?.recentId;
    let selected = list.some(item => item.id === start) ? start : NEW_ID;
    let noteIds = initial?.id === selected ? (list.find(item => item.id === selected)?.notes || []).map(note => note.id).filter(id => (initial.noteIds || []).includes(id)) : [];
    const noteKey = lite ? 'bk-bld-persona-note' : 'bk-persona-note';
    let spriteSet = 'auto';
    let campaignNotes = '';
    let activePresetId = '';
    let presetDraftName = '';
    let previousDraft = null;
    let confirmDeleteId = '';
    let lastStatus = '';
    let suggesting = false;

    const detail = h('div', { class: 'bk-persona-detail', hidden: true });
    const options = [
        h('button', {
            type: 'button',
            class: 'bk-persona-option',
            role: 'radio',
            dataset: { bkPersona: NEW_ID },
            'aria-checked': String(selected === NEW_ID),
            onclick: () => pick(NEW_ID, 'activate'),
        }, [
            h('span', { class: 'bk-persona-thumb bk-persona-new', 'aria-hidden': 'true' }, [icon('fa-user-plus')]),
            h('span', { class: 'bk-persona-name', text: 'New adventurer' }),
        ]),
        ...list.map(persona => h('button', {
            type: 'button',
            class: 'bk-persona-option',
            role: 'radio',
            dataset: { bkPersona: persona.id },
            'aria-checked': String(selected === persona.id),
            onclick: () => pick(persona.id, 'activate'),
        }, [
            h('img', { class: 'bk-persona-thumb', src: thumbnail(persona), alt: '', decoding: 'async', draggable: 'false' }),
            h('span', { class: 'bk-persona-name', 'data-i18n-ignore': 'true', text: persona.name }),
        ])),
    ];

    function persona() {
        return list.find(item => item.id === selected) || null;
    }

    function current() {
        const chosen = persona();
        if (!chosen) return null;
        const text = fitNotes(campaignNotes.trim());
        return {
            id: chosen.id,
            name: chosen.name,
            noteIds: [...noteIds],
            spriteChoice: spriteSet === 'auto' || spriteSet === 'default' ? { mode: spriteSet } : { mode: 'note', noteId: spriteSet },
            ...(text ? { campaignNotes: text } : {}),
        };
    }

    // Auto uses the first chosen Scenario Note that has its own sprites, else the Default set.
    function spriteLabel(chosen) {
        const notes = (chosen.notes || []).filter(note => noteIds.includes(note.id));
        const note = spriteSet === 'default' ? null : spriteSet === 'auto' ? notes.find(item => item.spriteCount > 0) : notes.find(item => item.id === spriteSet);
        return note?.name || 'Default';
    }

    function pick(id, origin = 'programmatic') {
        const changed = id !== selected;
        selected = id;
        if (changed) {
            noteIds = [];
            spriteSet = 'auto';
            activePresetId = '';
            presetDraftName = '';
            confirmDeleteId = '';
            lastStatus = '';
        }
        for (const option of options) option.setAttribute('aria-checked', String(option.dataset.bkPersona === id));
        if (changed) renderDetail();
        onChange?.(current(), { origin });
    }

    function noteCount(count) {
        return Number.isFinite(maxNotes) ? `${count} of ${maxNotes} chosen` : `${count} chosen`;
    }

    function presetRows(chosen, textarea) {
        const shown = presets.filter(item => !item.personaId || item.personaId === chosen.id);
        if (!shown.length) return [];
        return shown.map(item => {
            const active = activePresetId === item.id;
            const confirming = confirmDeleteId === item.id;
            return h('div', { class: 'bk-preset', dataset: { bkPreset: item.id, bkActive: String(active) } }, [
                h('button', {
                    type: 'button',
                    class: 'bk-preset-apply',
                    'aria-pressed': String(active),
                    title: item.text,
                    onclick: () => {
                        const nextText = fitNotes(item.text || '');
                        if (campaignNotes.trim() && campaignNotes !== nextText && activePresetId !== item.id) {
                            previousDraft = { text: campaignNotes, activePresetId, name: presetDraftName };
                        }
                        campaignNotes = nextText;
                        activePresetId = item.id;
                        presetDraftName = item.name || '';
                        confirmDeleteId = '';
                        lastStatus = `Loaded "${item.name}". Edit above and choose Update to replace it.`;
                        renderDetail();
                        onChange?.(current());
                    },
                }, [h('span', { 'data-i18n-ignore': 'true', text: item.name })]),
                h('button', {
                    type: 'button',
                    class: 'bk-preset-delete',
                    dataset: { bkConfirm: String(confirming) },
                    'aria-label': confirming ? `Confirm removing ${item.name}` : `Remove ${item.name}`,
                    title: confirming ? 'Tap again to remove' : `Remove ${item.name}`,
                    onclick: async () => {
                        if (!confirming) {
                            confirmDeleteId = item.id;
                            renderDetail();
                            return;
                        }
                        try {
                            await api?.deleteNote(item.id);
                            presets = presets.filter(other => other.id !== item.id);
                            if (activePresetId === item.id) {
                                activePresetId = '';
                                presetDraftName = '';
                            }
                            confirmDeleteId = '';
                            lastStatus = `Removed "${item.name}".`;
                            renderDetail();
                        } catch (failure) {
                            confirmDeleteId = '';
                            status(failure?.message || 'That note could not be deleted.');
                        }
                    },
                }, [confirming ? h('span', { text: 'Remove?' }) : icon('fa-xmark')]),
            ]);
        });
    }

    let statusLine = null;
    function status(text) {
        lastStatus = text || '';
        if (statusLine) statusLine.textContent = lastStatus;
    }

    function renderDetail() {
        const chosen = persona();
        const previous = [...detail.childNodes];
        if (!chosen) {
            detail.hidden = true;
            detail.replaceChildren();
            return;
        }
        const preview = previewPortrait(chosen, noteIds);
        const portrait = h('img', {
            class: 'bk-persona-portrait',
            src: preview.url,
            alt: `${chosen.name}'s portrait`,
            decoding: 'async',
            draggable: 'false',
            dataset: { bkPortraitFrom: preview.from },
        });
        const count = h('p', { class: 'bk-quiet bk-persona-note-count', text: noteCount(noteIds.length) });
        const boxes = [];
        const spriteText = h('span', { class: 'bk-quiet', 'data-i18n-ignore': 'true' });
        const spritePick = h('select', { class: 'text_pole bk-input bk-persona-sprite-select', 'aria-label': 'Sprite set' });
        spritePick.addEventListener('change', () => {
            spriteSet = spritePick.value;
            fillSprites();
            onChange?.(current());
        });

        function fillSprites() {
            if (spriteSet !== 'auto' && spriteSet !== 'default' && !noteIds.includes(spriteSet)) spriteSet = 'auto';
            const chosenNotes = (chosen.notes || []).filter(note => noteIds.includes(note.id));
            spritePick.replaceChildren(
                h('option', { value: 'auto', text: 'Auto', selected: spriteSet === 'auto' }),
                h('option', { value: 'default', text: 'Default', selected: spriteSet === 'default' }),
                ...chosenNotes.map(note => h('option', { value: note.id, text: note.name, selected: spriteSet === note.id, 'data-i18n-ignore': 'true' })),
            );
            spriteText.textContent = `Using ${spriteLabel(chosen)} sprites`;
        }
        fillSprites();

        function refreshNotes() {
            const full = noteIds.length >= maxNotes;
            for (const box of boxes) box.disabled = full && !box.checked;
            count.textContent = noteCount(noteIds.length);
            fillSprites();
            const next = previewPortrait(chosen, noteIds);
            setImageSource(portrait, next.url);
            portrait.dataset.bkPortraitFrom = next.from;
            onChange?.(current());
        }

        const noteRows = (chosen.notes || []).map(note => {
            const box = h('input', {
                type: 'checkbox',
                class: 'bk-accept-box',
                id: `${noteKey}-${note.id}`,
                dataset: { bkNote: note.id },
                checked: noteIds.includes(note.id),
                onchange: event => {
                    if (event.target.checked && noteIds.length >= maxNotes) {
                        event.target.checked = false;
                        return;
                    }
                    const ticked = new Set(noteIds);
                    if (event.target.checked) ticked.add(note.id);
                    else ticked.delete(note.id);
                    noteIds = (chosen.notes || []).map(item => item.id).filter(id => ticked.has(id));
                    refreshNotes();
                },
            });
            boxes.push(box);
            return h('label', { class: 'bk-persona-note', for: `${noteKey}-${note.id}` }, [
                box,
                h('span', { class: 'bk-persona-note-body' }, [
                    h('strong', { class: 'bk-persona-note-name', 'data-i18n-ignore': 'true', text: note.name }),
                    note.preview ? h('span', { class: 'bk-quiet bk-persona-note-preview', 'data-i18n-ignore': 'true', text: note.preview }) : null,
                ]),
            ]);
        });

        const counter = h('span', { class: 'bk-quiet bk-notes-count', text: notesCount() });
        const clearBtn = button('Clear', {
            variant: 'quiet',
            className: 'bk-notes-clear',
            hidden: !campaignNotes.length,
            onclick: () => {
                if (campaignNotes.trim()) previousDraft = { text: campaignNotes, activePresetId, name: presetDraftName };
                campaignNotes = '';
                textarea.value = '';
                counter.textContent = notesCount();
                clearBtn.hidden = true;
                activePresetId = '';
                presetDraftName = '';
                lastStatus = 'Cleared campaign notes.';
                renderDetail();
                onChange?.(current());
            },
        });
        const textarea = h('textarea', {
            class: 'text_pole bk-input bk-campaign-notes',
            id: 'bk-setup-campaign-notes',
            rows: '3',
            maxlength: notesCap ? String(notesCap) : undefined,
            placeholder: 'Anything this story should know about you',
            oninput: event => {
                campaignNotes = fitNotes(event.target.value);
                counter.textContent = notesCount();
                clearBtn.hidden = !campaignNotes.length;
                onChange?.(current());
            },
        });
        textarea.value = campaignNotes;

        const activePreset = activePresetId ? presets.find(item => item.id === activePresetId) || null : null;
        if (activePresetId && !activePreset) activePresetId = '';
        const presetName = h('input', {
            type: 'text',
            class: 'text_pole bk-input bk-preset-name',
            id: 'bk-setup-preset-name',
            maxlength: String(PRESET_NAME_MAX),
            autocomplete: 'off',
            placeholder: activePreset ? 'Rename or save as new' : 'Name these notes',
            'aria-label': 'Name these notes',
            oninput: event => {
                presetDraftName = event.target.value;
            },
        });
        presetName.value = presetDraftName;
        const savePreset = async ({ replace = false } = {}) => {
            const name = presetName.value.trim().slice(0, PRESET_NAME_MAX);
            const text = campaignNotes.trim();
            if (!name || !text) {
                status('Write some notes and give them a name first.');
                return;
            }
            const oldId = replace && activePreset ? activePreset.id : '';
            try {
                // Save the replacement first so a failed write never loses the existing note.
                const result = await api?.createNote({ name, text, personaId: chosen.id });
                if (result?.note) {
                    presets = [result.note, ...presets.filter(item => item.id !== result.note.id && item.id !== oldId)];
                    activePresetId = result.note.id;
                    presetDraftName = result.note.name;
                    previousDraft = null;
                }
                if (oldId && oldId !== result?.note?.id) {
                    try {
                        await api?.deleteNote(oldId);
                    } catch {
                        // Replacement is already safely saved; keep user informed if cleanup failed.
                    }
                }
                lastStatus = oldId ? `Updated "${name}".` : `Saved "${name}".`;
                renderDetail();
            } catch (failure) {
                status(failure?.message || 'Those notes could not be saved.');
            }
        };
        const save = button(activePreset ? 'Update' : 'Save notes', {
            iconName: activePreset ? 'fa-pen' : 'fa-bookmark',
            variant: activePreset ? 'primary' : 'quiet',
            className: 'bk-preset-save',
            onclick: () => savePreset({ replace: Boolean(activePreset) }),
        });
        const saveNew = activePreset ? button('Save new', {
            iconName: 'fa-plus',
            variant: 'quiet',
            className: 'bk-preset-save-new',
            onclick: () => savePreset({ replace: false }),
        }) : null;
        const undoSwap = previousDraft ? button('Undo swap', {
            iconName: 'fa-rotate-left',
            variant: 'quiet',
            className: 'bk-preset-undo',
            onclick: () => {
                const prev = previousDraft;
                previousDraft = null;
                campaignNotes = fitNotes(prev.text || '');
                activePresetId = prev.activePresetId || '';
                presetDraftName = prev.name || '';
                lastStatus = 'Restored your previous text.';
                renderDetail();
                onChange?.(current());
            },
        }) : null;

        const reasons = h('ul', { class: 'bk-suggest-reasons', hidden: true });
        const suggestion = h('p', { class: 'bk-quiet bk-suggest-result', role: 'status', 'aria-live': 'polite' });
        const suggestWorking = createWorkingCard({ label: 'Reading your persona...', compact: true });
        suggestWorking.setActive(false);
        const suggest = button('Suggest an archetype', {
            iconName: 'fa-wand-magic-sparkles',
            variant: 'quiet',
            className: 'bk-suggest-go',
            disabled: !api,
            onclick: async () => {
                if (suggesting || !api) return;
                suggesting = true;
                suggest.disabled = true;
                suggestion.textContent = '';
                suggestWorking.setActive(true);
                suggestWorking.setLabel('Reading your persona...');
                try {
                    const result = await api.suggestCharacter({ personaId: chosen.id, noteIds: [...noteIds] });
                    onSuggest?.(result.archetype);
                    const pick = result.label || result.archetype;
                    suggestion.textContent = result.reason ? `Suggested: ${pick}. House pick, because ${reasonClause(result.reason, result.detail)}.` : `Suggested: ${pick}`;
                    reasons.replaceChildren(...(result.reasons || []).map(text => h('li', { 'data-i18n-ignore': 'true', text })));
                    reasons.hidden = !reasons.childNodes.length;
                } catch (failure) {
                    suggestion.textContent = failure?.message || 'No suggestion this time. Pick the archetype you like.';
                } finally {
                    suggesting = false;
                    suggestWorking.setActive(false);
                    suggest.disabled = false;
                }
            },
        });

        statusLine = h('p', { class: 'bk-quiet bk-preset-status', role: 'status', 'aria-live': 'polite', text: lastStatus });
        const rows = presetRows(chosen, textarea);
        detail.replaceChildren(...[
            h('div', { class: 'bk-persona-head' }, [
                portrait,
                h('div', { class: 'bk-persona-copy' }, [
                    h('strong', { class: 'bk-persona-title', 'data-i18n-ignore': 'true', text: chosen.name }),
                    chosen.title ? h('span', { class: 'bk-quiet', 'data-i18n-ignore': 'true', text: chosen.title }) : null,
                    chosen.descriptionPreview ? h('p', { class: 'bk-persona-description', 'data-i18n-ignore': 'true', text: chosen.descriptionPreview }) : null,
                ]),
            ]),
            noteRows.length ? h('fieldset', { class: 'bk-persona-notes' }, [
                h('legend', { class: 'bk-field-label', text: 'Scenario Notes' }),
                count,
                ...noteRows,
                lite ? null : h('label', { class: 'bk-persona-sprite' }, [spriteText, spritePick]),
            ]) : null,
            ...(lite ? [] : [
                h('p', { class: 'bk-persona-frozen', text: FROZEN_COPY }),
                h('label', { class: 'bk-field', for: 'bk-setup-campaign-notes' }, [
                    h('span', { class: 'bk-field-label', text: 'Notes for this campaign' }),
                    textarea,
                    h('div', { class: 'bk-notes-meta' }, [clearBtn, counter]),
                ]),
                h('div', { class: 'bk-presets' }, [
                    rows.length ? h('div', { class: 'bk-preset-list', role: 'group', 'aria-label': 'Saved notes' }, rows) : null,
                    h('div', { class: 'bk-preset-new' }, [presetName, h('div', { class: 'bk-preset-actions' }, [save, saveNew].filter(Boolean))]),
                    undoSwap || lastStatus ? h('div', { class: 'bk-preset-feedback' }, [statusLine, undoSwap].filter(Boolean)) : statusLine,
                ].filter(Boolean)),
                h('div', { class: 'bk-suggest' }, [suggest, suggestWorking.element, suggestion, reasons]),
            ]),
        ].filter(Boolean));
        detail.hidden = false;
        keepLoadedImages(previous, detail);
        for (const box of boxes) box.disabled = noteIds.length >= maxNotes && !box.checked;
    }

    renderDetail();

    const element = h('div', { class: 'bk-field bk-persona' }, [
        h('div', { class: 'bk-persona-picker', role: 'radiogroup', 'aria-label': 'Who are you playing?' }, options),
        detail,
    ]);

    return Object.freeze({
        element,
        current,
        // A build's persona and its chosen Scenario Notes.
        select(id, ids = []) {
            if (!list.some(item => item.id === id)) return;
            pick(id);
            noteIds = (persona()?.notes || []).map(note => note.id).filter(note => ids.includes(note));
            renderDetail();
            onChange?.(current());
        },
    });
}
