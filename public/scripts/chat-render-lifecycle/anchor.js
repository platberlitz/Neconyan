import { runSettledFrames } from './scheduler.js';

const DEFAULT_MESSAGE_SELECTOR = '.mes[mesid]';
const DEFAULT_KEY_ATTRIBUTE = 'mesid';
// Below this many rows a full scan is already cheaper than the search setup.
const MIN_BINARY_SEARCH_ROW_COUNT = 24;
// Rows can overlap through negative margins, so confirm the first row above the
// viewport with a short run of earlier rows before trusting the result.
const BACKWARD_CONFIRMATION_ROWS = 2;

function canReadElementRect(element) {
    return Boolean(element && typeof element.getBoundingClientRect === 'function');
}

/**
 * Matches `.mes[mesid]` through the browser's class index instead of selector
 * matching. The attribute filter preserves empty mesid attributes, which the
 * selector also matches. Returns null when the fast API or exact filtering is
 * unavailable so the caller can use the selector.
 */
function getDefaultMessageElements(scrollElement) {
    if (typeof scrollElement.getElementsByClassName !== 'function') {
        return null;
    }

    const elements = scrollElement.getElementsByClassName('mes');
    if (!elements || typeof elements.length !== 'number') {
        return null;
    }

    const messages = [];
    for (let index = 0; index < elements.length; index++) {
        const message = elements[index];
        if (typeof message?.hasAttribute !== 'function') {
            return null;
        }

        if (message.hasAttribute(DEFAULT_KEY_ATTRIBUTE)) {
            messages.push(message);
        }
    }

    return messages;
}

function getMessageElements(scrollElement, messageSelector = DEFAULT_MESSAGE_SELECTOR) {
    if (!scrollElement) {
        return [];
    }

    if (messageSelector === DEFAULT_MESSAGE_SELECTOR) {
        const defaultMessages = getDefaultMessageElements(scrollElement);
        if (defaultMessages) {
            return defaultMessages;
        }
    }

    if (typeof scrollElement.querySelectorAll !== 'function') {
        return [];
    }

    return Array.from(scrollElement.querySelectorAll(messageSelector));
}

function isVisibleMessageRect(rect, scrollRect) {
    return rect.bottom > scrollRect.top && rect.top < scrollRect.bottom;
}

/**
 * Display-none rows report an empty rectangle at the document origin. They can
 * only satisfy the visibility test when the chat itself starts above the window;
 * that case falls back to the exact scan.
 */
function isObviouslyHidden(element) {
    return element?.hidden === true
        || (typeof element?.hasAttribute === 'function' && element.hasAttribute('hidden'))
        || Boolean(element?.classList?.contains?.('displayNone'))
        || element?.style?.display === 'none';
}

/**
 * Rows hidden by a stylesheet that has no matching marker still report an empty
 * rectangle. Requiring zero width and height keeps a rendered zero-height row at
 * the document origin distinct from a hidden row.
 */
function isUnrenderedRect(rect) {
    return rect.top === 0 && rect.bottom === 0 && rect.width === 0 && rect.height === 0;
}

function hasUniformMessageParent(messages) {
    const parent = messages[0]?.parentElement;
    return Boolean(parent) && messages.every(message => message?.parentElement === parent);
}

function findFirstVisibleMessageByScan(messages, scrollRect) {
    for (const message of messages) {
        if (!canReadElementRect(message)) {
            continue;
        }

        const messageRect = message.getBoundingClientRect();
        if (isVisibleMessageRect(messageRect, scrollRect)) {
            return { element: message, rect: messageRect };
        }
    }

    return null;
}

/**
 * Searches rendered rows in document order for the first row ending below the
 * viewport top. Hidden rows are skipped, and a short backward confirmation
 * keeps earlier rows that overlap into the viewport. Geometry is cached only for
 * this call, so the next capture reads fresh layout.
 * @returns {{element: Element, rect: DOMRect}|null} Null means "use the exact scan".
 */
function findFirstVisibleMessageByBinarySearch(messages, scrollRect) {
    if (!Number.isFinite(scrollRect.top) || !Number.isFinite(scrollRect.bottom) || scrollRect.top < 0) {
        return null;
    }

    const rectCache = new Map();
    const readRect = index => {
        if (rectCache.has(index)) {
            return rectCache.get(index);
        }

        const element = messages[index];
        if (!canReadElementRect(element)) {
            rectCache.set(index, null);
            return null;
        }

        const rect = element.getBoundingClientRect();
        rectCache.set(index, rect);
        return rect;
    };

    let low = 0;
    let high = messages.length - 1;
    let candidateIndex = -1;

    while (low <= high) {
        const mid = (low + high) >>> 1;
        let probe = -1;
        let probeRect = null;

        // A hidden row has no usable geometry, so search outward for the nearest
        // rendered row without assuming hidden rows are absent.
        for (let offset = 0; mid - offset >= low || mid + offset <= high; offset++) {
            const left = mid - offset;
            if (left >= low && !isObviouslyHidden(messages[left])) {
                const rect = readRect(left);
                if (rect && !isUnrenderedRect(rect)) {
                    probe = left;
                    probeRect = rect;
                    break;
                }
            }

            const right = mid + offset;
            if (offset > 0 && right <= high && !isObviouslyHidden(messages[right])) {
                const rect = readRect(right);
                if (rect && !isUnrenderedRect(rect)) {
                    probe = right;
                    probeRect = rect;
                    break;
                }
            }
        }

        if (probe < 0 || !probeRect) {
            break;
        }

        if (probeRect.bottom <= scrollRect.top) {
            low = Math.max(mid, probe) + 1;
        } else {
            candidateIndex = probe;
            high = Math.min(mid, probe) - 1;
        }
    }

    if (candidateIndex < 0) {
        return null;
    }

    let anchorIndex = candidateIndex;
    let anchorRect = readRect(candidateIndex);
    let confirmedAbove = 0;

    for (let index = candidateIndex - 1; index >= 0 && confirmedAbove < BACKWARD_CONFIRMATION_ROWS; index--) {
        if (isObviouslyHidden(messages[index])) {
            continue;
        }

        const rect = readRect(index);
        if (!rect || isUnrenderedRect(rect)) {
            continue;
        }

        if (isVisibleMessageRect(rect, scrollRect)) {
            anchorIndex = index;
            anchorRect = rect;
            confirmedAbove = 0;
        } else if (rect.bottom <= scrollRect.top) {
            confirmedAbove += 1;
        }
    }

    return anchorRect && isVisibleMessageRect(anchorRect, scrollRect)
        ? { element: messages[anchorIndex], rect: anchorRect }
        : null;
}

function findFirstVisibleMessage(messages, scrollRect, messageSelector, keyAttribute) {
    const canUseBinarySearch = messageSelector === DEFAULT_MESSAGE_SELECTOR
        && keyAttribute === DEFAULT_KEY_ATTRIBUTE
        && messages.length >= MIN_BINARY_SEARCH_ROW_COUNT
        && hasUniformMessageParent(messages)
        && messages.every(canReadElementRect);

    if (canUseBinarySearch) {
        const found = findFirstVisibleMessageByBinarySearch(messages, scrollRect);
        if (found) {
            return found;
        }
    }

    return findFirstVisibleMessageByScan(messages, scrollRect);
}

const INNER_ANCHOR_MAX_DEPTH = 12;
const INNER_ANCHOR_KEY_LENGTH = 80;
const INNER_ANCHOR_SLIVER_PX = 32;

function getInnerAnchorKey(element) {
    const text = String(element?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, INNER_ANCHOR_KEY_LENGTH);
    return `${String(element?.tagName || '').toLowerCase()}\n${text}`;
}

function isPositionedOutOfFlow(element) {
    if (typeof globalThis.getComputedStyle !== 'function') return false;
    try {
        const position = globalThis.getComputedStyle(element).position;
        return position === 'absolute' || position === 'fixed' || position === 'sticky';
    } catch {
        return false;
    }
}

/**
 * Walks down from a row whose top sits above the viewport and returns the
 * block the reader sees at the viewport's top edge: the innermost block
 * crossing that edge when it fills a good part of the screen (a tall paragraph
 * being read), otherwise the first block that starts inside the viewport.
 * Text, reasoning and note cards all qualify.
 */
function findInnerAnchorElement(row, scrollRect) {
    let straddler = null;
    const search = (container, depth) => {
        const children = container?.children;
        if (depth >= INNER_ANCHOR_MAX_DEPTH || !children || typeof children.length !== 'number') return null;
        for (let index = 0; index < children.length; index++) {
            const child = children[index];
            if (!canReadElementRect(child)) continue;
            const rect = child.getBoundingClientRect();
            if (rect.height <= 0 || rect.bottom <= scrollRect.top) continue;
            // Positioned chrome (phone swipe arrows) can sit anywhere in DOM order.
            if (isPositionedOutOfFlow(child)) continue;
            if (rect.top >= scrollRect.bottom) return null;
            if (rect.top >= scrollRect.top) return { element: child, rect, starts: true };
            straddler = { element: child, rect, starts: false };
            const inside = search(child, depth + 1);
            if (inside) return inside;
            if (rect.bottom - scrollRect.top > Math.max(INNER_ANCHOR_SLIVER_PX, (scrollRect.bottom - scrollRect.top) / 4)) return straddler;
        }
        return null;
    };
    return search(row, 0) ?? straddler;
}

function captureInnerAnchor(row, scrollRect, found = findInnerAnchorElement(row, scrollRect)) {
    if (!found || found.element === row || typeof row.querySelectorAll !== 'function') return null;
    const tag = String(found.element.tagName || '').toLowerCase();
    if (!tag) return null;
    const key = getInnerAnchorKey(found.element);
    let occurrence = 0;
    for (const candidate of row.querySelectorAll(tag)) {
        if (candidate === found.element) break;
        if (getInnerAnchorKey(candidate) === key) occurrence++;
    }
    return { element: found.element, tag, key, occurrence, offsetTop: found.rect.top - scrollRect.top };
}

function resolveInnerAnchorElement(row, inner) {
    if (!inner || typeof row?.querySelectorAll !== 'function') return null;
    const element = inner.element;
    if (element?.isConnected && typeof row.contains === 'function' && row.contains(element) && canReadElementRect(element)) {
        return element;
    }
    if (!inner.tag || typeof inner.key !== 'string') return null;
    let occurrence = 0;
    for (const candidate of row.querySelectorAll(inner.tag)) {
        if (getInnerAnchorKey(candidate) !== inner.key) continue;
        if (occurrence++ === inner.occurrence) return canReadElementRect(candidate) ? candidate : null;
    }
    return null;
}

let anchorCorrectionListener = null;

/**
 * Register the one callback told when a reading-anchor correction has already
 * paid for height changes above the reader, so a later resize callback does
 * not move the page for the same change again.
 * @param {((scrollElement: Element) => void)|null} listener Callback, or null to clear it.
 */
export function setAnchorCorrectionListener(listener) {
    anchorCorrectionListener = typeof listener === 'function' ? listener : null;
}

/**
 * Report that changes above the reader in `scrollElement` were just corrected.
 * @param {Element} scrollElement Scroll container that was corrected.
 */
export function noteAnchorCorrection(scrollElement) {
    anchorCorrectionListener?.(scrollElement);
}

let readerChangeRunner = null;
let scrollSettleRunner = null;

/**
 * Register the chat core's reader-preserving change runner, so modules that
 * cannot import the core still route their row changes through it.
 * @param {((scrollElement: Element, rows: Element[], mutate: () => any, options: { keepBottom: boolean }) => ({ result: any }|undefined))|null} runner
 * Returns `{ result }` when it handled the change, or undefined to fall back.
 */
export function setReaderChangeRunner(runner) {
    readerChangeRunner = typeof runner === 'function' ? runner : null;
}

/**
 * Register the chat core's scroll-settle waiter so modules that cannot import
 * the core can defer row visibility changes until touch or momentum scrolling stops.
 * @param {((callback: () => void) => void)|null} runner
 */
export function setScrollSettleRunner(runner) {
    scrollSettleRunner = typeof runner === 'function' ? runner : null;
}

/**
 * Run a callback once the chat scroll settles, or immediately if no waiter is registered.
 * @param {() => void} callback
 */
export function runWhenScrollSettles(callback) {
    if (typeof callback !== 'function') return;
    if (scrollSettleRunner) {
        scrollSettleRunner(callback);
        return;
    }
    callback();
}

/**
 * Change rows above or around the reader without moving what they are reading.
 * @param {Element|null} scrollElement Scroll container that owns the rows.
 * @param {Element[]} rows Message rows the change touches.
 * @param {() => any} mutate The change.
 * @param {object} [options] Options.
 * @param {boolean} [options.keepBottom] A reader resting at the bottom stays at the bottom,
 * as for row chrome such as response controls, instead of keeping the line above.
 * @returns {any} Whatever `mutate` returns.
 */
export function changeRowsForReader(scrollElement, rows, mutate, { keepBottom = false } = {}) {
    if (!scrollElement) return mutate();
    const handled = readerChangeRunner?.(scrollElement, rows, mutate, { keepBottom });
    if (handled) return handled.result;
    const distanceFromBottom = () => scrollElement.scrollHeight - scrollElement.clientHeight - scrollElement.scrollTop;
    if (keepBottom && Math.abs(distanceFromBottom()) <= 1) {
        try {
            return mutate();
        } finally {
            const shift = distanceFromBottom();
            if (Math.abs(shift) >= 0.5) scrollElement.scrollTop += shift;
            noteAnchorCorrection(scrollElement);
        }
    }
    const anchor = captureVisibleMessageAnchor(scrollElement, { inner: true });
    try {
        return mutate();
    } finally {
        const shift = anchor ? measureVisibleMessageAnchorShift(scrollElement, anchor) : null;
        if (shift !== null && Math.abs(shift) >= 0.5) scrollElement.scrollTop += shift;
        if (shift !== null) noteAnchorCorrection(scrollElement);
    }
}

/**
 * Captures the first visible message's viewport-relative offset before DOM mutation.
 * With `inner`, a row whose top sits above the viewport also records the block
 * the reader is looking at, so changes higher up inside that row stay compensated.
 * @param {Element} scrollElement Scroll container that owns message elements.
 * @param {object} [options] Options.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 * @param {boolean} [options.inner] Whether to record the visible block inside a tall row.
 * @returns {{messageId: string, offsetTop: number, inner?: object}|null}
 */
export function captureVisibleMessageAnchor(scrollElement, { messageSelector = DEFAULT_MESSAGE_SELECTOR, keyAttribute = DEFAULT_KEY_ATTRIBUTE, inner = false } = {}) {
    if (!canReadElementRect(scrollElement)) {
        return null;
    }

    const scrollRect = scrollElement.getBoundingClientRect();
    const messages = getMessageElements(scrollElement, messageSelector);
    const visible = findFirstVisibleMessage(messages, scrollRect, messageSelector, keyAttribute);

    if (!visible || typeof visible.element.getAttribute !== 'function') {
        return null;
    }

    const messageId = visible.element.getAttribute(keyAttribute);

    if (!messageId) {
        return null;
    }

    const anchor = {
        messageId,
        offsetTop: visible.rect.top - scrollRect.top,
    };
    if (inner && visible.rect.top < scrollRect.top) {
        const found = findInnerAnchorElement(visible.element, scrollRect);
        if (!found || (!found.starts && visible.rect.bottom - scrollRect.top <= INNER_ANCHOR_SLIVER_PX)) {
            // Only a sliver of this row is on screen: the next row is what the reader sees.
            const next = messages[messages.indexOf(visible.element) + 1];
            const nextId = canReadElementRect(next) && typeof next.getAttribute === 'function' ? next.getAttribute(keyAttribute) : null;
            const nextRect = nextId ? next.getBoundingClientRect() : null;
            if (nextRect && nextRect.height > 0 && nextRect.top >= scrollRect.top && nextRect.top < scrollRect.bottom) {
                return { messageId: nextId, offsetTop: nextRect.top - scrollRect.top };
            }
        }
        const innerAnchor = captureInnerAnchor(visible.element, scrollRect, found);
        if (innerAnchor) anchor.inner = innerAnchor;
    }
    return anchor;
}

/**
 * Finds the element an anchor measures, preferring the requested row and using
 * the fallback row when the replacement has not rendered the primary row yet.
 * @param {Element} scrollElement Scroll container that owns message elements.
 * @param {{messageId: string, offsetTop: number, part?: string, fallback?: {messageId: string, offsetTop: number}|null}} anchor Anchor captured before mutation.
 * @param {string} messageSelector Message selector to anchor against.
 * @param {string} keyAttribute Attribute that identifies the anchor element.
 * @returns {{element: Element, offsetTop: number, part: string|null}|null}
 */
function resolveVisibleMessageAnchor(scrollElement, anchor, messageSelector, keyAttribute) {
    const messages = getMessageElements(scrollElement, messageSelector);
    const findMessage = messageId => messages.find(message => typeof message.getAttribute === 'function'
        && message.getAttribute(keyAttribute) === String(messageId));
    const element = findMessage(anchor.messageId);
    if (canReadElementRect(element)) {
        return { element, offsetTop: anchor.offsetTop, part: typeof anchor.part === 'string' ? anchor.part : null, primary: true };
    }

    const fallback = anchor.fallback;
    const fallbackElement = fallback ? findMessage(fallback.messageId) : null;
    if (canReadElementRect(fallbackElement)) {
        return { element: fallbackElement, offsetTop: fallback.offsetTop, part: null };
    }

    return null;
}

/**
 * Restores a previously captured message anchor after DOM mutation.
 * @param {Element & {scrollTop: number}} scrollElement Scroll container that owns message elements.
 * @param {{messageId: string, offsetTop: number, part?: string, fallback?: {messageId: string, offsetTop: number}|null}|null} anchor Anchor captured before mutation.
 * @param {object} [options] Options.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 * @returns {boolean} Whether an anchor element was found and measured.
 */
export function restoreVisibleMessageAnchor(scrollElement, anchor, { messageSelector = DEFAULT_MESSAGE_SELECTOR, keyAttribute = 'mesid' } = {}) {
    const shift = measureVisibleMessageAnchorShift(scrollElement, anchor, { messageSelector, keyAttribute });
    if (shift === null) {
        return false;
    }

    // A write that changes nothing still interrupts a scroll in progress on phones.
    if (Math.abs(shift) >= 0.5) {
        noteAnchorCorrection(scrollElement);
        scrollElement.scrollTop += shift;
        noteAnchorCorrection(scrollElement);
    }
    return true;
}

/**
 * Measures how far the anchored content sits from its captured place, without
 * moving anything. An anchor carrying `content` follows the words the reader
 * saw inside the measured part; otherwise the part's (or row's) top edge.
 * @param {Element & {scrollTop: number}} scrollElement Scroll container that owns message elements.
 * @param {{messageId: string, offsetTop: number, part?: string, content?: object|null, fallback?: {messageId: string, offsetTop: number}|null}|null} anchor Anchor captured before mutation.
 * @param {object} [options] Options.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 * @returns {number|null} Pixels to add to `scrollTop`, or null when no anchor element was found.
 */
export function measureVisibleMessageAnchorShift(scrollElement, anchor, { messageSelector = DEFAULT_MESSAGE_SELECTOR, keyAttribute = 'mesid' } = {}) {
    if (!canReadElementRect(scrollElement) || !anchor?.messageId || !Number.isFinite(anchor.offsetTop) || typeof scrollElement.scrollTop !== 'number') {
        return null;
    }

    const resolved = resolveVisibleMessageAnchor(scrollElement, anchor, messageSelector, keyAttribute);
    if (!resolved) {
        return null;
    }

    const partElement = resolved.part && typeof resolved.element.querySelector === 'function'
        ? resolved.element.querySelector(resolved.part)
        : null;
    if (canReadElementRect(partElement) && anchor.content) {
        const contentShift = measureContentAnchorShift(scrollElement, partElement, anchor.content);
        if (contentShift !== null) return contentShift;
    }
    const scrollRect = scrollElement.getBoundingClientRect();
    if (!partElement && resolved.primary && anchor.inner && Number.isFinite(anchor.inner.offsetTop)) {
        const innerElement = resolveInnerAnchorElement(resolved.element, anchor.inner);
        const innerRect = innerElement?.getBoundingClientRect();
        if (innerRect && innerRect.height > 0) return innerRect.top - scrollRect.top - anchor.inner.offsetTop;
    }
    const measuredElement = canReadElementRect(partElement) ? partElement : resolved.element;
    const nextOffsetTop = measuredElement.getBoundingClientRect().top - scrollRect.top;
    return nextOffsetTop - resolved.offsetTop;
}

/**
 * Re-applies anchor restoration over multiple frames while late layout settles.
 * @param {Element & {scrollTop: number}} scrollElement Scroll container that owns message elements.
 * @param {{messageId: string, offsetTop: number}|null} anchor Anchor captured before mutation.
 * @param {object} [options] Options.
 * @param {number} [options.frames=8] Number of animation frames to settle over.
 * @param {(callback: FrameRequestCallback) => number|void} [options.requestAnimationFrameRef] Frame scheduler.
 * @param {() => boolean} [options.isCurrent] Whether this anchor still owns the scroll position.
 * @param {string} [options.messageSelector] Message selector to anchor against.
 * @param {string} [options.keyAttribute] Attribute that identifies the anchor element.
 */
export async function settleVisibleMessageAnchor(scrollElement, anchor, {
    frames = 8,
    requestAnimationFrameRef = globalThis.requestAnimationFrame,
    isCurrent = () => true,
    messageSelector = DEFAULT_MESSAGE_SELECTOR,
    keyAttribute = 'mesid',
} = {}) {
    if (!anchor || typeof requestAnimationFrameRef !== 'function') {
        return;
    }

    await runSettledFrames(() => {
        if (isCurrent()) restoreVisibleMessageAnchor(scrollElement, anchor, { messageSelector, keyAttribute });
    }, {
        frames,
        requestAnimationFrameRef,
    });
}

const CONTENT_ANCHOR_CANDIDATES = 8;
const CONTENT_ANCHOR_EDGE_LENGTH = 24;

function getContentBlocks(container) {
    return container && container.children ? Array.from(container.children).filter(canReadElementRect) : [];
}

function getContentBlockKey(block) {
    return `${block.tagName ?? ''}\n${String(block.textContent ?? '').trim()}`;
}

/**
 * Captures the blocks of rewritten content the reader can see, so the same
 * words can be put back in the same place when the text around them changes
 * length. A row anchor cannot do this: the row's top edge does not move when
 * text inside the row is rewritten.
 * @param {Element} scrollElement Scroll container that owns the content.
 * @param {Element|null} container Element whose child blocks are about to be replaced.
 * @returns {{candidates: {key: string, occurrence: number, offsetTop: number, index: number}[], count: number}|null}
 */
export function captureContentAnchor(scrollElement, container) {
    if (!canReadElementRect(scrollElement) || !container) {
        return null;
    }

    const scrollRect = scrollElement.getBoundingClientRect();
    const blocks = getContentBlocks(container);
    const seen = new Map();
    const candidates = [];

    for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index];
        const key = getContentBlockKey(block);
        const occurrence = seen.get(key) ?? 0;
        seen.set(key, occurrence + 1);
        const rect = block.getBoundingClientRect();
        if (rect.top >= scrollRect.bottom - 1) break;
        if (rect.bottom <= scrollRect.top + 1 || rect.height <= 0) continue;
        candidates.push({ key, occurrence, offsetTop: rect.top - scrollRect.top, index });
        if (candidates.length >= CONTENT_ANCHOR_CANDIDATES) break;
    }

    return candidates.length ? { candidates, count: blocks.length } : null;
}

function hasSameContentEdge(key, otherKey) {
    const [tag, text] = key.split('\n', 2);
    const [otherTag, otherText] = otherKey.split('\n', 2);
    if (tag !== otherTag || text.length < CONTENT_ANCHOR_EDGE_LENGTH || otherText.length < CONTENT_ANCHOR_EDGE_LENGTH) {
        return false;
    }

    return text.slice(0, CONTENT_ANCHOR_EDGE_LENGTH) === otherText.slice(0, CONTENT_ANCHOR_EDGE_LENGTH)
        || text.slice(-CONTENT_ANCHOR_EDGE_LENGTH) === otherText.slice(-CONTENT_ANCHOR_EDGE_LENGTH);
}

/**
 * Puts a captured content block back at its old place after the content was
 * rewritten. Unchanged blocks are matched first; a block whose wording changed
 * is matched by its opening or closing words, and a full rewrite falls back to
 * the block at the same relative position.
 * @param {Element & {scrollTop: number}} scrollElement Scroll container that owns the content.
 * @param {Element|null} container Element whose child blocks were replaced.
 * @param {{candidates: {key: string, occurrence: number, offsetTop: number, index?: number}[], count?: number}|null} anchor Anchor captured before the change.
 * @returns {boolean} Whether a captured block was found again.
 */
export function restoreContentAnchor(scrollElement, container, anchor) {
    if (typeof scrollElement?.scrollTop !== 'number') {
        return false;
    }

    const shift = measureContentAnchorShift(scrollElement, container, anchor);
    if (shift === null) {
        return false;
    }

    if (Math.abs(shift) >= 0.5) {
        noteAnchorCorrection(scrollElement);
        scrollElement.scrollTop += shift;
        noteAnchorCorrection(scrollElement);
    }
    return true;
}

/**
 * Measures how far the captured words moved, without moving anything.
 * @param {Element} scrollElement Scroll container that owns the content.
 * @param {Element|null} container Element whose child blocks were replaced.
 * @param {{candidates: {key: string, occurrence: number, offsetTop: number, index?: number}[], count?: number}|null} anchor Anchor captured before the change.
 * @returns {number|null} Pixels to add to scrollTop, or null when nothing matched.
 */
export function measureContentAnchorShift(scrollElement, container, anchor) {
    if (!canReadElementRect(scrollElement) || !container || !anchor?.candidates?.length) {
        return null;
    }

    const blocks = getContentBlocks(container).map(block => ({ block, key: getContentBlockKey(block) }));
    const findExact = candidate => blocks.filter(entry => entry.key === candidate.key)[candidate.occurrence]?.block;
    const findSimilar = candidate => blocks.find(entry => hasSameContentEdge(candidate.key, entry.key))?.block;

    for (const find of [findExact, findSimilar]) {
        for (const candidate of anchor.candidates) {
            const block = find(candidate);
            if (!block) continue;
            return block.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top - candidate.offsetTop;
        }
    }

    const first = anchor.candidates[0];
    if (blocks.length > 0 && Number.isInteger(first?.index) && first.index >= 0) {
        const count = Number.isInteger(anchor.count) && anchor.count > 0 ? anchor.count : blocks.length;
        const scaled = blocks.length === count
            ? first.index
            : count <= 1 ? 0 : Math.round((first.index * (blocks.length - 1)) / (count - 1));
        const targetIndex = Math.max(0, Math.min(blocks.length - 1, scaled));
        const block = blocks[targetIndex]?.block;
        if (block) {
            return block.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top - first.offsetTop;
        }
    }

    return null;
}
