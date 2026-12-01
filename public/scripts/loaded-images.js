/**
 * Keeps pictures that are already on screen when a view redraws them unchanged.
 * Browsers restart image loading for every new <img> and for every write to its
 * source, even when the address is the same, so the picture blanks, decodes and
 * fires another load event. Moving the loaded element into the new markup keeps it.
 */

// Writing any of these restarts image loading, so a kept image must already match them all.
const SOURCE_ATTRIBUTES = Object.freeze(['src', 'srcset', 'sizes', 'crossorigin', 'referrerpolicy']);

/**
 * Sets an image's address only when it changes.
 * @param {HTMLImageElement} image Image element
 * @param {string|null|undefined} src New address
 * @returns {boolean} Whether the address changed
 */
export function setImageSource(image, src) {
    const value = String(src ?? '');
    if (!image || image.getAttribute('src') === value) return false;
    image.setAttribute('src', value);
    return true;
}

/**
 * @param {Element} image
 * @returns {boolean}
 */
function isLoadedImage(image) {
    return image?.localName === 'img'
        && Boolean(image.getAttribute('src'))
        && image.complete === true
        && image.naturalWidth > 0;
}

/**
 * @param {Element} image
 * @returns {string}
 */
function getImageKey(image) {
    return SOURCE_ATTRIBUTES.map(name => image.getAttribute(name) ?? '').join('\n');
}

/**
 * @param {Iterable<Element|null|undefined>|Element|null|undefined} roots
 * @param {string} selector
 * @returns {Element[]}
 */
function findImages(roots, selector) {
    const list = roots && typeof roots[Symbol.iterator] === 'function' ? roots : [roots];
    const images = [];
    for (const root of list) {
        if (!root) continue;
        if (root.localName === 'img' && root.matches?.(selector)) images.push(root);
        if (typeof root.querySelectorAll === 'function') images.push(...root.querySelectorAll(selector));
    }
    return images;
}

/**
 * Collects the loaded images inside the given roots, grouped by address.
 * @param {Iterable<Element|null|undefined>|Element|null|undefined} roots Elements about to be replaced
 * @param {object} [options]
 * @param {string} [options.selector] Images that may be kept
 * @param {boolean} [options.detach] Take the images out of the old markup now
 * @returns {Map<string, Element[]>} Images that can be kept
 */
export function collectLoadedImages(roots, { selector = 'img', detach = false } = {}) {
    /** @type {Map<string, Element[]>} */
    const pool = new Map();
    for (const image of findImages(roots, selector)) {
        if (!isLoadedImage(image)) continue;
        const key = getImageKey(image);
        const images = pool.get(key) ?? [];
        if (images.includes(image)) continue;
        images.push(image);
        pool.set(key, images);
        if (detach) image.remove();
    }
    return pool;
}

/**
 * Gives the kept image the new markup's attributes without touching its address.
 * @param {Element} kept Loaded image
 * @param {Element} fresh Newly rendered image
 */
function copyImageAttributes(kept, fresh) {
    const names = new Set(fresh.getAttributeNames());
    for (const name of kept.getAttributeNames()) {
        if (!names.has(name)) kept.removeAttribute(name);
    }
    for (const name of names) {
        const value = fresh.getAttribute(name);
        if (kept.getAttribute(name) !== value) kept.setAttribute(name, value);
    }
}

/**
 * @param {Map<string, Element[]>[]} pools
 * @param {string} key
 * @returns {Element|null}
 */
function takeImage(pools, key) {
    for (const pool of pools) {
        const images = pool.get(key);
        const image = images?.shift();
        if (images && !images.length) pool.delete(key);
        if (image) return image;
    }
    return null;
}

/**
 * Replaces newly rendered images with loaded ones showing the same picture.
 * @param {Iterable<Element|null|undefined>|Element|null|undefined} roots New markup
 * @param {Map<string, Element[]>|Array<Map<string, Element[]>|null|undefined>|null|undefined} pools Images from {@link collectLoadedImages}, used in order
 * @param {object} [options]
 * @param {string} [options.selector] Images that may be replaced
 * @param {boolean} [options.swap] Put each new image where its kept one was, so markup that may come back stays whole
 * @returns {number} Number of images kept
 */
export function adoptLoadedImages(roots, pools, { selector = 'img', swap = false } = {}) {
    const sources = (Array.isArray(pools) ? pools : [pools]).filter(pool => pool?.size);
    if (!sources.length) return 0;
    let kept = 0;
    for (const fresh of findImages(roots, selector)) {
        if (!fresh.getAttribute('src')) continue;
        const image = takeImage(sources, getImageKey(fresh));
        if (!image || image === fresh) continue;
        const place = swap && image.parentNode ? image.ownerDocument.createComment('') : null;
        if (place) image.replaceWith(place);
        copyImageAttributes(image, fresh);
        fresh.replaceWith(image);
        place?.replaceWith(fresh);
        kept++;
    }
    return kept;
}

/**
 * Moves loaded images from markup that is being replaced into its replacement.
 * @param {Iterable<Element|null|undefined>|Element|null|undefined} previous Markup being replaced
 * @param {Iterable<Element|null|undefined>|Element|null|undefined} next Replacement markup
 * @param {object} [options]
 * @param {string} [options.selector] Images that may be kept
 * @param {boolean} [options.swap] Leave the new images in the previous markup in their place
 * @returns {number} Number of images kept
 */
export function keepLoadedImages(previous, next, { selector = 'img', swap = false } = {}) {
    return adoptLoadedImages(next, collectLoadedImages(previous, { selector }), { selector, swap });
}
