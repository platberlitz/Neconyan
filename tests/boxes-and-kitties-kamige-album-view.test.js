import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { installFakeDom, textOf } from './boxes-and-kitties-fake-dom.js';

installFakeDom();
let answer = 1;
jest.unstable_mockModule('../public/scripts/popup.js', () => ({
    POPUP_RESULT: { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null },
    POPUP_TYPE: { CONFIRM: 2 },
    Popup: class {
        dlg = global.document.createElement('dialog');
        show() { return Promise.resolve(answer); }
    },
}));
jest.unstable_mockModule('../public/scripts/loaded-images.js', () => ({ setImageSource: (img, url) => { img.src = url; } }));
const { renderAlbum } = await import('../public/scripts/boxes-and-kitties/views/kamige-album.js');

const NOTHING = { endings: [], early: [], stories: [], pictures: [], loops: true, canForget: false };
const entry = more => ({ ...NOTHING, id: 'kneading-you', title: 'Kneading You', total: 8, ...more });
const ending = more => ({ title: 'Request Stop', opens: false, archiveId: null, ...more });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function draw(kamige, call = async () => ({ kamige: [] })) {
    const opened = [];
    const { element } = renderAlbum({
        album: kamige && { kamige },
        api: { call },
        actions: { back() {}, openChronicle: id => opened.push(id) },
    });
    return { element, opened, status: element.querySelector('.bk-album-status'), text: () => textOf(element) };
}

describe('The Album', () => {
    beforeEach(() => { answer = 1; });

    it('says that nothing is lost when it cannot be read, and tries again', async () => {
        const page = draw(null, async () => ({ kamige: [entry({ endings: [ending()] })] }));
        expect(textOf(page.status)).toBe('Couldn\'t open the Album. Nothing in it has been lost. Try again.');
        page.element.querySelector('.bk-album-list button').click();
        await settle();
        expect(textOf(page.status)).toBe('');
        expect(page.text()).toContain('Request Stop');
    });

    it('says it in the place of the one kamige that cannot be read, and shows the others', async () => {
        const other = entry({ id: 'twelve-for-supper', title: 'Twelve for Supper', endings: [ending({ title: 'Two Tickets Out' })] });
        const page = draw([entry({ damaged: true }), other], async () => ({ kamige: [entry({ endings: [ending()] }), other] }));
        const [damaged, whole] = page.element.querySelectorAll('.bk-album-kamige');
        expect(textOf(damaged)).toContain('Kneading You');
        expect(textOf(damaged)).toContain('Couldn\'t open the Album. Nothing in it has been lost. Try again.');
        expect(textOf(damaged)).not.toContain('No endings yet');
        expect(damaged.querySelector('.bk-album-forget')).toBeNull();
        expect(textOf(whole)).toContain('Two Tickets Out');
        expect(textOf(page.status)).toBe('');
        damaged.querySelector('button').click();
        await settle();
        expect(page.text()).toContain('Request Stop');
        expect(draw([entry({ damaged: true })]).text()).not.toContain('Nothing here yet');
    });

    it('offers to rebuild a damaged one only after trying again has failed', async () => {
        const rebuild = async given => {
            answer = given;
            const posts = [];
            let shown = [entry({ damaged: true })];
            const page = draw(shown, async (method, path, body) => {
                if (method === 'POST') {
                    posts.push([path, body]);
                    shown = [entry({ endings: [ending()] })];
                }
                return { kamige: shown };
            });
            expect(page.element.querySelector('.bk-album-rebuild')).toBeNull();
            page.element.querySelector('.bk-album-kamige button').click();
            await settle();
            const button = page.element.querySelector('.bk-album-rebuild');
            expect(textOf(button)).toBe('Rebuild this Album');
            button.click();
            await settle();
            await settle();
            return { posts, text: page.text() };
        };
        const cancelled = await rebuild(0);
        expect(cancelled.posts).toEqual([]);
        expect(cancelled.text).not.toContain('Request Stop');
        const done = await rebuild(1);
        expect(done.posts).toEqual([['/kamige/kneading-you/rebuild', { confirm: true }]]);
        expect(done.text).toContain('Request Stop');
    });

    it('lists an ending of an older version without counting it', () => {
        const page = draw([entry({ endings: [ending({ title: null }), ending({ archiveId: 'run-1' })] })]);
        expect(page.text()).toContain('An ending from an earlier version');
        expect(textOf(page.element.querySelector('.bk-album-count'))).toBe('1 of 8');
        page.element.querySelector('button.bk-album-ending').click();
        expect(page.opened).toEqual(['run-1']);
    });

    it('leads to the older tellings that found the same ending', () => {
        const page = draw([entry({ endings: [ending({ archiveId: 'run-3', older: [{ telling: 2, archiveId: 'run-2' }, { telling: 1, archiveId: 'run-1' }] })] })]);
        const lines = page.element.querySelectorAll('button.bk-album-ending');
        expect([...lines].map(textOf)).toEqual(['Request Stop', 'Also in telling 2', 'Also in telling 1']);
        for (const line of lines) line.click();
        expect(page.opened).toEqual(['run-3', 'run-2', 'run-1']);
        expect(textOf(page.element.querySelector('.bk-album-count'))).toBe('1 of 8');
    });

    it('is pleased only when every ending is found', () => {
        const all = Array.from({ length: 8 }, (_, index) => ending({ title: `Ending ${index}` }));
        expect(draw([entry({ endings: all })]).text()).toContain('All of them. Good cat.');
        expect(draw([entry({ endings: all.slice(1) })]).text()).not.toContain('Good cat.');
    });

    it('still counts a moment whose picture is gone, and says when nothing is carried over', () => {
        const page = draw([entry({ pictures: [{ label: 'Snow', url: null }], loops: false })]);
        expect(page.text()).toContain('This picture has gone missing. The moment still counts.');
        expect(page.text()).toContain('This kamige doesn\'t carry anything from one telling to the next. The endings you find are still kept here.');
    });

    it('names the optional download once, and calls only a lost picture gone', () => {
        const notice = 'This story\'s pictures are an optional download. To get them, go back to the Hall, open the Workshop, then Packs, and look under Story pictures.';
        const page = draw([entry({ download: true })]);
        expect(page.text()).toContain('Special moments');
        expect(page.text().split(notice)).toHaveLength(2);
        expect(page.text()).not.toContain('gone missing');
        expect(page.text()).not.toContain('No special moments yet');
        const both = draw([entry({ download: true, pictures: [{ label: 'My own drawing', url: null }] })]);
        expect(both.text().split(notice)).toHaveLength(2);
        expect(both.text()).toContain('This picture has gone missing. The moment still counts.');
    });

    it('forgets only when asked to, and says why when it could not', async () => {
        const forget = async (call, given) => {
            answer = given;
            const asked = [];
            const page = draw([entry({ endings: [ending()], canForget: true })], async (...args) => {
                asked.push(args);
                return args[0] === 'POST' ? call() : { kamige: [entry()] };
            });
            page.element.querySelector('.bk-album-forget').click();
            await settle();
            await settle();
            return { asked, said: textOf(page.status), kept: page.text().includes('Request Stop') };
        };
        const refuse = (code, message) => () => { throw Object.assign(new Error(message), { code }); };
        expect(await forget(() => ({}), 0)).toEqual({ asked: [], said: '', kept: true });
        expect(await forget(refuse('still_ending', 'Wait for it to finish.'), 1)).toMatchObject({ said: 'Wait for it to finish.', kept: true });
        expect(await forget(refuse('disk_full', 'ENOSPC'), 1)).toMatchObject({ said: 'Couldn\'t forget these tellings, so nothing has changed. Try again.', kept: true });
        const done = await forget(() => ({}), 1);
        expect(done.asked[0]).toEqual(['POST', '/kamige/kneading-you/forget', { confirm: true }]);
        expect(done).toMatchObject({ said: 'Forgotten. \'Kneading You\' will start as if you\'d never met.', kept: false });
    });
});
