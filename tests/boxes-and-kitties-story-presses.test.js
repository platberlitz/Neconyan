/* global document */
import { beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { MiniEvent, installMiniDom, waitFor } from './boxes-and-kitties-mini-dom.js';

// A press on a story setting while the one before it is still being saved is kept, not dropped.

let page;
let createStoryControls;
let personaModeField;
let saves;
let panel;

beforeAll(async () => {
    page = installMiniDom();
    ({ createStoryControls, personaModeField } = await import('../public/scripts/boxes-and-kitties/components/story-controls.js'));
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

describe('Boxes & Kitties tone buttons and typed fields, saved or not', () => {
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    const settle = async () => { for (let turn = 0; turn < 16; turn += 1) await flush(); };
    const box = () => find('textarea');
    const typeTone = text => { box().value = text; box().dispatchEvent(new MiniEvent('input')); };
    const press = action => find(`[data-bk-story-action="${action}"]`).click();
    const enter = (input, text) => {
        input.focus();
        input.value = text;
        input.dispatchEvent(new MiniEvent('input'));
        input.dispatchEvent(new MiniEvent('change'));
    };
    const field = name => find(name === 'note' ? '[data-bk-story-note]' : `[data-bk-story-pace="${name}-custom"]`);
    const unsavedMark = name => {
        const mark = field(name).parentNode.querySelector('.bk-story-unsaved');
        return mark.hidden ? '' : mark.textContent;
    };

    /** Mounts the controls over a server that answers in order: each entry of `answers` says whether that request works. */
    function serve(answers = [], initial = {}) {
        const left = [...answers];
        const server = { story: { tones: ['comedy'], toneInstructions: {}, ...initial }, defaults: {}, saves: 0 };
        const answer = async write => {
            await flush();
            if (left.shift() === false) throw new Error('offline');
            server.saves += 1;
            return write();
        };
        document.activeElement = document.body;
        panel = createStoryControls({
            mode: 'campaign',
            initial: server.story,
            onSaveCampaign: story => answer(() => { server.story = story; return ''; }),
            onSaveToneDefault: (id, text) => answer(() => { server.defaults[id] = text; return Object.fromEntries(Object.entries(server.defaults).filter(([, kept]) => kept)); }),
        });
        page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' })).replaceChildren(panel.element);
        return server;
    }

    test('Reset pressed while the default is still being saved: message, box and story agree', async () => {
        const server = serve();
        typeTone('Dry asides.');
        press('save-default');
        press('reset-tone');
        await settle();
        const kept = server.story.toneInstructions.comedy ?? '';
        expect(box().value).toBe(kept);
        expect(panel.value().toneInstructions.comedy ?? '').toBe(kept);
        expect(status()).toBe(kept ? 'comedy saved as your default for future stories.' : 'comedy reset to built-in for this story.');
    });

    // Every order of two or three presses out of these four, with every way their requests can end.
    const PRESSES = ['save-campaign', 'save-default', 'reset-tone', 'switch'];
    const orders = PRESSES.flatMap(a => PRESSES.flatMap(b => [[a, b], ...PRESSES.map(c => [a, b, c])]));
    test.each(orders.map(order => [order.join(', '), order]))('message, box and story agree after %s', async (_name, order) => {
        for (let bits = 0; bits < 16; bits += 1) {
            const answers = Array.from({ length: 4 }, (_, at) => Boolean(bits & (1 << at)));
            const server = serve(answers, { toneInstructions: { comedy: 'Old comedy.' } });
            typeTone('Dry asides.');
            for (const action of order) {
                if (action === 'switch') toggle('nsfwMode').click();
                else press(action);
            }
            await settle();
            const name = `${order} ${answers}`;
            const story = server.story.toneInstructions.comedy ?? '';
            const said = status();
            expect([name, panel.value().toneInstructions.comedy ?? '', toggle('nsfwMode').getAttribute('aria-checked')])
                .toEqual([name, story, String(Boolean(server.story.nsfwMode))]);
            // The box shows the story's text, or says that what it holds is not saved.
            const meta = find('.bk-story-tone-meta').textContent;
            expect([name, box().value === story || meta.startsWith('Not saved yet')]).toEqual([name, true]);
            expect([name, box().value !== story || !meta.startsWith('Not saved yet')]).toEqual([name, true]);
            // What each good message promises, against what the server holds.
            const broken = [
                ['instruction saved for this story', story === 'Dry asides.'],
                ['reset to built-in for this story', story === ''],
                ['saved as your default for future', story === 'Dry asides.' && server.defaults.comedy === 'Dry asides.'],
            ].filter(([words, kept]) => said.includes(words) && !kept);
            expect([name, broken]).toEqual([name, []]);
            expect([name, PRESSES.slice(0, 3).some(action => find(`[data-bk-story-action="${action}"]`).disabled)]).toEqual([name, false]);
        }
    });

    test('a tone button cannot be pressed twice over, a switch can be pressed all along, and the focus comes back', async () => {
        serve();
        typeTone('Dry asides.');
        const button = find('[data-bk-story-action="save-default"]');
        button.focus();
        button.click();
        expect(find('[data-bk-story-action="reset-tone"]').disabled).toBe(true);
        expect(toggle('nsfwMode').disabled).toBe(false);
        document.activeElement = document.body;
        await settle();
        expect(button.disabled).toBe(false);
        expect(document.activeElement === button).toBe(true);
    });

    test('a failed Save for this story keeps the typed text and says it is not saved', async () => {
        const server = serve([false], { toneInstructions: { comedy: 'Old comedy.' } });
        typeTone('Dry asides.');
        press('save-campaign');
        await settle();
        expect(status()).toBe('offline');
        expect(box().value).toBe('Dry asides.');
        expect(find('.bk-story-tone-meta').textContent).toMatch(/^Not saved yet/);
        press('save-campaign');
        await settle();
        expect(server.story.toneInstructions.comedy).toBe('Dry asides.');
        expect(find('.bk-story-tone-meta').textContent).toMatch(/^Custom for this story/);
    });

    test.each([
        ['note', 'more puns', story => story.note, 'Old note.', { note: 'Old note.' }],
        ['targetWords', '900', story => String(story.targetWords), '300', { targetWords: 300 }],
        ['targetWords', '900', story => String(story.targetWords), 'null', {}],
        ['minExchanges', '7', story => String(story.minExchanges), '9', { minExchanges: 9 }],
    ])('a failed %s keeps what was typed, marked as not saved, until it is saved', async (name, text, read, old, initial) => {
        for (const leaves of [false, true]) {
            const server = serve([false, true, false, true], initial);
            const input = field(name);
            enter(input, text);
            if (leaves) input.blur();
            await settle();
            expect(read({ note: '', targetWords: null, minExchanges: 0, ...server.story })).toBe(old);
            expect([input.value, unsavedMark(name), status()]).toEqual([text, 'Not saved yet.', 'offline']);
            expect(input.parentNode.hidden).toBe(false);

            // Another setting saves, and the typed text is neither lost nor taken for saved.
            toggle('nsfwMode').click();
            await settle();
            expect(server.story.nsfwMode).toBe(true);
            expect(read({ note: '', targetWords: null, minExchanges: 0, ...server.story })).toBe(old);
            expect([input.value, unsavedMark(name)]).toEqual([text, 'Not saved yet.']);

            // Enter tries again, although the words are the same; a second failure keeps them once more.
            const again = () => input.dispatchEvent(new MiniEvent('keydown', { key: 'Enter' }));
            again();
            await settle();
            expect([input.value, unsavedMark(name)]).toEqual([text, 'Not saved yet.']);
            again();
            await settle();
            expect(read(server.story)).toBe(text);
            expect([input.value, unsavedMark(name)]).toEqual([text, '']);
        }
    });

    test('newer typing is not overwritten when the save before it fails', async () => {
        serve([false]);
        const input = field('note');
        enter(input, 'more puns');
        input.value = 'more puns, and rain';
        await settle();
        expect([input.value, unsavedMark('note')]).toEqual(['more puns, and rain', 'Not saved yet.']);
    });

    test('a length picked from the list drops an unsaved count, and a failed pick opens no field', async () => {
        const server = serve([false, true, false]);
        enter(field('targetWords'), '900');
        field('targetWords').blur();
        await settle();
        const list = find('[data-bk-story-pace="targetWords"]');
        const pick = id => { list.value = id; list.dispatchEvent(new MiniEvent('change')); };
        pick('long');
        await settle();
        expect(server.story.targetWords).toBe(500);
        expect([unsavedMark('targetWords'), field('targetWords').parentNode.hidden]).toEqual(['', true]);
        pick('extended');
        await settle();
        expect([list.value, unsavedMark('targetWords'), field('targetWords').parentNode.hidden]).toEqual(['long', '', true]);
    });
});

test('Write for me says what the chosen way does, and goes back when its save fails', async () => {
    const node = personaModeField({ id: 'bk-who', mode: 'brief', note: 'From the next turn.', onPick: async () => { throw new Error('offline'); } });
    const list = node.querySelector('select');
    const said = () => node.querySelector('.bk-story-focus-note').textContent;
    expect(node.querySelector('label').getAttribute('for')).toBe('bk-who');
    expect(said()).toBe('Brief reactions: a short reply or gesture. From the next turn.');
    list.value = 'full';
    list.dispatchEvent(new MiniEvent('change'));
    expect(said()).toMatch(/^Full character: .* From the next turn\.$/);
    await waitFor(() => list.value === 'brief');
    expect(said()).toMatch(/^Brief reactions/);
});
