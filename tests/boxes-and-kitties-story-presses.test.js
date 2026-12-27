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

describe('Boxes & Kitties story settings and tone defaults that fail', () => {
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    const save = () => find('[data-bk-story-action="save-default"]').click();
    const unlocked = () => !find('textarea').disabled && !find('[data-bk-story-edit-tone]').disabled;

    // A server that answers in order: each entry of `answers` says whether that request works.
    function serve(answers) {
        const left = [...answers];
        const server = { story: {}, defaults: {}, asked: 0 };
        const answer = async write => {
            server.asked += 1;
            await flush();
            if (left.shift() === false) throw new Error('offline');
            return write();
        };
        panel = createStoryControls({
            mode: 'campaign',
            onSaveCampaign: story => answer(() => { server.story = story; return ''; }),
            onSaveToneDefault: (id, text) => answer(() => { server.defaults = { [id]: text }; return { ...server.defaults }; }),
        });
        page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' })).replaceChildren(panel.element);
        return server;
    }

    // Every order of up to three presses, and every way their requests (two for a default) can end.
    const orders = [['set'], ['default'], ['set', 'default'], ['default', 'set'], ['set', 'default', 'set'], ['default', 'set', 'default'], ['set', 'set', 'default'], ['default', 'set', 'set'], ['set', 'set', 'set']];
    const cases = orders.flatMap(order => {
        const requests = order.reduce((sum, press) => sum + (press === 'set' ? 1 : 2), 0);
        return Array.from({ length: 2 ** requests }, (_, bits) => [order, Array.from({ length: requests }, (_unused, at) => Boolean(bits & (1 << at)))]);
    });

    test.each(orders.map(order => [order.join(', '), order]))('once nothing waits, the controls show what is saved: %s', async (_name, order) => {
        for (const [, answers] of cases.filter(([listed]) => listed === order)) {
            const server = serve(answers);
            find('textarea').value = 'Dry asides.';
            const keys = ['nsfwMode', 'goonerMode', 'friction'];
            for (const press of order) {
                if (press === 'default') save();
                else {
                    const key = keys.shift();
                    if (key === 'friction') tick(find('[data-bk-story-switch="friction"]'));
                    else toggle(key).click();
                }
            }
            for (let turn = 0; turn < 12; turn += 1) await flush();
            const told = `${order} ${answers}: ${status()}`;
            const saved = {
                nsfwMode: Boolean(server.story.nsfwMode), goonerMode: Boolean(server.story.goonerMode), friction: Boolean(server.story.switches?.friction), tone: server.story.toneInstructions?.comedy ?? undefined,
            };
            const kept = panel.value();
            expect([told, { nsfwMode: kept.nsfwMode, goonerMode: kept.goonerMode, friction: kept.switches.friction, tone: kept.toneInstructions.comedy }]).toEqual([told, saved]);
            expect([told, toggle('nsfwMode').getAttribute('aria-checked'), toggle('goonerMode').getAttribute('aria-checked'), Boolean(find('[data-bk-story-switch="friction"]').checked)])
                .toEqual([told, String(saved.nsfwMode), String(saved.goonerMode), saved.friction]);
            expect([told, unlocked()]).toEqual([told, true]);
        }
    });

    test('when both fail, the message speaks of the setting too, and the typed text stays', async () => {
        serve([false, false]);
        toggle('nsfwMode').click();
        find('textarea').value = 'Dry asides.';
        save();
        await waitFor(() => unlocked());
        expect(toggle('nsfwMode').getAttribute('aria-checked')).toBe('false');
        expect(status()).toBe('offline Story settings could not be saved.');
        expect(find('textarea').value).toBe('Dry asides.');
    });

    test('a failed default alone speaks only of the default, and the typed text stays', async () => {
        serve([false]);
        find('textarea').value = 'Dry asides.';
        save();
        await waitFor(() => unlocked());
        expect(status()).toBe('offline');
        expect(find('textarea').value).toBe('Dry asides.');
    });

    test('Setup choices survive a failed default', async () => {
        const kept = [];
        panel = createStoryControls({ mode: 'setup', onChange: next => kept.push(next), onSaveToneDefault: async () => { throw new Error('offline'); } });
        toggle('nsfwMode').click();
        save();
        await waitFor(() => status() === 'offline');
        await flush();
        expect(toggle('nsfwMode').getAttribute('aria-checked')).toBe('true');
        expect(kept.at(-1).nsfwMode).toBe(true);
        expect(unlocked()).toBe(true);
    });

    test('something that throws on the way never locks the controls or stops the next save', async () => {
        const server = { saves: 0 };
        let broken = false;
        panel = createStoryControls({
            mode: 'campaign',
            onChange: () => { if (broken) throw new Error('broken'); },
            onSaveCampaign: async () => {
                server.saves += 1;
                if (server.saves > 1) return '';
                broken = true;
                throw new Error('offline');
            },
        });
        toggle('nsfwMode').click();
        await flush();
        await flush();
        broken = false;
        expect(unlocked()).toBe(true);
        toggle('goonerMode').click();
        await waitFor(() => server.saves === 2);
        await flush();
        expect(unlocked()).toBe(true);
        expect(status()).toMatch(/^Saved/);
    });
});
