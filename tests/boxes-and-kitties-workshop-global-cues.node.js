import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(path.resolve('default/config.yaml'));

const { combineArtCues, combineSpriteArtCues, SPRITE_COMBINED_CUE_MAX_CHARS } = await import('../src/boxes-and-kitties/art/prompt-fit.js');
const { buildSpritePrompt, prepareCampaignQigRequest, prepareLibraryQigRequest } = await import('../src/boxes-and-kitties/art/qig.js');
const { createCampaign } = await import('../src/boxes-and-kitties/store/campaign-store.js');
const { featureRoot } = await import('../src/boxes-and-kitties/store/paths.js');
const bk = await import('../src/boxes-and-kitties/service.js');

function tempRoot(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    return {
        dir,
        clean: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
}

const QIG_SETTINGS = {
    enabled: true,
    provider: 'nanobanana',
    nanobananaKey: 'test-key-not-real',
    nanobananaModel: 'gemini-nano-banana-3',
    negativePrompt: 'low quality',
};

function seedAccount(baseDir, name) {
    const acctRoot = path.join(baseDir, name);
    const bkRoot = featureRoot(acctRoot);
    fs.mkdirSync(bkRoot, { recursive: true });
    const camp = createCampaign(bkRoot, {
        title: `Global Cues ${name}`,
        frozen: { gm: { id: 'beau', displayName: 'Beau' }, genreId: 'noir-detective', lengthId: 'short' },
        world: { public: { title: `Global Cues ${name}`, premise: 'Rain over harbour lamps.' }, cast: [], sealed: { cast: [] } },
        initialState: {
            turn: 1,
            act: 1,
            mode: 'explore',
            status: 'active',
            phase: 'awaiting-choice',
            clocks: { extra: {} },
            met: [],
            assets: {},
            scene: { location: 'pier', summary: 'Harbour lamps shimmer.' },
        },
    });
    return { acctRoot, bkRoot, camp };
}

test('combineSpriteArtCues merges per-character, global extra and general instructions once with no clipping at max lengths', () => {
    const local = `L_${'a'.repeat(398)}`;
    const globalCues = `G_${'b'.repeat(398)}`;
    const general = `I_${'c'.repeat(238)}`;

    const combined = combineSpriteArtCues(local, globalCues, general);
    assert.ok(combined.includes(local), 'per-character cue preserved whole');
    assert.ok(combined.includes(globalCues), 'global extra art cue preserved whole');
    assert.ok(combined.includes(general), 'general art instructions preserved whole');
    assert.ok(combined.length <= SPRITE_COMBINED_CUE_MAX_CHARS, 'combined limit fits all three scopes');

    // Duplicate substring is emitted only once.
    const dedup = combineSpriteArtCues('warm rim light, red scarf', 'warm rim light', 'painterly gouache');
    assert.equal(dedup.toLowerCase().split('warm rim light').length - 1, 1);

    // 2-arg combineArtCues (backgrounds) stays untouched.
    assert.equal(combineArtCues('rain mist', 'soft film grain'), 'rain mist. soft film grain');

    // buildSpritePrompt preserves all 1,040+ chars without clipping at 800.
    const built = buildSpritePrompt({ actorName: 'Ada', styleNote: combined });
    assert.ok(built.prompt.includes(local));
    assert.ok(built.prompt.includes(globalCues));
    assert.ok(built.prompt.includes(general));
});

test('workshopGlobalArtCues enforces 400-char limit without clipping, isolates accounts, and preserves artInstructions', async () => {
    const tmp = tempRoot('bk-global-cues-acct-');
    try {
        const acctA = seedAccount(tmp.dir, 'acct-a');
        const acctB = seedAccount(tmp.dir, 'acct-b');

        const sA0 = await bk.getSettings(acctA.acctRoot);
        assert.equal(sA0.values.workshopGlobalArtCues, '');
        assert.equal(sA0.values.artInstructions, '');

        // Over 400 rejected cleanly with 400 bad_workshop_global_art_cues (never clipped).
        await assert.rejects(
            () => bk.putSettings(acctA.acctRoot, { revision: sA0.revision, patch: { workshopGlobalArtCues: 'x'.repeat(401) } }),
            err => err?.status === 400 && err?.code === 'bad_workshop_global_art_cues',
        );

        // Saving general artInstructions and global extra cues separately keeps both intact.
        const sA1 = await bk.putSettings(acctA.acctRoot, {
            revision: sA0.revision,
            patch: {
                artInstructions: 'general soft ink outlines',
                workshopGlobalArtCues: 'warm brass rim lighting, fully clothed',
            },
        });
        assert.equal(sA1.values.artInstructions, 'general soft ink outlines');
        assert.equal(sA1.values.workshopGlobalArtCues, 'warm brass rim lighting, fully clothed');

        // Account B sees nothing from Account A.
        const sB0 = await bk.getSettings(acctB.acctRoot);
        assert.equal(sB0.values.workshopGlobalArtCues, '');
        assert.equal(sB0.values.artInstructions, '');

        // Clearing workshopGlobalArtCues leaves artInstructions intact.
        const sA2 = await bk.putSettings(acctA.acctRoot, { revision: sA1.revision, patch: { workshopGlobalArtCues: '' } });
        assert.equal(sA2.values.workshopGlobalArtCues, '');
        assert.equal(sA2.values.artInstructions, 'general soft ink outlines');
    } finally {
        tmp.clean();
    }
});

test('sprites receive both cue scopes once (including safe-clothing cues) while backgrounds exclude global extra art cues', async () => {
    const tmp = tempRoot('bk-global-cues-scope-');
    try {
        const acct = seedAccount(tmp.dir, 'acct');
        const globalCue = 'fully clothed, warm brass rim light';
        const generalNote = 'subtle parchment grain';
        const localCue = 'scarlet knitted scarf';

        // Campaign sprite gets local + global extra + general once, plus safe-clothing protection from global cue.
        const sprite = prepareCampaignQigRequest({
            root: acct.bkRoot,
            campaignId: acct.camp.id,
            kind: 'sprite',
            slot: 'gm:neutral',
            subject: 'Ada Marsh',
            actorName: 'Ada Marsh',
            expression: 'neutral',
            styleNote: localCue,
            settingsOverride: QIG_SETTINGS,
            getArtInstructions: () => generalNote,
            getGlobalArtCues: () => globalCue,
        });
        assert.ok(sprite.promptSpec.prompt.includes(localCue));
        assert.ok(sprite.promptSpec.prompt.includes(globalCue));
        assert.ok(sprite.promptSpec.prompt.includes(generalNote));
        assert.equal(sprite.promptSpec.prompt.split(globalCue).length - 1, 1);
        assert.equal(sprite.promptSpec.fit.safeClothing, true);
        assert.ok(sprite.promptSpec.negative.includes('nsfw'));

        // Safe-clothing cue in global extra cues strips nudity words from appearance in buildSpritePrompt.
        const builtSafe = buildSpritePrompt({
            actorName: 'Ada Marsh',
            actorDetails: 'nude statue motif brooch',
            styleNote: combineSpriteArtCues(localCue, globalCue, generalNote),
        });
        assert.equal(builtSafe.fit.safeClothing, true);
        assert.ok(!/\bnude\b/i.test(builtSafe.appearance));

        // Library sprite (including Persona notes / expressions) gets both scopes once.
        const lib = prepareLibraryQigRequest({
            root: acct.bkRoot,
            name: 'Pip',
            role: 'Persona',
            actorDetails: 'Short brown coat.',
            face: 'happy',
            styleNote: localCue,
            settingsOverride: QIG_SETTINGS,
            getArtInstructions: () => generalNote,
            getGlobalArtCues: () => globalCue,
        });
        assert.ok(lib.promptSpec.prompt.includes(localCue));
        assert.ok(lib.promptSpec.prompt.includes(globalCue));
        assert.ok(lib.promptSpec.prompt.includes(generalNote));
        assert.equal(lib.promptSpec.prompt.split(globalCue).length - 1, 1);

        // Background MUST receive general artInstructions + localCue, NEVER global extra art cues.
        const bg = prepareCampaignQigRequest({
            root: acct.bkRoot,
            campaignId: acct.camp.id,
            kind: 'background',
            slot: 'scene',
            locationName: 'Harbour Pier',
            styleNote: localCue,
            settingsOverride: QIG_SETTINGS,
            getArtInstructions: () => generalNote,
            getGlobalArtCues: () => globalCue,
        });
        assert.ok(bg.promptSpec.prompt.includes(localCue));
        assert.ok(bg.promptSpec.prompt.includes(generalNote));
        assert.ok(!bg.promptSpec.prompt.includes(globalCue), 'backgrounds must exclude workshopGlobalArtCues');
    } finally {
        tmp.clean();
    }
});
