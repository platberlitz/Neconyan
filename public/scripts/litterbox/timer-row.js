import { getCurrentLocale, t, translate } from '../i18n.js';
import { onLitterboxPolicy } from '../litterbox-policy.js';
import { formatInterfaceCount, formatLocaleSlots } from '../localization-format.js';
import { button, h, setButtonPressed } from '../notebooks/dom.js';
import { saveLitterboxTimer } from './api.js';
import { confirmLoss } from './dialogs.js';
import { litterboxToast } from './toast.js';
import { timerName } from './wording.js';

const PRESETS = [1, 7, 30, 90, null];

/** 'Delete for good after', shared by the screen and the drawer in Settings. */
export function timerRow({ onSaved = null } = {}) {
    let current = 30;
    let queue = Promise.resolve();
    /** One choice after another, so a quick second press is never lost. */
    const save = days => queue = queue.then(() => saveOne(days));
    const saveOne = async days => {
        if (days === current) return show(current);
        try {
            let answer = await saveLitterboxTimer(days);
            if (answer.needsConfirm) {
                const older = formatInterfaceCount('litterbox_older', answer.due, { translate, getCurrentLocale }, timerName(days));
                const keep = formatLocaleSlots(translate('Keep ${0}', 'scoped.litterbox.keep_timer'), timerName(current));
                if (!await confirmLoss({ title: t`Shorten the timer?`, text: older, action: t`Shorten timer`, keep })) return show(current);
                answer = await saveLitterboxTimer(days, true);
            }
            // The list may take a moment. The next choice does not wait for it.
            void onSaved?.(answer);
        } catch (error) {
            console.error('[Litterbox] The timer could not be saved', error);
            litterboxToast(t`The timer could not be saved. Try again.`, { type: 'error' });
            show(current);
        }
    };
    const choices = PRESETS.map(days => [days, button(timerName(days), () => save(days), { pressed: false, userText: true })]);
    const input = h('input', { type: 'number', min: 1, max: 365, step: 1, class: 'text_pole', 'aria-label': t`Days before an item is deleted for good`, inputmode: 'numeric' });
    const apply = () => {
        const days = Number(input.value);
        if (input.value === '' || !Number.isInteger(days) || days < 1 || days > 365) return input.reportValidity() || input.focus();
        return save(days);
    };
    input.required = true;
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); apply(); } });
    const field = h('div', { class: 'nn-litterbox-custom', hidden: true }, input, h('span', { text: t`days` }), button(t`Set`, apply));
    const custom = button(translate('Custom', 'scoped.litterbox.custom'), () => {
        field.hidden = !field.hidden;
        custom.setAttribute('aria-expanded', String(!field.hidden));
        if (!field.hidden) input.focus();
    }, { pressed: false });
    custom.setAttribute('aria-expanded', 'false');

    function show(days) {
        current = days;
        for (const [value, element] of choices) setButtonPressed(element, value === days);
        const isCustom = !PRESETS.includes(days);
        setButtonPressed(custom, isCustom);
        custom.querySelector('span').textContent = isCustom ? formatLocaleSlots(translate('Custom (${0})', 'scoped.litterbox.custom_timer'), timerName(days)) : translate('Custom', 'scoped.litterbox.custom');
        if (isCustom) input.value = String(days);
        field.hidden = true;
        custom.setAttribute('aria-expanded', 'false');
    }

    const label = h('p', { class: 'nn-litterbox-label', id: `nn-litterbox-timer-${Math.random().toString(36).slice(2, 8)}`, text: t`Delete for good after` });
    const element = h('div', { class: 'nn-litterbox-timer' }, label,
        h('div', { class: 'nn-litterbox-buttons', role: 'group', 'aria-labelledby': label.id }, choices.map(([, choice]) => choice), custom), field);
    const stop = onLitterboxPolicy(policy => show(policy.retentionDays));
    return { element, stop };
}
