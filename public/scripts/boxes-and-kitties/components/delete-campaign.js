import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { h } from '../ui.js';

export async function confirmAndRemoveCampaign({ api, campaign, trigger = null } = {}) {
    const id = String(campaign?.id || '').trim();
    const expectedTitle = String(campaign?.title || '').trim();
    if (!id || !expectedTitle) {
        return { deleted: false, error: null };
    }

    const isArchived = campaign?.status === 'archived';
    const save = await api.campaignSave(id).catch(() => null) || campaign?.save || {};
    const baseCopy = isArchived
        ? 'This permanently removes the archived Chronicle and any artwork made just for this campaign. This cannot be undone.'
        : 'This stops any active job and permanently removes the campaign along with any artwork made just for it. This cannot be undone.';
    // Name every part the server removes.
    const others = Number(save.chronicles) - (isArchived ? 1 : 0);
    const scope = [
        save.liveId && save.liveId !== id && `the ${save.liveParked ? 'waiting' : 'current'} run at turn ${save.liveTurn ?? 0}`,
        others > 0 && `${others} other Chronicle${others === 1 ? '' : 's'}`,
        save.slots ? 'all its saves' : save.used && 'your only save',
    ].filter(Boolean);
    const warningCopy = scope.length
        ? `${baseCopy} This also removes ${scope.join(', ')}.`
        : baseCopy;

    const body = h('div', {}, [
        isArchived && save.slots ? h('p', { text: 'This deletes the finished game. Its endings stay in your Album.' }) : null,
        h('p', { text: warningCopy }),
        h('p', {}, [
            document.createTextNode('Type '),
            h('strong', { 'data-i18n-ignore': 'true', text: expectedTitle }),
            document.createTextNode(' to confirm.'),
        ]),
    ]);

    const popup = new Popup(body, POPUP_TYPE.INPUT, '', {
        okButton: 'Delete permanently',
        cancelButton: 'Cancel',
        placeholder: expectedTitle,
        onClosing: async instance => {
            if (instance.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            return String(instance.value || '').trim() === expectedTitle;
        },
    });
    if (popup.dlg) {
        popup.dlg.id = 'bk-delete-confirm';
        popup.dlg.classList.add('bk-delete-confirm');
    }
    const controls = popup.dlg?.querySelector('.popup-controls');
    if (controls) controls.dataset.bkPair = 'true';

    const syncOk = () => {
        const matches = String(popup.mainInput?.value || '').trim() === expectedTitle;
        if (popup.okButton) {
            popup.okButton.disabled = !matches;
            popup.okButton.classList.toggle('disabled', !matches);
            popup.okButton.setAttribute('aria-disabled', matches ? 'false' : 'true');
        }
    };
    popup.mainInput?.addEventListener('input', syncOk);
    syncOk();

    const value = await popup.show();
    if (typeof value !== 'string' || value.trim() !== expectedTitle) {
        if (trigger instanceof HTMLElement && trigger.isConnected) {
            trigger.focus({ preventScroll: true });
        }
        return { deleted: false, error: null };
    }

    const payload = { confirm: value.trim(), revision: save.revision, liveId: save.liveId, liveSeq: save.liveSeq };
    if (campaign?.status) payload.status = campaign.status;
    if (Number.isInteger(campaign?.seq) && campaign.seq >= 0 && !isArchived) {
        payload.seq = campaign.seq;
    }

    try {
        await api.removeCampaign(id, payload);
        return { deleted: true, alreadyRemoved: false, error: null };
    } catch (error) {
        if (error?.status === 410 || error?.code === 'campaign_removed') {
            return { deleted: true, alreadyRemoved: true, error: null };
        }
        if (trigger instanceof HTMLElement && trigger.isConnected) {
            trigger.focus({ preventScroll: true });
        }
        return { deleted: false, error };
    }
}
