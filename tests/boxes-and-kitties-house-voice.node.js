import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
    GM_EXPRESSIONS,
    HOUSE_GMS,
    HOUSE_GM_IDS,
    housePackFor,
    publicPack,
} from '../src/boxes-and-kitties/content/gm-packs.js';
import { ART_MANIFEST, artPacksRoot, houseGmArtSprites, PACK_RECEIPT_FILE, PACK_RECEIPT_SCHEMA, resolveArtAsset } from '../src/boxes-and-kitties/art/packs.js';
import { calloutLineFor } from '../src/boxes-and-kitties/decision-sites.js';
import { narrativeModule } from '../src/boxes-and-kitties/modules/narrative.js';
import { dialogueHumaniserModule, proofreaderModule } from '../src/boxes-and-kitties/modules/prose-polish.js';
import { compilePrompt } from '../src/boxes-and-kitties/prompts/compiler.js';
import {
    enforceHouseVoiceOnLines,
    hasAnyFaceGlyph,
    hasKaomoji,
    houseVoicePolicy,
    stripKaomoji,
} from '../src/boxes-and-kitties/prompts/house-voice.js';
import { avatarHealthFor, avatarRoleFor, createAvatar } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { GM_MEMBER_IDS, gmMember } from '../src/boxes-and-kitties/rules/party.js';
import { spriteUrl } from '../public/scripts/boxes-and-kitties/shared/gm-face.js';

describe('Boxes & Kitties Wave 1A: Beau kaomojis, Bella zero-kaomoji, and Mecha-Kris House GM', () => {
    it('enforces frequent expressive kaomojis across Beau voice sheet, callouts, compiler, narration, polish, and fallback', () => {
        const beau = HOUSE_GMS.beau;
        const policy = houseVoicePolicy(beau);
        assert.equal(policy.houseId, 'beau');
        assert.equal(policy.kaomoji, 'frequent');
        assert.equal(policy.requireKaomoji, true);
        assert.equal(policy.forbidKaomoji, false);

        assert.equal(beau.voiceSheet.kaomoji, 'frequent');
        for (const line of [...beau.voiceSheet.sampleLines, ...beau.voiceSheet.speechNudges, ...beau.voiceSheet.calloutLines]) {
            assert.equal(hasKaomoji(line), true, `Expected kaomoji in Beau line: ${line}`);
        }
        assert.equal(hasKaomoji(calloutLineFor(beau.voiceSheet, 'I summon a laser dragon')), true);

        const compiled = compilePrompt({
            moduleId: 'narration',
            task: 'Narrate the outcome of the lockpick.',
            gm: beau,
            world: { setting: 'Rainy wharf', tone: 'cozy-noir', genre: 'cozy-noir' },
            ruling: { outcome: 'SUCCESS', summary: 'The lock clicks open.' },
            character: { name: 'Pip', archetype: 'scout', health: 14, maxHealth: 14, resolve: 4, maxResolve: 4 },
        });
        const systemText = compiled.messages.map(m => m.content).join('\n');
        assert.match(systemText, /House Game Master voice lock/i);
        assert.match(systemText, /kaomoji/i);

        const narrMod = narrativeModule({ id: 'narration' });
        const parsed = narrMod.parse(
            '@narrate: The brass catch yields with a crisp snap.\n@aside: Splendid work, my lord (๑•̀ㅂ•́)و',
            { gm: beau, speakers: { beau: 'Beau' }, names: { beau: 'Beau' } },
        );
        assert.equal(parsed.lines.some(line => hasKaomoji(line.text)), true);

        // Even when a model omits kaomojis on Beau, post-parse house voice keeps Beau expressive.
        const bareParsed = narrMod.parse(
            '@narrate: You vault the rail cleanly and land on the dry stones.',
            { gm: beau, ruling: { outcome: 'SUCCESS' } },
        );
        assert.equal(bareParsed.lines.some(line => hasKaomoji(line.text)), true);

        // Fallback template also honours Beau's kaomoji voice.
        const fb = narrMod.fallback({ gm: beau, template: { text: 'The hinges whine open.' }, ruling: { outcome: 'FAILURE' } });
        assert.equal(fb.lines.some(line => hasKaomoji(line.text)), true);

        // Proofreader and Dialogue Humaniser inject Beau's voice lock and preserve kaomojis.
        const proofPrompt = proofreaderModule.buildMessages({ draftText: '@narrate: Clean lockpick (´• ω •`)ゞ', gm: beau });
        assert.match(proofPrompt.messages[1].content, /House Game Master voice lock/);
        assert.match(proofPrompt.messages[1].content, /preserve Beau/i);

        const humanPrompt = dialogueHumaniserModule.buildMessages({ draftText: '@say beau (pleased): Right this way (´• ω •`)ゞ', gm: beau });
        assert.match(humanPrompt.messages[1].content, /House Game Master voice lock/);
        assert.match(humanPrompt.messages[1].content, /preserve Beau/i);

        const polished = dialogueHumaniserModule.parse(
            '@narrate: The door opens.\n@say beau (pleased): Right this way, my lord (´• ω •`)ゞ',
            { gm: beau, speakers: { beau: 'Beau' }, names: { beau: 'Beau' } },
        );
        assert.equal(hasKaomoji(polished.lines[1].text), true);
    });

    it('forbids kaomojis and pictorial faces everywhere for Bella', () => {
        const bella = HOUSE_GMS.bella;
        const policy = houseVoicePolicy(bella);
        assert.equal(policy.houseId, 'bella');
        assert.equal(policy.kaomoji, 'none');
        assert.equal(policy.forbidKaomoji, true);
        assert.equal(bella.voiceSheet.kaomoji, 'none');

        const allBellaText = [
            bella.tagline,
            bella.voiceSheet.identity,
            bella.voiceSheet.humour,
            ...bella.voiceSheet.sampleLines,
            ...bella.voiceSheet.speechNudges,
            ...bella.voiceSheet.calloutLines,
        ];
        for (const line of allBellaText) {
            assert.equal(hasAnyFaceGlyph(line), false, `Bella must never have kaomojis or emoticons: ${line}`);
        }
        assert.equal(hasAnyFaceGlyph(calloutLineFor(bella.voiceSheet, 'I invent a jetpack')), false);

        const compiled = compilePrompt({
            moduleId: 'narration',
            task: 'Narrate the lamp check.',
            gm: bella,
            world: { setting: 'Cold manor', tone: 'gothic', genre: 'cosmic-horror' },
            ruling: { outcome: 'SUCCESS', summary: 'You steady the lamp.' },
            character: { name: 'Pip', archetype: 'scout', health: 14, maxHealth: 14, resolve: 4, maxResolve: 4 },
        });
        const promptText = compiled.messages.map(m => m.content).join('\n');
        assert.match(promptText, /NEVER use kaomojis/i);

        const narrMod = narrativeModule({ id: 'narration' });
        const parsed = narrMod.parse(
            '@narrate: The latch turns cleanly (´• ω •`)ゞ\n@say bella (pleased): Adequate work :) 😉\n@aside: Noted (〃・_・〃)',
            { gm: bella, speakers: { bella: 'Bella' }, names: { bella: 'Bella' } },
        );
        for (const line of parsed.lines) {
            assert.equal(hasAnyFaceGlyph(line.text), false, `Bella leaked face glyph in ${line.tag}: ${line.text}`);
        }

        const polished = proofreaderModule.parse(
            '@narrate: The lock gives way (๑•̀ㅂ•́)و\n@say bella (neutral): Proceed :-)',
            { gm: bella, speakers: { bella: 'Bella' }, names: { bella: 'Bella' } },
        );
        for (const line of polished.lines) {
            assert.equal(hasAnyFaceGlyph(line.text), false, `Bella polish leaked face glyph: ${line.text}`);
        }
        // Ordinary non-Latin parenthetical prose is preserved by stripKaomoji.
        assert.equal(stripKaomoji('The note reads (茶室) in faded ink.'), 'The note reads (茶室) in faded ink.');
    });

    it('never forces House voice policy onto custom GMs even if named Beau or Bella', () => {
        const customBeau = { id: 'gm-custom-1', kind: 'custom', displayName: 'Beau', voiceSheet: { kaomoji: 'none' } };
        const customBella = { id: 'gm-custom-2', kind: 'custom', displayName: 'Bella', voiceSheet: { kaomoji: 'frequent' } };
        assert.equal(houseVoicePolicy(customBeau), null);
        assert.equal(houseVoicePolicy(customBella), null);
        const proofCustom = proofreaderModule.buildMessages({ draftText: '@narrate: Plain.', gm: customBeau });
        assert.doesNotMatch(proofCustom.messages[1].content, /House Game Master voice lock/);
        const lines = enforceHouseVoiceOnLines([{ tag: 'narrate', text: 'Plain narration.' }], customBeau);
        assert.equal(lines[0].text, 'Plain narration.');
    });

    it('picks Beau\'s guaranteed face from the ruling and ending, through the parser, the fallback and polish', () => {
        const beau = housePackFor('beau');
        const DEATH = ['(っ˘̩╭╮˘̩)っ', '( ; ω ; )'];
        const FAIL = ['(；・∀・)', '(・_・;)', '( ; ･`д･´)'];
        const SUCCESS = ['(๑•̀ㅂ•́)و✧', '(´• ω •`)ゞ', '(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧'];
        const faceOf = lines => lines.map(line => line.text).join(' ');
        const turn = narrativeModule({ id: 'narration' });
        const epilogue = narrativeModule({ id: 'epilogue', epilogue: true });
        const bare = '@narrate: The lantern gutters out over the cold stones.';
        const cases = [
            [turn, { outcome: 'SUCCESS', bad: false, ruling: { outcome: 'SUCCESS' } }, SUCCESS],
            [turn, { outcome: 'FAILURE', bad: true, ruling: { outcome: 'FAILURE' } }, FAIL],
            [turn, { outcome: 'FAILURE', bad: true, death: true, ruling: { outcome: 'FAILURE' } }, DEATH],
            [epilogue, { endingClass: 'death', death: true, bad: true, ruling: { outcome: 'ENDING: DEATH' } }, DEATH],
            [epilogue, { endingClass: 'triumph', ruling: { outcome: 'ENDING: TRIUMPH' } }, SUCCESS],
        ];
        for (const [mod, ctx, bank] of cases) {
            const parsed = faceOf(mod.parse(bare, { gm: beau, ...ctx }).lines);
            const fallback = faceOf(mod.fallback({ gm: beau, template: { text: 'The lantern gutters out.' }, ...ctx }).lines);
            const polished = faceOf(proofreaderModule.parse(bare, { gm: beau, ...ctx }).lines);
            for (const text of [parsed, fallback, polished]) {
                assert.ok(bank.some(face => text.includes(face)), `${JSON.stringify(ctx)} gave ${text}`);
            }
        }
        const supplied = turn.parse('@narrate: The lid drops.\n@aside: Oh dear (・_・;)', { gm: beau, death: true });
        assert.equal(faceOf(supplied.lines).includes(DEATH[0]) || faceOf(supplied.lines).includes(DEATH[1]), false, 'an existing face is kept');
        const bella = turn.parse(bare, { gm: housePackFor('bella'), death: true });
        assert.equal(hasAnyFaceGlyph(faceOf(bella.lines)), false);
    });

    it('narrows Beau kaomoji insertion to GM-only asides and never injects into NPC asides', () => {
        const beau = housePackFor('beau');
        const bella = housePackFor('bella');
        const withNpcAsideOnly = enforceHouseVoiceOnLines([
            { tag: 'narrate', text: 'The brass latch lifts with a soft click.' },
            { tag: 'aside', speaker: 'ada', expression: 'smug', text: 'She knew the pin was loose.' },
        ], beau, { outcome: 'success' });
        assert.equal(hasKaomoji(withNpcAsideOnly[1].text), false, 'Beau kaomoji must never leak into an NPC aside');
        assert.equal(hasKaomoji(withNpcAsideOnly[0].text), true, 'Beau kaomoji should fall back to narrate when only an NPC aside exists');

        const withBothAsides = enforceHouseVoiceOnLines([
            { tag: 'narrate', text: 'The lantern steadies over the cobbles.' },
            { tag: 'aside', speaker: 'ada', expression: 'smug', text: 'She counts the steps quietly.' },
            { tag: 'aside', text: 'Right on cue.' },
        ], beau, { outcome: 'success' });
        assert.equal(hasKaomoji(withBothAsides[1].text), false, 'NPC aside stays untouched');
        assert.equal(hasKaomoji(withBothAsides[2].text), true, 'GM aside receives Beau kaomoji');

        const bellaStripped = enforceHouseVoiceOnLines([
            { tag: 'narrate', text: 'The fog thickens.' },
            { tag: 'aside', speaker: 'ada', expression: 'smug', text: 'Too easy (๑•̀ㅂ•́)و :)' },
        ], bella);
        assert.equal(hasAnyFaceGlyph(bellaStripped[1].text), false, 'Bella still strips face glyphs from NPC asides');
    });

    it('ships Mecha-Kris as the 3rd built-in House GM with Support 14 Health, zero core bytes, and working portraits', () => {
        assert.deepEqual(HOUSE_GM_IDS, ['beau', 'bella', 'mecha-kris']);
        assert.ok(GM_MEMBER_IDS.includes('mecha-kris'));

        const pack = housePackFor('mecha-kris');
        assert.ok(pack);
        assert.equal(pack.kind, 'bundled');
        assert.equal(pack.displayName, 'Mecha-Kris');
        assert.equal(pack.pronouns, 'he/him');
        assert.equal(pack.voiceSheet.kaomoji, 'none');
        assert.equal(pack.avatarNpc.role, 'support');
        assert.equal(pack.avatarNpc.health, 14);
        assert.deepEqual(pack.avatarNpc.skills, { notice: 50, persuade: 35, melee: 25 });

        for (const line of [pack.tagline, ...pack.voiceSheet.sampleLines, ...pack.voiceSheet.speechNudges, ...pack.voiceSheet.calloutLines]) {
            assert.equal(hasAnyFaceGlyph(line), false, `Mecha-Kris must not use kaomojis: ${line}`);
        }

        // GM-in-the-story avatar and battle party ally both match Support / 14 Health.
        assert.equal(avatarRoleFor(pack), 'support');
        assert.equal(avatarHealthFor(pack), 14);
        const avatar = createAvatar(pack, { tierId: 'alley-cat', genreId: 'cosy-mystery' });
        assert.equal(avatar.role, 'companion');
        assert.equal(avatar.health.max, 14);
        assert.equal(avatar.health.now, 14);

        const ally = gmMember('mecha-kris', { tierId: 'alley-cat', genreId: 'cozy-noir' });
        assert.equal(ally.role, 'support');
        assert.equal(ally.hpMax, 14);
        assert.equal(ally.loyalty, 7);
        assert.deepEqual(ally.powers.map(p => p.name), ['Watch My Hands', 'One More Question']);

        // Every expression maps to a safe browser sprite URL and resolves to an existing Home character WebP.
        const pub = publicPack(pack);
        assert.equal(spriteUrl(pub.portrait), '/api/boxes-and-kitties/art/asset/gm-mecha-kris-neutral');
        for (const expr of GM_EXPRESSIONS) {
            const rel = pack.sprites[expr];
            assert.match(rel, /^api\/boxes-and-kitties\/art\/asset\/gm-mecha-kris-(neutral|pleased|worried|grim)$/);
            assert.equal(spriteUrl(rel), `/${rel}`);
            const assetId = rel.split('/').pop();
            const resolved = resolveArtAsset(assetId, { dataRoot: null });
            assert.equal(resolved.error, undefined);
            assert.equal(resolved.source, 'home-character');
            assert.equal(resolved.contentType, 'image/webp');
            assert.equal(fs.existsSync(resolved.filePath), true);
        }
        assert.equal(resolveArtAsset('gm-mecha-kris-not-a-face', { dataRoot: null }).error, 'unknown_asset');

        // Optional downloaded gm art pack upgrades Mecha-Kris when present without breaking default home-character fallback.
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-mecha-pack-'));
        try {
            const gmDir = path.join(artPacksRoot(tmpRoot), 'gm');
            fs.mkdirSync(gmDir, { recursive: true });
            const gmChapter = ART_MANIFEST.chapters.find(c => c.id === 'gm');
            for (const f of gmChapter.files) {
                fs.writeFileSync(path.join(gmDir, f.file), Buffer.alloc(f.bytes));
            }
            fs.writeFileSync(path.join(gmDir, PACK_RECEIPT_FILE), JSON.stringify({
                schema: PACK_RECEIPT_SCHEMA,
                chapter: 'gm',
                version: ART_MANIFEST.artVersion,
                files: gmChapter.files.length,
            }));
            const dummyWebp = path.join(gmDir, 'gm-mecha-kris-neutral.webp');
            fs.writeFileSync(dummyWebp, Buffer.from('RIFF....WEBP'));
            const upgraded = resolveArtAsset('gm-mecha-kris-neutral', { dataRoot: tmpRoot });
            assert.equal(upgraded.source, 'pack');
            assert.equal(upgraded.filePath, dummyWebp);
            const sprites = houseGmArtSprites('mecha-kris', { dataRoot: tmpRoot });
            assert.ok(sprites);
            assert.equal(sprites.flustered, 'api/boxes-and-kitties/art/asset/gm-mecha-kris-flustered');
            // Unshipped expression in partial pack cleanly falls back to home-character portrait.
            const fallbackExpr = resolveArtAsset('gm-mecha-kris-flustered', { dataRoot: tmpRoot });
            assert.equal(fallbackExpr.source, 'home-character');
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
