import { createHash } from 'node:crypto';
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
const { updateRetiredFindPatterns, updateRetiredReplacements } = await import('../public/scripts/extensions/in-chat-agents/retired-regex-patterns.js');

const CERTIFICATE_ID = 'fb09f6d3-e5bf-4aec-8166-07f3f33aaeaa';
const bundles = JSON.parse(fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/regex-bundles.json', import.meta.url), 'utf8'));
const indexSource = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/index.js', import.meta.url), 'utf8');
const retiredSource = fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/retired-regex-patterns.js', import.meta.url), 'utf8');
const certificate = bundles['tpl-small-miracles'].find(script => script.id === CERTIFICATE_ID);
const retiredCertificate = String.raw`/\[CERT\|([^\]\n\r|]+)\|([^\]\n\r|]+)\|([^\]\n\r|]+)\][ \t]*\r?\n?[ \t]*(?:stamp:[ \t]*)?((?:(?!\[\/|\[[A-Z])[^\n\r])*)(?:\s*\[\/CERT\])?/g`;
const findBundledScript = id => Object.values(bundles).flat().find(script => script.id === id);

function render(text, script) {
    return applyRegexScriptList(text, [script], AGENT_REGEX_PLACEMENT.AI_OUTPUT, { isMarkdown: true });
}

describe('Miracle Certificate rule', () => {
    const twoFields = '[CERT|The One-Knuckle De-escalation|🎪 IRREGULAR OCCURRENCE]\nstamp: Re: Incident Report 44-C/Seven\n[/CERT]';
    const threeFields = '[CERT|First Door|MINOR|Section 3]\nstamp: sealed\n[/CERT]';

    test('draws certificates whose header leaves out the citation', () => {
        for (const sample of [twoFields, threeFields]) {
            const html = render(sample, certificate);
            expect(html).not.toContain('[CERT');
            expect(html).not.toContain('[/CERT]');
        }
        expect(render(twoFields, certificate)).toContain('The One-Knuckle De-escalation');
        expect(render(twoFields, certificate)).toContain('Re: Incident Report 44-C/Seven');
    });

    test('the retired pattern is the one that left two-field certificates as raw text', () => {
        expect(retiredSource).toContain(retiredCertificate);
        expect(render(twoFields, { ...certificate, findRegex: retiredCertificate })).toContain('[CERT|');
    });
});

describe('updateRetiredFindPatterns', () => {
    test('gives an unedited retired pattern the bundled one and keeps a themed replacement', () => {
        const saved = [
            { id: CERTIFICATE_ID, scriptName: 'Liminal: Miracle Certificate', findRegex: retiredCertificate, replaceString: '<div class="themed">$1</div>' },
            { id: 'other', findRegex: '/x/g', replaceString: 'y' },
        ];

        const updated = updateRetiredFindPatterns(saved, findBundledScript);

        expect(updated[0]).toEqual({ ...saved[0], findRegex: certificate.findRegex });
        expect(updated[1]).toBe(saved[1]);
        expect(saved[0].findRegex).toBe(retiredCertificate);
    });

    test('leaves edited and current patterns alone', () => {
        expect(updateRetiredFindPatterns([{ id: CERTIFICATE_ID, findRegex: `${retiredCertificate}i` }], findBundledScript)).toBeNull();
        expect(updateRetiredFindPatterns([{ ...certificate }], findBundledScript)).toBeNull();
        expect(updateRetiredFindPatterns(undefined, findBundledScript)).toBeNull();
        expect(updateRetiredFindPatterns([{ findRegex: retiredCertificate }], () => null)).toBeNull();
    });

    test('runs for every saved agent at start-up, locked or not, in one library write', () => {
        const start = indexSource.indexOf('async function migrateRetiredRegexFindPatternsToSavedAgents()');
        const body = indexSource.slice(start, indexSource.indexOf('\n}\n', start));
        const initialisation = indexSource.slice(indexSource.indexOf('async function finishAgentLibraryInitialization()'), indexSource.indexOf('async function retryAgentSetupLoading'));

        expect(body).toContain('updateRetiredFindPatterns(agent.regexScripts, findBundledScript)');
        expect(body).toContain('await saveAgentBatch(changes, \'Retired regex patterns\');');
        expect(body).not.toContain('shouldSkipBundledTemplateMigrations');
        expect(initialisation).toContain('await migrateRetiredRegexFindPatternsToSavedAgents()');
    });
});

describe('updateRetiredReplacements', () => {
    const BOND_ID = 'c81e4b95-2d7a-4a60-8f3c-7b9e0d6a4c22';
    const bond = bundles['tpl-relationship-tracker'].find(script => script.id === BOND_ID);
    // The Relationship Bond card before its route steps wrapped between words.
    const splitBond = bond.replaceString
        .replace('display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:10.5px', 'display:flex;align-items:center;gap:4px;font-size:10.5px')
        .replaceAll('min-width:auto;max-width:100%;box-sizing:border-box;padding:6px 6px;border-radius:999px;text-align:center;overflow-wrap:break-word', 'min-width:0;padding:6px 6px;border-radius:999px;text-align:center;overflow-wrap:anywhere');
    // The Relationship Bond card before its header wrapped the status pill on narrow cards.
    const retiredBond = splitBond
        .replace('display:flex;flex-wrap:wrap;align-items:center', 'display:flex;align-items:center')
        .replace('flex:1 1 0;min-width:min(7em,100%);line-height:1.4', 'flex:1;min-width:0;line-height:1.4')
        .replace('color:#d6b8ff;margin-left:auto', 'color:#d6b8ff;white-space:nowrap');

    test('the bundled bond header wraps instead of squeezing the name', () => {
        const summary = bond.replaceString.match(/<summary[\s\S]*?<\/summary>/)[0];
        expect(summary).toContain('flex-wrap:wrap');
        expect(summary).toContain('min-width:min(7em,100%)');
        expect(summary).not.toContain('nowrap');
        expect(retiredBond).not.toBe(bond.replaceString);
    });

    test.each([['narrow header', retiredBond], ['split route steps', splitBond]])('gives an unedited retired bond card (%s) the bundled markup, whatever the saved script id', (_name, card) => {
        const saved = [
            { id: 'saved-copy', scriptName: 'Replace Relationship Bond', findRegex: bond.findRegex, replaceString: card },
            { id: 'other', findRegex: '/x/g', replaceString: 'y' },
        ];

        const updated = updateRetiredReplacements(saved, findBundledScript);

        expect(updated[0]).toEqual({ ...saved[0], replaceString: bond.replaceString });
        expect(updated[1]).toBe(saved[1]);
        expect(saved[0].replaceString).toBe(card);
    });

    test('leaves restyled, themed and current replacements alone', () => {
        expect(updateRetiredReplacements([{ id: BOND_ID, replaceString: `${retiredBond} ` }], findBundledScript)).toBeNull();
        expect(updateRetiredReplacements([{ id: BOND_ID, replaceString: '<details data-rat="x@1">$2</details>' }], findBundledScript)).toBeNull();
        expect(updateRetiredReplacements([{ ...bond }], findBundledScript)).toBeNull();
        expect(updateRetiredReplacements([{ id: BOND_ID }], findBundledScript)).toBeNull();
        expect(updateRetiredReplacements(undefined, findBundledScript)).toBeNull();
        expect(updateRetiredReplacements([{ replaceString: retiredBond }], () => null)).toBeNull();
    });

    test('runs for every saved agent at start-up, locked or not, in one library write', () => {
        const start = indexSource.indexOf('async function migrateRetiredRegexReplacementsToSavedAgents()');
        const body = indexSource.slice(start, indexSource.indexOf('\n}\n', start));
        const initialisation = indexSource.slice(indexSource.indexOf('async function finishAgentLibraryInitialization()'), indexSource.indexOf('async function retryAgentSetupLoading'));

        expect(start).toBeGreaterThan(-1);
        expect(body).toContain('updateRetiredReplacements(agent.regexScripts, findBundledScript)');
        expect(body).toContain('await saveAgentBatch(changes, \'Retired regex replacements\');');
        expect(body).not.toContain('shouldSkipBundledTemplateMigrations');
        expect(initialisation).toContain('await migrateRetiredRegexReplacementsToSavedAgents()');
    });
});

describe('Quest Log card', () => {
    const quest = bundles['tpl-quest-log'][0];
    // Every card shipped so far, and two of them as Obsidian Ink drew them.
    const earlier = JSON.parse(fs.readFileSync(new URL('./fixtures/quest-log-earlier-cards.json', import.meta.url), 'utf8'));
    const { ribbon, wrapping } = earlier;

    test.each([
        'first', 'wrapping', 'ribbon',
    ])('an unedited saved copy of the %s card takes the new pattern and card', name => {
        const { findRegex, replaceString } = earlier[name];
        const saved = [{ id: 'saved-copy', scriptName: 'Replace Quest Log', findRegex, replaceString }];
        const found = updateRetiredFindPatterns(saved, findBundledScript);
        const updated = updateRetiredReplacements(found, findBundledScript);

        expect(updated).toEqual([{ ...saved[0], findRegex: quest.findRegex, replaceString: quest.replaceString }]);
    });

    test.each([
        'first', 'wrapping', 'ribbon',
    ])('a renewed copy of the %s card shows its captions in the reader\'s language', name => {
        const { findRegex, replaceString } = earlier[name];
        const saved = [{ ...quest, findRegex, replaceString }];
        const [renewed] = updateRetiredReplacements(updateRetiredFindPatterns(saved, findBundledScript), findBundledScript);
        const text = '[QUEST|📜 ACTIVE|Feed the cat|Kris]\ngoal: Bring a fish.\ndone: Found a net\nleft: Find a fish\noutcome: Kris rows.\n[/QUEST]';
        const draw = script => applyRegexScriptList(text, [script], AGENT_REGEX_PLACEMENT.AI_OUTPUT, {
            isMarkdown: true, localizeDisplay: (_english, key) => key.replace('scoped.regex_display.quest_', 'translated '),
        });
        const previous = global.SillyTavern;
        global.SillyTavern = { libs: { sha256: value => createHash('sha256').update(value).digest('hex') } };
        try {
            for (const word of ['done', 'left', 'outcome', 'from', 'active']) {
                expect(draw(renewed)).toContain(`translated ${word}`);
                expect(draw(saved[0])).not.toContain(`translated ${word}`);
            }
        } finally {
            global.SillyTavern = previous;
        }
    });

    test('a copy with its own pattern keeps the card that pattern can fill', () => {
        const edited = [{ id: quest.id, findRegex: wrapping.findRegex.replace('QUEST', 'JOB'), replaceString: wrapping.replaceString }];

        expect(updateRetiredFindPatterns(edited, findBundledScript)).toBeNull();
        expect(updateRetiredReplacements(edited, findBundledScript)).toBeNull();
    });

    test('a restyled ribbon card still gets each objective from its old slots', () => {
        const restyled = [{ id: quest.id, findRegex: ribbon.findRegex, replaceString: '<b>$2</b>$5|$6|$7|$15|$16|$24' }];
        const [updated] = updateRetiredFindPatterns(restyled, findBundledScript);

        expect(updateRetiredReplacements([updated], findBundledScript)).toBeNull();
        expect(render('[QUEST|📜 ACTIVE|Feed the cat|Kris]\ngoal: Bring a fish.\ndone: Found a net; Found a boat\nleft: Find a fish; Row back\noutcome: Kris rows.\n[/QUEST]', updated))
            .toBe('<b>Feed the cat</b>Bring a fish.|Found a net|Found a boat|Find a fish|Row back|Kris rows.');
    });

    test('a restyled copy keeps its card and still gets the whole block', () => {
        const restyled = [{ id: quest.id, findRegex: wrapping.findRegex, replaceString: '<b>$2</b><p>$4</p>' }];
        const [updated] = updateRetiredFindPatterns(restyled, findBundledScript);

        expect(updateRetiredReplacements([updated], findBundledScript)).toBeNull();
        expect(render('[QUEST|📜 ACTIVE|Feed the cat|Kris]\ngoal: Bring a fish.\ndone: none\nleft: Find a fish\noutcome: pending\n[/QUEST]', updated))
            .toBe('<b>Feed the cat</b><p>goal: Bring a fish.\ndone: none\nleft: Find a fish\noutcome: pending</p>');
    });

    test('the new look leaves the agent at version 1', () => {
        const [agent] = JSON.parse(fs.readFileSync(new URL('../public/scripts/extensions/in-chat-agents/templates/index.json', import.meta.url), 'utf8')).filter(item => item.id === 'tpl-quest-log');
        expect(agent.version).toBe(1);
    });

    test('an edited copy keeps its own', () => {
        const edited = [{ id: quest.id, findRegex: `${earlier.first.findRegex}i`, replaceString: earlier.first.replaceString.replace('#ffb86c', '#00ffcc') }];

        expect(updateRetiredFindPatterns(edited, findBundledScript)).toBeNull();
        expect(updateRetiredReplacements(edited, findBundledScript)).toBeNull();
    });
});
