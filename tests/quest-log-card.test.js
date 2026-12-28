import fs from 'node:fs';
import { describe, expect, jest, test } from '@jest/globals';
import { buildAgentScripts } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/build.js';
import { getTheme } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/themes/index.js';

await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    regexFromString: jest.fn(value => {
        const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
        return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
    }),
    uuidv4: jest.fn(() => 'test-uuid'),
}));

const { AGENT_REGEX_PLACEMENT, applyRegexScriptList } = await import('../public/scripts/extensions/in-chat-agents/regex-scripts.js');

const bundles = JSON.parse(fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/regex-bundles.json', import.meta.url), 'utf8'));
const stock = bundles['tpl-quest-log'];
const themed = buildAgentScripts('tpl-quest-log', stock, getTheme('obsidian-ink')).scripts;

const draw = (text, scripts = stock) => applyRegexScriptList(text, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true });
const seen = html => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '\n').replace(/\s+/g, ' ').trim();
const cards = html => html.match(/<details[\s\S]*?<\/details>/g) ?? [];
const loose = html => html.replace(/<details[\s\S]*?<\/details>/g, '').trim();
const items = (html, list) => [...html.matchAll(new RegExp(`<li class="ql-(?:${list}\\d+|more)">([^<]*)</li>`, 'g'))].map(match => match[1]).filter(Boolean);
const quest = (status, lines, title = 'Recover the harbour ledger') => [`[QUEST|${status}|${title}|Miruku]`, ...lines, '[/QUEST]'].join('\n');

const LINES = [
    'goal: Bring the ledger back before the watch changes.',
    'done: Found the brass key; Lit the lamp',
    'left: Open the upper vault; Slip past the clerk',
    'outcome: pending',
];

describe('the Quest Log card', () => {
    test('reads each objective as its own entry', () => {
        const html = draw(quest('📜 ACTIVE', LINES));

        expect(items(html, 'd')).toEqual(['Found the brass key', 'Lit the lamp']);
        expect(items(html, 'l')).toEqual(['Open the upper vault', 'Slip past the clerk']);
        expect(seen(html)).toContain('Bring the ledger back before the watch changes.');
        expect(seen(html)).not.toMatch(/pending|none|\[/);
    });

    test.each([
        ['📜 ACTIVE', 'Active'],
        ['✅ FINISHED', 'Finished'],
        ['❌ FAILED', 'Failed'],
    ])('names and marks a quest that is %s', (status, word) => {
        const [card] = cards(draw(quest(status, LINES)));

        expect(card).toMatch(new RegExp(`^<details class="ql" data-ql="${status}">`));
        expect(card).toContain(`>${word}</b>`);
    });

    test.each([[8, 5], [12, 13], [20, 5], [24, 24]])('keeps %i done and %i left as entries of their own', (done, left) => {
        const steps = (count, word) => Array.from({ length: count }, (_, index) => `${word} ${index + 1}`);
        const html = draw(quest('📜 ACTIVE', [`done: ${steps(done, 'Checked berth').join('; ')}`, `left: ${steps(left, 'Ask at pier').join('; ')}`]));

        expect(items(html, 'd')).toEqual(steps(done, 'Checked berth'));
        expect(items(html, 'l')).toEqual(steps(left, 'Ask at pier'));
    });

    test('has no asterisk in its styling for Markdown to read as emphasis', () => {
        expect(stock[0].replaceString.match(/<style>([\s\S]*?)<\/style>/)[1]).not.toContain('*');
    });

    test('shows a status of its own as written', () => {
        expect(seen(draw(quest('⏳ ON HOLD', LINES)))).toContain('⏳ ON HOLD');
    });

    test.each([['stock', stock], ['themed', themed]])('keeps every word on the %s card', (name, scripts) => {
        const many = Array.from({ length: 11 }, (_, index) => `Step number ${index + 1}`);
        const bodies = [
            LINES,
            ['goal: Reach the pier', `done: ${many.join('; ')}`, 'left: none', 'outcome: Kris made it.'],
            ['goal: Reach the pier', 'done: none', `left: ${many.join('; ')}`, 'outcome: pending'],
            [...LINES, 'reward: A warm coat', 'Makiri keeps the change.'],
            [LINES[2], LINES[0], LINES[3], LINES[1]],
            ['Fran wrote this without any labels.'],
        ];
        for (const body of bodies) {
            const shown = seen(draw(quest('📜 ACTIVE', body), scripts));
            const words = body.join(' ').replace(/\b(?:goal|done|left|outcome):|\b(?:none|pending)\b/g, ' ').match(/[\w']+/g);
            for (const word of words) expect(shown).toContain(word);
        }
    });

    test.each([['stock', stock], ['themed', themed]])('leaves nothing beside the %s card while a reply arrives', (name, scripts) => {
        const text = quest('📜 ACTIVE', LINES);
        for (let end = text.indexOf(']') + 1; end <= text.length - '[/QUEST]'.length; end++) {
            const html = draw(`Rain ticks.\n\n${text.slice(0, end)}`, scripts);
            expect(loose(html)).toBe('Rain ticks.');
            // Only a label that has no words yet may be missing.
            const arrived = text.slice(text.indexOf(']') + 1, end).split('\n').filter(Boolean)
                .map(line => line.replace(/^(?:goal|done|left|outcome):? ?/, ''))
                .filter(line => line && !['goal', 'done', 'left', 'outcome'].some(label => label.startsWith(line)) && !'pending'.startsWith(line));
            const shown = seen(html);
            for (const line of arrived) for (const part of line.split(/;\s*/).filter(Boolean)) expect(shown).toContain(part.trim());
        }
    });

    test('draws a long log as one card per quest', () => {
        const text = Array.from({ length: 24 }, (_, index) => quest(['📜 ACTIVE', '✅ FINISHED', '❌ FAILED'][index % 3], LINES, `Errand ${index + 1}`)).join('\n\n');
        const html = draw(text);

        expect(cards(html)).toHaveLength(24);
        expect(loose(html)).toBe('');
    });

    test('does not stall on a long line of separators', () => {
        const started = performance.now();
        draw(quest('📜 ACTIVE', [`done: ${'; '.repeat(8000)}`]));
        draw(`[QUEST|📜 ACTIVE|Errand|Kris]\n${' '.repeat(20000)}x`);
        expect(performance.now() - started).toBeLessThan(2000);
    });
});
