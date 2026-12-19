// Save, Load and parking dialogs, loaded lazily.

import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { h } from '../ui.js';
import { tierDisplayLabel } from '../shared/labels.js';

function el(tag, { className, attrs, ...rest } = {}, children = []) {
    const props = { ...rest };
    if (className) props.class = className;
    if (attrs && typeof attrs === 'object') Object.assign(props, attrs);
    return h(tag, props, children);
}

let requestCounter = 0;

function makeRequestId(prefix = 'bk') {
    requestCounter += 1;
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return `${prefix}-${globalThis.crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now().toString(36)}-${requestCounter.toString(36)}`;
}

function focusCancelSoon(popup) {
    const apply = () => {
        const cancel = popup?.cancelButton;
        if (cancel && typeof cancel.focus === 'function') cancel.focus();
    };
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => apply());
    } else {
        setTimeout(apply, 0);
    }
}

function restoreTriggerFocus(trigger) {
    if (trigger && typeof trigger.focus === 'function' && trigger.isConnected) {
        trigger.focus();
    }
}

function buildParkChooser(activeCampaigns, selectedId, onSelect) {
    const section = el('fieldset', { className: 'bk-park-chooser' });
    section.append(el('legend', {
        className: 'bk-park-chooser-legend',
        text: 'Which adventure should wait?',
    }));
    section.append(el('p', {
        className: 'bk-park-chooser-note',
        text: 'All active slots are full. Pick one adventure to park in Waiting; its turns stay safe and you can resume it later.',
    }));
    const list = el('div', { className: 'bk-park-chooser-list', attrs: { role: 'radiogroup' } });
    for (const row of activeCampaigns) {
        const label = el('label', {
            className: `bk-park-option${selectedId === row.id ? ' is-selected' : ''}`,
        });
        const radio = el('input', {
            className: 'bk-park-radio',
            attrs: {
                type: 'radio',
                name: 'bk-park-choice',
                value: row.id,
            },
        });
        radio.checked = selectedId === row.id;
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            for (const item of list.querySelectorAll('.bk-park-option')) {
                item.classList.toggle('is-selected', item === label);
            }
            onSelect(row.id);
        });
        const copy = el('span', { className: 'bk-park-option-copy' });
        copy.append(
            el('span', { className: 'bk-park-option-title', text: row.title || 'Untitled adventure', attrs: { 'data-i18n-ignore': 'true' } }),
            el('span', {
                className: 'bk-park-option-meta',
                text: `Act ${row.act ?? 1} · Turn ${row.turn ?? 0}`,
            }),
        );
        label.append(radio, copy);
        list.append(label);
    }
    section.append(list);
    return section;
}

export async function confirmSaveOnce({
    api,
    campaignId,
    seq,
    revision = 0,
    turn = 0,
    act = 1,
    trigger = null,
}) {
    const wrap = el('div', { id: 'bk-save-confirm', className: 'bk-save-confirm' });
    wrap.append(
        el('h3', { className: 'bk-save-confirm-title', text: 'Use your only save?' }),
        el('p', {
            className: 'bk-save-confirm-lead',
            text: 'Each adventure gets one deliberate save, and it cannot be replaced or reset. You can load it as many times as you like, even after the adventure ends.',
        }),
        el('p', {
            className: 'bk-save-confirm-note',
            text: `Marks Act ${act}, Turn ${turn}. A roll already made stays the same if you load later.`,
        }),
    );

    const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Save once',
        cancelButton: 'Cancel',
        defaultResult: POPUP_RESULT.CANCELLED,
        allowVerticalScrolling: true,
    });
    const showPromise = popup.show();
    focusCancelSoon(popup);
    const decision = await showPromise;
    if (decision !== POPUP_RESULT.AFFIRMATIVE) {
        restoreTriggerFocus(trigger);
        return { saved: false, cancelled: true };
    }

    const requestId = makeRequestId('save');
    try {
        const result = await api.saveCampaignOnce(campaignId, {
            seq,
            revision,
            requestId,
            confirm: true,
        });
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
    isIroncat: isIroncatProp = false,
    isEnded = false,
    kittyless = false,
    activeCampaigns = [],
    maxActive = 12,
    trigger = null,
}) {
    // The family's live run closes and frees its slot.
    const liveId = save?.liveId;
    let parkList = Array.isArray(activeCampaigns) ? activeCampaigns.filter(row => row?.id && row.id !== campaignId && row.id !== liveId) : [];
    let needsPark = Boolean((!liveId || save.liveParked) && parkList.length >= maxActive);
    const isIroncat = isIroncatProp === true || tier === 'ironcat';
    const requestId = makeRequestId('load');

    for (let attempt = 0; attempt < 2; attempt += 1) {
        let chosenPark = needsPark ? (parkList[0]?.id || null) : null;
        const wrap = el('div', { id: 'bk-load-confirm', className: 'bk-load-confirm' });
        wrap.append(el('h3', { className: 'bk-load-confirm-title', text: 'Load your save?' }));

        const savedTurn = Number.isInteger(save?.turn) ? save.turn : 0;
        const savedAct = Number.isInteger(save?.act) ? save.act : 1;
        const leadText = isEnded && !liveId
            ? `Starts a new continuation from Act ${savedAct}, Turn ${savedTurn}. Your finished Chronicle stays untouched in the Hall of Records.`
            : `Starts a fresh continuation from Act ${savedAct}, Turn ${savedTurn}. Your current run closes as Continued from save. A roll already made stays the same.`;
        wrap.append(el('p', { className: 'bk-load-confirm-lead', text: leadText }));

        if (title) {
            wrap.append(el('p', {
                className: 'bk-load-confirm-title-ref',
                text: title,
                attrs: { 'data-i18n-ignore': 'true' },
            }));
        }

        if (isIroncat) {
            const ironBadge = tierDisplayLabel('ironcat', { kittyless, continuedFromSave: true });
            const note = el('p', { className: 'bk-load-confirm-ironcat' });
            note.append(
                el('span', { className: 'bk-badge bk-badge-ironcat-continued', text: ironBadge }),
                el('span', {
                    text: ' Rerolls and Second Winds stay off, and this run is openly marked as continued from save.',
                }),
            );
            wrap.append(note);
        }

        if (needsPark && parkList.length > 0) {
            wrap.append(buildParkChooser(parkList, chosenPark, id => {
                chosenPark = id;
            }));
        }

        const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
            okButton: needsPark ? 'Park & load save' : 'Load save',
            cancelButton: 'Cancel',
            defaultResult: POPUP_RESULT.CANCELLED,
            allowVerticalScrolling: true,
        });
        const showPromise = popup.show();
        focusCancelSoon(popup);
        const decision = await showPromise;
        if (decision !== POPUP_RESULT.AFFIRMATIVE) {
            restoreTriggerFocus(trigger);
            return { loaded: false, cancelled: true };
        }

        const payload = {
            revision: Number.isInteger(save?.revision) ? save.revision : 0,
            currentId: save?.currentId ?? null,
            currentSeq: Number.isInteger(save?.currentSeq) ? save.currentSeq : null,
            requestId,
            confirm: true,
            ...(chosenPark ? { park: chosenPark } : {}),
        };
        try {
            const result = await api.loadCampaignFromSave(campaignId, payload);
            return { loaded: true, id: result.id, result };
        } catch (error) {
            if (attempt === 0 && error?.code === 'choose_park' && error.body?.active?.length) {
                parkList = error.body.active;
                needsPark = true;
                continue;
            }
            restoreTriggerFocus(trigger);
            return { loaded: false, error };
        }
    }

    restoreTriggerFocus(trigger);
    return { loaded: false, cancelled: true };
}

function buildRestartPoints(restart, selected, onSelect) {
    const section = el('fieldset', { className: 'bk-park-chooser bk-restart-points' });
    section.append(el('legend', { className: 'bk-park-chooser-legend', text: 'Start from' }));
    const list = el('div', { className: 'bk-park-chooser-list', attrs: { role: 'radiogroup' } });
    const savedAt = Number.isInteger(restart?.savedTurn)
        ? `Act ${restart.savedAct ?? 1} · Turn ${restart.savedTurn}`
        : 'No checkpoint was saved';
    const points = [
        { value: 'beginning', title: 'The beginning', meta: 'The opening scene', enabled: true },
        { value: 'save', title: 'Saved checkpoint', meta: savedAt, enabled: restart?.fromSave === true },
    ];
    for (const point of points) {
        const label = el('label', {
            className: `bk-park-option${selected === point.value ? ' is-selected' : ''}${point.enabled ? '' : ' is-disabled'}`,
        });
        const radio = el('input', {
            className: 'bk-park-radio',
            attrs: { type: 'radio', name: 'bk-restart-point', value: point.value },
        });
        radio.checked = selected === point.value;
        radio.disabled = !point.enabled;
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            for (const item of list.querySelectorAll('.bk-park-option')) {
                item.classList.toggle('is-selected', item === label);
            }
            onSelect(point.value);
        });
        const copy = el('span', { className: 'bk-park-option-copy' });
        copy.append(
            el('span', { className: 'bk-park-option-title', text: point.title }),
            el('span', { className: 'bk-park-option-meta', text: point.meta }),
        );
        label.append(radio, copy);
        list.append(label);
    }
    section.append(list);
    return section;
}

export async function confirmRestart({
    api,
    campaignId,
    title = '',
    restart = null,
    activeCampaigns = [],
    maxActive = 12,
    trigger = null,
}) {
    let parkList = Array.isArray(activeCampaigns) ? activeCampaigns.filter(row => row?.id) : [];
    let needsPark = parkList.length >= maxActive;
    let point = 'beginning';
    const requestId = makeRequestId('restart');

    for (let attempt = 0; attempt < 2; attempt += 1) {
        let chosenPark = needsPark ? (parkList[0]?.id || null) : null;
        const wrap = el('div', { id: 'bk-restart-confirm', className: 'bk-restart-confirm' });
        wrap.append(
            el('h3', { className: 'bk-load-confirm-title', text: 'Play this adventure again?' }),
            el('p', {
                className: 'bk-load-confirm-lead',
                text: 'Starts a separate copy with fresh dice and its own one-time save. This record stays sealed in the Campaign Register, and its ending and save do not change.',
            }),
        );
        if (title) {
            wrap.append(el('p', {
                className: 'bk-load-confirm-title-ref',
                text: title,
                attrs: { 'data-i18n-ignore': 'true' },
            }));
        }
        wrap.append(buildRestartPoints(restart, point, value => {
            point = value;
        }));
        if (needsPark && parkList.length > 0) {
            wrap.append(buildParkChooser(parkList, chosenPark, id => {
                chosenPark = id;
            }));
        }

        const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
            okButton: needsPark ? 'Park & start copy' : 'Start copy',
            cancelButton: 'Cancel',
            defaultResult: POPUP_RESULT.CANCELLED,
            allowVerticalScrolling: true,
        });
        const showPromise = popup.show();
        focusCancelSoon(popup);
        const decision = await showPromise;
        if (decision !== POPUP_RESULT.AFFIRMATIVE) {
            restoreTriggerFocus(trigger);
            return { restarted: false, cancelled: true };
        }

        try {
            const result = await api.restartArchivedCampaign(campaignId, {
                from: point,
                requestId,
                confirm: true,
                ...(chosenPark ? { park: chosenPark } : {}),
            });
            return { restarted: true, id: result.id, result };
        } catch (error) {
            if (attempt === 0 && error?.code === 'choose_park' && error.body?.active?.length) {
                parkList = error.body.active;
                needsPark = true;
                continue;
            }
            restoreTriggerFocus(trigger);
            return { restarted: false, error };
        }
    }

    restoreTriggerFocus(trigger);
    return { restarted: false, cancelled: true };
}

export async function confirmActivateParked({
    api,
    campaign,
    activeCampaigns = [],
    maxActive = 12,
    trigger = null,
}) {
    let parkList = Array.isArray(activeCampaigns) ? activeCampaigns.filter(row => row?.id && row.id !== campaign?.id) : [];
    let needsPark = parkList.length >= maxActive;
    const requestId = makeRequestId('activate');

    for (let attempt = 0; attempt < 2; attempt += 1) {
        let chosenPark = needsPark ? (parkList[0]?.id || null) : null;
        if (needsPark && parkList.length > 0) {
            const wrap = el('div', { id: 'bk-activate-confirm', className: 'bk-load-confirm' });
            wrap.append(
                el('h3', { className: 'bk-load-confirm-title', text: 'Resume this adventure?' }),
                buildParkChooser(parkList, chosenPark, id => {
                    chosenPark = id;
                }),
            );
            const popup = new Popup(wrap, POPUP_TYPE.CONFIRM, '', {
                okButton: 'Swap & resume',
                cancelButton: 'Cancel',
                defaultResult: POPUP_RESULT.CANCELLED,
                allowVerticalScrolling: true,
            });
            const showPromise = popup.show();
            focusCancelSoon(popup);
            const decision = await showPromise;
            if (decision !== POPUP_RESULT.AFFIRMATIVE) {
                restoreTriggerFocus(trigger);
                return { activated: false, cancelled: true };
            }
        }

        try {
            const result = await api.activateCampaign(campaign.id, {
                seq: Number.isInteger(campaign.seq) ? campaign.seq : 0,
                revision: Number.isInteger(campaign.revision) ? campaign.revision : 0,
                requestId,
                ...(chosenPark ? { park: chosenPark } : {}),
            });
            return { activated: true, result };
        } catch (error) {
            if (attempt === 0 && error?.code === 'choose_park' && error.body?.active?.length) {
                parkList = error.body.active;
                needsPark = true;
                continue;
            }
            restoreTriggerFocus(trigger);
            return { activated: false, error };
        }
    }

    restoreTriggerFocus(trigger);
    return { activated: false, cancelled: true };
}
