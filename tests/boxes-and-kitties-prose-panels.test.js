/* global document */
import { beforeAll, describe, expect, jest, test } from '@jest/globals';
import { normaliseProseSettings } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { normaliseTropeGuardSettings } from '../src/boxes-and-kitties/prompts/trope-guard.js';
import { defaultUi, safeUi } from '../public/scripts/boxes-and-kitties/shared/ui-schema.js';
import { MiniEvent, installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

// The prose and Trope Guard panels send only what was changed, and show what is saved.

let page;
let createProseControls;
let createTropeGuardControls;
let changes;
let putSettingsPatch;
let rebase;

beforeAll(async () => {
    page = installMiniDom();
    ({ createProseControls } = await import('../public/scripts/boxes-and-kitties/components/prose-controls.js'));
    ({ createTropeGuardControls } = await import('../public/scripts/boxes-and-kitties/components/trope-guard-controls.js'));
    ({ changes, putSettingsPatch, rebase } = await import('../public/scripts/boxes-and-kitties/components/settings-patch.js'));
});

const mount = node => {
    const root = document.getElementById('bk-root') ?? page.mount(Object.assign(document.createElement('div'), { id: 'bk-root' }));
    root.replaceChildren(node);
};
const enter = (box, text) => {
    box.value = text;
    box.dispatchEvent(new MiniEvent('input'));
};

/** The server's side of a panel: `fails` says, save by save, which are refused. */
function serve(normalise, fails, show) {
    const server = { stored: normalise({}), sent: [] };
    server.save = async (next, base) => {
        const patch = changes(base, next, server.stored);
        server.sent.push(patch);
        await Promise.resolve();
        if (fails.shift()) throw new Error('No connection.');
        server.stored = normalise(patch, server.stored);
        show()(server.stored);
    };
    return server;
}

function prose(fails = [], onChange = null) {
    let panel;
    const server = serve(normaliseProseSettings, fails, () => panel.set);
    panel = createProseControls({ initial: server.stored, onSave: server.save, onChange });
    mount(panel.element);
    return { server, panel, find: selector => panel.element.querySelector(selector) };
}

function guard(fails = []) {
    let panel;
    const server = serve(normaliseTropeGuardSettings, fails, () => panel.setValue);
    panel = createTropeGuardControls({ value: server.stored, onSave: async (next, base) => { await server.save(next, base); return server.stored; } });
    mount(panel.node);
    return { server, panel, find: selector => panel.node.querySelector(selector) };
}

describe('Boxes & Kitties prose settings', () => {
    test('a press sends that setting alone', async () => {
        const { server, find } = prose();
        find('[data-bk-prose-director="minimal"]').click();
        await settle();
        expect(server.sent).toEqual([{ directorStyle: 'minimal' }]);
    });

    test.each([
        ['while a press is drawn', [], 1, [{ directorStyle: 'minimal' }, { groundedInline: true }]],
        ['while a refused press is given back', [true], 2, [{ directorStyle: 'minimal' }, { groundedInline: true }]],
    ])('an error %s does not stop the saves after it', async (_when, fails, broken, sent) => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        let drawn = 0;
        const { server, panel, find } = prose(fails, () => {
            drawn += 1;
            if (drawn === broken) throw new Error('The page could not be drawn.');
        });
        find('[data-bk-prose-director="minimal"]').click();
        await settle();
        expect(server.sent).toHaveLength(1);
        const said = panel.element.querySelectorAll('[role="status"]').map(node => node.textContent);
        expect(said).toContain(broken === 1 ? 'Prose settings saved.' : 'No connection.');
        expect(said).not.toContain('Saving...');
        find('[data-bk-prose-toggle="groundedInline"]').click();
        await settle();
        expect(server.sent).toEqual(sent);
        expect(server.stored.groundedInline).toBe(true);
        expect(server.stored.directorStyle).toBe(broken === 1 ? 'minimal' : 'standard');
        // Nothing is counted as still running, so what another screen saved is taken at once.
        panel.set({ ...server.stored, directorStyle: 'minimal', groundedInline: false });
        expect(find('[data-bk-prose-toggle="groundedInline"]').getAttribute('aria-checked')).toBe('false');
        expect(errors).toHaveBeenCalledTimes(1);
        errors.mockRestore();
    });

    test.each([
        ['saved', [], true, 'Custom instructions saved.'],
        ['refused', [true], false, 'No connection.'],
    ])('an error while newer settings are drawn does not change what is said of %s instructions', async (_what, fails, closed, words) => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        const { server, panel, find } = prose(fails);
        find('[data-bk-prose-grounded-edit]').click();
        enter(find('[data-bk-prose-grounded-input]'), 'Keep it short.');
        find('[data-bk-prose-grounded-save]').click();
        // The newer settings wait for the save, and cannot be drawn when it ends.
        panel.set({ ...server.stored, directorStyle: 'minimal' });
        const button = find('[data-bk-prose-director="minimal"]');
        const draw = button.setAttribute.bind(button);
        let broken = 0;
        button.setAttribute = (...args) => {
            broken += 1;
            if (broken === 1) throw new Error('The page could not be drawn.');
            draw(...args);
        };
        await settle();
        expect(broken).toBeGreaterThan(0);
        expect(server.stored.groundedInlineText).toBe(closed ? 'Keep it short.' : '');
        expect(find('[data-bk-prose-grounded-editor]').hidden).toBe(closed);
        expect(find('[data-bk-prose-grounded-error]').hidden).toBe(closed);
        expect((closed ? find('[data-bk-prose-grounded-status]') : find('[data-bk-prose-grounded-error]')).textContent).toBe(words);
        errors.mockRestore();
    });

    test('on and off in quick succession ends off', async () => {
        const { server, find } = prose();
        const button = find('[data-bk-prose-toggle="groundedInline"]');
        button.click();
        button.click();
        await settle(20);
        expect(server.sent).toEqual([{ groundedInline: true }, { groundedInline: false }]);
        expect([server.stored.groundedInline, button.getAttribute('aria-checked')]).toEqual([false, 'false']);
    });

    test.each([
        ['is sent with the next one', [true], 'minimal', 'on', 'Prose settings saved.'],
        ['before a good one is given back alone', [false, true], 'minimal', 'auto', 'No connection.'],
        ['is given back with the next one that fails too', [true, true], 'standard', 'auto', 'No connection.'],
    ])('two presses in quick succession: one that fails %s', async (_name, fails, director, grounded, words) => {
        const { server, panel, find } = prose(fails);
        find('[data-bk-prose-director="minimal"]').click();
        find('[data-bk-prose-grounded="on"]').click();
        await settle(20);
        expect(server.stored).toMatchObject({ directorStyle: director, groundedRules: grounded });
        expect(find(`[data-bk-prose-director="${director}"]`).getAttribute('aria-pressed')).toBe('true');
        expect(find(`[data-bk-prose-grounded="${grounded}"]`).getAttribute('aria-pressed')).toBe('true');
        expect(panel.element.textContent).toContain(words);
        find('[data-bk-prose-director="minimal"]').click();
        await settle();
        expect(server.stored.directorStyle).toBe('minimal');
    });

    test.each([
        ['fails then passes', [true], ['Draven'], 'Prose and ban lists saved.'],
        ['passes then fails', [false, true], ['Draven'], 'No connection.'],
        ['fails twice', [true, true], [], 'No connection.'],
    ])('lists saved twice, when it %s, say what is stored', async (_name, fails, stored, words) => {
        const { server, panel, find } = prose(fails);
        enter(find('#bk-prose-extra-names'), 'Draven');
        find('.bk-prose-save').click();
        find('.bk-prose-save').click();
        await settle(20);
        expect(server.stored.extraBannedNames).toEqual(stored);
        expect(find('#bk-prose-extra-names').value).toBe('Draven');
        expect(panel.element.textContent).toContain(words);
        find('.bk-prose-save').click();
        await settle();
        expect(server.stored.extraBannedNames).toEqual(['Draven']);
    });

    test('a list being typed keeps its words, and names added or removed elsewhere stay so', async () => {
        const { server, panel, find } = prose();
        const names = find('#bk-prose-extra-names');
        enter(names, 'Draven, Sterling');
        find('[data-bk-prose-grounded="on"]').click();
        await settle();
        names.focus();
        enter(names, 'Draven, Sterling, Mar');
        server.stored = normaliseProseSettings({ extraBannedNames: ['Sterling', 'Onyx'], banDefaultNames: false }, server.stored);
        panel.set(server.stored);
        expect([names.value, find('#bk-prose-ban-default').checked]).toEqual(['Draven, Sterling, Mar', false]);
        enter(names, 'Draven, Sterling, Maren');
        names.blur();
        find('[data-bk-prose-grounded="off"]').click();
        await settle();
        expect(server.stored).toMatchObject({ extraBannedNames: ['Sterling', 'Onyx', 'Maren'], banDefaultNames: false, groundedRules: 'off' });
        expect(names.value).toBe('Sterling, Onyx, Maren');
    });
});

describe('Boxes & Kitties Trope Guard settings', () => {
    test('a quick add puts its trope on the list and takes it off again', () => {
        const { find } = guard();
        const chip = find('.bk-tg-preset-chip');
        enter(find('.bk-tg-list-input'), 'Sudden rain');
        chip.click();
        expect(find('.bk-tg-list-input').value).toBe(`Sudden rain\n${chip.textContent}`);
        chip.click();
        expect(find('.bk-tg-list-input').value).toBe('Sudden rain');
    });

    test('changes not saved yet stay when newer settings come in, and only they are sent', async () => {
        const { server, panel, find } = guard();
        enter(find('.bk-tg-list-input'), 'Sudden rain');
        server.stored = normaliseTropeGuardSettings({ enabled: true, mode: 'prevent', tropes: ['Smirks'] }, server.stored);
        panel.setValue(server.stored);
        expect([find('.bk-tg-list-input').value, find('.bk-tg-mode-select').value, find('.bk-tg-save-btn').disabled]).toEqual(['Smirks\nSudden rain', 'prevent', false]);
        find('.bk-tg-save-btn').click();
        await settle();
        expect(server.sent).toEqual([{ tropes: ['Smirks', 'Sudden rain'] }]);
        expect(find('.bk-tg-save-btn').disabled).toBe(true);
    });

    test('a failed save keeps the form and can be tried again', async () => {
        const { server, find } = guard([true]);
        enter(find('.bk-tg-list-input'), 'Sudden rain');
        find('.bk-tg-save-btn').click();
        await settle();
        expect([find('.bk-tg-list-input').value, find('.bk-tg-save-btn').disabled]).toEqual(['Sudden rain', false]);
        find('.bk-tg-save-btn').click();
        await settle();
        expect(server.stored.tropes).toEqual(['Sudden rain']);
    });

    test.each([
        ['fails then passes', [true]],
        ['passes then fails', [false, true]],
        ['passes twice', []],
    ])('saved, changed and saved again while the first is on its way: %s', async (_name, fails) => {
        const { server, panel, find } = guard(fails);
        const save = find('.bk-tg-save-btn');
        enter(find('.bk-tg-list-input'), 'Sudden rain');
        save.click();
        enter(find('.bk-tg-list-input'), 'Sudden rain\nSmirks');
        save.click();
        await settle(20);
        // Never 'Saved.' with nothing left to press while the list is not stored.
        for (let press = 0; press < 3 && !save.disabled; press += 1) {
            save.click();
            await settle(20);
        }
        expect(server.stored.tropes).toEqual(['Sudden rain', 'Smirks']);
        expect(save.disabled).toBe(true);
        expect(panel.node.textContent).toContain('Saved.');
    });
});

test('an account change worked out by a function is done again on newer settings; a plain one is refused', async () => {
    const newer = { revision: 5, values: { globalAllowNames: ['Kael'] } };
    const puts = [];
    const api = { putSettings: async (revision, patch) => {
        if (revision !== 5) throw Object.assign(new Error('old'), { code: 'settings_conflict', data: { settings: newer } });
        puts.push(patch);
        return newer;
    } };
    const saved = { revision: 4, values: { globalAllowNames: [] } };
    await putSettingsPatch(api, saved, values => ({ globalAllowNames: [...values.globalAllowNames, 'Lyra'] }));
    expect(puts).toEqual([{ globalAllowNames: ['Kael', 'Lyra'] }]);
    await expect(putSettingsPatch(api, saved, { globalAllowNames: ['Lyra'] })).rejects.toThrow('This changed on another screen.');
});

describe('one screen\'s change done to newer settings', () => {
    test('with nothing changed elsewhere the result is exactly what was chosen, order included', () => {
        const base = { dialoguePalette: { custom: ['#111111', '#222222', '#333333'] } };
        const next = { dialoguePalette: { custom: ['#111111', '#abcdef', '#333333'] } };
        expect(rebase(base, next, structuredClone(base))).toEqual(next);
    });

    test('a palette changed on both screens keeps its places, and the later one wins', () => {
        const [base, next, fresh] = [['#111111', '#222222'], ['#111111', '#abcdef'], ['#999999', '#222222']];
        expect(rebase(base, next, fresh)).toEqual(next);
    });

    test('names and settings added and removed on both screens all count', () => {
        expect(rebase(['Ash', 'Bo'], ['Ash', 'Cy'], ['Ash', 'Bo', 'Di'])).toEqual(['Ash', 'Di', 'Cy']);
        expect(rebase({ a: 1, b: 2 }, { b: 2 }, { a: 1, b: 3, c: 4 })).toEqual({ b: 3, c: 4 });
    });

    // A look holds only the sections that differ from its preset, so any of them can be missing.
    const V = { vignette: false }, S = { scrim: 30 }, H = { height: 'tall' };
    test.each([
        ['both add to a section neither had', undefined, V, S, { ...S, ...V }],
        ['the last own setting goes back to normal', V, undefined, { ...V, ...S }, S],
        ['one own setting of two goes back to normal', { ...V, ...H }, H, { ...V, ...H, ...S }, { ...H, ...S }],
        ['the other screen put the section back to normal', V, { ...V, ...S }, undefined, S],
        ['both put the section back to normal', V, undefined, undefined, undefined],
        ['a reset here meets a section changed there', { ...V, ...H }, undefined, { ...V, scrim: 50 }, { scrim: 50 }],
    ])('looks: %s', (_name, was, mine, theirs, wanted) => {
        for (const part of ['overrides', 'phoneOverrides']) {
            const look = stage => safeUi({ ...defaultUi(), [part]: stage ? { stage } : {} });
            expect([part, safeUi(rebase(look(was), look(mine), look(theirs)))]).toEqual([part, look(wanted)]);
        }
    });

    test('a group inside a group may be missing too', () => {
        expect(rebase({}, { a: { b: { mine: 1 } } }, { a: { b: { theirs: 2 } } })).toEqual({ a: { b: { theirs: 2, mine: 1 } } });
        expect(changes({}, { a: { mine: 1 } }, { a: { theirs: 2 } })).toEqual({ a: { theirs: 2, mine: 1 } });
    });
});
