import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { proseFor } from '../src/boxes-and-kitties/prompts/context.js';
import { polishArtifact, resolvePolishPasses } from '../src/boxes-and-kitties/modules/prose-polish.js';
import { applyTropeGuard } from '../src/boxes-and-kitties/modules/trope-guard.js';
import { runBkRewrite } from '../src/boxes-and-kitties/run-step.js';
import { beginCampaign, getCampaign, getSettings, putSettings, setTable } from '../src/boxes-and-kitties/service.js';
import { matchActorSprite } from '../src/boxes-and-kitties/art/match.js';
import { detailFromProgress } from '../public/scripts/boxes-and-kitties/components/working.js';
import { resolveActorArt } from '../public/scripts/boxes-and-kitties/shared/actor-art.js';
import { computeBustFraming } from '../public/scripts/boxes-and-kitties/shared/bust-fit.js';
import { stageActorsForBeat } from '../public/scripts/boxes-and-kitties/shared/beats.js';

function makeJobContext(steps = [], signal = null) {
    return {
        signal,
        artifacts: new Map(),
        usage: { calls: 0, retries: 0, fallbacks: 0, tokensIn: 0, tokensOut: 0, byRole: {} },
        onStep: step => steps.push(step),
    };
}

function makeNarrationArtifact(lines) {
    return {
        source: 'model',
        model: 'test-model',
        errors: [],
        advisories: [],
        value: {
            lines,
            plain: lines.map(l => l.text).join('\n'),
        },
    };
}

describe('Playtest polish - Fix 1: Proofreader OFF & fail-safe optional post-passes', () => {
    it('never overrides an explicit campaign polishMode off with default global auto', () => {
        const state = {
            table: {
                prose: { polishMode: 'off' },
            },
        };
        const resolved = proseFor(state, { prose: { polishMode: 'auto' } });
        assert.equal(resolved.polishMode, 'off');
        assert.deepEqual(
            resolvePolishPasses({ prose: resolved, orchestration: 'careful', lines: [{ tag: 'narrate', text: 'Rain falls.' }] }),
            [],
        );
    });

    it('runs zero polish calls and emits zero Polishing prose progress when Proofreader is off', async () => {
        const steps = [];
        let calls = 0;
        const jobContext = makeJobContext(steps);
        const artifact = makeNarrationArtifact([
            { tag: 'narrate', text: 'The iron lantern creaks on its hook above the wet cobbles.' },
            { tag: 'say', who: 'Beau', text: 'Keep your cloak dry.' },
        ]);
        const result = await polishArtifact(jobContext, {
            artifact,
            ctx: { prose: { polishMode: 'off' } },
            orchestration: 'careful',
            binding: { provider: 'mock', model: 'mock-model', fallbackCandidates: [] },
            namespace: 'turn-off',
            generate: async () => {
                calls += 1;
                return { text: 'should never run' };
            },
        });
        assert.equal(calls, 0);
        assert.equal(steps.length, 0);
        assert.equal(result, artifact);
        assert.equal(result.polishes, undefined);
    });

    it('gives honest distinct status labels and never shows Polishing prose for rewrites or non-proofreader passes', async () => {
        const steps = [];
        const jobContext = makeJobContext(steps);
        jobContext.usage.repairs = 0;
        const fakeMod = {
            id: 'narration',
            role: 'narrator',
            maxTokens: 16384,
            buildMessages: () => ({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'usr' }] }),
            parse: text => ({ ok: true, value: { plain: text, lines: [{ tag: 'narrate', text }] } }),
            validate: () => ({ ok: true, errors: [] }),
            fallback: () => ({ plain: 'fallback', lines: [{ tag: 'narrate', text: 'fallback' }] }),
        };
        await runBkRewrite(jobContext, {
            module: fakeMod,
            ctx: {},
            binding: { provider: 'mock', model: 'mock-model', fallbackCandidates: [] },
            namespace: 'j3-test',
            previous: 'old draft',
            hint: 'keep tension high',
            generate: async () => ({ text: 'Revised draft line.' }),
        });

        assert.ok(steps.length >= 1);
        assert.equal(steps[0].phase, 'revising');
        assert.equal(steps[0].step, 'narration:rewrite');

        assert.equal(detailFromProgress({ step: 'narration:rewrite', phase: 'revising' }), 'Refining the draft...');
        assert.equal(detailFromProgress({ step: 'proofread', phase: 'polishing' }), 'Proofreading prose...');
        assert.equal(detailFromProgress({ step: 'humanise', phase: 'polishing' }), 'Tightening dialogue...');
        assert.equal(detailFromProgress({ step: 'trope-check', phase: 'polishing' }), 'Checking story craft...');
        assert.equal(detailFromProgress({ step: 'trope-rewrite', phase: 'polishing' }), 'Steering past a trope...');
        assert.notEqual(detailFromProgress({ step: 'unknown', phase: 'polishing' }), 'Polishing prose...');
    });

    it('falls back cleanly to primary narration when Proofreader or Dialogue Humaniser throws or times out', async () => {
        const steps = [];
        const jobContext = makeJobContext(steps);
        const primaryLines = [
            { tag: 'narrate', text: 'The bridge groans beneath the rain.' },
            { tag: 'say', who: 'Beau', text: 'Step lightly now.' },
        ];
        const artifact = makeNarrationArtifact(primaryLines);

        const result = await polishArtifact(jobContext, {
            artifact,
            ctx: { prose: { polishMode: 'both' } },
            orchestration: 'careful',
            binding: { provider: 'mock', model: 'mock-model', fallbackCandidates: [] },
            namespace: 'turn-fail',
            generate: async () => {
                const err = new Error('Provider timed out');
                err.name = 'AbortError';
                throw err;
            },
        });

        assert.deepEqual(result.value.lines, primaryLines);
        assert.equal(result.polishes.length, 2);
        assert.equal(result.polishes[0].status, 'kept-draft');
        assert.equal(result.polishes[1].status, 'kept-draft');
    });

    it('falls back cleanly to primary narration when Trope Guard throws a provider error or AbortError', async () => {
        const steps = [];
        const jobContext = makeJobContext(steps);
        const primaryLines = [{ tag: 'narrate', text: 'She pulls the brass key from her sleeve.' }];
        const artifact = makeNarrationArtifact(primaryLines);

        const out = await applyTropeGuard(jobContext, {
            artifact,
            ctx: {
                tropeGuard: { enabled: true, mode: 'prevent-and-check', tropes: ['Smirking villain monologue'], autoRewrite: true },
                persona: { name: 'Kris' },
            },
            binding: { provider: 'mock', model: 'mock-model', fallbackCandidates: [] },
            namespace: 'trope-fail',
            generate: async () => {
                const err = new Error('Upstream aborted');
                err.name = 'AbortError';
                throw err;
            },
        });

        assert.deepEqual(out.value.lines, primaryLines);
        assert.ok(out.advisories.some(a => a.toLowerCase().includes('trope guard')));
    });

    it('still honours genuine user job cancellation in optional post-passes', async () => {
        const ac = new AbortController();
        const jobContext = makeJobContext([], ac.signal);
        const artifact = makeNarrationArtifact([{ tag: 'narrate', text: 'The gate shuts.' }]);

        await assert.rejects(
            () => polishArtifact(jobContext, {
                artifact,
                ctx: { prose: { polishMode: 'proofreader' } },
                orchestration: 'careful',
                binding: { provider: 'mock', model: 'mock-model', fallbackCandidates: [] },
                namespace: 'turn-cancel',
                generate: async () => {
                    ac.abort();
                    const err = new Error('Cancelled');
                    err.name = 'AbortError';
                    throw err;
                },
            }),
            err => err.name === 'AbortError',
        );
    });

    it('persists live mid-campaign Proofreader OFF toggle via setTable even if global was proofreader', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-polish-toggle-'));
        try {
            await putSettings(root, { revision: 0, values: { prose: { polishMode: 'proofreader' } } });
            const created = await beginCampaign(root, {
                scenarioId: 'the-lantern-below',
                gmId: 'beau',
                tier: 'alley-cat',
                length: 'standard',
                character: { name: 'Kris', archetype: 'scout' },
                accept: true,
            });
            const campaignId = created.body?.campaignId || created.campaignId;
            const seq = created.body?.state?.seq;

            await setTable(root, campaignId, { seq, prose: { polishMode: 'off' } });
            const reloaded = await getCampaign(root, campaignId);
            const savedGlobal = await getSettings(root);
            const state = reloaded.body?.state || reloaded.state;
            const globalValues = savedGlobal.body?.values || savedGlobal.values;
            assert.equal(state.table.prose.polishMode, 'off');
            assert.equal(globalValues.prose.polishMode, 'off');

            const effective = proseFor(state, globalValues);
            assert.equal(effective.polishMode, 'off');
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('Playtest polish - Fix 2: Battle portraits framing and focus', () => {
    it('gives square/portrait PC avatars portrait framing without standing forehead zoom', () => {
        const view = {
            persona: { name: 'Kris', portraitUrl: '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/portrait' },
            art: { actorSprites: {}, actorFocus: {} },
        };
        const art = resolveActorArt(view, { id: 'pc', kind: 'pc', name: 'Kris' }, { battle: true });
        assert.equal(art.source, 'persona-portrait');
        assert.equal(art.focal.framing, 'portrait');
        assert.equal(art.focal.y, 25);
    });

    it('keeps uploaded PC cutout sprites in standing framing', () => {
        const view = {
            persona: { name: 'Kris', portraitUrl: '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/portrait' },
            art: {
                actorSprites: { 'pc:neutral': '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/assets/pc-cutout' },
                actorFocus: {},
            },
        };
        const art = resolveActorArt(view, { id: 'pc', kind: 'pc', name: 'Kris' }, { battle: true });
        assert.equal(art.source, 'persona-sprite');
        assert.equal(art.focal.framing, 'standing');
    });

    it('computes centered creature framing for low/crouching sprites like Hill Troll and portrait framing for square avatars', () => {
        // Hill Troll (sp-hf-wyvern-whelp): 512x768 with 28.3% top transparent air
        const troll = computeBustFraming({
            naturalWidth: 512, naturalHeight: 768, boxWidth: 118, boxHeight: 94,
            bounds: { minY: 0.283, maxY: 1, upperX: 0.52 },
        });
        assert.equal(troll.framing, 'creature');
        assert.ok(troll.y >= 45 && troll.y <= 70, `expected troll y in 45..70, got ${troll.y}`);
        assert.ok(troll.x >= 45 && troll.x <= 60, `expected troll x in 45..60, got ${troll.x}`);

        // Corpse Rat Swarm (57% top transparent air)
        const rats = computeBustFraming({
            naturalWidth: 512, naturalHeight: 768, boxWidth: 118, boxHeight: 94,
            bounds: { minY: 0.57, maxY: 1, upperX: 0.49 },
        });
        assert.equal(rats.framing, 'creature');
        assert.ok(rats.y >= 85, `expected rats y >= 85, got ${rats.y}`);

        // Square Persona avatar (Kris 512x512)
        const kris = computeBustFraming({
            naturalWidth: 512, naturalHeight: 512, boxWidth: 118, boxHeight: 64,
            bounds: null,
        });
        assert.equal(kris.framing, 'portrait');
        assert.equal(kris.x, 50);
        assert.equal(kris.y, 25);

        // Standing Goblin Raider (512x768, 2% top air)
        const goblin = computeBustFraming({
            naturalWidth: 512, naturalHeight: 768, boxWidth: 118, boxHeight: 94,
            bounds: { minY: 0.02, maxY: 1, upperX: 0.49 },
        });
        assert.equal(goblin.framing, 'standing');
        assert.ok(goblin.y >= 0 && goblin.y <= 10, `expected standing goblin y in 0..10, got ${goblin.y}`);
    });

    it('calibrates low creature focus coordinates in server art matching', () => {
        const matched = matchActorSprite({
            actor: { id: 'foe-troll', name: 'Hill Troll Wyvern', side: 'enemy', role: 'beast', tags: ['wyvern', 'dragon', 'beast'] },
            descriptor: { genre: 'high-fantasy', themes: ['fantasy'], setting: 'moor' },
            installedChapters: new Set(['genre-high-fantasy']),
            useArtPacks: true,
        });
        assert.ok(matched, 'expected matched wyvern sprite');
        assert.equal(matched.assetId, 'sp-hf-wyvern-whelp');
        assert.ok(matched.focus.y >= 40, `expected calibrated focus.y >= 40, got ${matched.focus.y}`);
    });
});

describe('Playtest polish - Fix 3: Persona stays staged when swiping pages', () => {
    it('keeps non-cutout Persona portrait staged across GM, NPC, Player, and Choices pages in full-bleed layouts', () => {
        const gm = { name: 'Beau', portraitUrl: '/img/boxes-and-kitties/core/gm-beau-neutral.webp', isCatArt: true, expression: 'neutral' };
        const persona = { name: 'Kris', portraitUrl: '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/portrait', isSpriteArt: false };
        const npcBeat = { id: 'b1', role: 'npc', who: 'Goblin', portraitUrl: '/api/boxes-and-kitties/art/asset/sp-hf-goblin-raider?v=1.1.0', text: 'Halt!' };
        const playerBeat = { id: 'b2', role: 'player', who: 'Kris', text: 'Stand back.' };
        const gmBeat = { id: 'b3', role: 'gm', text: 'Torchlight flickers on the damp stone.' };

        for (const layout of ['phantom-stage', 'standing-stage', 'pantheon-plaque', 'classic-adv']) {
            const onGm = stageActorsForBeat(gmBeat, { gm, persona, pageKind: 'beat', layout });
            assert.equal(onGm.secondary?.role, 'player', `${layout} GM beat should keep Persona staged`);

            const onNpc = stageActorsForBeat(npcBeat, { gm, persona, pageKind: 'beat', layout });
            assert.equal(onNpc.secondary?.role, 'player', `${layout} NPC beat should keep Persona staged`);

            assert.equal(onNpc.primary?.role, 'npc', `${layout} NPC beat should never be drawn as the GM`);

            const onPlayer = stageActorsForBeat(playerBeat, { gm, persona, pageKind: 'beat', layout });
            assert.equal(onPlayer.secondary?.role, 'player', `${layout} Player beat should stage the speaking Persona`);
            assert.equal(onPlayer.secondary?.state, 'active');
            assert.ok(onPlayer.primary, `${layout} Player beat should keep partner staged`);

            const onChoices = stageActorsForBeat(null, { gm, persona, pageKind: 'choices', layout });
            assert.equal(onChoices.secondary?.role, 'player', `${layout} Choices page should keep Persona staged`);
        }
    });
});
