const RESEND_DELAYS_MS = [1000, 3000];
const RECOVERY_INTERVAL_MS = 30_000;

/**
 * Send a request again when its connection was cut before an answer arrived.
 * @template T
 * @param {() => Promise<T>} send Rejects when the request did not succeed.
 * @param {{isUnreachable: (error: unknown) => boolean, canResend: () => boolean, delays?: number[]}} options
 * @returns {Promise<T|null>} Null when resending is no longer allowed.
 */
export async function resendWhileUnreachable(send, { isUnreachable, canResend, delays = RESEND_DELAYS_MS }) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await send();
        } catch (error) {
            if (attempt >= delays.length || !isUnreachable(error)) throw error;
            await new Promise(resolve => setTimeout(resolve, delays[attempt]));
            if (!canResend()) return null;
        }
    }
}

/**
 * Remembers that settings are unsaved because the server could not be reached, and saves them later.
 * @param {{getAccount: () => string, save: () => Promise<unknown>, interval?: number}} options
 */
export function createSettingsSaveRecovery({ getAccount, save, interval = RECOVERY_INTERVAL_MS }) {
    let outage = null;

    function settle() {
        if (outage) clearInterval(outage.timer);
        outage = null;
    }

    async function resume() {
        const current = outage;
        if (!current || current.saving) return;
        if (current.account !== getAccount()) return settle();
        current.saving = true;
        try {
            await save();
        } catch (error) {
            console.warn('Could not save settings after an outage', error);
        } finally {
            current.saving = false;
        }
    }

    return {
        /**
         * @param {string} account
         * @param {object|null} request The save that got no answer. The server may still have stored it.
         * @returns {boolean} True when this failure starts a new outage.
         */
        unreachable(account, request) {
            if (outage && outage.account !== account) settle();
            const started = !outage;
            outage ??= { account, request: null, saving: false, timer: setInterval(resume, interval) };
            outage.request ??= request;
            return started;
        },
        inOutage: account => outage?.account === account,
        unanswered: account => outage?.account === account ? outage.request : null,
        answered() {
            if (outage) outage.request = null;
        },
        settle,
        resume,
    };
}
