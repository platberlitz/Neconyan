// Quoted text on a light, message-authored HTML background.
//
// `.mes_text q` paints every quote in the theme's quote colour, and Dialogue Colors paints
// its dialogue in a speaker colour. Both are chosen for the theme's own backdrop, so on a
// card with a cream or white background they can be too pale to read. A stylesheet cannot
// know whether an ancestor's background is light, so this module measures it: a quote with a
// message-authored styled ancestor (`data-nn-message-style`, set while the message is
// sanitised) whose own background is light is painted in a dark ink instead.
//
// The ink is applied through `-webkit-text-fill-color` and never through `color`. The
// computed `color` of every element stays what the theme, the card or Dialogue Colors gave
// it, so a repeated pass measures the same values and reaches the same result, and Dialogue
// Colors' own record of the inline colour it wrote remains true.

export const QUOTE_INK_ATTRIBUTE = 'data-nn-quote-ink';
export const QUOTE_INK_VARIABLE = '--nn-quote-ink';

/** Used when the card's own text colour is not dark enough to be the quote's ink. */
export const FALLBACK_QUOTE_INK = '#181410';
/** Normal text needs 4.5:1 against its backdrop (WCAG 2.2 level AA). */
export const MINIMUM_QUOTE_CONTRAST = 4.5;
/** The selector for the elements that hold message text, in Roleplay and in Conversation. */
export const MESSAGE_TEXT_SELECTOR = '.mes_text, .sb-conversation-message-text';
/** The roots whose changes re-run the pass. */
export const MESSAGE_ROOT_SELECTOR = '#chat, .sb-conversation-timeline';
/** Message text containers scoped under the active chat roots. */
export const MESSAGE_CONTAINER_SELECTOR = `:is(${MESSAGE_ROOT_SELECTOR}) :is(${MESSAGE_TEXT_SELECTOR})`;

const WHITE = Object.freeze({ r: 255, g: 255, b: 255, a: 1 });
/** A background image cannot be measured, so it counts as a dark backdrop and leaves the quote alone. */
const UNKNOWN_IMAGE = Object.freeze({ r: 89, g: 89, b: 89, a: 1 });

function clampChannel(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(255, number)) : 0;
}

function parseChannel(value) {
    const text = String(value).trim();
    if (text === 'none') return 0;
    return text.endsWith('%') ? clampChannel(parseFloat(text) * 2.55) : clampChannel(parseFloat(text));
}

function parseAlpha(value) {
    if (value === undefined || value === null || String(value).trim() === '' || String(value).trim() === 'none') return 1;
    const text = String(value).trim();
    const alpha = text.endsWith('%') ? parseFloat(text) / 100 : parseFloat(text);
    return Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
}

/** Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`. Returns null for anything else. */
export function parseRgbString(value) {
    const text = String(value ?? '').trim().toLowerCase();
    const hex = text.match(/^#([0-9a-f]{3,8})$/);
    if (hex) {
        const digits = hex[1];
        const full = digits.length <= 4 ? Array.from(digits, digit => digit + digit).join('') : digits;
        if (full.length !== 6 && full.length !== 8) return null;
        return {
            r: parseInt(full.slice(0, 2), 16),
            g: parseInt(full.slice(2, 4), 16),
            b: parseInt(full.slice(4, 6), 16),
            a: full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1,
        };
    }
    const match = text.match(/^rgba?\(\s*([^)]+)\)$/);
    if (!match) return null;
    const parts = match[1].replace(/\s*\/\s*/, ' ').split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return null;
    if (parts.slice(0, 3).some(part => !/^[\d.]+%?$|^none$/.test(part))) return null;
    return {
        r: parseChannel(parts[0]),
        g: parseChannel(parts[1]),
        b: parseChannel(parts[2]),
        a: parseAlpha(parts[3]),
    };
}

export function relativeLuminance(colour) {
    const channel = value => {
        const scaled = value / 255;
        return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(colour.r) + 0.7152 * channel(colour.g) + 0.0722 * channel(colour.b);
}

export function contrastRatio(first, second) {
    const a = relativeLuminance(first);
    const b = relativeLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Returns `top` painted over `bottom`. */
export function compositeOver(top, bottom) {
    const alpha = top.a + bottom.a * (1 - top.a);
    if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
        r: (top.r * top.a + bottom.r * bottom.a * (1 - top.a)) / alpha,
        g: (top.g * top.a + bottom.g * bottom.a * (1 - top.a)) / alpha,
        b: (top.b * top.a + bottom.b * bottom.a * (1 - top.a)) / alpha,
        a: alpha,
    };
}

function isOpaque(colour) {
    return !!colour && colour.a >= 0.999;
}

/**
 * `layers` holds the backgrounds behind the text from the nearest to the root, each with
 * `colour` (a parsed colour or null) and `image` (the mean colour of a gradient's stops,
 * UNKNOWN_IMAGE for a picture, or null for none).
 */
export function resolveBackdrop(layers) {
    let result = WHITE;
    for (let index = layers.length - 1; index >= 0; index -= 1) {
        const layer = layers[index];
        const colour = layer.colour ?? null;
        const image = layer.image ?? null;
        if (colour && colour.a > 0) result = compositeOver(colour, result);
        if (image && image.a > 0) result = compositeOver(image, result);
    }
    return result;
}

/** Lists the colour stops of a CSS gradient. Direction keywords, angles and positions are left out. */
export function gradientStopTexts(image, readColour) {
    const text = String(image ?? '').trim();
    if (!text || text === 'none') return null;
    if (/url\(/i.test(text)) return 'image';
    const stops = [];
    // The gradient's own name is removed first; direction keywords, angles and positions
    // are left in and dropped below because they do not name a colour.
    const body = text.replace(/(?:repeating-)?(?:linear|radial|conic)-gradient\(/gi, '');
    const pattern = /#[0-9a-f]{3,8}|[a-z-]+\([^()]*(?:\([^()]*\)[^()]*)*\)|[a-z]+/gi;
    for (const match of body.matchAll(pattern)) {
        const token = match[0];
        const colour = token.toLowerCase() === 'transparent' ? { r: 0, g: 0, b: 0, a: 0 } : readColour(token);
        if (colour) stops.push(colour);
    }
    return stops;
}

/** The mean colour of a gradient's stops: the backdrop a line of text sits on across the gradient. */
export function meanStopColour(stops) {
    if (!Array.isArray(stops) || stops.length === 0) return null;
    const total = stops.reduce((sum, colour) => ({
        weight: sum.weight + colour.a,
        r: sum.r + colour.r * colour.a,
        g: sum.g + colour.g * colour.a,
        b: sum.b + colour.b * colour.a,
    }), { weight: 0, r: 0, g: 0, b: 0 });
    if (total.weight === 0) return null;
    return {
        r: total.r / total.weight,
        g: total.g / total.weight,
        b: total.b / total.weight,
        a: total.weight / stops.length,
    };
}

export function isLightBackdrop(backdrop) {
    return contrastRatio(parseRgbString(FALLBACK_QUOTE_INK), backdrop) >= MINIMUM_QUOTE_CONTRAST;
}

/**
 * The first colour in `candidates` that reads on `backdrop`, or the fallback ink. The card's
 * own text colour comes first, so a quote keeps the look its card author chose.
 */
export function chooseQuoteInk(backdrop, candidates) {
    for (const candidate of candidates) {
        if (candidate && contrastRatio(compositeOver(candidate, backdrop), backdrop) >= MINIMUM_QUOTE_CONTRAST) {
            return candidate;
        }
    }
    return parseRgbString(FALLBACK_QUOTE_INK);
}

export function formatColour(colour) {
    return `rgb(${Math.round(colour.r)}, ${Math.round(colour.g)}, ${Math.round(colour.b)})`;
}

function createStyleReader() {
    // getComputedStyle reports modern colour spaces such as oklch() in their own notation,
    // so anything the plain parser does not know is painted once on a canvas and read back.
    let context = null;
    const fromCanvas = text => {
        if (typeof document === 'undefined' || !document.createElement) return null;
        if (!context) context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        if (!context) return null;
        context.clearRect(0, 0, 1, 1);
        // An invalid colour leaves the sentinel in place, which tells it apart from a real colour.
        context.fillStyle = '#010203';
        context.fillStyle = text;
        if (context.fillStyle === '#010203') return null;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
        return { r, g, b, a: a / 255 };
    };
    return text => {
        const trimmed = String(text ?? '').trim();
        if (!trimmed) return null;
        return parseRgbString(trimmed) ?? fromCanvas(trimmed);
    };
}

function readBackground(colourText, imageText, readColour) {
    const colour = readColour(colourText);
    const stopTexts = gradientStopTexts(imageText, readColour);
    let image = null;
    if (stopTexts === 'image') image = UNKNOWN_IMAGE;
    else if (stopTexts) image = meanStopColour(stopTexts);
    return { colour, image };
}

function setAttributeIfChanged(element, name, value) {
    if (element.getAttribute(name) === value) return false;
    element.setAttribute(name, value);
    return true;
}

function setInkVariable(quote, ink) {
    const value = formatColour(ink);
    if (quote.style.getPropertyValue(QUOTE_INK_VARIABLE) === value) return false;
    quote.style.setProperty(QUOTE_INK_VARIABLE, value);
    return true;
}

/**
 * Walks out from `quote` and returns the backdrop behind it when a message-authored styled
 * element contributes its own background, or null when the quote sits on plain prose.
 */
function hasOwnBackground(layer) {
    return (!!layer.colour && layer.colour.a > 0) || !!layer.image;
}

/** True when nothing further out can show through this layer. */
function hidesOuterLayers(layer) {
    return isOpaque(layer.image) || isOpaque(layer.colour);
}

const CLEAR_BACKGROUND_VALUES = new Set(['', 'none', 'transparent', 'initial', 'unset', 'revert', 'revert-layer']);

function isClearBackgroundValue(value) {
    const text = String(value ?? '').trim().toLowerCase();
    return CLEAR_BACKGROUND_VALUES.has(text) || text === 'rgba(0, 0, 0, 0)';
}

function hasBackgroundDeclaration(style) {
    if (!style) return false;
    return !isClearBackgroundValue(style.backgroundColor)
        || !isClearBackgroundValue(style.backgroundImage)
        || !isClearBackgroundValue(style.background);
}

function splitTopLevelCommas(selectorText) {
    const parts = [];
    let current = '';
    let parenDepth = 0;
    let bracketDepth = 0;
    let quote = '';
    for (let index = 0; index < selectorText.length; index += 1) {
        const ch = selectorText[index];
        if (quote) {
            current += ch;
            if (ch === '\\') {
                index += 1;
                if (index < selectorText.length) current += selectorText[index];
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }
        if (ch === '"' || ch === '\'') {
            quote = ch;
            current += ch;
        } else if (ch === '(') {
            parenDepth += 1;
            current += ch;
        } else if (ch === ')') {
            parenDepth = Math.max(0, parenDepth - 1);
            current += ch;
        } else if (ch === '[') {
            bracketDepth += 1;
            current += ch;
        } else if (ch === ']') {
            bracketDepth = Math.max(0, bracketDepth - 1);
            current += ch;
        } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
            if (current.trim()) parts.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
}

function resolveNestedSelector(parentSelector, childSelector) {
    if (!parentSelector) return childSelector;
    if (!childSelector) return parentSelector;
    return splitTopLevelCommas(childSelector)
        .map(part => (part.includes('&') ? part.replace(/&/g, `:is(${parentSelector})`) : `:is(${parentSelector}) ${part}`))
        .join(', ');
}

function collectBackgroundSelectorsFromRules(rules, parentSelector, selectors) {
    if (!rules) return;
    for (const rule of rules) {
        if (rule.media?.mediaText && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            if (!window.matchMedia(rule.media.mediaText).matches) continue;
        }
        if (rule.conditionText && !rule.media && typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
            if (!CSS.supports(rule.conditionText)) continue;
        }
        const selector = rule.selectorText
            ? resolveNestedSelector(parentSelector, rule.selectorText)
            : parentSelector;
        if (selector && hasBackgroundDeclaration(rule.style)) {
            selectors.push(selector);
        }
        if (rule.cssRules?.length) {
            collectBackgroundSelectorsFromRules(rule.cssRules, rule.selectorText ? selector : parentSelector, selectors);
        }
    }
}

function collectBackgroundSelectorsFromText(cssText, selectors) {
    const stripped = String(cssText ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    const blockPattern = /([^{}@]+)\{([^{}]+)\}/g;
    for (const match of stripped.matchAll(blockPattern)) {
        const selector = match[1].trim();
        const body = match[2];
        if (!selector) continue;
        for (const decl of body.split(';')) {
            const colon = decl.indexOf(':');
            if (colon === -1) continue;
            const prop = decl.slice(0, colon).trim().toLowerCase();
            const val = decl.slice(colon + 1).trim();
            if ((prop === 'background' || prop === 'background-color' || prop === 'background-image') && !isClearBackgroundValue(val)) {
                selectors.push(selector);
                break;
            }
        }
    }
}

function queryMatchesSafely(container, selector) {
    try {
        return [...container.querySelectorAll(selector)];
    } catch {
        const matched = [];
        for (const part of splitTopLevelCommas(selector)) {
            try {
                matched.push(...container.querySelectorAll(part));
            } catch {
                // Ignore unsupported or pseudo-element selectors.
            }
        }
        return matched;
    }
}

/**
 * Finds descendants inside `container` whose background comes from a message-scoped `<style>`
 * block (for example a bare-element rule like `div { background: #f3ecd8 }` that carries neither
 * an inline `style` attribute nor a `custom-` class).
 */
export function collectMessageStyleBackgrounds(container) {
    const authors = new Set();
    if (!container || typeof container.querySelectorAll !== 'function') return authors;
    const styleElements = container.querySelectorAll('style');
    if (!styleElements || styleElements.length === 0) return authors;
    const selectors = [];
    for (const styleEl of styleElements) {
        if (styleEl.media && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            if (!window.matchMedia(styleEl.media).matches) continue;
        }
        if (styleEl.sheet) {
            if (styleEl.sheet.disabled) continue;
            collectBackgroundSelectorsFromRules(styleEl.sheet.cssRules, '', selectors);
        } else if (!styleEl.isConnected && (!styleEl.type || styleEl.type === 'text/css') && styleEl.textContent) {
            collectBackgroundSelectorsFromText(styleEl.textContent, selectors);
        }
    }
    for (const selector of selectors) {
        for (const element of queryMatchesSafely(container, selector)) {
            if (element !== container) authors.add(element);
        }
    }
    return authors;
}

export function resolveQuoteBackdrop(quote, readColour, extraAuthors = null) {
    let resolvedExtraAuthors = extraAuthors;
    if (!resolvedExtraAuthors) {
        const container = quote.closest?.(MESSAGE_TEXT_SELECTOR) ?? null;
        if (container?.querySelector?.('style')) {
            resolvedExtraAuthors = collectMessageStyleBackgrounds(container);
        }
    }
    const layers = [];
    let author = null;
    for (let element = quote; element; element = element.parentElement) {
        const style = getComputedStyle(element);
        const layer = readBackground(
            style.backgroundColor,
            isTextClippedGradient(element, style) ? 'none' : style.backgroundImage,
            readColour,
        );
        const isAuthored = element.hasAttribute('data-nn-message-style') || (resolvedExtraAuthors?.has(element) ?? false);
        if (!author && hasOwnBackground(layer) && isAuthored) author = element;
        layers.push(layer);
        // A backdrop that hides everything further out also hides any message-authored background beyond it.
        if (hidesOuterLayers(layer) && !author) return null;
        if (hidesOuterLayers(layer)) break;
    }
    if (!author) return null;
    return { backdrop: resolveBackdrop(layers), author };
}

function isTextClippedGradient(element, style) {
    return Boolean(element.classList?.contains?.('dc-gradient-text'))
        || style.backgroundClip === 'text'
        || style.webkitBackgroundClip === 'text';
}

/** True when the element's own text colour reaches the minimum contrast on `backdrop`. */
function readsOnQuote(element, backdrop, readColour) {
    const colour = readColour(getComputedStyle(element).color);
    return !!colour && contrastRatio(compositeOver(colour, backdrop), backdrop) >= MINIMUM_QUOTE_CONTRAST;
}

function walkQuoteDescendants(parent, backdrop, inGradient, readColour, elements) {
    for (const child of parent.children ?? []) {
        const style = getComputedStyle(child);
        const layer = readBackground(
            style.backgroundColor,
            isTextClippedGradient(child, style) ? 'none' : style.backgroundImage,
            readColour,
        );
        let nextBackdrop = backdrop;
        if (hasOwnBackground(layer)) {
            nextBackdrop = resolveBackdrop([layer, { colour: backdrop, image: null }]);
            // A descendant with its own dark background (or picture) keeps its subtree untouched.
            if (!isLightBackdrop(nextBackdrop)) continue;
        }
        const childInGradient = inGradient || Boolean(child.classList?.contains('dc-gradient-text'));
        if (childInGradient || !readsOnQuote(child, nextBackdrop, readColour)) {
            elements.push(child);
        }
        walkQuoteDescendants(child, nextBackdrop, childInGradient, readColour, elements);
    }
}

/**
 * Marks, inside `container`, every quote that sits on a light message-authored background,
 * and the elements in it whose colour does not read there. Returns the number of elements
 * whose marking changed.
 */
export function applyQuoteContrast(container, readColour = createStyleReader()) {
    if (!container || typeof container.querySelectorAll !== 'function') return 0;
    const marked = new Map();
    const extraAuthors = collectMessageStyleBackgrounds(container);
    // Only a quote inside message-authored styling can sit on a message-authored background.
    if (extraAuthors.size > 0 || container.querySelector('[data-nn-message-style]')) {
        for (const quote of container.querySelectorAll('q')) {
            // `closest` also matches the element itself, so the search starts at the parent.
            if (quote.parentElement?.closest('q')) continue;
            const resolved = resolveQuoteBackdrop(quote, readColour, extraAuthors);
            if (!resolved || !isLightBackdrop(resolved.backdrop)) continue;
            const authorColour = readColour(getComputedStyle(resolved.author).color);
            const ink = chooseQuoteInk(resolved.backdrop, [authorColour]);
            const elements = [];
            // Dialogue Colors clips a gradient to its own text. A gradient has no single colour to
            // measure, so inside a gradient scope text gives way to the ink unless a nested dark box protects it.
            const quoteInGradient = Boolean(quote.closest?.('.dc-gradient-text'));
            walkQuoteDescendants(quote, resolved.backdrop, quoteInGradient, readColour, elements);
            // A quote already coloured to read on its card keeps its colour, unless a gradient paints it instead.
            if (quoteInGradient || !readsOnQuote(quote, resolved.backdrop, readColour)) elements.unshift(quote);
            marked.set(quote, { ink, elements });
        }
    }
    let changed = 0;
    const markedElements = new Set();
    for (const entry of marked.values()) {
        for (const element of entry.elements) markedElements.add(element);
    }
    for (const element of container.querySelectorAll(`[${QUOTE_INK_ATTRIBUTE}]`)) {
        if (markedElements.has(element)) continue;
        element.removeAttribute(QUOTE_INK_ATTRIBUTE);
        changed += 1;
    }
    for (const quote of container.querySelectorAll(`q[style*="${QUOTE_INK_VARIABLE}"]`)) {
        if (marked.has(quote)) continue;
        quote.style.removeProperty(QUOTE_INK_VARIABLE);
    }
    for (const [quote, { ink, elements }] of marked) {
        if (elements.length === 0) {
            quote.style.removeProperty(QUOTE_INK_VARIABLE);
            continue;
        }
        changed += setInkVariable(quote, ink) ? 1 : 0;
        for (const element of elements) changed += setAttributeIfChanged(element, QUOTE_INK_ATTRIBUTE, '') ? 1 : 0;
    }
    return changed;
}

let initialised = false;
let disconnectRoots = null;

/**
 * Keeps the pass current: it runs when message text is added or restyled (a reply streaming,
 * an edit, a swipe, a Dialogue Colors repaint) and after a theme or accent change moves the
 * root's style or tone attributes.
 */
export function initQuoteContrast() {
    if (initialised || typeof document === 'undefined' || !document.body) return () => {};
    initialised = true;
    const pending = new Set();
    const observedRoots = new WeakSet();
    let frame = 0;
    let themeTimer = 0;

    const containerOf = target => {
        const element = target instanceof Element ? target : target?.parentElement;
        return element?.closest(MESSAGE_TEXT_SELECTOR) ?? null;
    };
    const schedule = container => {
        if (!container) return;
        pending.add(container);
        if (!frame) {
            frame = requestAnimationFrame(() => {
                frame = 0;
                const due = [...pending];
                pending.clear();
                for (const container of due) {
                    if (container.isConnected) applyQuoteContrast(container);
                }
            });
        }
    };

    const rootObserver = new MutationObserver(records => {
        for (const record of records) {
            const targetContainer = containerOf(record.target);
            if (targetContainer) {
                schedule(targetContainer);
                continue;
            }
            if (record.type === 'childList') {
                for (const node of record.addedNodes) {
                    if (!(node instanceof Element)) continue;
                    const containers = node.matches(MESSAGE_TEXT_SELECTOR) ? [node] : [...node.querySelectorAll(MESSAGE_TEXT_SELECTOR)];
                    for (const container of containers) schedule(container);
                }
            }
        }
    });
    const watchRoot = root => {
        if (!root || observedRoots.has(root)) return;
        observedRoots.add(root);
        rootObserver.observe(root, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['style', 'class', 'color', 'data-dc-seg', 'data-dc-gradient', 'data-dc-colored', 'data-dc-preview-color'],
        });
        for (const container of root.querySelectorAll(MESSAGE_TEXT_SELECTOR)) schedule(container);
    };

    const scheduleAll = () => {
        for (const container of document.querySelectorAll(MESSAGE_CONTAINER_SELECTOR)) schedule(container);
    };

    const isStylesheetNode = node => node instanceof Element
        && (node.localName === 'style' || (node.localName === 'link' && node.relList.contains('stylesheet')));

    const headObserver = new MutationObserver(records => {
        let restyled = false;
        for (const record of records) {
            if (record.type === 'characterData') {
                if (record.target.parentElement?.localName === 'style') restyled = true;
                continue;
            }
            if (record.target instanceof Element && record.target.closest('style')) {
                restyled = true;
                continue;
            }
            for (const node of record.addedNodes) {
                if (!isStylesheetNode(node)) continue;
                restyled = true;
                if (node.localName === 'link') node.addEventListener('load', scheduleAll, { once: true });
            }
            for (const node of record.removedNodes) {
                if (isStylesheetNode(node)) restyled = true;
            }
        }
        if (restyled) scheduleAll();
    });
    if (document.head) {
        headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
    }

    const rootsReady = () => {
        const chat = document.getElementById('chat');
        const timeline = document.querySelector('.sb-conversation-timeline');
        if (chat) watchRoot(chat);
        if (timeline) watchRoot(timeline);
        return Boolean(chat && timeline);
    };

    let discoveryTarget = null;
    const rootDiscovery = new MutationObserver(records => {
        for (const record of records) {
            for (const node of record.addedNodes) {
                if (!(node instanceof Element)) continue;
                if (node.matches(MESSAGE_ROOT_SELECTOR)) {
                    watchRoot(node);
                } else if (node.id !== 'chat' && !node.closest?.('#chat')) {
                    for (const root of node.querySelectorAll(MESSAGE_ROOT_SELECTOR)) watchRoot(root);
                }
            }
        }
        if (rootsReady()) {
            rootDiscovery.disconnect();
            discoveryTarget = null;
            return;
        }
        const sheld = document.getElementById('sheld');
        if (sheld && discoveryTarget !== sheld) {
            rootDiscovery.disconnect();
            discoveryTarget = sheld;
            rootDiscovery.observe(sheld, { childList: true, subtree: false });
        }
    });

    if (!rootsReady()) {
        const sheld = document.getElementById('sheld');
        if (sheld) {
            discoveryTarget = sheld;
            rootDiscovery.observe(sheld, { childList: true, subtree: false });
        } else {
            discoveryTarget = document.body;
            rootDiscovery.observe(document.body, { childList: true, subtree: true });
        }
    }

    const themeObserver = new MutationObserver(() => {
        clearTimeout(themeTimer);
        themeTimer = setTimeout(scheduleAll, 150);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-sb-theme', 'data-sb-text-tone', 'data-sb-surface-tone'] });

    disconnectRoots = () => {
        rootObserver.disconnect();
        headObserver.disconnect();
        rootDiscovery.disconnect();
        themeObserver.disconnect();
        clearTimeout(themeTimer);
        cancelAnimationFrame(frame);
        frame = 0;
        pending.clear();
    };
    return disconnectRoots;
}

/** Stops the observers. For tests. */
export function stopQuoteContrast() {
    if (disconnectRoots) disconnectRoots();
    disconnectRoots = null;
    initialised = false;
}

// Message text is already in the page when this module loads; later text arrives through the observers.
if (typeof document !== 'undefined' && document.body) initQuoteContrast();
else if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', () => initQuoteContrast(), { once: true });
