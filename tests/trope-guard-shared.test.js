import { describe, expect, test } from '@jest/globals';
import {
    buildTropeGuardRewriteMessages,
    getTropeGuardBanList,
    getTropeGuardBanPrompt,
    getTropeGuardCaughtNames,
    getTropeGuardLayers,
    getTropeGuardList,
    getTropeGuardPrompt,
    hasTropeGuardTag,
    isOpeningNoteCompanionAgent,
    isTropeGuardAgent,
    isTropeGuardAutoRewriteEnabled,
    isTropeGuardListEnabled,
    normalizeTropeGuardRewriteOutput,
    parseTropeGuardTags,
    parseTropeGuardVerdict,
    removeTropeGuardTag,
    setTropeGuardList,
    setTropeGuardLists,
    shouldRunTropeGuardRewrite,
    toggleTropeGuardTag,
    TROPE_GUARD_LIST_MAX_CHARS,
    TROPE_GUARD_PRESETS,
    TROPE_GUARD_TEMPLATE_ID,
} from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';

const character = { avatar: 'mira.png', chatId: 'one' };
const group = { groupId: 'g1', chatId: 'two' };

describe('Trope Guard identity', () => {
    test('recognises the template by id or source template', () => {
        expect(TROPE_GUARD_TEMPLATE_ID).toBe('tpl-trope-guard-companion');
        expect(isTropeGuardAgent({ sourceTemplateId: TROPE_GUARD_TEMPLATE_ID })).toBe(true);
        expect(isTropeGuardAgent({ id: TROPE_GUARD_TEMPLATE_ID })).toBe(true);
        expect(isTropeGuardAgent({ sourceTemplateId: 'tpl-plot-compass-companion' })).toBe(false);
        expect(isOpeningNoteCompanionAgent({ sourceTemplateId: TROPE_GUARD_TEMPLATE_ID })).toBe(true);
        expect(isOpeningNoteCompanionAgent({ sourceTemplateId: 'tpl-plot-compass-companion' })).toBe(true);
        expect(isOpeningNoteCompanionAgent({ sourceTemplateId: 'tpl-scene-tracker' })).toBe(false);
    });
});

describe('Trope Guard tags', () => {
    test('splits lines and semicolons, drops bullets and folds duplicates while keeping commas', () => {
        expect(parseTropeGuardTags('- Smirks, growls\n2. Wall pins; wall pins\n\n* Amnesia ;  ')).toEqual(['Smirks, growls', 'Wall pins', 'Amnesia']);
        expect(parseTropeGuardTags('')).toEqual([]);
        expect(hasTropeGuardTag('Amnesia\nWall pins', 'wall PINS')).toBe(true);
        expect(removeTropeGuardTag('Amnesia\nWall pins', 'amnesia')).toBe('Wall pins');
    });

    test('toggling a starter adds it once, removes it on the second press and reports a full list', () => {
        const added = toggleTropeGuardTag('Amnesia', TROPE_GUARD_PRESETS[0]);
        expect(added).toEqual({ value: `Amnesia\n${TROPE_GUARD_PRESETS[0]}`, added: true, removed: false, full: false });
        expect(toggleTropeGuardTag(added.value, TROPE_GUARD_PRESETS[0].toUpperCase())).toEqual({ value: 'Amnesia', added: false, removed: true, full: false });
        const crowded = Array.from({ length: 40 }, (_, index) => `${'x'.repeat(46)} ${index}`).join('\n');
        expect(crowded.length).toBeLessThanOrEqual(TROPE_GUARD_LIST_MAX_CHARS);
        expect(toggleTropeGuardTag(crowded, 'One more trope that will not fit')).toEqual(expect.objectContaining({ added: false, full: true }));
        expect(toggleTropeGuardTag('Amnesia', '   ').added).toBe(false);
    });

    test('ships distinct starters that pass the template phrasing rules', () => {
        expect(TROPE_GUARD_PRESETS.length).toBeGreaterThanOrEqual(10);
        expect(new Set(TROPE_GUARD_PRESETS.map(preset => preset.toLowerCase())).size).toBe(TROPE_GUARD_PRESETS.length);
        for (const preset of TROPE_GUARD_PRESETS) {
            expect(preset).not.toMatch(/\u2014|;|\n/);
            expect(preset).not.toMatch(/\b(?:shape|shapes|pressure|pressures|beat|beats)\b/i);
        }
        expect(TROPE_GUARD_PRESETS).toContain('Speaking or acting for {{user}}');
    });
});

describe('Trope Guard scopes', () => {
    test('stores global, character card and chat layers separately, with their own switches', () => {
        let settings = setTropeGuardLists({}, character, [
            { scope: 'global', tropes: 'Amnesia', enabled: true },
            { scope: 'character', tropes: 'Possessive smirking or growling', enabled: false },
            { scope: 'chat', tropes: 'Pet names for {{user}}', enabled: true },
        ], { autoRewrite: false });
        expect(settings.tropeGuardTropes).toBe('Amnesia');
        expect(settings.tropeGuardScopedTropes).toEqual({
            '["character","mira.png"]': 'Possessive smirking or growling',
            '["character","mira.png","one"]': 'Pet names for {{user}}',
        });
        expect(isTropeGuardListEnabled(settings, character, 'character')).toBe(false);
        expect(isTropeGuardAutoRewriteEnabled(settings)).toBe(false);
        expect(isTropeGuardAutoRewriteEnabled({})).toBe(true);

        // Another chat with the same card sees the card layer but not this chat's layer.
        expect(getTropeGuardList(settings, { avatar: 'mira.png', chatId: 'other' }, 'chat')).toBe('');
        expect(getTropeGuardList(settings, { avatar: 'mira.png', chatId: 'other' }, 'character')).toBe('Possessive smirking or growling');

        settings = setTropeGuardList(settings, character, 'chat', '');
        expect(settings.tropeGuardScopedTropes).not.toHaveProperty('["character","mira.png","one"]');
        expect(() => setTropeGuardList({}, {}, 'chat', 'x')).toThrow('Choose an active chat before using this trope scope.');
    });

    test('labels the middle layer for groups and resolves macros per layer', () => {
        const settings = setTropeGuardLists({}, group, [
            { scope: 'global', tropes: 'Speaking or acting for {{user}}', enabled: true },
            { scope: 'character', tropes: 'Jealous rivals', enabled: true },
            { scope: 'chat', tropes: '', enabled: true },
        ]);
        const resolve = value => value.replaceAll('{{user}}', 'Sam');
        expect(getTropeGuardLayers(settings, group, resolve)).toEqual([
            { scope: 'global', label: 'Global', tags: ['Speaking or acting for Sam'] },
            { scope: 'character', label: 'This group', tags: ['Jealous rivals'] },
        ]);
        expect(getTropeGuardLayers(settings, { avatar: 'mira.png', chatId: 'x' }).map(layer => layer.label)).toEqual(['Global']);
    });

    test('builds the companion list and the main prompt ban list, empty when nothing is active', () => {
        const settings = setTropeGuardLists({}, character, [
            { scope: 'global', tropes: 'Amnesia\nWall pins', enabled: true },
            { scope: 'character', tropes: 'wall pins\nPet names', enabled: true },
            { scope: 'chat', tropes: 'Deus ex machina rescue', enabled: false },
        ]);
        expect(getTropeGuardBanList(settings, character)).toEqual(['Amnesia', 'Wall pins', 'Pet names']);
        const prompt = getTropeGuardPrompt(settings, character);
        expect(prompt).toMatch(/^\[Trope Guard List\]\n\[Global\]\n- Amnesia\n- Wall pins\n\n\[This character card\]\n- wall pins\n- Pet names/);
        expect(prompt).toContain('**Verdict:**');
        expect(prompt).not.toContain('Deus ex machina');
        expect(getTropeGuardPrompt({}, character)).toContain('[Trope Guard List]\nnone set');
        const ban = getTropeGuardBanPrompt(settings, character);
        expect(ban).toMatch(/^\[Trope Guard - tropes to avoid\]\n/);
        expect(ban).toContain('- Amnesia\n- Wall pins\n- Pet names');
        expect(getTropeGuardBanPrompt({}, character)).toBe('');
        expect(`${prompt}\n${ban}`).not.toMatch(/\b(?:Do not|Don't|Never|Return only|Output only|strictly|LLM)\b/i);
    });
});

describe('Trope Guard verdicts and the rewrite pass', () => {
    test('reads the verdict and caught tropes across formatting variations', () => {
        expect(parseTropeGuardVerdict('**Verdict:** Slipped\n**Caught:** Wall pins; Possessive smirking.\n**At risk:** Amnesia')).toEqual({ verdict: 'slipped', caught: ['Wall pins', 'Possessive smirking'] });
        expect(parseTropeGuardVerdict('### Verdict: **Close**\nCaught: None\nAt risk: rivals')).toEqual({ verdict: 'close', caught: [] });
        expect(parseTropeGuardVerdict('- **Verdict**: Clear')).toEqual({ verdict: 'clear', caught: [] });
        expect(parseTropeGuardVerdict('**Verdict:** Slipped\n**Caught:**\n- Amnesia\n- Pet names\n**Fresh pivots:** x')).toEqual({ verdict: 'slipped', caught: ['Amnesia', 'Pet names'] });
        expect(parseTropeGuardVerdict('Just a thought.')).toEqual({ verdict: '', caught: [] });
    });

    test('names the caught tropes without the explanation after them', () => {
        const names = (text, banList) => getTropeGuardCaughtNames(parseTropeGuardVerdict(`**Verdict:** Slipped\n**Caught:** ${text}`).caught, banList);
        const long = 'Responses place in every single plot point \u2014 the opening turn tries to trigger the entire setup at once: Darvish\'s audit; Alhaitham\'s "burnt oil" jab and the fake "Friday, 9:00 PM \u2014 Grand Conservatory" note (with the narration); Kaveh bringing salmon, triggering both "Don\'t call me cute" and "I\'m normal".';

        expect(names(long, ['Amnesia', 'Responses place in every single plot point'])).toEqual(['Responses place in every single plot point']);
        expect(names(long)).toEqual(['Responses place in every single plot point']);
        expect(names('Wall pins: "against the wall"; possessive growling (he growls)', ['Possessive growling', 'Wall pins'])).toEqual(['Wall pins', 'Possessive growling']);
        expect(names('Amnesia, wall pins and Pet names', ['Amnesia', 'Wall pins', 'Pet names'])).toEqual(['Amnesia', 'Wall pins', 'Pet names']);
        expect(names('Love triangle with a rival - the duel', ['Love', 'Love triangle'])).toEqual(['Love triangle']);
        expect(names('Lovely weather - sunshine', ['Love'])).toEqual(['Lovely weather']);
        expect(names('Amnesia; Wall pins - he pins her; "Slow-burn" rivals - they glare')).toEqual(['Amnesia', 'Wall pins']);
        expect(names('Amnesia \u2014 he forgets: "who?"; pins her by the door (no way out); and blocks the path')).toEqual(['Amnesia']);
        expect(names('Amnesia - he forgets; Wall pins - he pins her')).toEqual(['Amnesia', 'Wall pins']);
        expect(names('"Amnesia"; Slow-burn rivals')).toEqual(['Amnesia', 'Slow-burn rivals']);
        expect(names('x'.repeat(120))).toEqual([]);
        expect(names('None', ['Amnesia'])).toEqual([]);
    });

    test('allows one rewrite per reply, only for a finished Slipped note with the switch on', () => {
        const slipped = { status: 'done', content: '**Verdict:** Slipped\n**Caught:** Amnesia' };
        expect(shouldRunTropeGuardRewrite(slipped, {})).toBe(true);
        expect(shouldRunTropeGuardRewrite(slipped, { tropeGuardAutoRewrite: false })).toBe(false);
        expect(shouldRunTropeGuardRewrite({ ...slipped, tropeGuardRewrite: { status: 'rewritten' } }, {})).toBe(false);
        expect(shouldRunTropeGuardRewrite({ ...slipped, tropeGuardRewrite: { status: 'failed' } }, {})).toBe(false);
        expect(shouldRunTropeGuardRewrite({ ...slipped, status: 'error' }, {})).toBe(false);
        expect(shouldRunTropeGuardRewrite({ status: 'done', content: '**Verdict:** Close' }, {})).toBe(false);
        expect(shouldRunTropeGuardRewrite(null, {})).toBe(false);
    });

    test('builds a targeted rewrite request and cleans the reply', () => {
        const [system, user] = buildTropeGuardRewriteMessages({ text: 'She pins him to the wall.', caught: ['Wall pins'], banList: ['Wall pins', 'Amnesia'], note: '**Verdict:** Slipped', assistantName: 'Mira' });
        expect(system.role).toBe('system');
        expect(system.content).toContain('[Tropes to remove from this reply]\n- Wall pins');
        expect(system.content).toContain('[Full list to keep out]\n- Wall pins\n- Amnesia');
        expect(system.content).toContain('Keep the plot events');
        expect(user.content).toContain('Character speaking: Mira');
        expect(user.content).toContain('<assistant_response>\nShe pins him to the wall.\n</assistant_response>');
        expect(buildTropeGuardRewriteMessages({ text: 'x', banList: ['Amnesia'] })[0].content).toContain('[Tropes to remove from this reply]\n- Amnesia');
        expect(normalizeTropeGuardRewriteOutput('```markdown\nShe steps back.\n```')).toBe('She steps back.');
        expect(normalizeTropeGuardRewriteOutput('<assistant_response>\nShe steps back.\n</assistant_response>')).toBe('She steps back.');
        expect(normalizeTropeGuardRewriteOutput('   ')).toBe('');
    });
});
