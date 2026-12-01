import { describe, expect, test } from '@jest/globals';
import { adoptLoadedImages, collectLoadedImages, keepLoadedImages, setImageSource } from '../public/scripts/loaded-images.js';

// Just enough DOM for compound selectors such as 'img.a' and descendant selectors such as '.avatar img'.
const matchesCompound = (element, compound) => {
    const [tag, ...classes] = compound.split('.');
    const names = String(element.getAttribute('class') ?? '').split(/\s+/);
    return (!tag || element.localName === tag) && classes.every(name => names.includes(name));
};

const matchesSelector = (element, selector) => {
    const parts = selector.trim().split(/\s+/);
    if (!matchesCompound(element, parts.pop())) return false;
    let ancestor = element.parentElement;
    while (parts.length && ancestor) {
        if (matchesCompound(ancestor, parts.at(-1))) parts.pop();
        ancestor = ancestor.parentElement;
    }
    return !parts.length;
};

class FakeElement {
    constructor(localName, attributes = {}, { loaded = false } = {}) {
        this.localName = localName;
        this.attributes = new Map(Object.entries(attributes));
        this.children = [];
        this.parentElement = null;
        this.complete = loaded;
        this.naturalWidth = loaded ? 64 : 0;
        this.writes = [];
    }

    get parentNode() {
        return this.parentElement;
    }

    get ownerDocument() {
        return { createComment: () => new FakeElement('#comment') };
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    setAttribute(name, value) {
        this.writes.push(name);
        this.attributes.set(name, String(value));
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    getAttributeNames() {
        return [...this.attributes.keys()];
    }

    append(...nodes) {
        for (const node of nodes) {
            node.remove();
            node.parentElement = this;
            this.children.push(node);
        }
        return this;
    }

    remove() {
        const parent = this.parentElement;
        if (!parent) return;
        parent.children.splice(parent.children.indexOf(this), 1);
        this.parentElement = null;
    }

    replaceWith(node) {
        const parent = this.parentElement;
        node.remove();
        parent.children.splice(parent.children.indexOf(this), 1, node);
        node.parentElement = parent;
        this.parentElement = null;
    }

    matches(selector) {
        return selector.split(',').some(part => matchesSelector(this, part));
    }

    querySelectorAll(selector) {
        const found = [];
        const walk = node => {
            for (const child of node.children) {
                if (child.matches(selector)) found.push(child);
                walk(child);
            }
        };
        walk(this);
        return found;
    }
}

const element = (name, attributes, ...children) => new FakeElement(name, attributes).append(...children);
const image = (attributes, loaded = false) => new FakeElement('img', attributes, { loaded });

describe('loaded images', () => {
    test('writes an image address only when it changes', () => {
        const avatar = image({ src: '/characters/Cat.png' }, true);
        expect(setImageSource(avatar, '/characters/Cat.png')).toBe(false);
        expect(avatar.writes).toEqual([]);
        expect(setImageSource(avatar, '/characters/Dog.png')).toBe(true);
        expect(setImageSource(avatar, null)).toBe(true);
        expect(avatar.getAttribute('src')).toBe('');
        expect(setImageSource(null, '/characters/Cat.png')).toBe(false);
    });

    test('moves the loaded picture into the redrawn markup and gives it the new attributes', () => {
        const kept = image({ src: '/characters/Cat.png', alt: 'Old', loading: 'lazy', 'data-old': '1' }, true);
        const fresh = image({ src: '/characters/Cat.png', alt: 'New', loading: 'eager' });
        const previous = element('div', { class: 'mes' }, element('div', { class: 'avatar' }, kept));
        const holder = element('div', { class: 'avatar' }, fresh);
        const next = element('div', { class: 'mes' }, holder);

        expect(keepLoadedImages(previous, next)).toBe(1);
        expect(holder.children).toEqual([kept]);
        expect(fresh.parentElement).toBeNull();
        expect(Object.fromEntries(kept.attributes)).toEqual({ src: '/characters/Cat.png', alt: 'New', loading: 'eager' });
        expect(kept.writes).not.toContain('src');
    });

    test('leaves pictures that are still loading, broken, different or unset to the new markup', () => {
        const previous = element('div', {},
            image({ src: '/characters/Loading.png' }),
            Object.assign(image({ src: '/characters/Broken.png' }, true), { naturalWidth: 0 }),
            image({ src: '/characters/Old.png' }, true),
            image({ src: '/characters/Wide.png', srcset: '/characters/Wide.png 1x' }, true),
            image({ src: '' }, true));
        const fresh = [
            image({ src: '/characters/Loading.png' }),
            image({ src: '/characters/Broken.png' }),
            image({ src: '/characters/New.png' }),
            image({ src: '/characters/Wide.png', srcset: '/characters/Wide.png 2x' }),
            image({ src: '' }),
        ];
        const next = element('div', {}, ...fresh);

        expect(keepLoadedImages(previous, next)).toBe(0);
        expect(next.children).toEqual(fresh);
    });

    test('uses each loaded picture once', () => {
        const first = image({ src: '/img/cat.webp' }, true);
        const second = image({ src: '/img/cat.webp' }, true);
        const third = image({ src: '/img/cat.webp' });
        const next = element('div', {}, image({ src: '/img/cat.webp' }), image({ src: '/img/cat.webp' }), third);

        expect(keepLoadedImages(element('div', {}, first, second), next)).toBe(2);
        expect(next.children).toEqual([first, second, third]);
    });

    test('takes pictures out of removed rows and fills new rows from the pools in order', () => {
        const removed = image({ src: '/img/cat.webp' }, true);
        const older = image({ src: '/img/cat.webp' }, true);
        const row = element('div', {}, removed);
        const pool = collectLoadedImages([row], { detach: true });
        const olderPool = collectLoadedImages(element('div', {}, older));
        const next = element('div', {}, image({ src: '/img/cat.webp' }), image({ src: '/img/cat.webp' }));

        expect(row.children).toEqual([]);
        expect(adoptLoadedImages(next, [null, pool, olderPool])).toBe(2);
        expect(next.children).toEqual([removed, older]);
    });

    test('a swap leaves the new picture in the old markup so it can come back whole', () => {
        const kept = image({ src: '/characters/Cat.png' }, true);
        const fresh = image({ src: '/characters/Cat.png', alt: 'Preview' });
        const holder = element('div', { class: 'avatar' }, kept);
        const previous = element('div', { class: 'mes' }, holder);
        const next = element('div', { class: 'mes' }, element('div', { class: 'avatar' }, fresh));

        expect(keepLoadedImages(previous, next, { selector: '.avatar img', swap: true })).toBe(1);
        expect(next.children[0].children).toEqual([kept]);
        expect(holder.children).toEqual([fresh]);
        expect(kept.getAttribute('alt')).toBe('Preview');
        expect(kept.writes).not.toContain('src');
    });

    test('keeps only the images the selector names', () => {
        const avatar = image({ src: '/characters/Cat.png' }, true);
        const inline = image({ src: '/characters/Cat.png' }, true);
        const previous = element('div', {}, element('div', { class: 'avatar' }, avatar), element('div', { class: 'mes_text' }, inline));
        const freshInline = image({ src: '/characters/Cat.png' });
        const freshAvatar = image({ src: '/characters/Cat.png' });
        const next = element('div', {}, element('div', { class: 'mes_text' }, freshInline), element('div', { class: 'avatar' }, freshAvatar));

        expect(keepLoadedImages(previous, next, { selector: '.avatar img' })).toBe(1);
        expect(next.children[0].children).toEqual([freshInline]);
        expect(next.children[1].children).toEqual([avatar]);
        expect(inline.parentElement).not.toBeNull();
    });
});
