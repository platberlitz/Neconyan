/**
 * Builds the one self-contained web page behind 'Save as web page' and share links.
 * The page has no scripts and loads nothing, so everything it shows has to be inside it.
 */

const PAGE_POLICY = 'default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'';
const DROPPED = 'script, noscript, template, link, meta, base, title, head, iframe, frame, object, embed, portal, input, select, textarea, dialog, canvas, custom-card-script-marker, image, use, foreignObject, animate, set, animateMotion, animateTransform';
const UNWRAPPED = 'form, fieldset, button, label, picture';
const MEDIA = 'video, audio';
const KEPT_ATTRIBUTES = new Set([
    'class', 'style', 'title', 'alt', 'dir', 'lang', 'href', 'src', 'open', 'colspan', 'rowspan', 'span', 'start', 'reversed',
    'type', 'value', 'width', 'height', 'align', 'valign', 'color', 'face', 'size', 'datetime', 'aria-label', 'aria-hidden',
]);
const PICTURE_EDGE = 1280;

const PAGE_STYLE = `
:root { color-scheme: light dark; --bg: #faf6f0; --card: #ffffff; --ink: #2b2420; --muted: #6d6058; --line: #e2d8cc; --quote: #9a4a14; --mine: #f5ebdf;
    --SmartThemeBodyColor: var(--ink); --SmartThemeEmColor: var(--muted); --SmartThemeQuoteColor: var(--quote); --SmartThemeUnderlineColor: var(--ink);
    --SmartThemeBlurTintColor: var(--card); --SmartThemeChatTintColor: var(--bg); --SmartThemeBorderColor: var(--line); }
@media (prefers-color-scheme: dark) { :root { --bg: #1d1a18; --card: #282320; --ink: #f0e8df; --muted: #b8aba0; --line: #40382f; --quote: #f0a56b; --mine: #322a24; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 system-ui, sans-serif; overflow-wrap: anywhere; }
main { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { margin: 0 0 20px; font-size: 1.5rem; line-height: 1.3; }
.nns-card { margin: 0 0 20px; padding: 12px 16px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); }
.nns-card > summary { font-weight: 700; cursor: pointer; }
.nns-card h2 { margin: 14px 0 4px; font-size: 1rem; }
.nns-card p { margin: 0; white-space: pre-wrap; }
.nns-message { margin: 0 0 14px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); }
.nns-mine { background: var(--mine); }
.nns-who { display: flex; align-items: center; gap: 10px; margin: 0 0 8px; font-weight: 700; }
.nns-face { flex: none; width: 40px; height: 40px; border-radius: 8px; background-position: center top; background-size: cover; }
.mes_text { position: relative; contain: layout paint; }
.mes_text > :first-child { margin-top: 0; } .mes_text > :last-child { margin-bottom: 0; }
.mes_text :is(img, svg, table) { max-width: 100%; } .mes_text img, .nns-picture { height: auto; border-radius: 6px; }
.mes_text pre { overflow-x: auto; white-space: pre-wrap; } .mes_text blockquote { margin-inline: 0; padding-inline-start: 12px; border-inline-start: 3px solid var(--line); }
.mes_text q { color: var(--quote); quotes: none; } .mes_text q::before, .mes_text q::after { content: none; }
.nns-picture { display: block; max-width: 100%; margin: 10px 0 0; } .nns-note { color: var(--muted); font-style: italic; }
a { color: var(--quote); }
`;

/** Takes out everything in a stylesheet that would reach for another file. */
export function cleanCss(css) {
    return String(css)
        .replace(/@import\b[^;]*(?:;|$)/gi, '')
        .replace(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi, match => /^url\(\s*["']?data:image\//i.test(match) ? match : 'none')
        .replace(/<(?=[/!])/g, '\\3c ');
}

/** Web and mail links stay. Links back to this Neconyan go: readers can't open them, and they can hold file names. */
export function safeLink(href, base) {
    try {
        const url = new URL(href, base);
        if (url.protocol === 'mailto:') return url.href;
        return /^https?:$/.test(url.protocol) && url.origin !== new URL(base).origin ? url.href : null;
    } catch {
        return null;
    }
}

const note = (doc, text) => {
    const element = doc.createElement('span');
    element.className = 'nns-note';
    element.textContent = `[${text}]`;
    return element;
};

/**
 * Cleans one formatted message in place and puts its pictures inside it.
 * @param {HTMLElement} root Holds the message's formatted HTML
 * @param {{ base: string, embed: (url: string) => Promise<string|null>, words: { picture: string, media: string } }} options
 */
export async function cleanMessage(root, { base, embed, words }) {
    const doc = root.ownerDocument;
    root.querySelectorAll(DROPPED).forEach(element => element.remove());
    root.querySelectorAll(MEDIA).forEach(element => element.replaceWith(note(doc, words.media)));
    root.querySelectorAll(UNWRAPPED).forEach(element => element.replaceWith(...element.childNodes));
    root.querySelectorAll('style').forEach(element => { element.textContent = cleanCss(element.textContent); });

    for (const element of root.querySelectorAll('*')) {
        for (const { name, value } of [...element.attributes]) {
            const drawing = element.namespaceURI !== 'http://www.w3.org/1999/xhtml';
            const kept = drawing ? !/^on|href$|^src/i.test(name) : KEPT_ATTRIBUTES.has(name);
            if (!kept) element.removeAttribute(name);
            else if (/url\(/i.test(value) || name === 'style') element.setAttribute(name, cleanCss(value));
        }
    }
    for (const link of root.querySelectorAll('a')) {
        const href = link.hasAttribute('href') ? safeLink(link.getAttribute('href'), base) : null;
        if (!href) {
            link.replaceWith(...link.childNodes);
            continue;
        }
        link.setAttribute('href', href);
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer nofollow');
    }
    for (const picture of root.querySelectorAll('img')) {
        const source = picture.getAttribute('src');
        const embedded = source ? await embed(source) : null;
        if (embedded) picture.setAttribute('src', embedded);
        else picture.replaceWith(note(doc, picture.getAttribute('alt') || words.picture));
    }
}

/**
 * Redraws a picture before it goes into a page. The copy is only what can be seen: character pictures can hold
 * their whole card inside the file, and photos can hold a location. Animated pictures keep their first frame.
 * @returns {Promise<string|null>} A data: address, or null when the picture can't be read
 */
export async function redrawPicture(url, edge = PICTURE_EDGE) {
    let local = null;
    try {
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) return null;
        local = URL.createObjectURL(await response.blob());
        const image = new Image();
        image.src = local;
        await image.decode();
        const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const webp = canvas.toDataURL('image/webp', 0.82);
        if (webp.startsWith('data:image/webp')) return webp;
        // Safari can't write WebP and answers with a large PNG, which only see-through pictures need.
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let index = 3; index < pixels.length; index += 4) {
            if (pixels[index] !== 255) return canvas.toDataURL('image/png');
        }
        return canvas.toDataURL('image/jpeg', 0.85);
    } catch {
        return null;
    } finally {
        if (local) URL.revokeObjectURL(local);
    }
}

/** Each picture is fetched once, however often the chat shows it. */
export function pictureEmbedder(redraw = redrawPicture) {
    const done = new Map();
    return (url, edge) => {
        const key = `${edge ?? ''}|${url}`;
        if (!done.has(key)) done.set(key, redraw(url, edge));
        return done.get(key);
    };
}

/**
 * @param {object} page
 * @param {string} page.title
 * @param {string} [page.lang]
 * @param {{ name: string, sections: { label: string, text: string }[] }[]} [page.cards] Only when the owner chose to include them
 * @param {{ name: string, mine: boolean, html: string, face?: string|null, pictures?: string[], notes?: string[] }[]} page.messages
 * @param {{ base: string, embed: (url: string, edge?: number) => Promise<string|null>, words: { picture: string, media: string } }} options
 * @returns {Promise<string>} The finished page
 */
export async function buildSharePage({ title, lang = 'en', cards = [], messages }, options) {
    const { embed, words } = options;
    const doc = document.implementation.createHTMLDocument(title);
    const make = (tag, className, text) => {
        const element = doc.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    };
    doc.documentElement.lang = lang;
    const metas = [
        { charset: 'utf-8' },
        { 'http-equiv': 'Content-Security-Policy', content: PAGE_POLICY },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'referrer', content: 'no-referrer' },
        { name: 'robots', content: 'noindex, nofollow' },
    ].map(attributes => {
        const meta = doc.createElement('meta');
        Object.entries(attributes).forEach(([name, value]) => meta.setAttribute(name, value));
        return meta;
    });
    const style = make('style');
    doc.head.prepend(...metas);
    doc.head.append(style);

    const main = make('main');
    main.append(make('h1', '', title));
    for (const card of cards) {
        const box = make('details', 'nns-card');
        box.append(make('summary', '', card.name), ...card.sections.flatMap(({ label, text }) => [make('h2', '', label), make('p', '', text)]));
        main.append(box);
    }

    const faces = new Map();
    for (const message of messages) {
        const article = make('article', message.mine ? 'nns-message nns-mine' : 'nns-message');
        const who = make('p', 'nns-who');
        const face = message.face ? await embed(message.face, 96) : null;
        if (face) {
            if (!faces.has(face)) faces.set(face, `nns-face-${faces.size}`);
            who.append(make('span', `nns-face ${faces.get(face)}`));
        }
        who.append(make('span', '', message.name));
        const text = make('div', 'mes_text');
        text.innerHTML = message.html;
        await cleanMessage(text, options);
        article.append(who, text);
        for (const picture of message.pictures ?? []) {
            const embedded = await embed(picture);
            if (!embedded) {
                article.append(note(doc, words.picture));
                continue;
            }
            const image = make('img', 'nns-picture');
            image.src = embedded;
            image.alt = '';
            article.append(image);
        }
        for (const left of message.notes ?? []) article.append(note(doc, left));
        main.append(article);
    }
    // One rule per face, so a long chat doesn't carry the same picture hundreds of times.
    style.textContent = PAGE_STYLE + [...faces].map(([face, name]) => `.${name} { background-image: url("${face}"); }`).join('\n');
    doc.body.append(main);
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}
