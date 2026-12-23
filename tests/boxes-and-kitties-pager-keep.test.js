/* global document */
import { beforeAll, expect, test } from '@jest/globals';
import { installMiniDom } from './boxes-and-kitties-mini-dom.js';

// A story redraw hands the pager the same Choices node again: its page must stay in the document, because taking it out
// and putting it back drops the keyboard's place and any press being held on it.

let createPager;
beforeAll(async () => {
    installMiniDom();
    ({ createPager } = await import('../public/scripts/boxes-and-kitties/components/pager.js'));
});

test('a page drawn from the same node stays put while the pages before it change', () => {
    const page = (kind, node = document.createElement('div')) => ({ kind, label: kind, node });
    const choices = document.createElement('div');
    const pager = createPager({ items: [page('beat'), page('choices', choices)], startIndex: 1 });
    const slide = pager.track.childNodes[1];
    let removed = 0;
    const remove = slide.remove.bind(slide);
    slide.remove = () => { removed += 1; remove(); };

    pager.setPages([page('beat'), page('beat'), page('beat'), page('choices', choices)], { jumpTo: 3 });
    const kinds = () => [...pager.track.childNodes].map(node => node.dataset.bkPageKind);
    expect(kinds()).toEqual(['beat', 'beat', 'beat', 'choices']);
    expect(pager.track.childNodes[3]).toBe(slide);
    expect([removed, slide.dataset.bkPageIndex, slide.dataset.bkActive, slide.inert]).toEqual([0, '3', 'true', false]);
    expect(pager.track.childNodes[0].dataset.bkActive).toBe('false');

    pager.setPages([page('beat')]);
    expect(kinds()).toEqual(['beat']);
    expect(removed).toBe(1);
});
