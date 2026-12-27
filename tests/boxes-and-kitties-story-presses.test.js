/* global document */
import { beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

// A press on a story setting while the one before it is still being saved is kept, not dropped.

let page;
let createStoryControls;
let saves;
let panel;

beforeAll(async () => {
    page = installMiniDom();
    ({ createStoryControls } = await import('../public/scripts/boxes-and-kitties/components/story-controls.js'));
});

const find = selector => panel.element.querySelector(selector);
const toggle = key => find(`[data-bk-story-toggle="${key}"]`);
const tone = id => find(`[data-bk-story-tone="${id}"]`);
const status = () => find('.bk-story-status').textContent;
const tick = box => {
    box.checked = !box.checked;
    box.dispatchEvent(new MiniEvent('change'));
};

beforeEach(() => {
    saves = [];
    const held = story => new Promise((resolve, reject) => { saves.push({ story, resolve, reject }); });
    panel = createStoryControls({ mode: 'campaign', onSaveCampaign: held, onSaveToneDefault: (id, text) => held({ id, text }) });
    page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' })).replaceChildren(panel.element);
});

describe('Boxes & Kitties story settings pressed while a save is on its way', () => {
    test('keeps a second switch, chip, tick and reply style, and saves them all', async () => {
        toggle('nsfwMode').click();
        await waitFor(() => saves.length === 1);
        toggle('goonerMode').click();
        tone('comedy').click();
        tone('angst').click();
        tick(find('[data-bk-story-switch="friction"]'));
        tick(find('[data-bk-story-styled]'));
        find('[data-bk-value="quick"]').click();
        expect(toggle('goonerMode').getAttribute('aria-checked')).toBe('true');
        expect(tone('angst').getAttribute('aria-pressed')).toBe('true');

        saves[0].resolve('');
        await waitFor(() => saves.length === 2);
        expect(saves[1].story).toMatchObject({
            nsfwMode: true, goonerMode: true, tones: ['comedy', 'angst'], switches: { friction: true }, styledObjects: false, dialogueReplies: 'quick',
        });
        expect(toggle('goonerMode').getAttribute('aria-checked')).toBe('true');
    });

    test('a failed save keeps the later press, which carries both', async () => {
        toggle('nsfwMode').click();
        await waitFor(() => saves.length === 1);
        toggle('goonerMode').click();
        saves[0].reject(new Error('offline'));
        await waitFor(() => saves.length === 2);
        expect(saves[1].story).toMatchObject({ nsfwMode: true, goonerMode: true });
        saves[1].resolve('');
        await waitFor(() => status().startsWith('Saved'));
        expect(toggle('nsfwMode').getAttribute('aria-checked')).toBe('true');
        expect(toggle('goonerMode').getAttribute('aria-checked')).toBe('true');
    });

    test('when the last save fails too, the controls show what was last saved', async () => {
        tone('comedy').click();
        await waitFor(() => saves.length === 1);
        saves[0].resolve('');
        await waitFor(() => status().startsWith('Saved'));
        toggle('nsfwMode').click();
        await waitFor(() => saves.length === 2);
        toggle('goonerMode').click();
        saves[1].reject(new Error('offline'));
        await waitFor(() => saves.length === 3);
        saves[2].reject(new Error('offline'));
        await waitFor(() => status() === 'offline');
        expect(tone('comedy').getAttribute('aria-pressed')).toBe('true');
        expect(toggle('nsfwMode').getAttribute('aria-checked')).toBe('false');
        expect(toggle('goonerMode').getAttribute('aria-checked')).toBe('false');
    });

    test('a switch pressed while a tone default is saved waits its turn', async () => {
        find('textarea').value = 'Dry asides.';
        find('[data-bk-story-action="save-default"]').click();
        await waitFor(() => saves.length === 1);
        expect(saves[0].story).toEqual({ id: 'comedy', text: 'Dry asides.' });
        toggle('nsfwMode').click();
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(saves).toHaveLength(1);
        saves[0].resolve({ comedy: 'Dry asides.' });
        await waitFor(() => saves.length === 2);
        saves[1].resolve('');
        await waitFor(() => saves.length === 3);
        expect(saves[2].story).toMatchObject({ nsfwMode: true, toneInstructions: { comedy: 'Dry asides.' } });
    });

    test('a tone default the story could not take does not undo a switch pressed meanwhile', async () => {
        find('textarea').value = 'Dry asides.';
        find('[data-bk-story-action="save-default"]').click();
        await waitFor(() => saves.length === 1);
        toggle('nsfwMode').click();
        saves[0].resolve({ comedy: 'Dry asides.' });
        await waitFor(() => saves.length === 2);
        saves[1].reject(new Error('offline'));
        await waitFor(() => saves.length === 3);
        expect(saves[2].story).toMatchObject({ nsfwMode: true, toneInstructions: { comedy: 'Dry asides.' } });
        saves[2].resolve('');
        await waitFor(() => status().startsWith('Saved'));
        expect(toggle('nsfwMode').getAttribute('aria-checked')).toBe('true');
    });
});
