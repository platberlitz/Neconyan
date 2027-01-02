import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';

const load = async () => {
    jest.resetModules();
    return import('../public/scripts/thumbnail-versions.js');
};
const URL_A = '/thumbnail?type=avatar&file=a.png&preset=mobile';

describe('thumbnail labels', () => {
    let labels;
    beforeEach(async () => { labels = await load(); });

    test('adds a known label last and leaves other addresses alone', () => {
        labels.rememberThumbnailVersions('avatar', { 'a.png': 'one', 'b.png': '', 'c.png': 5 }, labels.beginThumbnailVersions());
        expect(labels.withThumbnailVersion('avatar', 'a.png', URL_A)).toBe(`${URL_A}&v=one`);
        expect(labels.withoutThumbnailVersion(`${URL_A}&v=one`)).toBe(URL_A);
        expect(labels.withoutThumbnailVersion(URL_A)).toBe(URL_A);
        expect(labels.withThumbnailVersion('persona', 'a.png', URL_A)).toBe(URL_A);
        expect(labels.hasThumbnailVersion('avatar', 'b.png')).toBe(false);
        expect(labels.hasThumbnailVersion('avatar', 'c.png')).toBe(false);
        expect(() => labels.rememberThumbnailVersions('avatar', undefined, 0)).not.toThrow();
    });

    test('labels the full picture too, which a desktop chat draws', () => {
        labels.rememberThumbnailVersions('avatar', { 'a.png': 'one' }, labels.beginThumbnailVersions());
        expect(labels.withThumbnailVersion('avatar', 'a.png', '/characters/a.png')).toBe('/characters/a.png?v=one');
        expect(labels.withoutThumbnailVersion('/characters/a.png?v=one')).toBe('/characters/a.png');
    });

    test('a replaced picture gets a new address before its label is known', () => {
        labels.rememberThumbnailVersions('avatar', { 'a.png': 'one' }, labels.beginThumbnailVersions());
        const drawn = ['/characters/a.png', labels.withThumbnailVersion('avatar', 'a.png', '/characters/a.png')];
        for (let replaced = 0; replaced < 2; replaced++) {
            labels.forgetThumbnailVersion('avatar', 'a.png');
            const address = labels.withThumbnailVersion('avatar', 'a.png', '/characters/a.png');
            expect(drawn).not.toContain(address);
            expect(labels.hasThumbnailVersion('avatar', 'a.png')).toBe(false);
            drawn.push(address);
        }
    });

    test('a list asked for before a replacement cannot bring the old picture back', () => {
        const before = labels.beginThumbnailVersions();
        labels.forgetThumbnailVersion('avatar', 'a.png');
        const after = labels.beginThumbnailVersions();
        labels.rememberThumbnailVersions('avatar', { 'a.png': 'old', 'b.png': 'same' }, before);
        expect(labels.hasThumbnailVersion('avatar', 'a.png')).toBe(false);
        expect(labels.hasThumbnailVersion('avatar', 'b.png')).toBe(true);
        labels.rememberThumbnailVersions('avatar', { 'a.png': 'new' }, after);
        // The slow answer may also arrive after the new label.
        labels.rememberThumbnailVersions('avatar', { 'a.png': 'old' }, before);
        expect(labels.withThumbnailVersion('avatar', 'a.png', URL_A)).toBe(`${URL_A}&v=new`);
    });
});

describe('returning to an open page', () => {
    const original = { document: global.document, window: global.window, fetch: global.fetch };
    afterEach(() => {
        jest.restoreAllMocks();
        Object.assign(global, original);
    });

    test('asks for labels at most every thirty seconds and ignores failures', async () => {
        const labels = await load();
        let now = 1_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
        const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        global.document = page;
        global.window = new EventTarget();
        global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ avatar: { 'a.png': 'new' }, persona: { 'p.png': 'two' } }) }));
        const settle = () => new Promise(resolve => setImmediate(resolve));
        labels.refreshThumbnailVersionsOnReturn(() => ({}));

        page.dispatchEvent(new Event('visibilitychange'));
        expect(fetch).not.toHaveBeenCalled();
        now += 30_000;
        page.visibilityState = 'hidden';
        page.dispatchEvent(new Event('visibilitychange'));
        expect(fetch).not.toHaveBeenCalled();
        page.visibilityState = 'visible';
        page.dispatchEvent(new Event('visibilitychange'));
        global.window.dispatchEvent(new Event('focus'));
        await settle();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(labels.withThumbnailVersion('avatar', 'a.png', URL_A)).toBe(`${URL_A}&v=new`);
        expect(labels.hasThumbnailVersion('persona', 'p.png')).toBe(true);

        now += 30_000;
        fetch.mockRejectedValueOnce(new Error('offline'));
        global.window.dispatchEvent(new Event('focus'));
        await settle();
        expect(labels.hasThumbnailVersion('avatar', 'a.png')).toBe(true);
    });
});
