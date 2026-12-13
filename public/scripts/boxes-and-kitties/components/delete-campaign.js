import { Popup, POPUP_RESULT, POPUP_TYPE } from '../../popup.js';
import { h } from '../ui.js';

/**
 * Opens a title-typed confirmation popup before permanently removing an active
 * or archived Boxes & Kitties campaign.
 *
 * @param {{
 *   api: { removeCampaign: (id: string, body: object) => Promise<any> },
 *   campaign: { id: string, title?: string, status?: string, seq?: number },
 *   trigger?: HTMLElement | null,
 * }} options
 * @returns {Promise<{ deleted: boolean, alreadyRemoved?: boolean, error?: Error | null }>}
 */
export async function confirmAndRemoveCampaign({ api, campaign, trigger = null } = {}) {
    const id = String(campaign?.id || '').trim();
    const expectedTitle = String(campaign?.title || '').trim();
    if (!id || !expectedTitle) {
        return { deleted: false, error: null };
    }

    const isArchived = campaign?.status === 'archived';
    const warningCopy = isArchived
        ? 'This permanently removes the archived Chronicle and any artwork made just for this campaign. This cannot be undone.'
        : 'This stops any turn or art job in progress and permanently removes this campaign, its turns, and any artwork made just for it. This cannot be undone.';

    const body = h('div', {}, [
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

    const payload = { confirm: value.trim() };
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
