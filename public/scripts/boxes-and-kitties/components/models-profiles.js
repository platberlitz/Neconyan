import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { h } from '../ui.js';
import { storytellerField } from './storyteller.js';
import { decisionPickerField } from './decision-picker.js';

const bkRoot = () => document.getElementById('bk-root');

const POLISH_OPTIONS = [
    ['auto', 'Auto (follows tier)'],
    ['off', 'Off (fastest, 1 call)'],
    ['proofreader', 'Proofreader only (+1 call)'],
    ['dialogue', 'Dialogue Humaniser only (+1 call)'],
    ['both', 'Proofreader + Dialogue Humaniser (+2 calls)'],
];

async function patchGlobal(api, read, adopt, patch) {
    try {
        const res = await api.putSettings(read()?.revision ?? 0, patch);
        adopt(res);
        return res;
    } catch (err) {
        if (err?.code !== 'settings_conflict') throw err;
        const fresh = err.data?.settings || await api.settings();
        adopt(fresh);
        const res = await api.putSettings(fresh?.revision ?? 0, patch);
        adopt(res);
        return res;
    }
}

export async function openModelsProfiles({ api, onSaved, say, returnFocus } = {}) {
    let snap;
    let rules = null;
    try {
        [snap, rules] = await Promise.all([api.settings(), Promise.resolve(api.rules?.()).catch(() => null)]);
    } catch (err) {
        say?.(err?.message || 'Could not load global model settings.');
        return;
    }
    const read = () => snap;
    let stField;
    let decField;
    const adopt = next => {
        if (!next) return;
        snap = { ...snap, ...next };
        onSaved?.(snap);
        stField?.draw();
        decField?.draw();
    };

    stField = storytellerField({ api, read, adopt, say, id: 'bk-mp-storyteller' });
    decField = decisionPickerField({ api, read, adopt, decisionRules: () => rules?.decision ?? null, say, id: 'bk-mp-decision' });

    const polishSelect = h('select', { id: 'bk-mp-polish-mode', class: 'text_pole bk-input' },
        POLISH_OPTIONS.map(([value, label]) => h('option', { value }, [label])));
    polishSelect.value = snap?.values?.prose?.polishMode || 'auto';
    const polishMsg = h('span', { class: 'bk-models-popup-status', role: 'status', 'aria-live': 'polite' });
    polishSelect.addEventListener('change', async () => {
        polishSelect.disabled = true;
        polishMsg.textContent = '';
        try {
            const curProse = read()?.values?.prose || {};
            await patchGlobal(api, read, adopt, { prose: { ...curProse, polishMode: polishSelect.value } });
            polishMsg.textContent = 'Saved global Proofreader and Dialogue Humaniser setting.';
            say?.(polishMsg.textContent);
        } catch (err) {
            polishSelect.value = read()?.values?.prose?.polishMode || 'auto';
            polishMsg.textContent = err?.message || 'That polish setting could not be saved.';
            say?.(polishMsg.textContent);
        } finally {
            polishSelect.disabled = false;
        }
    });

    const textBlock = (id, title, hint, placeholder, initial, max, btnText, key, okText, failText) => {
        const input = h('textarea', { id, class: 'bk-models-popup-textarea', rows: max > 400 ? '3' : '2', maxlength: String(max), placeholder });
        input.value = initial;
        const msg = h('span', { class: 'bk-models-popup-status', role: 'status', 'aria-live': 'polite' });
        const saveBtn = h('button', { type: 'button', class: 'bk-button bk-button-quiet' }, [btnText]);
        saveBtn.addEventListener('click', async () => {
            saveBtn.disabled = true;
            msg.textContent = '';
            try {
                const res = await patchGlobal(api, read, adopt, { [key]: input.value });
                input.value = res?.values?.[key] ?? input.value;
                msg.textContent = okText;
                say?.(okText);
            } catch (err) {
                msg.textContent = err?.message || failText;
                say?.(msg.textContent);
            } finally {
                saveBtn.disabled = false;
            }
        });
        return h('div', { class: 'bk-models-popup-section' }, [
            h('h3', { class: 'bk-models-popup-heading' }, [title]),
            h('p', { class: 'bk-models-popup-hint' }, [hint]),
            input,
            h('div', { class: 'bk-models-popup-actions' }, [saveBtn, msg]),
        ]);
    };

    const body = h('div', { id: 'bk-models-popup', class: 'bk-models-popup' }, [
        h('h2', { class: 'bk-models-popup-title' }, ['Models & global settings']),
        h('p', { class: 'bk-models-popup-hint' }, ['Changes take effect on the next turn or image across active campaigns. Archived Chronicles stay untouched.']),
        h('div', { class: 'bk-models-popup-section' }, [h('h3', { class: 'bk-models-popup-heading' }, ['Storyteller and profiles']), stField.element]),
        h('div', { class: 'bk-models-popup-section' }, [h('h3', { class: 'bk-models-popup-heading' }, ['Decisions model']), decField.element]),
        h('div', { class: 'bk-models-popup-section' }, [
            h('h3', { class: 'bk-models-popup-heading' }, ['Proofreader & Dialogue Humaniser (global)']),
            h('label', { class: 'sr-only', for: 'bk-mp-polish-mode' }, ['Proofreader & Dialogue Humaniser (global)']),
            polishSelect,
            polishMsg,
        ]),
        textBlock('bk-mp-custom-prompt', 'Narrative instructions (global)',
            'Adjust tone and pacing across active campaigns. Frozen hard rules stay locked.',
            'Tone or pacing notes applied to all active campaigns...',
            snap?.values?.customPrompt || '', Number(rules?.customPromptMaxChars) || 1200,
            'Save narrative notes', 'customPrompt', 'Saved global narrative instructions.', 'Narrative instructions could not be saved.'),
        textBlock('bk-mp-art-instructions', 'Image generation instructions (global)',
            'Applied to scene backgrounds and sprites across active campaigns unless overridden for one image.',
            'Style or rendering cues for Quick Image Gen (e.g. watercolour ink wash, warm candlelight)...',
            snap?.values?.artInstructions || '', Number(rules?.artInstructionsMaxChars) || 240,
            'Save image instructions', 'artInstructions', 'Saved global image generation instructions.', 'Image generation instructions could not be saved.'),
    ]);
    stField.draw();
    decField.draw();

    await new Popup(body, POPUP_TYPE.TEXT, null, {
        okButton: 'Done',
        cancelButton: false,
        wide: true,
        large: true,
        host: bkRoot(),
    }).show();
    body.replaceChildren();
    returnFocus?.focus?.();
}

export async function openSceneArtDialog({ api, campaignId, say, returnFocus } = {}) {
    let globalNote = '';
    try { globalNote = (await api.settings())?.values?.artInstructions || ''; } catch { /* non-blocking */ }

    const noteInput = h('textarea', {
        id: 'bk-scene-art-note',
        class: 'bk-models-popup-textarea',
        rows: '2',
        maxlength: '240',
        placeholder: globalNote || 'Optional image style note for this scene...',
    });
    const body = h('div', { id: 'bk-scene-art-popup', class: 'bk-models-popup' }, [
        h('h2', { class: 'bk-models-popup-title' }, ['Create scene art']),
        h('p', { class: 'bk-models-popup-hint' }, [
            globalNote
                ? `Global image instructions apply automatically: ${globalNote}. Enter a note below only to override them for this scene.`
                : 'Optional custom instructions for this scene background. Leave blank to use your global image instructions.',
        ]),
        h('label', { class: 'sr-only', for: 'bk-scene-art-note' }, ['Per-scene image instructions (optional)']),
        noteInput,
    ]);
    const result = await new Popup(body, POPUP_TYPE.CONFIRM, null, {
        okButton: 'Create scene art',
        cancelButton: 'Cancel',
        host: bkRoot(),
    }).show();
    const styleNote = noteInput.value.trim();
    body.replaceChildren();
    returnFocus?.focus?.();
    if (result !== POPUP_RESULT.AFFIRMATIVE) return;

    say?.('Queueing artwork with Quick Image Gen...');
    try {
        await api.generateCampaignAsset(campaignId, { kind: 'background', slot: 'scene', backgroundJob: true, ...(styleNote ? { styleNote } : {}) });
        say?.('Queued scene artwork in the background.');
    } catch (err) {
        say?.(err?.message || 'Could not queue scene artwork.');
    }
}
