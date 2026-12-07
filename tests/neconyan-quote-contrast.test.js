import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
    FALLBACK_QUOTE_INK,
    MESSAGE_CONTAINER_SELECTOR,
    QUOTE_INK_ATTRIBUTE,
    QUOTE_INK_VARIABLE,
    applyQuoteContrast,
    chooseQuoteInk,
    collectMessageStyleBackgrounds,
    compositeOver,
    contrastRatio,
    gradientStopTexts,
    isLightBackdrop,
    meanStopColour,
    parseRgbString,
    resolveBackdrop,
    resolveQuoteBackdrop,
} from '../public/scripts/neconyan-quote-contrast.js';

const CREAM = '#f3ecd8';
const CARD_INK = 'rgb(59, 42, 26)';
const THEME_QUOTE = 'rgb(229, 137, 75)';
const SPEAKER = 'rgb(188, 226, 120)';

class FakeStyle extends Map {
    getPropertyValue(name) {
        return this.get(name) ?? '';
    }

    setProperty(name, value) {
        this.set(name, String(value));
    }

    removeProperty(name) {
        const had = this.has(name);
        this.delete(name);
        return had ? this.get(name) ?? '' : '';
    }
}

/** The smallest element the pass needs: a parent chain, descendants and computed styles. */
class FakeElement {
    constructor(tag, computed = {}, attributes = {}) {
        this.tagName = tag.toUpperCase();
        this.localName = tag.toLowerCase();
        this.parentElement = null;
        this.children = [];
        this.isConnected = false;
        this.textContent = '';
        this.type = attributes.type ?? '';
        this.media = attributes.media ?? '';
        this.sheet = null;
        this.computed = {
            backgroundColor: 'rgba(0, 0, 0, 0)',
            backgroundImage: 'none',
            color: 'rgb(0, 0, 0)',
            ...computed,
        };
        this.attributes = new Map(Object.entries(attributes));
        this.style = new FakeStyle();
    }

    append(child) {
        child.parentElement = this;
        this.children.push(child);
        return this;
    }

    get id() {
        return this.attributes.get('id') ?? '';
    }

    get classList() {
        const classes = new Set((this.attributes.get('class') ?? '').split(/\s+/).filter(Boolean));
        classes.contains = name => classes.has(name);
        return classes;
    }

    matchesSimple(selector) {
        let rest = selector.trim();
        for (const match of rest.matchAll(/:is\(([^()]+)\)/g)) {
            const inner = match[1].split(',').map(part => part.trim());
            if (!inner.some(part => this.matches(part))) return false;
            rest = rest.replace(match[0], '');
        }
        const tag = rest.match(/^[a-z]+/i);
        if (tag && tag[0].toUpperCase() !== this.tagName) return false;
        for (const [, id] of rest.matchAll(/#([a-z0-9_-]+)/gi)) {
            if (this.id !== id) return false;
        }
        for (const [, name] of rest.matchAll(/\.([a-z0-9_-]+)/gi)) {
            if (!this.classList.has(name)) return false;
        }
        for (const [, name, text] of rest.matchAll(/\[([a-z-]+)(?:\*="([^"]*)")?\]/g)) {
            if (text !== undefined) {
                // `[style*="--x"]` searches the whole style attribute text.
                const written = name === 'style' ? [...this.style.keys()].join(';') : String(this.style.get(name) ?? '');
                if (!written.includes(text)) return false;
            } else if (!this.attributes.has(name)) {
                return false;
            }
        }
        return true;
    }

    matches(selector) {
        // Split top-level commas only outside `:is(...)`.
        const branches = [];
        let buf = '';
        let depth = 0;
        for (const ch of String(selector)) {
            if (ch === '(') depth += 1;
            else if (ch === ')') depth = Math.max(0, depth - 1);
            if (ch === ',' && depth === 0) {
                branches.push(buf.trim());
                buf = '';
            } else {
                buf += ch;
            }
        }
        if (buf.trim()) branches.push(buf.trim());
        return branches.some(branch => {
            const tokens = [];
            let part = '';
            let pDepth = 0;
            for (const ch of branch) {
                if (ch === '(') pDepth += 1;
                else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
                if (/\s/.test(ch) && pDepth === 0) {
                    if (part) tokens.push(part);
                    part = '';
                } else {
                    part += ch;
                }
            }
            if (part) tokens.push(part);
            if (tokens.length === 0 || !this.matchesSimple(tokens[tokens.length - 1])) return false;
            let cursor = this.parentElement;
            for (let index = tokens.length - 2; index >= 0; index -= 1) {
                while (cursor && !cursor.matchesSimple(tokens[index])) cursor = cursor.parentElement;
                if (!cursor) return false;
                cursor = cursor.parentElement;
            }
            return true;
        });
    }

    get descendants() {
        return this.children.flatMap(child => [child, ...child.descendants]);
    }

    querySelectorAll(selector) {
        return this.descendants.filter(element => element.matches(selector));
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    closest(selector) {
        for (let element = this; element; element = element.parentElement) {
            if (element.matches(selector)) return element;
        }
        return null;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    getAttribute(name) {
        return this.attributes.get(name) ?? null;
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }
}

function element(tag, computed, attributes) {
    return new FakeElement(tag, computed, attributes);
}

/** `<div class="mes_text"><div class="parch"><q>..</q></div></div>` on an opaque page. */
function lightCardQuote({ cardColour = CARD_INK, quoteColour = THEME_QUOTE, author = true, cardImage = 'none' } = {}) {
    const page = element('body', { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(30, 30, 30)' });
    const message = element('div', { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(30, 30, 30)' }, { class: 'mes_text' });
    const card = element('div', { backgroundColor: CREAM, backgroundImage: cardImage, color: cardColour }, author ? { 'data-nn-message-style': '' } : {});
    const quote = element('q', { color: quoteColour });
    page.append(message);
    message.append(card);
    card.append(quote);
    return { page, message, card, quote };
}

const originalGetComputedStyle = global.getComputedStyle;

beforeEach(() => {
    global.getComputedStyle = target => target.computed;
});

afterEach(() => {
    if (originalGetComputedStyle) global.getComputedStyle = originalGetComputedStyle;
    else delete global.getComputedStyle;
    jest.restoreAllMocks();
});

describe('neconyan quote contrast colour maths', () => {
    it('parses hex and rgb notation and rejects anything else', () => {
        expect(parseRgbString('#f3ecd8')).toEqual({ r: 243, g: 236, b: 216, a: 1 });
        expect(parseRgbString('#abc')).toEqual({ r: 170, g: 187, b: 204, a: 1 });
        expect(parseRgbString('#11223380')).toEqual({ r: 17, g: 34, b: 51, a: 128 / 255 });
        expect(parseRgbString('rgb(229, 137, 75)')).toEqual({ r: 229, g: 137, b: 75, a: 1 });
        expect(parseRgbString('rgba(34, 34, 32, 0.9)')).toEqual({ r: 34, g: 34, b: 32, a: 0.9 });
        expect(parseRgbString('rgba(0, 0, 0, 0)')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
        const half = parseRgbString('rgb(50% 50% 50% / 50%)');
        expect(half.r).toBeCloseTo(127.5, 5);
        expect(half.g).toBeCloseTo(127.5, 5);
        expect(half.b).toBeCloseTo(127.5, 5);
        expect(half.a).toBeCloseTo(0.5, 5);
        expect(parseRgbString('transparent')).toBeNull();
        expect(parseRgbString('')).toBeNull();
        expect(parseRgbString('oklch(0.5 0.1 200)')).toBeNull();
    });

    it('measures contrast the way WCAG does', () => {
        const white = parseRgbString('#ffffff');
        const black = parseRgbString('#000000');
        expect(contrastRatio(white, black)).toBeCloseTo(21, 5);
        expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
        // The reported defect: the Calico quote colour on a cream parchment card.
        expect(contrastRatio(parseRgbString(THEME_QUOTE), parseRgbString(CREAM))).toBeLessThan(4.5);
        expect(contrastRatio(parseRgbString(SPEAKER), parseRgbString(CREAM))).toBeLessThan(4.5);
        expect(contrastRatio(parseRgbString(CARD_INK), parseRgbString(CREAM))).toBeGreaterThanOrEqual(4.5);
    });

    it('composites translucent layers over what is behind them', () => {
        const clear = parseRgbString('rgba(0, 0, 0, 0)');
        const white = parseRgbString('#ffffff');
        expect(compositeOver(clear, white)).toEqual(white);
        const half = compositeOver(parseRgbString('rgba(0, 0, 0, 0.5)'), white);
        expect(half.a).toBeCloseTo(1, 5);
        expect(half.r).toBeCloseTo(127.5, 5);
    });

    it('resolves the backdrop from the nearest layer outwards', () => {
        const bubble = { colour: parseRgbString('rgba(34, 34, 32, 0.9)'), image: null };
        const page = { colour: parseRgbString('#ffffff'), image: null };
        const resolved = resolveBackdrop([bubble, page]);
        expect(resolved.a).toBeCloseTo(1, 5);
        expect(resolved.r).toBeCloseTo(0.9 * 34 + 0.1 * 255, 0);
        const gradient = { colour: null, image: { r: 250, g: 240, b: 220, a: 1 } };
        expect(resolveBackdrop([gradient, page])).toEqual(gradient.image);

        // A translucent light gradient over a dark bubble keeps the backdrop dark.
        const darkBubble = { colour: parseRgbString('#1d1a2b'), image: null };
        const sheen = { colour: null, image: { r: 255, g: 248, b: 231, a: 0.25 } };
        const composited = resolveBackdrop([sheen, darkBubble]);
        expect(isLightBackdrop(composited)).toBe(false);
    });

    it('takes the mean colour of a gradient with stop alpha and refuses pictures', () => {
        const read = parseRgbString;
        const stops = gradientStopTexts('linear-gradient(135deg, rgb(255, 248, 231) 0%, #e8dcc0 100%)', read);
        expect(stops).toHaveLength(2);
        const mean = meanStopColour(stops);
        expect(mean.r).toBeCloseTo((255 + 232) / 2, 5);
        expect(mean.a).toBe(1);

        const translucentStops = gradientStopTexts('linear-gradient(rgba(255, 248, 231, 0.2), rgba(232, 220, 192, 0.2))', read);
        expect(meanStopColour(translucentStops).a).toBeCloseTo(0.2, 5);

        const fadedStops = gradientStopTexts('linear-gradient(rgba(255, 255, 255, 0.8), transparent)', read);
        expect(fadedStops).toHaveLength(2);
        expect(meanStopColour(fadedStops).a).toBeCloseTo(0.4, 5);

        expect(gradientStopTexts('url("paper.png")', read)).toBe('image');
        expect(gradientStopTexts('none', read)).toBeNull();
        expect(meanStopColour([])).toBeNull();
    });

    it('calls a backdrop light only when the fallback ink reads on it', () => {
        expect(isLightBackdrop(parseRgbString(CREAM))).toBe(true);
        expect(isLightBackdrop(parseRgbString('#ffffff'))).toBe(true);
        expect(isLightBackdrop(parseRgbString('#1d1a2b'))).toBe(false);
        expect(isLightBackdrop(parseRgbString('#777777'))).toBe(false);
    });

    it('prefers the card text colour and falls back to the fixed ink', () => {
        const cream = parseRgbString(CREAM);
        expect(chooseQuoteInk(cream, [parseRgbString(CARD_INK)])).toEqual(parseRgbString(CARD_INK));
        expect(chooseQuoteInk(cream, [parseRgbString('#f6edda')])).toEqual(parseRgbString(FALLBACK_QUOTE_INK));
        expect(chooseQuoteInk(cream, [null])).toEqual(parseRgbString(FALLBACK_QUOTE_INK));
    });
});

describe('neconyan quote contrast pass', () => {
    it('finds a light message-authored card behind a quote', () => {
        const { quote } = lightCardQuote();
        const resolved = resolveQuoteBackdrop(quote, parseRgbString);
        expect(resolved.backdrop).toEqual(parseRgbString(CREAM));
    });

    it('ignores a backdrop that no message-authored element paints', () => {
        const bare = lightCardQuote({ author: false });
        expect(resolveQuoteBackdrop(bare.quote, parseRgbString)).toBeNull();

        // An opaque layer the message author did not style hides the card behind it.
        const covered = lightCardQuote();
        const { card, quote } = covered;
        const screen = element('div', { backgroundColor: 'rgb(20, 20, 20)' });
        card.children = [];
        card.append(screen);
        screen.append(quote);
        expect(resolveQuoteBackdrop(quote, parseRgbString)).toBeNull();
    });

    it('marks a pale quote and its recoloured text on a light card without touching computed colour', () => {
        const { message, card, quote } = lightCardQuote();
        const speaker = element('font', { color: SPEAKER });
        const cardFont = element('font', { color: 'rgb(139, 26, 26)' });
        quote.append(speaker);
        quote.append(cardFont);

        expect(applyQuoteContrast(message, parseRgbString)).toBe(3);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);
        expect(speaker.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);
        // Text the card author already coloured dark enough keeps its own colour.
        expect(cardFont.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
        expect(quote.style.getPropertyValue(QUOTE_INK_VARIABLE)).toBe('rgb(59, 42, 26)');
        expect(speaker.computed.color).toBe(SPEAKER);
        expect(quote.computed.color).toBe(THEME_QUOTE);
        expect(card.computed.color).toBe(CARD_INK);
    });

    it('repeats the same result without writing again', () => {
        const { message } = lightCardQuote();
        // One write for the ink variable and one for the quote's mark.
        expect(applyQuoteContrast(message, parseRgbString)).toBe(2);
        expect(applyQuoteContrast(message, parseRgbString)).toBe(0);
    });

    it('uses the fixed ink when the card text colour is too pale for its own card', () => {
        const { message, quote } = lightCardQuote({ cardColour: '#f6edda' });
        applyQuoteContrast(message, parseRgbString);
        expect(quote.style.getPropertyValue(QUOTE_INK_VARIABLE)).toBe('rgb(24, 20, 16)');
    });

    it('leaves a quote alone that already reads on its card', () => {
        const { message, quote } = lightCardQuote({ quoteColour: CARD_INK });
        expect(applyQuoteContrast(message, parseRgbString)).toBe(0);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
        expect(quote.style.getPropertyValue(QUOTE_INK_VARIABLE)).toBe('');
    });

    it('leaves a dark card and plain prose alone', () => {
        const dark = lightCardQuote();
        dark.card.computed.backgroundColor = '#1d1a2b';
        const { message, quote } = dark;
        const prose = element('p', { color: 'rgb(30, 30, 30)' });
        const plainQuote = element('q', { color: THEME_QUOTE });
        message.append(prose);
        prose.append(plainQuote);

        expect(applyQuoteContrast(message, parseRgbString)).toBe(0);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
        expect(plainQuote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
    });

    it('clears its marks when the card behind a quote turns dark', () => {
        const { message, card, quote } = lightCardQuote();
        applyQuoteContrast(message, parseRgbString);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);

        card.computed.backgroundColor = '#1d1a2b';
        expect(applyQuoteContrast(message, parseRgbString)).toBe(1);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
        expect(quote.style.getPropertyValue(QUOTE_INK_VARIABLE)).toBe('');
    });

    it('handles a gradient card and refuses a picture card', () => {
        const gradient = lightCardQuote({ cardImage: 'linear-gradient(135deg, #fff8e7, #e8dcc0)' });
        gradient.card.computed.backgroundColor = 'rgba(0, 0, 0, 0)';
        expect(applyQuoteContrast(gradient.message, parseRgbString)).toBe(2);
        expect(gradient.quote.style.getPropertyValue(QUOTE_INK_VARIABLE)).toBe('rgb(59, 42, 26)');

        const picture = lightCardQuote({ cardImage: 'url("paper.png")' });
        picture.card.computed.backgroundColor = 'rgba(0, 0, 0, 0)';
        expect(applyQuoteContrast(picture.message, parseRgbString)).toBe(0);
        expect(picture.quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
    });

    it('ignores text-clipped gradient backgrounds on a wrapper around a quote', () => {
        const { message, card } = lightCardQuote();
        const gradientWrapper = element('font', {
            backgroundImage: 'linear-gradient(90deg, #bce278, #fff3d6)',
            backgroundClip: 'text',
            color: '#bce278',
        }, { class: 'dc-gradient-text' });
        const innerQuote = element('q', { color: '#bce278' });
        gradientWrapper.append(innerQuote);
        card.append(gradientWrapper);

        applyQuoteContrast(message, parseRgbString);
        expect(innerQuote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);
        expect(innerQuote.style.getPropertyValue(QUOTE_INK_VARIABLE)).toBe(CARD_INK);
    });

    it('gives way to the ink for a gradient-clipped quote without overwriting a nested dark box', () => {
        const { message, quote } = lightCardQuote();
        const speaker = element('font', { color: CARD_INK }, { class: 'dc-gradient-text' });
        const darkChip = element('span', { backgroundColor: '#1d1a2b', color: '#e8e2d0' });
        const chipIcon = element('i', { color: '#e8e2d0' });
        darkChip.append(chipIcon);
        quote.append(speaker);
        quote.append(darkChip);
        applyQuoteContrast(message, parseRgbString);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);
        expect(speaker.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);
        expect(darkChip.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
        expect(chipIcon.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
    });

    it('detects bare-element <style> light cards without touching host blockquotes', () => {
        const page = element('body', { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(30, 30, 30)' });
        const message = element('div', { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(30, 30, 30)' }, { class: 'mes_text' });
        const styleEl = element('style');
        styleEl.sheet = {
            disabled: false,
            cssRules: [
                { selectorText: '.mes_text div', style: { backgroundColor: CREAM, backgroundImage: '', background: '' } },
                { selectorText: '.mes_text p', style: { backgroundColor: '', backgroundImage: '', background: '', color: CARD_INK } },
            ],
        };
        const bareCard = element('div', { backgroundColor: CREAM, color: CARD_INK });
        const quoteOnBareCard = element('q', { color: THEME_QUOTE });
        const hostBlockquote = element('blockquote', { backgroundColor: 'rgba(0, 0, 0, 0.3)', color: 'rgb(30, 30, 30)' });
        const quoteOnBlockquote = element('q', { color: THEME_QUOTE });
        bareCard.append(quoteOnBareCard);
        hostBlockquote.append(quoteOnBlockquote);
        message.append(styleEl);
        message.append(bareCard);
        message.append(hostBlockquote);
        page.append(message);

        expect(collectMessageStyleBackgrounds(message).has(bareCard)).toBe(true);
        expect(collectMessageStyleBackgrounds(message).has(hostBlockquote)).toBe(false);

        applyQuoteContrast(message, parseRgbString);
        expect(quoteOnBareCard.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(true);
        expect(quoteOnBlockquote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
    });

    it('leaves a quote inside a nested dark box on a light card alone', () => {
        const { message, card } = lightCardQuote();
        const darkInner = element('div', { backgroundColor: '#1d1a2b', color: '#e8e2d0' }, { 'data-nn-message-style': '' });
        const darkQuote = element('q', { color: '#bde37a' });
        darkInner.append(darkQuote);
        card.append(darkInner);

        applyQuoteContrast(message, parseRgbString);
        expect(darkQuote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
    });

    it('leaves a quote on a translucent light gradient over a dark bubble alone', () => {
        const page = element('body', { backgroundColor: 'rgb(255, 255, 255)' });
        const bubble = element('div', { backgroundColor: '#1d1a2b' });
        const message = element('div', { backgroundColor: 'rgba(0, 0, 0, 0)' }, { class: 'mes_text' });
        const sheen = element('div', {
            backgroundColor: 'rgba(0, 0, 0, 0)',
            backgroundImage: 'linear-gradient(rgba(255, 248, 231, 0.2), rgba(232, 220, 192, 0.2))',
            color: '#e8e2d0',
        }, { 'data-nn-message-style': '' });
        const quote = element('q', { color: '#bde37a' });
        sheen.append(quote);
        message.append(sheen);
        bubble.append(message);
        page.append(bubble);

        expect(applyQuoteContrast(message, parseRgbString)).toBe(0);
        expect(quote.hasAttribute(QUOTE_INK_ATTRIBUTE)).toBe(false);
    });

    it('scopes MESSAGE_CONTAINER_SELECTOR to message text inside chat roots, not #chat itself', () => {
        const page = element('body');
        const chat = element('div', {}, { id: 'chat' });
        const mesText = element('div', {}, { class: 'mes_text' });
        const timeline = element('div', {}, { class: 'sb-conversation-timeline' });
        const convText = element('div', {}, { class: 'sb-conversation-message-text' });
        const stray = element('div', {}, { class: 'mes_text' });
        chat.append(mesText);
        timeline.append(convText);
        page.append(chat);
        page.append(timeline);
        page.append(stray);

        const matched = page.querySelectorAll(MESSAGE_CONTAINER_SELECTOR);
        expect(matched).toEqual([mesText, convText]);
        expect(chat.matches(MESSAGE_CONTAINER_SELECTOR)).toBe(false);
    });

    it('ignores an element without descendants', () => {
        expect(applyQuoteContrast(null, parseRgbString)).toBe(0);
    });
});
