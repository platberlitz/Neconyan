import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

const base = '../public/scripts/extensions/third-party/sillytavern-character-colors/src';
const sourceDir = path.resolve(process.cwd(), '../public/scripts/extensions/third-party/sillytavern-character-colors/src');

const AMBER = '#d99a1e';
const TEAL = '#1aa39a';
const DUAL_RED = '#c0392b';

function soloCard(name, avatar, extra = {}) {
    return { name, avatar, data: { extensions: {}, ...(extra.data || {}) }, ...extra.top };
}

function dualCard(cast) {
    return {
        name: 'Kaveh & Alhaitham',
        avatar: 'Kaveh & Alhaitham.png',
        data: { extensions: { neconyan_cast: { version: 1, members: cast } } },
    };
}

const DEFAULT_CAST = [
    { name: 'Kaveh', avatar: 'Kaveh.png' },
    { name: 'Alhaitham', avatar: 'Alhaitham.png', aliases: ['Haitham'] },
];

function colorEntry(name, color, extra = {}) {
    return { name, color, baseColor: color, aliases: [], locked: false, keep: true, ...extra };
}

describe('cast colour planning (pure)', () => {
    let cast;

    beforeEach(async () => {
        jest.resetModules();
        cast = await import(`${base}/cast-colors.js`);
    });

    afterEach(() => {
        cast.setCastSpeakerResolver(null);
    });

    function library() {
        const kaveh = soloCard('Kaveh', 'Kaveh.png');
        const alhaitham = soloCard('Alhaitham', 'Alhaitham.png');
        const dual = dualCard(DEFAULT_CAST);
        return { kaveh, alhaitham, dual, characters: [kaveh, alhaitham, dual] };
    }

    test('reads the solo card bucket under its sanitised avatar key first', () => {
        const { dual, characters } = library();
        const colorStore = {
            'dc_char_Kaveh.png': { colors: { kaveh: colorEntry('Kaveh', AMBER, { font: 'Lora' }) } },
            'dc_char_Alhaitham.png': { colors: { alhaitham: colorEntry('Alhaitham', TEAL) } },
            dc_global: { colors: { kaveh: colorEntry('Kaveh', '#000000') } },
        };
        const plan = cast.planCastColorSync({ character: dual, characters, colorStore, registry: {}, mode: 'seed' });
        expect(plan.map(item => [item.member.name, item.action, item.source, item.fields.color])).toEqual([
            ['Kaveh', 'create', 'solo-storage', AMBER],
            ['Alhaitham', 'create', 'solo-storage', TEAL],
        ]);
        expect(plan[0].fields.font).toBe('Lora');
        expect(plan[1].aliases).toEqual(['Haitham']);
    });

    test('falls back to colours saved in the solo card file, then the account-wide table', () => {
        const { dual, kaveh, characters } = library();
        kaveh.data.extensions.dialogueColors = { version: 10, colors: { kaveh: colorEntry('Kaveh', AMBER) } };
        const colorStore = { dc_global: { colors: { alhaitham: colorEntry('Alhaitham', TEAL) } } };
        const readCardColors = jest.fn(payload => payload.colors);
        const plan = cast.planCastColorSync({ character: dual, characters, colorStore, registry: {}, readCardColors });
        expect(plan.map(item => [item.member.name, item.source, item.fields.color])).toEqual([
            ['Kaveh', 'solo-card', AMBER],
            ['Alhaitham', 'global', TEAL],
        ]);
        expect(readCardColors).toHaveBeenCalledWith(kaveh.data.extensions.dialogueColors);
    });

    test('matches the solo colour under the solo nickname or a member alias', () => {
        const { dual, characters } = library();
        const colorStore = {
            'dc_char_Alhaitham.png': { colors: { haitham: colorEntry('Haitham', TEAL) } },
        };
        const plan = cast.planCastColorSync({ character: dual, characters, colorStore });
        expect(plan[1]).toMatchObject({ action: 'create', source: 'solo-storage', fields: { color: TEAL } });

        const kaveh = soloCard('Kaveh Mahamat', 'Kaveh.png', { data: { nickname: 'Kav', extensions: {} } });
        const nicknameStore = { 'dc_char_Kaveh.png': { colors: { kav: colorEntry('Kav', AMBER) } } };
        expect(cast.getCastMemberColorNames(DEFAULT_CAST[0], kaveh)).toEqual(['Kaveh Mahamat', 'Kav', 'Kaveh']);
        const nicknamePlan = cast.planCastColorSync({ character: dualCard([DEFAULT_CAST[0]]), characters: [kaveh], colorStore: nicknameStore });
        expect(nicknamePlan[0]).toMatchObject({ action: 'create', fields: { color: AMBER } });
    });

    test('keeps colours the dual card already saved when seeding', () => {
        const { dual, characters } = library();
        const colorStore = { 'dc_char_Kaveh.png': { colors: { kaveh: colorEntry('Kaveh', AMBER) } } };
        const registry = { kaveh: colorEntry('Kaveh', DUAL_RED) };
        const plan = cast.planCastColorSync({ character: dual, characters, colorStore, registry, mode: 'seed' });
        expect(plan[0]).toMatchObject({ action: 'keep', key: 'kaveh' });
        expect(plan[0].fields).toBeUndefined();
    });

    test('refresh updates members whose solo has a colour and skips the rest', () => {
        const { dual, characters } = library();
        const colorStore = { 'dc_char_Kaveh.png': { colors: { kaveh: colorEntry('Kaveh', AMBER) } } };
        const registry = { kaveh: colorEntry('Kaveh', DUAL_RED), alhaitham: colorEntry('Alhaitham', '#445566') };
        const plan = cast.planCastColorSync({ character: dual, characters, colorStore, registry, mode: 'refresh' });
        expect(plan.map(item => [item.member.name, item.action, item.reason])).toEqual([
            ['Kaveh', 'update', undefined],
            ['Alhaitham', 'keep', 'no-colour'],
        ]);
    });

    test('unlinked or deleted solo cards leave the member to the automatic colour', () => {
        const dual = dualCard([{ name: 'Kaveh', avatar: 'Kaveh.png' }, { name: 'Nahida', avatar: null }]);
        const colorStore = {
            'dc_char_Kaveh.png': { colors: { kaveh: colorEntry('Kaveh', AMBER) } },
            dc_global: { colors: { nahida: colorEntry('Nahida', TEAL) } },
        };
        const plan = cast.planCastColorSync({ character: dual, characters: [dual], colorStore });
        expect(plan.map(item => [item.member.name, item.action, item.reason])).toEqual([
            ['Kaveh', 'skip', 'unlinked'],
            ['Nahida', 'skip', 'unlinked'],
        ]);
    });

    test('never reads the dual card itself as a solo card', () => {
        const dual = dualCard([{ name: 'Kaveh', avatar: 'Kaveh & Alhaitham.png' }]);
        const colorStore = { 'dc_char_Kaveh_Alhaitham.png': { colors: { kaveh: colorEntry('Kaveh', DUAL_RED) } } };
        const plan = cast.planCastColorSync({ character: dual, characters: [dual, { ...dual }], colorStore });
        expect(plan.every(item => item.action === 'skip')).toBe(true);
    });

    test('ordinary cards have no plan', () => {
        const { kaveh, characters } = library();
        expect(cast.planCastColorSync({ character: kaveh, characters, colorStore: {} })).toEqual([]);
    });

    test('ignores table entries without a usable colour', () => {
        const colors = { kaveh: { name: 'Kaveh', color: '' }, other: colorEntry('Other', TEAL, { aliases: ['Kaveh'] }) };
        expect(cast.findColorEntryByNames(colors, ['Kaveh'])).toBeNull();
        expect(cast.findColorEntryByNames({ a: colorEntry('A', TEAL, { aliases: ['X'] }), b: colorEntry('B', AMBER, { aliases: ['X'] }) }, ['X'])).toBeNull();
    });

    test('new aliases never take a name another entry owns', () => {
        const registry = { kaveh: colorEntry('Kaveh', AMBER), haitham: colorEntry('Haitham', '#123456') };
        expect(cast.getMissingCastAliases(registry, 'kaveh', DEFAULT_CAST[1])).toEqual(['Alhaitham']);
        expect(cast.getNewMemberAliases({}, DEFAULT_CAST[1], ['Al-Haitham'])).toEqual(['Haitham', 'Al-Haitham']);
    });

    test('speaker matching accepts member names, aliases and solo names but not loose words', () => {
        const { dual, characters } = library();
        expect(cast.matchCastSpeaker(dual, 'Haitham', characters)?.name).toBe('Alhaitham');
        expect(cast.matchCastSpeaker(dual, 'kaveh', characters)?.name).toBe('Kaveh');
        expect(cast.matchCastSpeaker(dual, 'Kaveh the architect', characters)).toBeNull();
        expect(cast.matchCastSpeaker(dual, 'Tighnari', characters)).toBeNull();
    });

    test('shallow solo cards without a saved table are read before any fallback', () => {
        const { dual } = library();
        const kaveh = soloCard('Kaveh', 'Kaveh.png', { top: { shallow: true } });
        const alhaitham = soloCard('Alhaitham', 'Alhaitham.png', { top: { shallow: true } });
        const characters = [kaveh, alhaitham, dual];
        const colorStore = {
            'dc_char_Kaveh.png': { colors: { kaveh: colorEntry('Kaveh', AMBER) } },
            dc_global: { colors: { alhaitham: colorEntry('Alhaitham', '#000000') } },
        };
        expect(cast.getSoloCardsToLoad({ character: dual, characters, colorStore })).toEqual(['Alhaitham.png']);
        expect(cast.getSoloCardsToLoad({ character: dual, characters, colorStore, skipMember: member => member.name === 'Alhaitham' })).toEqual([]);

        const plan = cast.planCastColorSync({ character: dual, characters, colorStore, pendingAvatars: new Set(['Alhaitham.png']) });
        expect(plan.map(item => [item.member.name, item.action, item.reason])).toEqual([
            ['Kaveh', 'create', undefined],
            ['Alhaitham', 'skip', 'loading'],
        ]);
    });

    test('group members take their own card colour, then their cast members', () => {
        const { kaveh, alhaitham, dual } = library();
        const tighnari = soloCard('Tighnari', 'Tighnari.png', { data: { nickname: 'Nari', extensions: {} } });
        const characters = [kaveh, alhaitham, dual, tighnari];
        const group = { id: 'g1', members: ['Tighnari.png', 'Kaveh & Alhaitham.png', 'Missing.png', 'Tighnari.png'] };
        const members = cast.getGroupColorMembers(group, characters);
        expect(members.map(({ member, sources }) => [member.name, member.aliases, sources.map(source => source.card.avatar)])).toEqual([
            ['Tighnari', ['Nari'], ['Tighnari.png']],
            ['Kaveh & Alhaitham', undefined, ['Kaveh & Alhaitham.png']],
            ['Kaveh', undefined, ['Kaveh & Alhaitham.png', 'Kaveh.png']],
            ['Alhaitham', ['Haitham'], ['Kaveh & Alhaitham.png', 'Alhaitham.png']],
        ]);

        const colorStore = {
            'dc_char_Tighnari.png': { colors: { nari: colorEntry('Nari', TEAL, { style: 'bold' }) } },
            'dc_char_Kaveh & Alhaitham.png': { colors: { kaveh: colorEntry('Kaveh', DUAL_RED) } },
            'dc_char_Kaveh.png': { colors: { kaveh: colorEntry('Kaveh', AMBER) } },
            'dc_char_Alhaitham.png': { colors: { alhaitham: colorEntry('Alhaitham', '#445566') } },
        };
        const registry = { alhaitham: colorEntry('Alhaitham', '#999999') };
        const plan = cast.planCastColorSync({ members, colorStore, registry, mode: 'refresh' });
        expect(plan.map(item => [item.member.name, item.action, item.fields?.color, item.reason])).toEqual([
            ['Tighnari', 'create', TEAL, undefined],
            ['Kaveh & Alhaitham', 'skip', undefined, 'no-colour'],
            ['Kaveh', 'create', DUAL_RED, undefined],
            ['Alhaitham', 'update', '#445566', undefined],
        ]);
        expect(plan[0].fields.style).toBe('bold');
        expect(cast.planCastColorSync({ members, colorStore, registry, mode: 'seed' })[3]).toMatchObject({ action: 'keep', key: 'alhaitham' });
    });

    test('a cast member another member already brings stays with the first one', () => {
        const { kaveh, dual } = library();
        const members = cast.getGroupColorMembers({ members: ['Kaveh.png', 'Kaveh & Alhaitham.png'] }, [kaveh, dual]);
        expect(members.map(({ member }) => member.name)).toEqual(['Kaveh', 'Kaveh & Alhaitham', 'Alhaitham']);
        expect(cast.getGroupColorMembers(null, [kaveh])).toEqual([]);
    });

    test('group speaker matching prefers a member name, then one alias owner', () => {
        const { kaveh, alhaitham, dual } = library();
        const tighnari = soloCard('Tighnari', 'Tighnari.png', { data: { nickname: 'Nari', extensions: {} } });
        const members = cast.getGroupColorMembers({ members: ['Tighnari.png', 'Kaveh & Alhaitham.png'] }, [kaveh, alhaitham, dual, tighnari]);
        expect(cast.matchColorMember(members, 'nari')?.member.name).toBe('Tighnari');
        expect(cast.matchColorMember(members, 'Haitham')?.member.name).toBe('Alhaitham');
        expect(cast.matchColorMember(members, 'Kaveh & Alhaitham')?.member.name).toBe('Kaveh & Alhaitham');
        expect(cast.matchColorMember(members, 'Collei')).toBeNull();
        expect(cast.matchColorMember(members, '')).toBeNull();
    });

    test('shallow group member cards are read unless their own table has the colour', () => {
        const tighnari = soloCard('Tighnari', 'Tighnari.png', { top: { shallow: true } });
        const collei = soloCard('Collei', 'Collei.png', { top: { shallow: true } });
        const members = cast.getGroupColorMembers({ members: ['Tighnari.png', 'Collei.png'] }, [tighnari, collei]);
        const colorStore = { 'dc_char_Tighnari.png': { colors: { tighnari: colorEntry('Tighnari', TEAL) } } };
        expect(cast.getSoloCardsToLoad({ members, colorStore })).toEqual(['Collei.png']);
    });

    test('the speaker resolver hook is optional and contained', () => {
        expect(cast.resolveCastSpeaker('Haitham', TEAL)).toBeNull();
        cast.setCastSpeakerResolver(() => {
            throw new Error('boom');
        });
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(cast.resolveCastSpeaker('Haitham', TEAL)).toBeNull();
        warn.mockRestore();
    });
});

describe('cast colour sync (runtime)', () => {
    let context;
    let colorStore;
    let mocks;
    let state;
    let sync;
    let cast;

    beforeEach(async () => {
        jest.resetModules();
        context = { characters: [], characterId: undefined, groupId: null };
        colorStore = {};
        mocks = {
            clearSpeakerRegexCache: jest.fn(),
            saveHistory: jest.fn(),
            applyLiveColorChangesFromSnapshot: jest.fn(),
            captureEffectiveColorSnapshot: jest.fn(() => ({ snapshot: true })),
            repaintDomAfterCharacterDataChange: jest.fn(),
            injectPrompt: jest.fn(),
            saveData: jest.fn(),
        };
        const buildCharacterEntry = jest.fn((name, options = {}) => ({
            key: name.toLowerCase(),
            remapped: false,
            entry: {
                name,
                color: options.color || '#888888',
                baseColor: options.color || '#888888',
                aliases: options.aliases || [],
                style: options.style ?? null,
                font: options.font ?? null,
                gradient: options.gradient ?? null,
                gradientGenerator: options.gradientGenerator ?? null,
                locked: !!options.locked,
                keep: !!options.keep,
                dialogueCount: options.dialogueCount ?? 0,
            },
        }));
        mocks.buildCharacterEntry = buildCharacterEntry;

        jest.unstable_mockModule(`${base}/attribution.js`, () => ({ clearSpeakerRegexCache: mocks.clearSpeakerRegexCache }));
        jest.unstable_mockModule(`${base}/history.js`, () => ({ saveHistory: mocks.saveHistory }));
        jest.unstable_mockModule(`${base}/live-colors.js`, () => ({
            applyLiveColorChangesFromSnapshot: mocks.applyLiveColorChangesFromSnapshot,
            captureEffectiveColorSnapshot: mocks.captureEffectiveColorSnapshot,
            repaintDomAfterCharacterDataChange: mocks.repaintDomAfterCharacterDataChange,
        }));
        jest.unstable_mockModule(`${base}/palettes.js`, () => ({ buildCharacterEntry }));
        jest.unstable_mockModule(`${base}/prompts.js`, () => ({ injectPrompt: mocks.injectPrompt }));
        jest.unstable_mockModule(`${base}/st-api.js`, () => ({
            getContext: () => context,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'token' }),
        }));
        jest.unstable_mockModule(`${base}/storage.js`, () => ({
            getUserColorDataStore: () => colorStore,
            normalizeImportedColorsForApply: colors => colors,
            saveData: mocks.saveData,
        }));
        jest.unstable_mockModule(`${base}/utils.js`, () => ({
            normalizeAliases: aliases => [...new Map(aliases.map(alias => [String(alias).toLowerCase(), alias])).values()],
        }));

        state = await import(`${base}/state.js`);
        for (const key of Object.keys(state.characterColors)) delete state.characterColors[key];
        state.settings.keepCardCharacter = true;
        sync = await import(`${base}/cast-color-sync.js`);
        cast = await import(`${base}/cast-colors.js`);
    });

    function openCard(card, characters) {
        context.characters = characters;
        context.characterId = String(characters.indexOf(card));
    }

    function openDual() {
        const kaveh = soloCard('Kaveh', 'Kaveh.png');
        const alhaitham = soloCard('Alhaitham', 'Alhaitham.png');
        const dual = dualCard(DEFAULT_CAST);
        openCard(dual, [kaveh, alhaitham, dual]);
        return { kaveh, alhaitham, dual };
    }

    test('first sight seeds both members from their solo cards and saves', () => {
        openDual();
        colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER) } };
        colorStore['dc_char_Alhaitham.png'] = { colors: { alhaitham: colorEntry('Alhaitham', TEAL) } };

        const result = sync.seedCastColorsForActiveCard();

        expect(result).toMatchObject({ changed: true, seeded: ['Kaveh', 'Alhaitham'], seededKeys: ['kaveh', 'alhaitham'] });
        expect(state.characterColors.kaveh).toMatchObject({ color: AMBER, locked: false, keep: true });
        expect(state.characterColors.alhaitham).toMatchObject({ color: TEAL, aliases: ['Haitham'] });
        expect(mocks.buildCharacterEntry).toHaveBeenCalledWith('Kaveh', expect.objectContaining({ origin: 'import', avoidConflicts: false, colorMode: 'base' }));
        expect(mocks.saveData).toHaveBeenCalledWith({ preserveEffectiveColors: true });
    });

    test('a colour the dual card already saved survives every later chat load', () => {
        openDual();
        colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER) } };
        state.characterColors.kaveh = colorEntry('Kaveh', DUAL_RED, { locked: true });

        sync.seedCastColorsForActiveCard();
        sync.seedCastColorsForActiveCard();

        expect(state.characterColors.kaveh.color).toBe(DUAL_RED);
        expect(state.characterColors.kaveh.locked).toBe(true);
    });

    test('members without a solo colour are left for the automatic colour', () => {
        openDual();
        colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER) } };

        const result = sync.seedCastColorsForActiveCard();

        expect(result.seeded).toEqual(['Kaveh']);
        expect(state.characterColors.alhaitham).toBeUndefined();
    });

    test('ordinary cards and group chats without members are untouched', async () => {
        const kaveh = soloCard('Kaveh', 'Kaveh.png');
        openCard(kaveh, [kaveh]);
        colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER) } };
        expect(sync.activeCardHasCast()).toBe(false);
        expect(sync.seedCastColorsForActiveCard()).toEqual({ changed: false, seeded: [], seededKeys: [], pending: false });
        expect((await sync.refreshCastColorsForActiveCard()).status).toBe('no-cast');

        openDual();
        context.groupId = 'group-1';
        expect(sync.activeCardHasCast()).toBe(false);
        expect(sync.seedCastColorsForActiveCard().changed).toBe(false);
        expect(state.characterColors).toEqual({});
        expect(mocks.saveData).not.toHaveBeenCalled();
    });

    function openGroup(cards, memberAvatars = cards.map(card => card.avatar)) {
        context.characters = cards;
        context.characterId = '0';
        context.groupId = 'g1';
        context.groups = [{ id: 'g1', members: memberAvatars }];
    }

    test('group members start in their own card colour without replacing saved ones', async () => {
        const tighnari = soloCard('Tighnari', 'Tighnari.png');
        const collei = soloCard('Collei', 'Collei.png');
        const cyno = soloCard('Cyno', 'Cyno.png');
        openGroup([tighnari, collei, cyno]);
        colorStore['dc_char_Tighnari.png'] = { colors: { tighnari: colorEntry('Tighnari', TEAL, { font: 'Lora' }) } };
        colorStore['dc_char_Collei.png'] = { colors: { collei: colorEntry('Collei', AMBER) } };
        state.characterColors.collei = colorEntry('Collei', DUAL_RED);

        expect(sync.activeCardHasCast()).toBe(true);
        expect(sync.getActiveColorScopeKind()).toBe('group');
        const result = sync.seedCastColorsForActiveCard();

        expect(result).toMatchObject({ changed: true, seeded: ['Tighnari'], seededKeys: ['tighnari'], pending: false });
        expect(state.characterColors.tighnari).toMatchObject({ color: TEAL, font: 'Lora' });
        expect(state.characterColors.collei.color).toBe(DUAL_RED);
        expect(state.characterColors.cyno).toBeUndefined();

        expect(cast.resolveCastSpeaker('Cyno', '#777777')).toMatchObject({ key: 'cyno', created: true });
        colorStore['dc_char_Cyno.png'] = { colors: { cyno: colorEntry('Cyno', '#5b3fa8') } };
        const refreshed = await sync.refreshCastColorsForActiveCard();
        expect(refreshed).toEqual({ status: 'updated', kind: 'group', updated: ['Tighnari', 'Collei', 'Cyno'], skipped: [] });
        expect(state.characterColors.collei.color).toBe(AMBER);
        expect(state.characterColors.cyno.color).toBe('#5b3fa8');
    });

    test('a reply naming a group member takes that member card colour', async () => {
        const tighnari = soloCard('Tighnari', 'Tighnari.png', { top: { shallow: true } });
        openGroup([tighnari]);
        const originalFetch = global.fetch;
        global.fetch = jest.fn(async () => ({
            ok: true,
            json: async () => ({ ...soloCard('Tighnari', 'Tighnari.png'), data: { extensions: { dialogueColors: { colors: { tighnari: colorEntry('Tighnari', TEAL) } } } } }),
        }));
        try {
            expect(sync.seedCastColorsForActiveCard().pending).toBe(true);
            expect(cast.resolveCastSpeaker('Tighnari', '#777777')).toMatchObject({ key: 'tighnari', created: true });
            expect(state.characterColors.tighnari.color).toBe('#777777');
            expect(await sync.loadCastSoloCards()).toBe(true);
            expect(sync.seedCastColorsForActiveCard().seeded).toEqual(['Tighnari']);
            expect(state.characterColors.tighnari.color).toBe(TEAL);
            expect(cast.resolveCastSpeaker('Nahida', '#777777')).toBeNull();
        } finally {
            global.fetch = originalFetch;
        }
    });

    test('an alias line takes the member colour instead of a new entry', () => {
        openDual();
        colorStore['dc_char_Alhaitham.png'] = { colors: { alhaitham: colorEntry('Alhaitham', TEAL) } };

        const created = cast.resolveCastSpeaker('Haitham', '#999999', { colorMode: 'base' });

        expect(created).toMatchObject({ key: 'alhaitham', created: true });
        expect(created.entry.color).toBe(TEAL);
        expect(created.entry.aliases).toEqual(['Haitham']);
        expect(cast.resolveCastSpeaker('Haitham', '#999999')).toMatchObject({ key: 'alhaitham', created: false });
        expect(cast.resolveCastSpeaker('Tighnari', '#999999')).toBeNull();
        expect(Object.keys(state.characterColors)).toEqual(['alhaitham']);
    });

    test('an alias joins an existing member entry and keeps its colour', () => {
        openDual();
        state.characterColors.alhaitham = colorEntry('Alhaitham', '#445566');

        const joined = cast.resolveCastSpeaker('Haitham', '#999999');

        expect(joined).toMatchObject({ key: 'alhaitham', created: false });
        expect(state.characterColors.alhaitham).toMatchObject({ color: '#445566', aliases: ['Haitham'] });
    });

    test('refresh pulls the solo colour over the dual copy and recolours', async () => {
        openDual();
        colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER, { gradient: { stops: ['#000', '#fff'] } }) } };
        state.characterColors.kaveh = colorEntry('Kaveh', DUAL_RED, { locked: true, dialogueCount: 7 });
        state.characterColors.alhaitham = colorEntry('Alhaitham', '#445566');

        const result = await sync.refreshCastColorsForActiveCard();

        expect(result).toEqual({ status: 'updated', kind: 'cast', updated: ['Kaveh'], skipped: ['Alhaitham'] });
        expect(state.characterColors.kaveh).toMatchObject({ color: AMBER, baseColor: AMBER, locked: true, dialogueCount: 7 });
        expect(state.characterColors.kaveh.gradient).toEqual({ stops: ['#000', '#fff'] });
        expect(state.characterColors.alhaitham.color).toBe('#445566');
        expect(state.characterColors.alhaitham.aliases).toEqual(['Haitham']);
        expect(mocks.applyLiveColorChangesFromSnapshot).toHaveBeenCalledWith({ snapshot: true }, expect.arrayContaining(['kaveh', 'alhaitham']), { saveImmediately: true });
        expect(mocks.saveHistory).toHaveBeenCalled();
        expect(mocks.saveData).toHaveBeenCalledWith({ preserveEffectiveColors: true });
        expect(mocks.repaintDomAfterCharacterDataChange).toHaveBeenCalledWith(0);
    });

    test('refresh picks up a solo colour changed after the first seed', async () => {
        openDual();
        colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER) } };
        sync.seedCastColorsForActiveCard();
        colorStore['dc_char_Kaveh.png'].colors.kaveh = colorEntry('Kaveh', '#f2c14e');

        sync.seedCastColorsForActiveCard();
        expect(state.characterColors.kaveh.color).toBe(AMBER);

        await sync.refreshCastColorsForActiveCard();
        expect(state.characterColors.kaveh.color).toBe('#f2c14e');
    });

    test('refresh with no solo colours reports it and saves nothing', async () => {
        openDual();
        state.characterColors.kaveh = colorEntry('Kaveh', DUAL_RED);

        expect(await sync.refreshCastColorsForActiveCard()).toEqual({ status: 'no-colours', kind: 'cast', updated: [], skipped: ['Kaveh', 'Alhaitham'] });
        expect(state.characterColors.kaveh.color).toBe(DUAL_RED);
        expect(mocks.saveData).not.toHaveBeenCalled();
    });

    describe('shallow solo cards from the character list', () => {
        let fileColor;
        let originalFetch;

        beforeEach(() => {
            fileColor = TEAL;
            originalFetch = global.fetch;
            global.fetch = jest.fn(async (url, init) => {
                const { avatar_url: avatar } = JSON.parse(init.body);
                const name = avatar.replace(/\.png$/, '');
                return {
                    ok: true,
                    json: async () => ({
                        name,
                        avatar,
                        data: { extensions: { dialogueColors: { version: 10, colors: { [name.toLowerCase()]: colorEntry(name, fileColor) } } } },
                    }),
                };
            });
        });

        afterEach(() => {
            global.fetch = originalFetch;
        });

        function openShallowDual() {
            const kaveh = soloCard('Kaveh', 'Kaveh.png', { top: { shallow: true } });
            const alhaitham = soloCard('Alhaitham', 'Alhaitham.png', { top: { shallow: true } });
            const dual = dualCard(DEFAULT_CAST);
            openCard(dual, [kaveh, alhaitham, dual]);
            colorStore['dc_char_Kaveh.png'] = { colors: { kaveh: colorEntry('Kaveh', AMBER) } };
            colorStore.dc_global = { colors: { alhaitham: colorEntry('Alhaitham', '#000000') } };
        }

        test('a member waits for its solo card file instead of taking the account-wide colour', async () => {
            openShallowDual();

            const first = sync.seedCastColorsForActiveCard();
            expect(first).toMatchObject({ seeded: ['Kaveh'], pending: true });
            expect(state.characterColors.alhaitham).toBeUndefined();

            expect(await sync.loadCastSoloCards()).toBe(true);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            expect(global.fetch).toHaveBeenCalledWith('/api/characters/get', expect.objectContaining({
                method: 'POST',
                body: JSON.stringify({ avatar_url: 'Alhaitham.png' }),
            }));

            const late = sync.seedCastColorsForActiveCard({ live: true });
            expect(late).toMatchObject({ seeded: ['Alhaitham'], pending: false });
            expect(state.characterColors.alhaitham).toMatchObject({ color: TEAL, aliases: ['Haitham'] });
            expect(mocks.applyLiveColorChangesFromSnapshot).toHaveBeenCalledWith({ snapshot: true }, expect.arrayContaining(['alhaitham']), { saveImmediately: true });
            expect(await sync.loadCastSoloCards()).toBe(false);
        });

        test('a reply colour taken while the file loads gives way to the solo colour', async () => {
            openShallowDual();
            sync.seedCastColorsForActiveCard();

            const provisional = cast.resolveCastSpeaker('Haitham', '#777777', { colorMode: 'effective' });
            expect(provisional).toMatchObject({ key: 'alhaitham', created: true });
            expect(state.characterColors.alhaitham.color).toBe('#777777');

            await sync.loadCastSoloCards();
            expect(sync.seedCastColorsForActiveCard({ live: true }).seeded).toEqual(['Alhaitham']);
            expect(state.characterColors.alhaitham).toMatchObject({ color: TEAL, aliases: ['Haitham'] });
        });

        test('a colour edited while the file loads is kept', async () => {
            openShallowDual();
            sync.seedCastColorsForActiveCard();
            cast.resolveCastSpeaker('Haitham', '#777777', { colorMode: 'effective' });
            state.characterColors.alhaitham.color = '#123456';
            state.characterColors.alhaitham.baseColor = '#123456';

            await sync.loadCastSoloCards();
            sync.seedCastColorsForActiveCard({ live: true });

            expect(state.characterColors.alhaitham.color).toBe('#123456');
        });

        test('refresh reads the solo card file again', async () => {
            openShallowDual();
            sync.seedCastColorsForActiveCard();
            await sync.loadCastSoloCards();
            sync.seedCastColorsForActiveCard();
            fileColor = '#2ec4b6';

            const result = await sync.refreshCastColorsForActiveCard();

            expect(result.updated).toEqual(['Kaveh', 'Alhaitham']);
            expect(state.characterColors.alhaitham.color).toBe('#2ec4b6');
            expect(global.fetch).toHaveBeenCalledTimes(2);
        });

        test('refresh leaves another card alone when the pressed card closes during the read', async () => {
            openShallowDual();
            sync.seedCastColorsForActiveCard();
            const other = { ...dualCard(DEFAULT_CAST), name: 'Kaveh & Alhaitham (AU)', avatar: 'AU.png' };
            const fetchFile = global.fetch;
            global.fetch = jest.fn(async (url, init) => {
                openCard(other, [...context.characters.filter(card => card.avatar !== other.avatar), other]);
                return fetchFile(url, init);
            });
            const before = JSON.stringify(state.characterColors);
            mocks.saveData.mockClear();

            const result = await sync.refreshCastColorsForActiveCard();

            expect(result).toEqual({ status: 'card-changed', kind: 'cast', updated: [], skipped: [] });
            expect(JSON.stringify(state.characterColors)).toBe(before);
            expect(mocks.saveData).not.toHaveBeenCalled();
        });

        test('an unreadable solo card file falls back without asking again', async () => {
            openShallowDual();
            global.fetch = jest.fn(async () => ({ ok: false }));
            sync.seedCastColorsForActiveCard();

            expect(await sync.loadCastSoloCards()).toBe(false);
            const result = sync.seedCastColorsForActiveCard();

            expect(result.pending).toBe(false);
            expect(state.characterColors.alhaitham.color).toBe('#000000');
        });
    });
});

describe('cast colour wiring', () => {
    const read = file => fs.readFileSync(path.join(sourceDir, file), 'utf8');

    test('cast names count as card characters', () => {
        const palettes = read('palettes.js');
        const names = palettes.slice(palettes.indexOf('export function getCardCharacterNames'));
        expect(names.slice(0, names.indexOf('\n}\n'))).toContain('getCastLookupNames(currentCharacter)');
    });

    test('detected speakers ask the cast before creating an entry', () => {
        const attribution = read('attribution.js');
        const ensure = attribution.slice(attribution.indexOf('export function ensureCharacterEntry'));
        const body = ensure.slice(0, ensure.indexOf('\n}\n'));
        expect(body.indexOf('resolveCastSpeaker(')).toBeGreaterThan(-1);
        expect(body.indexOf('resolveCastSpeaker(')).toBeLessThan(body.indexOf('buildCharacterEntry('));
        expect(read('color-blocks.js')).toContain('resolveCastSpeaker(name, assignedColor');
    });

    test('chat load seeds cast colours and the button refreshes them', () => {
        const main = read('main.js');
        expect(main).toContain('seedCastColorsAfterCardLoad(cardLoad, currentCharKey)');
        expect(main).toContain('loadCastSoloCards()');
        const ui = read('ui.js');
        expect(ui).toContain('id="dc-refresh-cast-colors" class="menu_button menu_button_primary"');
        expect(ui).toContain('$(\'dc-refresh-cast-colors\').onclick = refreshCastColorsFromButton;');
    });

    test('group chats relabel the refresh button for members', () => {
        const ui = read('ui.js');
        expect(ui).toContain('<span data-dc-cast-scope="cast">Refresh cast colours</span><span data-dc-cast-scope="group" hidden>Refresh member colours</span>');
        expect(ui).toContain('<span data-dc-cast-scope="group" hidden>Copies each member\'s colour from their own card.</span>');
        const sync = ui.slice(ui.indexOf('function syncCastRefreshButton'), ui.indexOf('async function refreshCastColorsFromButton'));
        expect(sync).toContain('const kind = getActiveColorScopeKind();');
        expect(sync).toContain('label.hidden = label.dataset.dcCastScope !== (kind === \'group\' ? \'group\' : \'cast\');');
        expect(ui).toContain('`Refreshed ${result.updated.length} member colours.`');
    });
});
