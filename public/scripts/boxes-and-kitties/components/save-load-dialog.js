// Save, Load and parking dialogs, loaded lazily.

import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { h } from '../ui.js';
import { tierDisplayLabel } from '../shared/labels.js';

/** A kamige has chapters where a campaign has acts. */
const inKamige = () => Boolean(document.getElementById('bk-root')?.dataset.bkKind);

const IGNORE = 'true';
let requestCounter = 0;

function makeRequestId(prefix) {
    return `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${(requestCounter += 1).toString(36)}`}`;
}

function restoreTriggerFocus(trigger) {
    if (trigger?.isConnected) trigger.focus?.();
}

// Cancel is the default and takes focus, so Enter or Escape never commits by accident.
async function ask(wrap, okButton, trigger) {
    const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
        okButton,
        cancelButton: 'Cancel',
        defaultResult: POPUP_RESULT.CANCELLED,
        allowVerticalScrolling: true,
    });
    const shown = popup.show();
    requestAnimationFrame(() => popup.cancelButton?.focus?.());
    if (await shown === POPUP_RESULT.AFFIRMATIVE) return true;
    restoreTriggerFocus(trigger);
    return false;
}

function radioGroup({ className = 'bk-park-chooser', legend, note, name, options, selected, onSelect }) {
    const list = h('div', { class: 'bk-park-chooser-list', role: 'radiogroup' });
    for (const option of options) {
        const label = h('label', {
            class: `bk-park-option${selected === option.value ? ' is-selected' : ''}${option.disabled ? ' is-disabled' : ''}`,
        });
        const radio = h('input', { class: 'bk-park-radio', type: 'radio', name, value: option.value });
        radio.checked = selected === option.value;
        radio.disabled = option.disabled === true;
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            for (const item of list.querySelectorAll('.bk-park-option')) item.classList.toggle('is-selected', item === label);
            onSelect(option.value);
        });
        label.append(radio, h('span', { class: 'bk-park-option-copy' }, [
            h('span', { class: 'bk-park-option-title', text: option.title, 'data-i18n-ignore': option.ignore }),
            h('span', { class: 'bk-park-option-meta', text: option.meta }),
        ]));
        list.append(label);
    }
    return h('fieldset', { class: className }, [
        h('legend', { class: 'bk-park-chooser-legend', text: legend }),
        note ? h('p', { class: 'bk-park-chooser-note', text: note }) : null,
        list,
    ]);
}

function buildParkChooser(activeCampaigns, selectedId, onSelect) {
    return radioGroup({
        legend: 'Which adventure should wait?',
        note: 'All active slots are full. Pick one adventure to park in Waiting; its turns stay safe and you can resume it later.',
        name: 'bk-park-choice',
        options: activeCampaigns.map(row => ({
            value: row.id,
            title: row.title || 'Untitled adventure',
            ignore: IGNORE,
            meta: inKamige() ? `Chapter ${row.act ?? 1} · Turn ${row.turn ?? 0}` : `Act ${row.act ?? 1} · Turn ${row.turn ?? 0}`,
        })),
        selected: selectedId,
        onSelect,
    });
}

function titleRef(title) {
    return title ? h('p', { class: 'bk-load-confirm-title-ref', text: title, 'data-i18n-ignore': IGNORE }) : null;
}

// Asks, sends, and when the Hall filled up meanwhile asks once more with the park list.
async function withParking({ parkList, needsPark, trigger, build, send }) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const pick = { id: needsPark ? (parkList[0]?.id || null) : null };
        const park = needsPark && parkList.length > 0
            ? buildParkChooser(parkList, pick.id, id => { pick.id = id; })
            : null;
        const view = build(park, needsPark);
        if (view && !await ask(view.wrap, view.okButton, trigger)) return { cancelled: true };
        try {
            return { result: await send(pick.id ? { park: pick.id } : {}) };
        } catch (error) {
            if (attempt === 0 && error?.code === 'choose_park' && error.body?.active?.length) {
                parkList = error.body.active;
                needsPark = true;
                continue;
            }
            restoreTriggerFocus(trigger);
            return { error };
        }
    }
    restoreTriggerFocus(trigger);
    return { cancelled: true };
}

function activeList(activeCampaigns, ...exclude) {
    return Array.isArray(activeCampaigns) ? activeCampaigns.filter(row => row?.id && !exclude.includes(row.id)) : [];
}

export async function confirmSaveOnce({ api, campaignId, seq, revision = 0, turn = 0, act = 1, trigger = null }) {
    const wrap = h('div', { id: 'bk-save-confirm', class: 'bk-save-confirm' }, [
        h('h3', { class: 'bk-save-confirm-title', text: 'Use your only save?' }),
        h('p', {
            class: 'bk-save-confirm-lead',
            text: 'Each adventure gets one deliberate save, and it cannot be replaced or reset. You can load it as many times as you like, even after the adventure ends.',
        }),
        h('p', {
            class: 'bk-save-confirm-note',
            text: inKamige()
                ? `Marks Chapter ${act}, Turn ${turn}. A roll already made stays the same if you load later.`
                : `Marks Act ${act}, Turn ${turn}. A roll already made stays the same if you load later.`,
        }),
    ]);
    if (!await ask(wrap, 'Save once', trigger)) return { saved: false, cancelled: true };
    try {
        const result = await api.saveCampaignOnce(campaignId, { seq, revision, requestId: makeRequestId('save'), confirm: true });
        return { saved: true, result };
    } catch (error) {
        restoreTriggerFocus(trigger);
        return { saved: false, error };
    }
}

export async function confirmLoadSave({
    api,
    campaignId,
    title = '',
    save = null,
    tier = '',
    isIroncat = false,
    isEnded = false,
    kittyless = false,
    activeCampaigns = [],
    maxActive = 12,
    trigger = null,
}) {
    // The family's live run closes and frees its slot.
    const liveId = save?.liveId;
    const parkList = activeList(activeCampaigns, campaignId, liveId);
    const savedTurn = Number.isInteger(save?.turn) ? save.turn : 0;
    const savedAct = Number.isInteger(save?.act) ? save.act : 1;
    const requestId = makeRequestId('load');
    const outcome = await withParking({
        parkList,
        needsPark: Boolean((!liveId || save.liveParked) && parkList.length >= maxActive),
        trigger,
        build: (park, needsPark) => ({
            wrap: h('div', { id: 'bk-load-confirm', class: 'bk-load-confirm' }, [
                h('h3', { class: 'bk-load-confirm-title', text: 'Load your save?' }),
                h('p', {
                    class: 'bk-load-confirm-lead',
                    text: isEnded && !liveId
                        ? (inKamige()
                            ? `Starts a new continuation from Chapter ${savedAct}, Turn ${savedTurn}. Your finished Chronicle stays untouched in the Hall of Records.`
                            : `Starts a new continuation from Act ${savedAct}, Turn ${savedTurn}. Your finished Chronicle stays untouched in the Hall of Records.`)
                        : (inKamige()
                            ? `Starts a fresh continuation from Chapter ${savedAct}, Turn ${savedTurn}. Your current run closes as Continued from save. A roll already made stays the same.`
                            : `Starts a fresh continuation from Act ${savedAct}, Turn ${savedTurn}. Your current run closes as Continued from save. A roll already made stays the same.`),
                }),
                titleRef(title),
                isIroncat === true || tier === 'ironcat'
                    ? h('p', { class: 'bk-load-confirm-ironcat' }, [
                        h('span', { class: 'bk-badge bk-badge-ironcat-continued', text: tierDisplayLabel('ironcat', { kittyless, continuedFromSave: true }) }),
                        h('span', { text: ' Rerolls and Second Winds stay off, and this run is openly marked as continued from save.' }),
                    ])
                    : null,
                park,
            ]),
            okButton: needsPark ? 'Park & load save' : 'Load save',
        }),
        send: park => api.loadCampaignFromSave(campaignId, {
            revision: Number.isInteger(save?.revision) ? save.revision : 0,
            currentId: save?.currentId ?? null,
            currentSeq: Number.isInteger(save?.currentSeq) ? save.currentSeq : null,
            requestId,
            confirm: true,
            ...park,
        }),
    });
    return outcome.result ? { loaded: true, id: outcome.result.id, result: outcome.result } : { loaded: false, ...outcome };
}

export async function confirmRestart({ api, campaignId, title = '', restart = null, activeCampaigns = [], maxActive = 12, trigger = null }) {
    let point = 'beginning';
    const parkList = activeList(activeCampaigns);
    const requestId = makeRequestId('restart');
    const outcome = await withParking({
        parkList,
        needsPark: parkList.length >= maxActive,
        trigger,
        build: (park, needsPark) => ({
            wrap: h('div', { id: 'bk-restart-confirm', class: 'bk-restart-confirm' }, [
                h('h3', { class: 'bk-load-confirm-title', text: 'Play this adventure again?' }),
                h('p', {
                    class: 'bk-load-confirm-lead',
                    text: 'Starts a separate copy with fresh dice and its own one-time save. This record stays sealed in the Hall of Records, and its ending and save do not change.',
                }),
                titleRef(title),
                radioGroup({
                    className: 'bk-park-chooser bk-restart-points',
                    legend: 'Start from',
                    name: 'bk-restart-point',
                    options: [
                        { value: 'beginning', title: 'The beginning', meta: 'The opening scene' },
                        {
                            value: 'save',
                            title: 'Saved checkpoint',
                            meta: Number.isInteger(restart?.savedTurn)
                                ? (inKamige() ? `Chapter ${restart.savedAct ?? 1} · Turn ${restart.savedTurn}` : `Act ${restart.savedAct ?? 1} · Turn ${restart.savedTurn}`)
                                : 'No checkpoint was saved',
                            disabled: restart?.fromSave !== true,
                        },
                    ],
                    selected: point,
                    onSelect: value => { point = value; },
                }),
                park,
            ]),
            okButton: needsPark ? 'Park & start copy' : 'Start copy',
        }),
        send: park => api.restartArchivedCampaign(campaignId, { from: point, requestId, confirm: true, ...park }),
    });
    return outcome.result ? { restarted: true, id: outcome.result.id, result: outcome.result } : { restarted: false, ...outcome };
}

export async function confirmActivateParked({ api, campaign, activeCampaigns = [], maxActive = 12, trigger = null }) {
    const parkList = activeList(activeCampaigns, campaign?.id);
    const requestId = makeRequestId('activate');
    const outcome = await withParking({
        parkList,
        needsPark: parkList.length >= maxActive,
        trigger,
        // With a free slot there is nothing to ask.
        build: park => (park
            ? {
                wrap: h('div', { id: 'bk-activate-confirm', class: 'bk-load-confirm' }, [
                    h('h3', { class: 'bk-load-confirm-title', text: 'Resume this adventure?' }),
                    park,
                ]),
                okButton: 'Swap & resume',
            }
            : null),
        send: park => api.activateCampaign(campaign.id, {
            seq: Number.isInteger(campaign.seq) ? campaign.seq : 0,
            revision: Number.isInteger(campaign.revision) ? campaign.revision : 0,
            requestId,
            ...park,
        }),
    });
    return outcome.result ? { activated: true, result: outcome.result } : { activated: false, ...outcome };
}
