import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { buildAgentScripts } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/build.js';
import { localizeDisplayLabel } from '../public/scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/display-labels.js';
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
const bond = bundles['tpl-relationship-tracker'];

const LANGUAGES = [
    ['German', { goal: 'Ziel', done: 'Erledigt', left: 'Offen', outcome: 'Ausgang', from: 'Auftraggeber:', active: 'Aktiv', finished: 'Abgeschlossen', failed: 'Gescheitert' }],
    ['Japanese', { goal: '目標', done: '完了', left: '残り', outcome: '結果', from: '依頼人：', active: '進行中', finished: '達成', failed: '失敗' }],
];
const [, german] = LANGUAGES[0];
const OWN_WORDS = ['Left at the harbour', 'Get it done from the left', 'Left the inn', 'Done with it', 'Active duty', 'Failed from the start'];
const quest = status => `[QUEST|${status}|Left at the harbour|Miruku]\ngoal: Get it done from the left\ndone: Left the inn; Done with it\nleft: Active duty\noutcome: Failed from the start\n[/QUEST]`;

// The plain words answer too, so a caption that fell back to them would be caught.
const translator = words => (english, key) => {
    const own = key.match(/^scoped\.regex_display\.quest_(.+)$/);
    return own ? words[own[1]] : `WRONG ${english}`;
};
const draw = (text, scripts, words) => applyRegexScriptList(text, scripts, AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true, localizeDisplay: words && translator(words) });
const seen = html => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '\n').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(code)).replace(/\s+/g, ' ').trim();

describe('Quest Log captions', () => {
    const previous = global.SillyTavern;

    beforeEach(() => {
        const applied = { quests: { templateId: 'tpl-quest-log', scripts: Object.fromEntries(themed.map(script => [script.id, { findRegex: script.findRegex, applied: script.replaceString }])) } };
        global.SillyTavern = {
            libs: { sha256: value => createHash('sha256').update(value).digest('hex') },
            getContext: () => ({ extensionSettings: { regexAgentThemes: { applied } } }),
        };
    });

    afterEach(() => {
        global.SillyTavern = previous;
    });

    describe.each(LANGUAGES)('in %s', (_name, words) => {
        test('the stock card is translated and the quest keeps its own words', () => {
            const text = seen(draw(quest('📜 ACTIVE'), stock, words));

            for (const id of ['done', 'left', 'outcome', 'active']) expect(text).toContain(words[id]);
            expect(text).toContain(`${words.from} Miruku`);
            for (const own of OWN_WORDS) expect(text).toContain(own);
            expect(text).not.toContain('WRONG');
        });

        test.each([['✅ FINISHED', 'finished'], ['❌ FAILED', 'failed']])('a quest that is %s says so', (status, id) => {
            expect(seen(draw(quest(status), stock, words))).toContain(words[id]);
        });

        test('a themed card is translated and the quest keeps its own words', () => {
            const text = seen(draw(quest('📜 ACTIVE'), themed, words));

            for (const id of ['goal', 'done', 'left', 'outcome']) expect(text).toContain(words[id]);
            for (const own of OWN_WORDS) expect(text).toContain(own);
            expect(text).not.toContain('WRONG');
        });
    });

    test('without a translation the card keeps its English', () => {
        const english = Object.fromEntries(Object.keys(german).map(id => [id, id[0].toUpperCase() + id.slice(1)]));

        expect(draw(quest('📜 ACTIVE'), stock, english)).toBe(draw(quest('📜 ACTIVE'), stock));
        expect(draw(quest('📜 ACTIVE'), themed, english)).toBe(draw(quest('📜 ACTIVE'), themed));
    });

    test('the same words on another card stay as they are', () => {
        for (const word of ['Goal', 'Done', 'Left', 'Outcome', 'From', 'Active', 'Finished', 'Failed']) {
            expect(localizeDisplayLabel(word, () => 'X', bond[0].id)).toBe(word);
            expect(localizeDisplayLabel(word, () => 'X', stock[0].id)).toBe('X');
        }

        const text = seen(draw('[METER|Left|Active|Done|Failed]\nroute: From\npath: Goal > Left > Done\nheart: Outcome\n[/METER]', bond, german));
        for (const word of ['Left', 'Active', 'Done', 'Failed', 'Goal']) expect(text).toContain(word);
        for (const word of Object.values(german)) expect(text).not.toContain(word);
    });

    test('a copy of the rule edited by hand stays English', () => {
        const edited = [{ ...stock[0], replaceString: `${stock[0].replaceString} ` }];

        expect(draw(quest('📜 ACTIVE'), edited, german)).toBe(draw(quest('📜 ACTIVE'), edited));
        expect(seen(draw(quest('📜 ACTIVE'), edited, german))).toContain('From Miruku');
    });
});
