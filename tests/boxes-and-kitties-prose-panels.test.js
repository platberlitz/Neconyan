/* global document */
import { beforeAll, describe, expect, test } from '@jest/globals';
import { normaliseProseSettings } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { normaliseTropeGuardSettings } from '../src/boxes-and-kitties/prompts/trope-guard.js';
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

function prose(fails = []) {
    let panel;
    const server = serve(normaliseProseSettings, fails, () => panel.set);
    panel = createProseControls({ initial: server.stored, onSave: server.save });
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

    test('on and off in quick succession ends off', async () => {
        const { server, find } = prose();
        const button = find('[data-bk-prose-toggle="groundedInline"]');
        button.click();
        button.click();
        await settle(20);
        expect(server.sent).toEqual([{ groundedInline: true }, { groundedInline: false }]);
        expect([server.stored.groundedInline, button.getAttribute('aria-checked')]).toEqual([false, 'false']);
    });

    test('a failed save gives its own press back and keeps the one after it', async () => {
        const { server, find } = prose([true]);
        find('[data-bk-prose-director="minimal"]').click();
        find('[data-bk-prose-grounded="on"]').click();
        await settle(20);
        expect(server.stored).toMatchObject({ directorStyle: 'standard', groundedRules: 'on' });
        expect(find('[data-bk-prose-director="standard"]').getAttribute('aria-pressed')).toBe('true');
        expect(find('[data-bk-prose-grounded="on"]').getAttribute('aria-pressed')).toBe('true');
        find('[data-bk-prose-director="minimal"]').click();
        await settle();
        expect(server.stored.directorStyle).toBe('minimal');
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
});
