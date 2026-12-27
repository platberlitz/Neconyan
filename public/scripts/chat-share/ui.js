import { getCurrentLocale, t } from '../i18n.js';
import { button, clear, h, setButtonPressed } from '../notebooks/dom.js';
import { Popup, POPUP_TYPE } from '../popup.js';
import { copyText, download } from '../utils.js';
import { cancelShare, createShare, listShares } from './api.js';
import { chatName, collectCards, collectMessages, countMessages } from './collect.js';
import { buildSharePage, pictureEmbedder } from './page.js';

const lifetimes = () => [[1, t`1 day`], [7, t`7 days`], [30, t`30 days`]];
const shareAddress = share => new URL(`/share/${share.token}`, window.location.href).href;

/** True when this address can't work for anyone outside: this device, or a home or private network. */
export function isPrivateHost(host) {
    const name = String(host).toLowerCase().replace(/^\[|\]$/g, '');
    return name === 'localhost' || name === '::1' || /\.(?:local|lan|home|internal)$/.test(name)
        || /^\d+(?:\.\d+){3}$/.test(name) && /^(?:127|10)\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(name)
        || /^(?:f[cd][0-9a-f]{2}|fe80):/.test(name);
}

function dateText(time) {
    const options = { dateStyle: 'medium', timeStyle: 'short' };
    try {
        return new Intl.DateTimeFormat(getCurrentLocale(), options).format(time);
    } catch {
        return new Intl.DateTimeFormat('en', options).format(time);
    }
}

export class ShareScreen {
    #popup = null;
    #days = 7;
    #closed = false;

    constructor() {
        this.title = h('input', { type: 'text', class: 'text_pole', maxlength: '200', value: chatName(), 'data-i18n-ignore': '' });
        this.card = h('input', { type: 'checkbox' });
        this.status = h('p', { class: 'nn-share-status', role: 'status' });
        this.save = button(t`Save as web page`, () => void this.#work(() => this.#saveFile()), { icon: 'fa-file-export' });
        this.create = button(t`Create link`, () => void this.#work(() => this.#createLink()), { icon: 'fa-link', className: 'notes-primary' });
        this.links = h('div', { class: 'nn-share-links' });
        this.root = h('div', { class: 'nn-share' },
            h('h3', { id: 'nn-share-title', text: t`Share this chat` }),
            h('p', { class: 'nn-share-lead', text: t`Makes a copy of this chat as one web page, with its names and pictures. Hidden messages, thinking and attached files stay out.` }),
            h('label', { class: 'nn-share-field' }, h('span', { text: t`Page title` }), this.title),
            h('label', { class: 'nn-share-check' }, this.card, h('span', {}, h('strong', { text: t`Include the character card` }),
                h('small', { text: t`Adds the description, personality and scenario. Leave it off if the card isn't yours to pass on.` }))),
            h('p', { class: 'nn-share-lead', text: t`Messages: ${countMessages()}` }),
            h('section', { class: 'nn-share-box' }, h('h4', { text: t`Save a file` }),
                h('p', { text: t`Opens in any browser without Neconyan. Send it yourself, or keep it.` }),
                h('div', { class: 'nn-share-buttons' }, this.save)),
            h('section', { class: 'nn-share-box' }, h('h4', { text: t`Share a link` }),
                h('p', { text: t`Anyone with the link can read the page without a login, until it expires or you cancel it. Messages you add later aren't included.` }),
                h('p', { class: 'nn-share-notice', text: isPrivateHost(window.location.hostname)
                    ? t`You've opened Neconyan at an address that only works on this device or your own network, so people elsewhere can't open its links. Save a file for them instead.`
                    : t`If you limit which addresses can reach Neconyan, readers outside that list can't open the link.` }),
                this.#lifetimeChoices(),
                h('div', { class: 'nn-share-buttons' }, this.create)),
            this.status,
            h('section', { class: 'nn-share-section' }, h('h4', { text: t`Your links` }), this.links),
        );
    }

    async open() {
        this.#popup = new Popup(this.root, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true, okButton: t`Close` });
        this.#popup.dlg.classList.add('nn-share-dialog');
        this.#popup.dlg.setAttribute('aria-labelledby', 'nn-share-title');
        const shown = this.#popup.show();
        void this.reload();
        try {
            await shown;
        } finally {
            this.#closed = true;
        }
    }

    async reload() {
        this.#sayLinks(t`Fetching your links...`);
        try {
            this.#drawLinks(await listShares());
        } catch (error) {
            console.error('[Share] Could not list the links', error);
            this.#sayLinks(t`Could not load your links. Check that the server is running, then try again.`, button(t`Try again`, () => void this.reload()));
        }
    }

    #lifetimeChoices() {
        const group = h('div', { class: 'nn-share-buttons', role: 'group', 'aria-label': t`Link lasts` });
        const choices = lifetimes().map(([days, text]) => button(text, () => {
            this.#days = days;
            choices.forEach((choice, index) => setButtonPressed(choice, lifetimes()[index][0] === days));
        }, { pressed: days === this.#days }));
        group.append(h('span', { class: 'nn-share-label', text: t`Link lasts` }), ...choices);
        return group;
    }

    async #work(task) {
        if (this.save.disabled) return;
        this.save.disabled = this.create.disabled = true;
        this.status.textContent = t`Packing the page...`;
        try {
            this.status.textContent = await task();
        } catch (error) {
            console.error('[Share] Could not make the page', error);
            this.status.textContent = error?.shown ? error.message : t`Could not make the page. Try again.`;
        } finally {
            this.save.disabled = this.create.disabled = false;
        }
    }

    async #page() {
        const messages = collectMessages();
        if (!messages.length) throw Object.assign(new Error(t`This chat has no messages to share.`), { shown: true });
        const title = this.title.value.trim() || chatName() || t`Chat`;
        const html = await buildSharePage(
            { title, lang: getCurrentLocale(), cards: this.card.checked ? await collectCards() : [], messages },
            { base: window.location.href, embed: pictureEmbedder(), words: { picture: t`Picture left out`, media: t`Video or sound left out` } },
        );
        return { title, html, messages: messages.length, card: this.card.checked };
    }

    async #saveFile() {
        const { title, html } = await this.#page();
        // eslint-disable-next-line no-control-regex
        const name = `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100)}.html`;
        download(html, name, 'text/html;charset=utf-8');
        return t`Saved ${name}.`;
    }

    async #createLink() {
        const page = await this.#page();
        if (this.#closed) return '';
        await createShare({ ...page, days: this.#days });
        await this.reload();
        this.links.scrollIntoView({ block: 'nearest' });
        return t`Link created. Copy it from the list below.`;
    }

    #sayLinks(text, ...extra) {
        clear(this.links).append(h('p', { class: 'nn-share-lead', role: 'status', text }), ...extra);
    }

    #drawLinks(shares) {
        if (!shares.length) {
            this.#sayLinks(t`No links yet.`);
            return;
        }
        clear(this.links).append(h('ul', { class: 'nn-share-list' }, shares.map(share => h('li', { class: 'nn-share-row' },
            h('div', { class: 'nn-share-about' },
                h('strong', { 'data-i18n-ignore': '', text: share.title }),
                h('small', { text: t`Expires ${dateText(share.expires)}` }),
                h('small', { text: share.card ? t`Character card included` : t`Character card left out` })),
            h('div', { class: 'nn-share-buttons' },
                button(t`Copy link`, () => void this.#copy(share), { icon: 'fa-copy' }),
                button(t`Cancel link`, () => void this.#cancel(share), { icon: 'fa-link-slash' }))))));
    }

    async #copy(share) {
        try {
            await copyText(shareAddress(share));
            this.status.textContent = '';
            globalThis.toastr?.success?.(t`Link copied.`);
        } catch (error) {
            console.error('[Share] Could not copy', error);
            await Popup.show.input(t`Copy this link`, null, shareAddress(share));
        }
    }

    async #cancel(share) {
        const sure = await Popup.show.confirm(t`Cancel this link?`, t`The page stops opening straight away, for everyone. It can't be undone.`);
        if (!sure) return;
        try {
            this.#drawLinks(await cancelShare(share.id));
        } catch (error) {
            console.error('[Share] Could not cancel the link', error);
            globalThis.toastr?.error?.(t`Could not cancel the link, so it may still open. Check that the server is running, then try again.`);
        }
    }
}
