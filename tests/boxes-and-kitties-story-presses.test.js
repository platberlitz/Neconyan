/* global document */
import { beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { normaliseStorySettings, publicStoryCatalog } from '../src/boxes-and-kitties/prompts/story-controls.js';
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

// What the real server does with a story sent to it, and what the page then hears back.
const store = (server, sent) => {
    server.story = normaliseStorySettings(typeof sent === 'function' ? sent(server.story) : sent, server.story);
    panel.setStory?.(server.story);
};
const root = () => document.getElementById('bk-root') ?? page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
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
    let kept = {};
    panel = createStoryControls({
        mode: 'campaign',
        onSaveCampaign: async change => {
            const patch = change(kept);
            await held(patch);
            kept = normaliseStorySettings(patch, kept);
            panel.setStory(kept);
        },
        onSaveToneDefault: (id, text) => held({ id, text }),
    });
    root().replaceChildren(panel.element);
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
        expect(saves[1].story).toEqual({
            goonerMode: true, tones: ['comedy', 'angst'], switches: { friction: true }, styledObjects: false, dialogueReplies: 'quick',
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
        expect(saves[1].story).toEqual({ nsfwMode: true, toneInstructions: { comedy: 'Dry asides.' } });
        saves[1].resolve('');
        await waitFor(() => status().startsWith('Saved'));
        expect(saves).toHaveLength(2);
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
        expect(saves[2].story).toEqual({ nsfwMode: true, toneInstructions: { comedy: 'Dry asides.' } });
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
            onSaveCampaign: sent => answer(() => store(server, sent)),
            onSaveToneDefault: (id, text) => answer(() => { server.defaults = { [id]: text }; return { ...server.defaults }; }),
        });
        root().replaceChildren(panel.element);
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

const CATALOG = publicStoryCatalog();

describe.each([
    ['without a catalogue', null],
    ['with the real built-in wording', CATALOG],
])('Boxes & Kitties tone buttons and typed fields, saved or not, %s', (_catalogue, catalog) => {
    const wording = id => catalog?.tones.find(entry => entry.id === id).defaultInstruction ?? '';
    const Comedy = catalog?.tones.find(entry => entry.id === 'comedy').label ?? 'comedy';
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
        const mark = field(name).parentNode.querySelector('[data-bk-unsaved]');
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
            catalog,
            initial: server.story,
            onSaveCampaign: sent => answer(() => store(server, sent)),
            onSaveToneDefault: (id, text) => answer(() => { server.defaults[id] = text; return Object.fromEntries(Object.entries(server.defaults).filter(([, kept]) => kept)); }),
        });
        root().replaceChildren(panel.element);
        return server;
    }

    test('Reset pressed while the default is still being saved: message, box and story agree', async () => {
        const server = serve();
        typeTone('Dry asides.');
        press('save-default');
        press('reset-tone');
        await settle();
        const kept = server.story.toneInstructions.comedy ?? '';
        expect(box().value).toBe(kept || wording('comedy'));
        expect(panel.value().toneInstructions.comedy ?? '').toBe(kept);
        expect(status()).toBe(kept ? `${Comedy} saved as your default for future stories.` : `${Comedy} reset to built-in for this story.`);
    });

    // Every order of two or three presses out of these four, with every way their requests can end.
    const PRESSES = ['save-campaign', 'save-default', 'reset-tone', 'switch'];
    const orders = PRESSES.flatMap(a => PRESSES.flatMap(b => [[a, b], ...PRESSES.map(c => [a, b, c])]));
    test.each(orders.flatMap(order => ['Dry asides.', ''].map(text => [text ? 'typed' : 'cleared', order.join(', '), order, text])))('message, box and story agree with the box %s, after %s', async (_way, _name, order, text) => {
        for (let bits = 0; bits < 16; bits += 1) {
            const answers = Array.from({ length: 4 }, (_, at) => Boolean(bits & (1 << at)));
            const server = serve(answers, { toneInstructions: { comedy: 'Old comedy.' } });
            typeTone(text);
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
            const shown = story || wording('comedy');
            expect([name, box().value === shown || meta.startsWith('Not saved yet')]).toEqual([name, true]);
            expect([name, box().value !== shown || !meta.startsWith('Not saved yet')]).toEqual([name, true]);
            // What each good message promises, against what the server holds.
            const broken = [
                ['instruction saved for this story', story === text],
                ['reset to built-in for this story', story === ''],
                ['saved as your default for future', story === text && server.defaults.comedy === text],
                ['default reset to built-in for future', story === '' && server.defaults.comedy === null],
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

    test.each(['save-campaign', 'save-default'])('a cleared box gets the built-in wording back with %s', async action => {
        const server = serve([], { toneInstructions: { comedy: 'Old comedy.' } });
        typeTone('');
        expect(find('.bk-story-tone-meta').textContent).toMatch(/^Not saved yet/);
        press(action);
        await settle();
        expect(server.story.toneInstructions.comedy).toBeUndefined();
        expect(box().value).toBe(wording('comedy'));
        expect(find('.bk-story-tone-meta').textContent).toMatch(/^Built-in default/);
    });

    test('a tone chosen while the text is being saved does not lose the text when both fail', async () => {
        for (const action of ['save-campaign', 'save-default']) {
            const server = serve([false, false]);
            typeTone('Dry asides.');
            press(action);
            tone('angst').click();
            await settle();
            expect([box().value, find('[data-bk-story-edit-tone]').value]).toEqual(['Dry asides.', 'comedy']);
            expect(find('.bk-story-tone-meta').textContent).toMatch(/^Not saved yet/);
            expect(tone('angst').getAttribute('aria-pressed')).toBe('false');
            expect(server.saves).toBe(0);
        }
    });

    test('a tone chosen with text not saved yet leaves the text, and one chosen without opens its own', async () => {
        serve();
        typeTone('Dry asides.');
        tone('angst').click();
        await settle();
        expect([box().value, find('[data-bk-story-edit-tone]').value]).toEqual(['Dry asides.', 'comedy']);
        press('save-campaign');
        await settle();
        tone('angst').click();
        await settle();
        tone('grit').click();
        await settle();
        expect([box().value, find('[data-bk-story-edit-tone]').value]).toEqual([wording('grit'), 'grit']);
    });

    test('clearing a count that could not be saved leaves nothing to save and no mark', async () => {
        for (const [initial, back] of [[{}, ''], [{ targetWords: 300 }, '300']]) {
            const server = serve([false], initial);
            const input = field('targetWords');
            enter(input, '900');
            await settle();
            expect(unsavedMark('targetWords')).toBe('Not saved yet.');
            enter(input, '');
            input.blur();
            toggle('nsfwMode').click();
            await settle();
            expect([input.value, unsavedMark('targetWords'), input.parentNode.hidden]).toEqual([back, '', !back]);
            expect(server.story.targetWords ?? null).toBe(back ? 300 : null);
        }
    });

    test.each([
        ['on leaving the box', input => input.blur()],
        ['with the box still in use', () => {}],
    ])('a note emptied after a failed save is removed, %s', async (_when, leave) => {
        for (const fails of [false, true]) {
            const server = serve(fails ? [false, false, true] : [false, true], { note: 'old note' });
            const seen = [];
            const input = field('note');
            enter(input, 'more puns');
            await settle();
            expect([server.story.note, input.value, unsavedMark('note')]).toEqual(['old note', 'more puns', 'Not saved yet.']);
            enter(input, '');
            leave(input);
            await settle();
            if (fails) {
                // The removal failed too: the empty box says so, and Enter tries it again.
                seen.push(server.story.note, input.value, unsavedMark('note'), status());
                input.dispatchEvent(new MiniEvent('keydown', { key: 'Enter' }));
                await settle();
            }
            expect(seen).toEqual(fails ? ['old note', '', 'Not saved yet.', 'offline'] : []);
            input.blur();
            toggle('nsfwMode').click();
            await settle();
            expect([server.story.note, input.value, unsavedMark('note')]).toEqual(['', '', '']);
        }
    });

    test('a note emptied after a failed save has nothing to remove when none was saved', async () => {
        const server = serve([false]);
        enter(field('note'), 'more puns');
        await settle();
        enter(field('note'), '');
        await settle();
        expect([server.story.note ?? '', field('note').value, unsavedMark('note'), server.saves]).toEqual(['', '', '', 0]);
    });

    test.each([
        ['save-campaign', [false], 'offline'],
        ['save-default', [false], 'offline'],
        ['save-default', [true, false], null],
    ])('a cleared box shows the built-in wording, not saved yet, when %s fails (%j)', async (action, answers, words) => {
        const server = serve(answers, { toneInstructions: { comedy: 'Old comedy.' } });
        typeTone('');
        press(action);
        await settle();
        expect(server.story.toneInstructions.comedy).toBe('Old comedy.');
        expect([box().value, status()]).toEqual([wording('comedy'), words ?? `${Comedy} default reset to built-in, but this story could not be updated.`]);
        expect(find('.bk-story-tone-meta').textContent).toMatch(/^Not saved yet/);
        press(action);
        await settle();
        expect(server.story.toneInstructions.comedy).toBeUndefined();
        expect(find('.bk-story-tone-meta').textContent).toMatch(/^Built-in default/);
    });

    test('a default that saved is named as saved when the story could not take it', async () => {
        serve([true, false]);
        typeTone('Dry asides.');
        press('save-default');
        await settle();
        expect(status()).toBe(`${Comedy} saved as your default, but this story could not be updated.`);
    });

    test('Custom chosen while another setting is being saved keeps its number box open', async () => {
        const server = serve([], { targetWords: 500 });
        toggle('nsfwMode').click();
        const select = find('[data-bk-story-pace="targetWords"]');
        select.value = 'custom';
        select.dispatchEvent(new MiniEvent('change'));
        await settle();
        const input = field('targetWords');
        expect([server.story.nsfwMode, select.value, input.parentNode.hidden, input.value]).toEqual([true, 'custom', false, '500']);
        enter(input, '300');
        input.blur();
        await settle();
        expect([server.story.targetWords, select.value, input.parentNode.hidden]).toEqual([300, 'custom', false]);
    });

    test('a note that cannot be tried again shows no mark, keeps its words, and is marked again with a tone', async () => {
        const server = serve([false]);
        enter(field('note'), 'more puns');
        field('note').blur();
        await settle();
        tone('comedy').click();
        await settle();
        expect([field('note').disabled, field('note').value, unsavedMark('note')]).toEqual([true, 'more puns', '']);
        tone('angst').click();
        await settle();
        expect([field('note').disabled, field('note').value, unsavedMark('note')]).toEqual([false, 'more puns', 'Not saved yet.']);
        field('note').dispatchEvent(new MiniEvent('keydown', { key: 'Enter' }));
        await settle();
        expect([server.story.note, unsavedMark('note')]).toEqual(['more puns', '']);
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

describe('Boxes & Kitties story settings changed on another screen meanwhile', () => {
    const CHANGES = {
        nsfwMode: { nsfwMode: true },
        focus: { focus: 'farce' },
        switches: { switches: { friction: true } },
        note: { note: 'more puns' },
        targetWords: { targetWords: 500 },
        dialogueReplies: { dialogueReplies: 'quick' },
        toneInstructions: { toneInstructions: { angst: 'Sigh a lot.' } },
    };
    const settle = async () => { for (let turn = 0; turn < 16; turn += 1) await new Promise(resolve => setTimeout(resolve, 0)); };
    const chosen = () => CATALOG.tones.map(entry => entry.id).filter(id => tone(id).getAttribute('aria-pressed') === 'true');

    /** An open screen over a campaign that another screen can change; the answers say which saves work. */
    function open(initial = {}, answers = []) {
        const left = [...answers];
        const server = { story: normaliseStorySettings(initial), defaults: {}, sent: [] };
        server.elsewhere = patch => { server.story = normaliseStorySettings(patch, server.story); };
        document.activeElement = document.body;
        panel = createStoryControls({
            mode: 'campaign',
            catalog: CATALOG,
            initial: server.story,
            onSaveCampaign: async sent => {
                server.sent.push(typeof sent === 'function' ? sent(server.story) : sent);
                await settle();
                if (left.shift() === false) throw new Error('offline');
                store(server, sent);
            },
            onSaveToneDefault: async (id, text) => {
                server.defaults[id] = text;
                return { ...server.defaults };
            },
        });
        root().replaceChildren(panel.element);
        return server;
    }

    test.each(Object.keys(CHANGES))('a press leaves %s from another screen alone, and shows it', async key => {
        const server = open();
        server.elsewhere(CHANGES[key]);
        toggle('goonerMode').click();
        await settle();
        await settle();
        expect(server.story).toEqual(normaliseStorySettings({ ...CHANGES[key], goonerMode: true }));
        expect(server.sent).toEqual([{ goonerMode: true }]);
        expect(panel.value()).toMatchObject({ ...CHANGES[key], goonerMode: true });
    });

    test('each control sends only itself', async () => {
        const server = open({ tones: ['comedy'] });
        const change = (selector, text) => { const node = find(selector); node.value = text; node.dispatchEvent(new MiniEvent('change')); };
        const presses = [
            [() => toggle('nsfwMode').click(), { nsfwMode: true }],
            [() => change('[data-bk-story-focus]', 'farce'), { focus: 'farce' }],
            [() => tick(find('[data-bk-story-switch="callbacks"]')), { switches: { callbacks: true } }],
            [() => tick(find('[data-bk-story-styled]')), { styledObjects: false }],
            [() => find('[data-bk-value="quick"]').click(), { dialogueReplies: 'quick' }],
            [() => change('[data-bk-story-pace="targetWords"]', 'long'), { targetWords: 500 }],
            [() => change('[data-bk-story-note]', 'more puns'), { note: 'more puns' }],
            [() => { find('textarea').value = 'Dry asides.'; find('[data-bk-story-action="save-campaign"]').click(); }, { toneInstructions: { comedy: 'Dry asides.' } }],
            [() => find('[data-bk-story-action="reset-tone"]').click(), { toneInstructions: { comedy: null } }],
            [() => { find('textarea').value = 'Puns.'; find('[data-bk-story-action="save-default"]').click(); }, { toneInstructions: { comedy: 'Puns.' } }],
        ];
        for (const [press, sent] of presses) {
            press();
            await settle();
            await settle();
            expect(server.sent.at(-1)).toEqual(sent);
        }
        expect(server.sent).toHaveLength(presses.length);
    });

    test('a tone turned on or off does not undo another tone', async () => {
        let server = open({ tones: ['comedy'] });
        server.elsewhere({ tones: ['comedy', 'angst'] });
        tone('comedy').click();
        await settle();
        await settle();
        expect([server.story.tones, chosen()]).toEqual([['angst'], ['angst']]);

        server = open();
        server.elsewhere({ tones: ['angst'] });
        tone('comedy').click();
        await settle();
        await settle();
        expect([server.story.tones, chosen()]).toEqual([['angst', 'comedy'], ['comedy', 'angst']]);

        server = open({ tones: ['comedy', 'angst'] });
        server.elsewhere({ tones: [] });
        tone('comedy').click();
        await settle();
        await settle();
        expect([server.story.tones, chosen()]).toEqual([[], []]);
    });

    test('a third tone is refused with the usual words, and what was pressed with it is saved', async () => {
        const server = open({}, [false]);
        toggle('nsfwMode').click();
        tone('comedy').click();
        server.elsewhere({ tones: ['angst', 'grit'] });
        await settle();
        await settle();
        await settle();
        expect([server.story.tones, server.story.nsfwMode]).toEqual([['angst', 'grit'], true]);
        expect(chosen()).toEqual(['angst', 'grit']);
        expect(status()).toBe('Two tones are on. Turn one off to choose another.');
    });

    test('the same setting changed twice: the later press wins, also when it looked unchanged here', async () => {
        const server = open({ toneInstructions: { comedy: 'Old comedy.' } });
        server.elsewhere({ focus: 'quiet', toneInstructions: { comedy: 'Other comedy.' } });
        find('[data-bk-story-focus]').value = 'farce';
        find('[data-bk-story-focus]').dispatchEvent(new MiniEvent('change'));
        find('[data-bk-story-action="save-campaign"]').click();
        await settle();
        await settle();
        await settle();
        expect([server.story.focus, server.story.toneInstructions.comedy]).toEqual(['farce', 'Old comedy.']);
    });

    test('a failed press shows what is saved, and a change heard of later is shown at once', async () => {
        const server = open({ tones: ['comedy'] }, [false]);
        toggle('nsfwMode').click();
        await settle();
        await settle();
        expect([toggle('nsfwMode').getAttribute('aria-checked'), status()]).toEqual(['false', 'offline']);
        server.elsewhere({ goonerMode: true });
        find('textarea').value = 'Dry asides.';
        panel.setStory(server.story);
        expect(toggle('goonerMode').getAttribute('aria-checked')).toBe('true');
        expect(find('textarea').value).toBe('Dry asides.');
    });
});
