import { getCurrentLocale, t, translate } from '../i18n.js';
import { button, clear, h, setButtonPressed } from '../notebooks/dom.js';
import { Popup, POPUP_TYPE } from '../popup.js';
import { clearUsage, readUsage } from './api.js';
import { groupRows, rowsWithin, sumRows } from './totals.js';

const periods = () => [[7, t`7 days`], [30, t`30 days`], [0, t`Everything`]];
const groupings = () => [['day', t`Day`], ['model', t`Model`], ['preset', t`Preset`], ['feature', t`Feature`]];

function format(value, options) {
    try {
        return new Intl.NumberFormat(getCurrentLocale(), options).format(value);
    } catch {
        return new Intl.NumberFormat('en', options).format(value);
    }
}

const money = value => format(value, { style: 'currency', currency: 'USD', maximumFractionDigits: value && value < 1 ? 4 : 2 });

function tokens(total, value) {
    if (!total.counted) return t`Unknown`;
    return total.counted < total.replies ? t`at least ${format(value)}` : format(value);
}

function cost(total) {
    if (total.unpriced >= total.replies) return t`Unknown`;
    if (total.unpriced) return total.estimated ? t`at least about ${money(total.cost)}` : t`at least ${money(total.cost)}`;
    return total.estimated ? t`about ${money(total.cost)}` : money(total.cost);
}

function seconds(sum, count) {
    return count ? format(sum / count / 1000, { style: 'unit', unit: 'second', unitDisplay: 'long', maximumFractionDigits: 1 }) : t`Unknown`;
}

function dayName(day) {
    const [year, month, date] = day.split('-').map(Number);
    const options = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
    try {
        return new Date(year, month - 1, date).toLocaleDateString(getCurrentLocale(), options);
    } catch {
        return new Date(year, month - 1, date).toLocaleDateString('en', options);
    }
}

function figures(total) {
    return h('dl', { class: 'nn-usage-figures' }, [
        [t`Replies`, format(total.replies)],
        [t`Tokens sent`, tokens(total, total.input)],
        [t`Tokens received`, tokens(total, total.output)],
        [t`Average reply time`, seconds(total.time, total.timed)],
        [t`Cost`, cost(total)],
    ].map(([label, value]) => h('div', {}, h('dt', { text: label }), h('dd', { text: value }))));
}

export class UsageScreen {
    #request = 0;
    #popup = null;
    #answer = null;
    #days = 30;
    #field = 'day';

    constructor() {
        this.periods = this.#choices(t`Period`, periods(), () => this.#days, value => { this.#days = value; });
        this.groupings = this.#choices(t`Group by`, groupings(), () => this.#field, value => { this.#field = value; });
        this.controls = h('div', { class: 'nn-usage-controls', hidden: '' }, this.periods, this.groupings);
        this.body = h('div', { class: 'nn-usage-body' });
        this.footer = h('div', { class: 'nn-usage-footer', hidden: '' },
            h('p', { text: t`Costs marked 'about' are estimates from the provider's listed prices, or from the model's public API price when a proxy or provider lists none. 'Unknown' means there were no figures or no price to go by. Check your provider's own page for what you'll be charged.` }),
            h('div', { class: 'nn-usage-buttons' }, button(t`Clear totals`, () => this.#clear())),
        );
        this.root = h('div', { class: 'nn-usage' },
            h('h3', { id: 'nn-usage-title', text: t`Usage` }),
            h('p', { class: 'nn-usage-lead', text: t`What your replies used, counted on your own server. Only names and numbers are kept, never your messages.` }),
            this.controls, this.body, this.footer,
        );
    }

    async open() {
        this.#popup = new Popup(this.root, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true, okButton: t`Close` });
        this.#popup.dlg.classList.add('nn-usage-dialog');
        this.#popup.dlg.setAttribute('aria-labelledby', 'nn-usage-title');
        const shown = this.#popup.show();
        void this.reload();
        try {
            await shown;
        } finally {
            this.#request++;
        }
    }

    async reload() {
        const request = ++this.#request;
        this.#say(t`Counting the kibble...`);
        try {
            const answer = await readUsage();
            if (request !== this.#request) return;
            this.#answer = answer;
            this.#draw();
        } catch (error) {
            if (request !== this.#request) return;
            console.error('[Usage] Could not load', error);
            this.#say(t`Could not load your usage. Check that the server is running, then try again.`, button(t`Try again`, () => void this.reload()));
        }
    }

    #choices(label, options, current, choose) {
        const group = h('div', { class: 'nn-usage-buttons', role: 'group', 'aria-label': label });
        const buttons = options.map(([value, text]) => button(text, () => {
            choose(value);
            buttons.forEach((choice, index) => setButtonPressed(choice, options[index][0] === value));
            this.#draw();
        }, { pressed: value === current() }));
        group.append(h('span', { class: 'nn-usage-label', text: label }), ...buttons);
        return group;
    }

    #say(text, ...extra) {
        this.controls.hidden = true;
        this.footer.hidden = true;
        clear(this.body).append(h('div', { class: 'nn-usage-state', role: 'status' }, h('p', { text }), ...extra));
    }

    #draw() {
        const { rows, prices, damaged } = this.#answer;
        if (!rows.length && !damaged) {
            this.#say(t`Nothing to count yet. Counting starts with your next reply; older chats aren't included.`,
                button(t`Close and start chatting`, () => void this.#popup.completeCancelled(), { className: 'notes-primary' }));
            return;
        }
        this.controls.hidden = false;
        this.footer.hidden = false;
        clear(this.body);
        if (damaged) this.body.append(h('p', { class: 'nn-usage-notice', text: t`Some saved totals are damaged and were left out.` }));
        const within = rowsWithin(rows, this.#days);
        if (!within.length) {
            this.body.append(h('div', { class: 'nn-usage-state', role: 'status' }, h('p', { text: t`No replies in this period.` })));
            return;
        }
        this.body.append(
            h('section', { class: 'nn-usage-total' }, h('h4', { text: t`Total` }), figures(sumRows(within, prices))),
            h('ul', { class: 'nn-usage-list' }, groupRows(within, this.#field, prices).map(total => h('li', { class: 'nn-usage-row' }, this.#heading(total), figures(total)))),
        );
    }

    #heading(total) {
        if (this.#field === 'day') return h('h4', { text: dayName(total.name) });
        if (this.#field === 'feature') return h('h4', { text: total.name === 'other' ? t`Other` : translate(total.name) });
        if (!total.name) return h('h4', { text: this.#field === 'model' ? t`No model name` : t`No preset name` });
        return h('h4', {}, h('span', { 'data-i18n-ignore': '', text: total.name }),
            total.provider ? h('span', { class: 'nn-usage-provider', 'data-i18n-ignore': '', text: total.provider }) : null,
            total.pricedAs && total.estimated ? h('span', { class: 'nn-usage-priced', 'data-i18n-ignore': '', text: t`Priced as ${total.pricedAs}` }) : null);
    }

    async #clear() {
        const sure = await Popup.show.confirm(t`Clear the usage totals?`, t`This deletes every saved total. Your chats stay as they are. It can't be undone.`);
        if (!sure) return;
        try {
            await clearUsage();
            await this.reload();
        } catch (error) {
            console.error('[Usage] Could not clear', error);
            globalThis.toastr?.error?.(t`Could not clear the usage totals. Check that the server is running, then try again.`);
        }
    }
}
