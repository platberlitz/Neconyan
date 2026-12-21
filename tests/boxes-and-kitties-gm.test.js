import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from '@jest/globals';

import {
    DEFAULT_GM_ID,
    GM_EXPRESSIONS,
    GM_SCHEMA,
    HOUSE_GMS,
    HOUSE_GM_IDS,
    housePackFor,
    packHash,
    publicPack,
} from '../src/boxes-and-kitties/content/gm-packs.js';
import { resolveArtAsset } from '../src/boxes-and-kitties/art/packs.js';
import { houseVoicePolicy } from '../src/boxes-and-kitties/prompts/house-voice.js';
import { VOICE_RENDER_CAP, VOICE_SCHEMA, renderVoiceSheet } from '../src/boxes-and-kitties/prompts/voice.js';
import { rulesTerms } from '../src/boxes-and-kitties/rules/version.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import { gmVoiceFor } from '../src/boxes-and-kitties/turn-job.js';
import {
    GM_EXPRESSIONS as BROWSER_EXPRESSIONS,
    distinctSprites,
    expressionFor,
    gmName,
    spriteFor,
    spriteUrl,
} from '../public/scripts/boxes-and-kitties/shared/gm-face.js';
import { CAMPAIGN_ID, SEED, makeWorld } from './boxes-and-kitties-fixtures.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BELLA_LOCKED = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/boxes-and-kitties/bella-voice-sheet.json'), 'utf8'));

function campaignWith(gm) {
    return {
        schema: 'bk.campaign/1',
        id: CAMPAIGN_ID,
        title: 'The Lantern Below',
        createdAt: '2026-12-09T10:00:00.000Z',
        seed: SEED,
        frozen: {
            ...rulesTerms(),
            tier: 'feral',
            length: 'standard',
            genre: 'cosmic-horror',
            scenario: { id: 'the-lantern-below', source: 'bundled', hash: 'x' },
            gm,
            limits: { rerollsPerTurn: 1, rerollsPerCampaign: 6, secondWinds: 0, turnCap: 30, speech: { maxChars: 280 } },
        },
        voice: null,
        art: null,
    };
}

function snapshotOf(pack) {
    return {
        id: pack.id,
        kind: pack.kind,
        hash: packHash(pack),
        displayName: pack.displayName,
        pronouns: pack.pronouns,
        tagline: pack.tagline,
        voiceSheet: pack.voiceSheet,
        avatarNpc: pack.avatarNpc,
        sprites: pack.sprites,
        asNpc: false,
        companion: null,
    };
}

describe('Boxes & Kitties house Game Masters', () => {
    it('ships Beau, Bella, and Mecha-Kris as complete bk.gm/1 packs', () => {
        expect(HOUSE_GM_IDS).toEqual(['beau', 'bella', 'mecha-kris']);
        expect(DEFAULT_GM_ID).toBe('beau');
        for (const id of HOUSE_GM_IDS) {
            const pack = housePackFor(id);
            expect(pack.schema).toBe(GM_SCHEMA);
            expect(pack.kind).toBe('bundled');
            expect(pack.source).toBeNull();
            expect(pack.expressions).toEqual([...GM_EXPRESSIONS]);
            expect(Object.keys(pack.sprites).sort()).toEqual([...GM_EXPRESSIONS].sort());
            expect(pack.voiceSheet.schema).toBe(VOICE_SCHEMA);
            expect(pack.avatarNpc.health).toBeGreaterThan(0);
            expect(Object.isFrozen(pack)).toBe(true);
        }
        expect(housePackFor('mecha-kris').avatarNpc).toMatchObject({ role: 'support', health: 14 });
        expect(housePackFor('nobody')).toBeNull();
        expect(housePackFor('__proto__')).toBeNull();
    });

    it('points every expression at a real sprite asset on disk with zero extra core bytes', () => {
        for (const pack of [HOUSE_GMS.beau, HOUSE_GMS.bella]) {
            for (const expression of GM_EXPRESSIONS) {
                const file = pack.sprites[expression];
                expect(file).toMatch(new RegExp(`^img/boxes-and-kitties/core/gm-${pack.id}-(neutral|pleased|worried|grim)\\.webp$`));
                expect(fs.existsSync(path.join(ROOT, 'public', file))).toBe(true);
            }
            expect(pack.sprites.neutral).toBe(`img/boxes-and-kitties/core/gm-${pack.id}-neutral.webp`);
            expect(pack.sprites.mourning).toBe(`img/boxes-and-kitties/core/gm-${pack.id}-grim.webp`);
        }

        const mecha = HOUSE_GMS['mecha-kris'];
        const homeFaces = new Set();
        for (const expression of [...GM_EXPRESSIONS, 'combat-ready', 'combat-struck']) {
            const file = mecha.sprites[expression] ?? `api/boxes-and-kitties/art/asset/gm-mecha-kris-${expression}`;
            expect(file).toBe(`api/boxes-and-kitties/art/asset/gm-mecha-kris-${expression}`);
            const assetId = file.split('/').pop();
            const resolved = resolveArtAsset(assetId, { dataRoot: null });
            expect(resolved.error).toBeUndefined();
            expect(resolved.source).toBe('home-character');
            expect(fs.existsSync(resolved.filePath)).toBe(true);
            homeFaces.add(resolved.filePath);
        }
        expect(homeFaces.size).toBe(GM_EXPRESSIONS.length + 2);
    });

    it('keeps the core art set small and complete', () => {
        const dir = path.join(ROOT, 'public/img/boxes-and-kitties/core');
        const files = fs.readdirSync(dir).filter(name => name.endsWith('.webp'));
        expect(files).toHaveLength(19);
        const bytes = files.reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
        expect(bytes).toBeLessThan(1.2 * 1024 * 1024);
    });

    it('uses the locked Bella Voice Sheet verbatim', () => {
        expect(HOUSE_GMS.bella.voiceSheet).toEqual(BELLA_LOCKED);
    });

    it('gives Beau, Bella, and Mecha-Kris distinct voices that fit the render cap', () => {
        const beau = renderVoiceSheet(HOUSE_GMS.beau.voiceSheet);
        const bella = renderVoiceSheet(HOUSE_GMS.bella.voiceSheet);
        const mecha = renderVoiceSheet(HOUSE_GMS['mecha-kris'].voiceSheet);
        expect(beau).not.toBe(bella);
        expect(mecha).not.toBe(beau);
        expect(mecha).not.toBe(bella);
        expect(beau).toContain('Identity: Beau, a butler');
        expect(bella).toContain('Identity: Bella, head of household.');
        expect(mecha).toContain('Identity: Mecha-Kris, synthetic man');
        expect(bella).toContain('Never says: don\'t worry, oops, I was worried');
        expect(houseVoicePolicy(HOUSE_GMS.beau).voiceCap).toBeUndefined();
        expect(houseVoicePolicy(HOUSE_GMS.bella).voiceCap).toBeUndefined();
        expect(houseVoicePolicy(HOUSE_GMS['mecha-kris']).voiceCap).toBe(1600);
        for (const gm of [HOUSE_GMS.beau, HOUSE_GMS.bella, HOUSE_GMS['mecha-kris']]) {
            const sheet = gm.voiceSheet;
            const cap = houseVoicePolicy(gm).voiceCap ?? VOICE_RENDER_CAP;
            expect(renderVoiceSheet(sheet, { cap }).length).toBeLessThanOrEqual(cap);
            expect(renderVoiceSheet(sheet, { nudges: true, cap }).length).toBeLessThanOrEqual(cap);
            expect(sheet.speechNudges).toHaveLength(3);
            for (const line of [...sheet.sampleLines, ...sheet.speechNudges]) expect(line.length).toBeLessThan(160);
            expect(JSON.stringify(sheet)).not.toMatch(/\u2014/);
        }
    });

    it('keeps every house GM\'s sample lines in the rendered voice, and Mecha-Kris\'s casual cadence', () => {
        for (const id of ['beau', 'bella', 'mecha-kris']) {
            const sheet = HOUSE_GMS[id].voiceSheet;
            const rendered = renderVoiceSheet(sheet, { cap: houseVoicePolicy(HOUSE_GMS[id]).voiceCap });
            expect(rendered).toContain('Sample lines:');
            for (const line of sheet.sampleLines) expect(rendered).toContain(`- ${line}`);
        }
        const mecha = HOUSE_GMS['mecha-kris'].voiceSheet;
        expect(mecha.register).toMatch(/blunt/);
        expect(mecha.register).toMatch(/contractions, swearing \(shit, fuck, bullshit, as hell\)/);
        expect(mecha.sentenceRhythm).toMatch(/the odd Like, or Wait, mid-thought/);
        expect(mecha.identity).toMatch(/misanthropic front over real kindness and a deep fear of being left behind/);
        expect(mecha.tics).toContain('someone hot flusters him: stares at the floor, loses his words');
        expect(houseVoicePolicy(HOUSE_GMS['mecha-kris']).directive).toContain('"Running or lifting stuff? Fuck that."');
        expect(mecha.humour).toMatch(/deadpan, obviously absurd claims about himself/);
        expect(mecha.humour).toMatch(/never lies about rules or odds/);
        expect(mecha.onPlayerSuccess).toMatch(/genuine hype/);
        expect(mecha.kaomoji).toBe('none');
        for (const line of [...mecha.sampleLines, ...mecha.calloutLines, ...mecha.speechNudges]) {
            expect(line).not.toMatch(/\b(?:do not|does not|is not|I am|That is)\b/);
        }
    });

    it('hashes packs stably and differently per GM', () => {
        expect(packHash(HOUSE_GMS.beau)).toMatch(/^[0-9a-f]{64}$/);
        expect(packHash(HOUSE_GMS.beau)).toBe(packHash(structuredClone(HOUSE_GMS.beau)));
        expect(packHash(HOUSE_GMS.beau)).not.toBe(packHash(HOUSE_GMS.bella));
    });

    it('sends the picker names, taglines and faces but never the Voice Sheet', () => {
        const card = publicPack(HOUSE_GMS.bella);
        expect(card).toMatchObject({
            id: 'bella',
            kind: 'bundled',
            displayName: 'Bella',
            portrait: 'img/boxes-and-kitties/core/gm-bella-neutral.webp',
        });
        expect(card.sample).toBe(BELLA_LOCKED.sampleLines[0]);
        const text = JSON.stringify(card);
        expect(text).not.toContain('voiceSheet');
        expect(text).not.toContain(BELLA_LOCKED.identity);
        expect(text).not.toContain('avatarNpc');
    });

    it('projects the frozen GM without its Voice Sheet or hash', () => {
        const world = makeWorld();
        const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, 'feral');
        const state = createInitialState({ sheet, world, tierId: 'feral', lengthId: 'standard' });
        const gm = snapshotOf(HOUSE_GMS.bella);
        gm.sprites = { ...gm.sprites, neutral: 'https://evil.example/x.png', odd: '../../etc/passwd' };
        const view = publicCampaign(campaignWith(gm), world, state);
        expect(view.frozen.gm).toMatchObject({ id: 'bella', kind: 'bundled', displayName: 'Bella', pronouns: 'she/her' });
        expect(view.frozen.gm.sprites.pleased).toBe('img/boxes-and-kitties/core/gm-bella-pleased.webp');
        expect(view.frozen.gm.sprites).not.toHaveProperty('neutral');
        expect(view.frozen.gm.sprites).not.toHaveProperty('odd');
        const text = JSON.stringify(view);
        expect(text).not.toContain(gm.hash);
        expect(text).not.toContain(BELLA_LOCKED.identity);
        expect(text).not.toContain('voiceSheet');
    });

    it('narrates with the Voice Sheet frozen at Begin', () => {
        const voice = gmVoiceFor(campaignWith(snapshotOf(HOUSE_GMS.bella)));
        expect(voice.id).toBe('bella');
        expect(voice.voiceSheet).toEqual(BELLA_LOCKED);
        const plain = gmVoiceFor(campaignWith({ id: 'house-gm', kind: 'bundled', hash: null }));
        expect(plain.id).toBe('house-gm');
        expect(plain.voiceSheet.identity).not.toContain('Bella');
    });
});

describe('Boxes & Kitties GM faces', () => {
    const sprites = HOUSE_GMS.beau.sprites;

    it('shares the twelve expressions with the server', () => {
        expect([...BROWSER_EXPRESSIONS]).toEqual([...GM_EXPRESSIONS]);
    });

    it('reads the face from the newest ruling, battle and ending', () => {
        const turns = [{ n: 1, outcome: 'SUCCESS' }, { n: 2, outcome: 'CRITICAL FAILURE' }];
        expect(expressionFor({ state: {} })).toBe('neutral');
        expect(expressionFor({ state: { turns } })).toBe('wince');
        expect(expressionFor({ state: { turns: [turns[1], turns[0]].reverse() } })).toBe('wince');
        expect(expressionFor({ state: { turns: [{ n: 1, outcome: 'CRITICAL SUCCESS' }] } })).toBe('proud');
        expect(expressionFor({ state: { turns: [{ n: 1, outcome: 'PARTIAL SUCCESS' }] } })).toBe('thinking');
        expect(expressionFor({ state: { turns: [{ n: 1, outcome: 'FAILURE' }] } })).toBe('worried');
        expect(expressionFor({ state: { turns, phase: 'narrating' } })).toBe('thinking');
        expect(expressionFor({ state: { turns, mode: 'battle' } })).toBe('grim');
        expect(expressionFor({ state: { turns, mode: 'battle', ending: { class: 'death' } } })).toBe('mourning');
        expect(expressionFor({ state: { ending: { class: 'triumph' } } })).toBe('proud');
        expect(expressionFor({ state: { ending: { class: 'forfeit' } } })).toBe('grim');
    });

    it('maps faces to safe sprite URLs only', () => {
        expect(spriteFor(sprites, 'wince')).toBe('/img/boxes-and-kitties/core/gm-beau-worried.webp');
        expect(spriteFor(sprites, 'mourning')).toBe('/img/boxes-and-kitties/core/gm-beau-grim.webp');
        expect(spriteFor({ neutral: sprites.neutral }, 'proud')).toBe('/img/boxes-and-kitties/core/gm-beau-neutral.webp');
        expect(spriteFor({ smug: sprites.smug }, 'proud')).toBe('');
        expect(spriteFor({ default: sprites.neutral, smug: sprites.smug }, 'proud')).toBe('/img/boxes-and-kitties/core/gm-beau-neutral.webp');
        expect(spriteFor(null, 'neutral')).toBe('');
        expect(spriteUrl('https://evil.example/a.webp')).toBe('');
        expect(spriteUrl('javascript:alert(1)')).toBe('');
        expect(spriteUrl('api/boxes-and-kitties/gms/gm-abc/portrait.png')).toBe('/api/boxes-and-kitties/gms/gm-abc/portrait.png');
        expect(distinctSprites(sprites)).toHaveLength(4);
    });

    it('names the GM, or falls back to the house', () => {
        expect(gmName({ displayName: ' Bella ' })).toBe('Bella');
        expect(gmName({})).toBe('The House');
        expect(gmName(null)).toBe('The House');
    });
});
