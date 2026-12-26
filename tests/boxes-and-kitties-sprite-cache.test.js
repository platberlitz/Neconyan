import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { createSpriteCache } from '../public/scripts/boxes-and-kitties/components/sprite-cache.js';

const settle = async () => { for (let n = 0; n < 4; n++) await Promise.resolve(); };

describe('Stage pictures fetched ahead', () => {
    let made;
    beforeEach(() => {
        made = [];
        global.Image = class {
            constructor() { made.push(this); }

            decode() { return Promise.resolve(); }
        };
    });
    afterEach(() => { delete global.Image; });

    it('fetches a picture once and is ready only when it is decoded', async () => {
        const cache = createSpriteCache();
        const first = cache.load('a.webp');
        expect(cache.load('a.webp')).toBe(first);
        expect(made).toHaveLength(1);
        expect(cache.ready('a.webp')).toBe(false);
        made[0].onload();
        await expect(first).resolves.toBe(true);
        expect(cache.ready('a.webp')).toBe(true);
        expect(cache.load('a.webp')).toBeNull();
    });

    it('says when a picture is missing, and tries again the next time', async () => {
        const cache = createSpriteCache();
        const lost = cache.load('gone.webp');
        made[0].onerror();
        await expect(lost).resolves.toBe(false);
        expect(cache.ready('gone.webp')).toBe(false);
        expect(cache.load('gone.webp')).toBeInstanceOf(Promise);
        expect(made).toHaveLength(2);
    });

    it('fetches the faces of the Game Master and of everybody on stage', async () => {
        const cache = createSpriteCache();
        cache.ahead({
            frozen: { gm: { sprites: { neutral: 'img/boxes-and-kitties/beau/neutral.webp', worried: 'img/boxes-and-kitties/beau/worried.webp', pleased: 'img/boxes-and-kitties/beau/neutral.webp' } } },
            art: { actorSprites: { ada: { neutral: 'ada.webp', grim: '' }, martin: 'martin.webp' } },
        }, {});
        await settle();
        expect(made.map(image => image.src)).toEqual(expect.arrayContaining(['ada.webp', 'martin.webp', '/img/boxes-and-kitties/beau/neutral.webp', '/img/boxes-and-kitties/beau/worried.webp']));
        expect(made).toHaveLength(4);
    });

    it('counts every picture as ready where pictures cannot be fetched', () => {
        delete global.Image;
        const cache = createSpriteCache();
        expect(cache.load('a.webp')).toBeNull();
        expect(cache.ready('a.webp')).toBe(true);
    });
});
