import { describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts) => readFileSync(path.join(repoRoot, ...parts), 'utf8').replace(/\r\n/g, '\n');
const groupsSource = readSource('public', 'scripts', 'group-chats.js');
const indexHtml = readSource('public', 'index.html');
const groupsCss = readSource('public', 'css', 'neconyan-groups.css');

function loadFunctions(context, names) {
    for (const name of names) {
        const body = groupsSource.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))?.[0];
        if (!body) throw new Error(`Missing function ${name}`);
        vm.runInContext(body, context);
    }
}

const turns = indexHtml.slice(indexHtml.indexOf('<section id="rm_group_panel_turns"'), indexHtml.indexOf('<section id="rm_group_panel_opening"'));

describe('reply order option cards', () => {
    test('five labelled radio cards in a radiogroup, in the order the mockup shows', () => {
        expect(turns).toContain('<div id="rm_group_reply_order_cards" class="sb-group-order-cards" role="radiogroup" aria-labelledby="rm_group_who_answers_label">');
        expect(turns).toContain('<span id="rm_group_who_answers_label" data-i18n="Who answers">Who answers</span>');
        const cards = [...turns.matchAll(/<input id="rm_group_order_(\w+)" class="sb-group-order-input" type="radio" name="rm_group_reply_order" value="(\d)" aria-describedby="rm_group_order_\1_hint" \/>\s*<span class="sb-group-order-dot" aria-hidden="true"><\/span>\s*<span class="sb-group-order-text"><b data-i18n="([^"]+)">\3<\/b><small id="rm_group_order_\1_hint" data-i18n="([^"]+)">\4<\/small>/g)]
            .map(match => [match[2], match[3], match[4]]);
        expect(cards).toEqual([
            ['4', 'Scene Director', 'A small model reads the scene and picks who answers.'],
            ['0', 'Natural', 'Whoever is named answers. Otherwise, chattier members answer more.'],
            ['1', 'List', 'Members answer in roster order.'],
            ['3', 'Pooled', 'Everyone gets a turn before anyone repeats.'],
            ['2', 'Manual', 'Nobody answers until you pick someone.'],
        ]);
        // The select keeps its id and options as the hidden source of truth.
        expect(turns).toContain('<div id="rm_group_activation_strategy_block" class="flex1 flexGap5 displayNone">');
        for (const value of ['4', '2', '0', '1', '3']) {
            expect(turns).toMatch(new RegExp(`<select id="rm_group_activation_strategy">[\\s\\S]*<option value="${value}"`));
        }
    });

    test('a chosen card sets the select and fires its input and change events', () => {
        const select = { value: '1', querySelector: selector => ['4', '0', '1', '3', '2'].some(value => selector === `option[value="${value}"]`), dispatchEvent: jest.fn() };
        const inputs = ['4', '0', '1', '3', '2'].map(value => ({ value, checked: false }));
        const $ = target => typeof target === 'string'
            ? target === '#rm_group_activation_strategy' ? { val: () => select.value } : { each(callback) { inputs.forEach(input => callback.call(input)); } }
            : { val: () => target.value, prop: (name, on) => { target[name] = on; } };
        class HTMLSelectElement {}
        Object.setPrototypeOf(select, HTMLSelectElement.prototype);
        const context = vm.createContext({ $, HTMLSelectElement, Event: class { constructor(type, init) { this.type = type; this.bubbles = init?.bubbles; } },
            document: { getElementById: () => select } });
        loadFunctions(context, ['syncGroupReplyOrderCards', 'onGroupReplyOrderChange']);
        context.onGroupReplyOrderChange.call(inputs[0]);
        expect(select.value).toBe('4');
        expect(select.dispatchEvent.mock.calls.map(([event]) => [event.type, event.bubbles])).toEqual([['input', true], ['change', true]]);
        expect(inputs.map(input => input.checked)).toEqual([true, false, false, false, false]);
        // Choosing the card that is already selected sends nothing.
        select.dispatchEvent.mockClear();
        context.onGroupReplyOrderChange.call(inputs[0]);
        expect(select.dispatchEvent).not.toHaveBeenCalled();
        // A select change from elsewhere (slash command, test, older code) redraws the cards.
        select.value = '2';
        context.syncGroupReplyOrderCards();
        expect(inputs.map(input => input.checked)).toEqual([false, false, false, false, true]);
    });

    test('select changes redraw the cards, and opening the editor ticks the saved order', () => {
        expect(groupsSource).toContain('$(\'#rm_group_activation_strategy\').on(\'change\', syncGroupReplyOrderCards);');
        expect(groupsSource).toContain('$(\'#rm_group_reply_order_cards\').on(\'change\', \'.sb-group-order-input\', onGroupReplyOrderChange);');
        const open = groupsSource.slice(groupsSource.indexOf('function select_group_chats('));
        expect(open.slice(0, open.indexOf('\n}\n'))).toContain('syncGroupReplyOrderCards();');
    });

    test('the chosen card is marked by its dot, fill and edge, with a visible keyboard focus', () => {
        const rule = selector => groupsCss.slice(groupsCss.indexOf(`${selector} {`), groupsCss.indexOf('}', groupsCss.indexOf(`${selector} {`)));
        const card = rule('#right-nav-panel #rm_group_chats_block #rm_group_reply_order_cards > .sb-group-order-card');
        expect(card).toContain('min-height: 44px;');
        const checked = rule('#right-nav-panel #rm_group_chats_block #rm_group_reply_order_cards > .sb-group-order-card:has(.sb-group-order-input:checked)');
        expect(checked).toContain('background: color-mix(in srgb, var(--neco-ginger, var(--SmartThemeQuoteColor)) 18%, var(--neco-surface, var(--SmartThemeBlurTintColor)));');
        expect(checked).toContain('border-color: var(--neco-ginger, var(--SmartThemeQuoteColor));');
        expect(rule('#right-nav-panel #rm_group_chats_block #rm_group_reply_order_cards .sb-group-order-input:checked + .sb-group-order-dot::after')).toContain('border-radius: 50%;');
        expect(rule('#right-nav-panel #rm_group_chats_block #rm_group_reply_order_cards > .sb-group-order-card:has(.sb-group-order-input:focus-visible)')).toContain('outline: 2px solid var(--neco-ginger, var(--SmartThemeQuoteColor));');
    });
});
