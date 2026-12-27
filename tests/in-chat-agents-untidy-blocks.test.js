import fs from 'node:fs';
import { describe, expect, jest, test } from '@jest/globals';

await jest.unstable_mockModule('../public/scripts/utils.js', () => ({
    regexFromString: jest.fn(value => {
        const match = String(value ?? '').match(/^\/([\s\S]*)\/([a-z]*)$/i);
        return match ? new RegExp(match[1], match[2]) : new RegExp(String(value ?? ''));
    }),
    uuidv4: jest.fn(() => 'test-uuid'),
}));

const { AGENT_REGEX_PLACEMENT, applyRegexScriptList } = await import('../public/scripts/extensions/in-chat-agents/regex-scripts.js');

const templates = new URL('../public/scripts/extensions/in-chat-agents/templates/', import.meta.url);
const readJson = name => JSON.parse(fs.readFileSync(new URL(name, templates), 'utf8'));
const bundles = readJson('regex-bundles.json');
const skillChecks = readJson('cyoa-choices-skill-checks.json');
const scriptsFor = id => id === skillChecks.id ? skillChecks.regexScripts : bundles[id];

const START = 'Rain ticks against the glass.';
const END = 'Miruku sets the cup down and waits.';
const SAMPLES = [
    ['tpl-npc-profiles', 'major sheet', [
        '[NPC:MAJOR|Night porter]',
        'b: Night porter | 50s | Not stated | Harbour hotel porter',
        'a: Tall | Grey, cropped | Grey | Brown | Ink on one thumb | Navy coat',
        'p: Dry | Clipped | Patient, blunt, tired | Taps the key hook twice',
        'h: Works every rainy night | Wants the ledger back | Knows who took the key',
        'r: Owes a favour | Nods to Kris',
        '[/NPC]',
    ]],
    ['tpl-npc-profiles', 'support sheet', [
        '[NPC:SUPPORT|Night porter]',
        'b: Night porter | 50s | Not stated | Hotel porter',
        'a: Tall | Ink on one thumb | Navy coat',
        'p: Dry | Clipped | Patient',
        'h: Works every rainy night | Wants the ledger back',
        'r: Owes Kris a favour | None',
        '[/NPC]',
    ]],
    ['tpl-npc-profiles', 'minor sheet', [
        '[NPC:MINOR|Ferry clerk]',
        'b: Ferry clerk | 30s | Ticket desk',
        'a: Short, grey scarf',
        'p: Talks to the timetable',
        '[/NPC]',
    ]],
    ['tpl-npc-profiles', 'upgrade sheet', [
        '[NPC:UP|Ferry clerk|SUPPORT]',
        'b: Ferry clerk | 30s | Not stated | Ticket desk',
        'a: Short | Grey scarf | Ferry uniform',
        'p: Brisk | Fast | Curious',
        'h: Sold the last ticket | Wants an early night',
        'r: Knows Kris by sight | None',
        '[/NPC]',
    ]],
    ['tpl-relationship-tracker', 'relationship card', [
        '[METER|Ryuunosuke|Acquaintance|💛 SHIFTING|🌅 WARMING]',
        'route: 🌱 Slow Burn',
        'path: Noticed > Acquaintance > Familiar',
        'heart: Saves the seat by the window and calls it habit.',
        'trust: Would hand over the ledger, never the key.',
        'want: One honest answer about the harbour.',
        'guard: Keeps the harbour key in a closed fist.',
        'likes: black tea, blunt answers',
        'dislikes: being thanked twice',
        'tell: Straightens a cuff before changing the subject.',
        'unsaid: Stay until the tide turns.',
        'memory: This evening: one umbrella shared for six streets.',
        'date: a walk along the sea wall at dawn',
        'turn: The cup was already poured.',
        'next: a kept secret, returned unopened',
        '[/METER]',
    ]],
    ['tpl-quest-log', 'quest', [
        '[QUEST|📜 ACTIVE|Recover the harbour ledger|Miruku]',
        'goal: Bring the ledger back before the watch changes.',
        'done: Found the brass key',
        'left: Open the upper vault; Slip past the clerk',
        'outcome: pending',
        '[/QUEST]',
    ]],
    ['tpl-parallel-tracker', 'off-screen list', [
        '[PARALLEL|Multiple locations|regularities]',
        '- Makiri: mending a net by the stove',
        '- Ryuunosuke: counting keys twice',
        '- World/NPCs: the late ferry is delayed',
        '[/PARALLEL]',
    ]],
    ['tpl-parallel-tracker-extended', 'off-screen scenes', [
        '[OFFSCREEN|Harbour district|rising tension]',
        'Scene 1: Net loft - Makiri',
        'Makiri works the needle through the torn mesh by lamplight, counting knots in a whisper while the kettle ticks itself warm on the stove.',
        '',
        'Scene 2: Harbour tavern - Fran and the dockmaster',
        '\'You said Thursday,\' Fran says, and slides the empty glass back. The dockmaster wipes it twice. \'I said weather permitting.\'',
        '',
        'Scene 3: Ferry office - Ryuunosuke',
        'Ryuunosuke counts the keys on their hooks, stops at the gap, and counts again. \'Eleven,\' and nobody in the room to argue.',
        '[/OFFSCREEN]',
    ]],
    ['tpl-direction-menu', 'directions', [
        '[DIRECTIONS]',
        'A. The ferry finally docks with one passenger.',
        'B. Makiri finds the key is missing.',
        'C. The rain stops and the streets fill.',
        'D. Miruku asks for a favour.',
        '[/DIRECTIONS]',
    ]],
    ['tpl-cyoa-choices', 'choices', [
        '[CHOICES]',
        '1. Ask Miruku about the ledger',
        '2. Pocket the key',
        '3. Order more tea',
        '[/CHOICES]',
    ]],
    ['tpl-cyoa-choices-skill-checks', 'skill check choices', [
        '[CHOICES]',
        '1. **[Insight 61/100]** Read Miruku\'s silence',
        '2. **[Luck 7/100]** Guess the drawer',
        '3. **[Strength 4/100]** Force the door',
        '[/CHOICES]',
    ]],
    ['tpl-doors', 'doors', [
        '[DOORS]',
        '1. Knock on the green door',
        '2. Follow the wet footprints',
        '3. Wait for the bell',
        '[/DOORS]',
    ]],
    ['tpl-doors-fate-checks', 'doors', [
        '[DOORS]',
        '1. Knock on the green door',
        '2. Follow the wet footprints',
        '3. Wait for the bell',
        '[/DOORS]',
    ]],
    ['tpl-four-winds', 'winds', [
        '[WINDS]',
        'A. The ferry docks early.',
        'B. The key goes missing.',
        'C. The rain stops.',
        'D. The bell rings twice.',
        '[/WINDS]',
    ]],
    ['tpl-the-census', 'resident', [
        '[CENSUS:RESIDENT|Night porter]',
        'b: Night porter | 50s | Porter',
        'a: Tall, navy coat',
        's: Speaks in short lines',
        'p: Dry, patient',
        'h: Works every rainy night',
        'r: Owes Kris a favour',
        '[/CENSUS]',
    ]],
    ['tpl-the-census', 'lodger', [
        '[CENSUS:LODGER|Ferry clerk]',
        'b: Ferry clerk | 30s | Clerk',
        'a: Short, grey scarf',
        's: Quick',
        'p: Curious',
        'r: Knows Kris by sight',
        '[/CENSUS]',
    ]],
    ['tpl-the-census', 'passerby', [
        '[CENSUS:PASSERBY|Baker]',
        'b: Baker | 40s',
        'a: Flour on both sleeves',
        'p: Hums while counting',
        '[/CENSUS]',
    ]],
    ['tpl-the-census', 'promoted', [
        '[CENSUS:PROMOTED|Baker|LODGER]',
        'b: Baker | 40s',
        'a: Flour on both sleeves',
        's: Low voice',
        'p: Hums while counting',
        '[/CENSUS]',
    ]],
];
const UNTIDY = {
    'indented lines': lines => lines.map((line, index) => index ? `  ${line}` : line).join('\n'),
    'blank lines that hold spaces': lines => lines.join('\n  \n'),
    'spaces at line ends': lines => lines.join('  \n'),
};

const reply = block => `${START}\n\n${block}\n\n${END}`;
const words = html => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(/ (?=”)/g, '').trim();
const inChat = (id, text) => words(applyRegexScriptList(text, scriptsFor(id), AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true }));
const inPrompt = (id, text) => words(applyRegexScriptList(text, scriptsFor(id), AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isPrompt: true, depth: 5 }));

describe.each(SAMPLES)('%s: %s', (id, _name, lines) => {
    const tidy = reply(lines.join('\n'));

    test.each(Object.entries(UNTIDY))('%s give the same card and the same prompt as a tidy block', (_form, untidy) => {
        const card = inChat(id, tidy);
        expect(card).not.toMatch(/\[\/?[A-Z]+[|:\]]/);
        expect(card.startsWith(START)).toBe(true);
        expect(card.endsWith(END)).toBe(true);
        expect(inChat(id, reply(untidy(lines)))).toBe(card);
        expect(inPrompt(id, reply(untidy(lines)))).toBe(inPrompt(id, tidy));
    });
});

test('ordinary lists and paragraphs stay as they are', () => {
    const story = `${START}\n\n  1. Lock the door\n  2. Feed the cat\n\n  A. First bell\n  B. Second bell\n\n- Kris: tea, no sugar\n\n${END}`;
    for (const id of new Set(SAMPLES.map(([agent]) => agent))) {
        expect(applyRegexScriptList(story, scriptsFor(id), AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true })).toBe(story);
        expect(applyRegexScriptList(story, scriptsFor(id), AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isPrompt: true, depth: 5 })).toBe(story);
    }
});

describe('a quest without its closing tag', () => {
    const quest = SAMPLES.find(([id]) => id === 'tpl-quest-log')[2].join('\n');
    const open = quest.replace('\n[/QUEST]', '');
    const draw = text => applyRegexScriptList(text, scriptsFor('tpl-quest-log'), AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true });
    const outside = html => html.replace(/<details[\s\S]*?<\/details>/g, '').trim();
    const inside = html => (html.match(/<details[\s\S]*?<\/details>/g) ?? []).map(card => card.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ''));
    const texts = open.split('\n').slice(1).flatMap(line => line.replace(/^\w+: /, '').split(/;\s*/)).filter(text => !/^(?:none|pending)$/.test(text));

    test('keeps every line in its card, and leaves the story after it alone', () => {
        const html = draw(`${START}\n\n${open}\n\n${END}`);

        expect(inside(html)).toHaveLength(1);
        for (const text of texts) expect(inside(html)[0]).toContain(text);
        expect(outside(html).replace(/\s+/g, ' ')).toBe(`${START} ${END}`);
    });

    test('does not swallow the quest after it', () => {
        const html = draw(`${START}\n\n${open}\n\n${quest.replace('Recover the harbour ledger', 'Catch the night ferry')}`);

        expect(inside(html)).toHaveLength(2);
        for (const text of texts) expect(inside(html)[0]).toContain(text);
        expect(inside(html)[0]).not.toContain('Catch the night ferry');
        expect(outside(html)).toBe(START);
    });

    test('shows no loose tracker lines at any point once its title has arrived', () => {
        const title = quest.indexOf(']') + 1;
        for (let end = title; end <= quest.length - '[/QUEST]'.length; end++) {
            expect(outside(draw(`${START}\n\n${quest.slice(0, end)}`))).toBe(START);
        }
    });
});
