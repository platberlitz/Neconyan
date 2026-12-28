import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';

const PACK = 'http://localhost/api/boxes-and-kitties/art/asset/sc-crown-of-thistles-seren-ashbough';
// Each pose has its own outline; the head stays at the same place in the picture.
const OUTLINES = {
    [PACK]: { minX: 0.2, minY: 0.03, maxX: 0.8, maxY: 0.98 },
    [`${PACK}-pleased`]: { minX: 0.1, minY: 0.03, maxX: 0.85, maxY: 0.96 },
    [`${PACK}-worried`]: { minX: 0.22, minY: 0.02, maxX: 0.95, maxY: 0.99 },
};
const readImageBounds = jest.fn((img, url) => ({ nw: 768, nh: 1024, bounds: OUTLINES[url], rows: null }));
jest.unstable_mockModule('../public/scripts/boxes-and-kitties/components/bust-fit.js', () => ({ readImageBounds }));
const { createStageFit } = await import('../public/scripts/boxes-and-kitties/components/stage-fit.js');

const saved = {};
beforeEach(() => {
    for (const name of ['requestAnimationFrame', 'cancelAnimationFrame']) saved[name] = global[name];
    global.requestAnimationFrame = () => 1;
    global.cancelAnimationFrame = () => {};
});
afterEach(() => Object.assign(global, saved));

test('a character with a saved head box keeps one size and place through every face', () => {
    const style = new Map();
    const img = {
        src: PACK, complete: true, naturalWidth: 768, dataset: {}, listeners: {},
        getAttribute: () => img.src,
        addEventListener: (name, fn) => { img.listeners[name] = fn; },
        removeEventListener() {},
    };
    const slot = {
        dataset: { bkSpeaker: 'seren' }, hidden: false,
        style: { setProperty: (name, value) => style.set(name, value), removeProperty: name => style.delete(name) },
        classList: { contains: () => false },
        querySelector: () => img,
        getClientRects: () => [1],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 393, bottom: 420, width: 393, height: 420 }),
    };
    const stage = { closest: () => null, querySelector: () => null };
    const slots = { 'cast:seren': PACK, 'cast:seren:pleased': `${PACK}-pleased`, 'cast:seren:worried': `${PACK}-worried` };
    const head = { headTop: 5, headH: 14, x: 50, y: 12 };
    const art = { actorSprites: slots, actorFocus: Object.fromEntries(Object.keys(slots).map(key => [key, head])) };
    const fit = createStageFit({ stage, slots: [slot], getArt: () => art });
    const boxes = Object.values(slots).map(url => {
        img.src = url;
        img.listeners.load({ target: img });
        expect(slot.dataset.bkFitSig).toContain(url);
        return ['--bk-x', '--bk-y', '--bk-w', '--bk-h'].map(name => style.get(name));
    });
    fit.destroy();
    expect(boxes[0].every(value => Number.parseFloat(value) !== 0 && /px$/.test(value))).toBe(true);
    expect(boxes[1]).toEqual(boxes[0]);
    expect(boxes[2]).toEqual(boxes[0]);
});
