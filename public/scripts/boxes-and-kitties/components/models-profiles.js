import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { h } from '../ui.js';
import { fillProfileSelect, storytellerField } from './storyteller.js';
import { decisionPickerField } from './decision-picker.js';
import { createStoryControls, campaignLengthState } from './story-controls.js';
import { putSettingsPatch } from './settings-patch.js';
import { surpriseChoice, surpriseValue } from '../shared/surprise-adopt.js';

const bkRoot = () => document.getElementById('bk-root');

const POLISH_OPTIONS = [
    ['auto', 'Auto (follows tier)'],
    ['off', 'Off (fastest, 1 call)'],
    ['proofreader', 'Proofreader only (+1 call)'],
    ['dialogue', 'Dialogue Humaniser only (+1 call)'],
    ['both', 'Proofreader + Dialogue Humaniser (+2 calls)'],
];

export async function openModelsProfiles({ api, getView = null, onViewUpdate = null, onSaved, say, returnFocus, focusSection = '' } = {}) {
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
    let builderField;
    const adopt = next => {
        if (!next) return;
        snap = { ...snap, ...next };
        onSaved?.(snap);
        stField?.draw();
        decField?.draw();
        builderField?.draw();
    };
    const patchGlobal = async patch => {
        const res = await putSettingsPatch(api, snap, patch);
        adopt(res);
        return res;
    };

    stField = storytellerField({ api, read, adopt, say, id: 'bk-mp-storyteller', split: true });
    decField = decisionPickerField({ api, read, adopt, decisionRules: () => rules?.decision ?? null, say, id: 'bk-mp-decision' });

    let liveView = typeof getView === 'function' ? getView() : null;
    const sec = (title, hint, kids, name) => h('div', { class: 'bk-models-popup-section', dataset: name && { bkMpSection: name } }, [
        h('h3', { class: 'bk-models-popup-heading' }, [title]),
        hint ? h('p', { class: 'bk-models-popup-hint' }, [hint]) : null,
        ...kids,
    ].filter(Boolean));

    const storyLengthSection = liveView?.id && liveView?.state && api.putTable ? (() => {
        const campaignId = liveView.id;
        // Saving the table answers { seq, state, campaign }; only the full campaign view carries the art.
        const adoptCampaign = next => {
            const fresh = next?.campaign?.state ? next.campaign : next;
            if (fresh?.state && fresh.id === campaignId) { liveView = fresh; onViewUpdate?.(fresh); }
        };
        const putTable = async patch => {
            const send = async () => adoptCampaign(await api.putTable(campaignId, { seq: liveView.state.seq, ...patch }));
            try {
                await send();
            } catch (e) {
                if (e?.code !== 'stale_seq') throw e;
                adoptCampaign(await api.campaign(campaignId));
                await send();
            }
        };
        const sc = createStoryControls({
            catalog: rules?.story ?? null,
            initial: liveView.state?.table?.story,
            mode: 'campaign',
            readOnly: liveView.state?.status === 'archived',
            lengthOnly: true,
            idPrefix: 'bk-mp-story',
            campaignLength: {
                ...campaignLengthState(liveView),
                onSave: async next => {
                    await putTable({ length: next });
                    say?.('Campaign length updated.');
                    return campaignLengthState(liveView);
                },
            },
            onSaveCampaign: async next => {
                await putTable({ story: next });
                say?.('Story settings saved for this campaign.');
                return 'Saved for this campaign; applies from the next turn.';
            },
        });
        return sec('Story length', 'Campaign, turn and dialogue length for this campaign. Also in Table Studio.', [sc.element], 'story-length');
    })() : null;

    const polishSelect = h('select', { id: 'bk-mp-polish-mode', class: 'text_pole bk-input' },
        POLISH_OPTIONS.map(([value, label]) => h('option', { value }, [label])));
    polishSelect.value = snap?.values?.prose?.polishMode || 'auto';
    const polishMsg = h('span', { class: 'bk-models-popup-status', role: 'status', 'aria-live': 'polite' });
    polishSelect.addEventListener('change', async () => {
        polishSelect.disabled = true;
        polishMsg.textContent = '';
        try {
            await patchGlobal({ prose: { ...(read()?.values?.prose || {}), polishMode: polishSelect.value } });
            polishMsg.textContent = 'Saved global Proofreader and Dialogue Humaniser setting.';
        } catch (err) {
            polishSelect.value = read()?.values?.prose?.polishMode || 'auto';
            polishMsg.textContent = err?.message || 'That polish setting could not be saved.';
        } finally {
            say?.(polishMsg.textContent);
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
                const res = await patchGlobal({ [key]: input.value });
                input.value = res?.values?.[key] ?? input.value;
                msg.textContent = okText;
            } catch (err) {
                msg.textContent = err?.message || failText;
            } finally {
                say?.(msg.textContent);
                saveBtn.disabled = false;
            }
        });
        return sec(title, hint, [input, h('div', { class: 'bk-models-popup-actions' }, [saveBtn, msg])]);
    };

    const modelsSection = sec('Models', null, [stField.element, decField.element], 'models');

    const surpriseSelect = h('select', { id: 'bk-mp-surprise-profile', class: 'text_pole bk-input', 'data-bk-mp-surprise': '' });
    const surpriseMsg = h('span', { class: 'bk-models-popup-status', role: 'status', 'aria-live': 'polite' });
    const drawSurprise = () => fillProfileSelect(surpriseSelect, surpriseValue(read()?.values?.surpriseProfile), read()?.storyteller || null, {
        allowEmpty: true, emptyText: 'Same as scenario prep model', exclude: new Set(['active']),
    });
    surpriseSelect.addEventListener('change', async () => {
        surpriseSelect.disabled = true;
        surpriseMsg.textContent = '';
        try {
            await patchGlobal({ surpriseProfile: surpriseChoice(surpriseSelect.value) });
            surpriseMsg.textContent = 'Saved the Surprise Me connection to your account.';
        } catch (err) {
            if (err?.data?.settings) adopt(err.data.settings);
            surpriseMsg.textContent = err?.message || 'That setting could not be saved.';
        } finally {
            drawSurprise();
            say?.(surpriseMsg.textContent);
            surpriseSelect.disabled = false;
        }
    });
    drawSurprise();
    const surpriseSection = sec('Surprise Me', 'The connection Surprise Me uses to draw a scenario. Saved to your account, so every device uses it.', [
        h('label', { class: 'sr-only', for: 'bk-mp-surprise-profile' }, ['Surprise Me connection']),
        surpriseSelect,
        surpriseMsg,
    ], 'surprise');
    // The Campaign Builder's own controls, loaded with this popup; Simple Mode leaves the section out.
    const builderSection = document.documentElement.classList.contains('neconyan-simple-mode') ? null
        : sec('Campaign Builder', 'The models that write campaign builds. Each has the scenario prep fallbacks above behind it.', [], 'builder');
    if (builderSection) {
        import('../builder/models.js').then(({ modelChoice }) => {
            builderField = modelChoice({ api, link: { read, adopt }, id: 'bk-mp-builder' });
            builderSection.append(builderField.element);
        }).catch(() => { builderSection.hidden = true; });
    }
    const fallbacksSection = sec('Fallbacks', 'Backup connections tried in order when a primary model fails or times out.', [stField.fallbacksElement], 'fallbacks');

    const body = h('div', { id: 'bk-models-popup', class: 'bk-models-popup' }, [
        h('h2', { class: 'bk-models-popup-title' }, ['Models & global settings']),
        h('p', { class: 'bk-models-popup-hint' }, ['Changes take effect on the next turn or image across active campaigns. Archived Chronicles stay untouched.']),
        storyLengthSection,
        modelsSection,
        fallbacksSection,
        surpriseSection,
        builderSection,
        sec('Proofreader & Dialogue Humaniser (global)', null, [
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
    ].filter(Boolean));
    stField.draw();
    decField.draw();

    const popup = new Popup(body, POPUP_TYPE.TEXT, null, {
        okButton: 'Done',
        cancelButton: false,
        wide: true,
        large: true,
        host: bkRoot(),
    });
    const shown = popup.show();
    const focusAt = { models: modelsSection, fallbacks: fallbacksSection }[focusSection];
    if (focusAt) {
        requestAnimationFrame(() => {
            focusAt.scrollIntoView?.({ block: 'start' });
            if (focusAt === modelsSection) stField.focus();
            else focusAt.querySelector('select')?.focus();
        });
    }
    await shown;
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
