/* global globalThis */
/* eslint playwright/expect-expect: off -- These checks use node:assert, not Playwright assertions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-battle-retry-'));
globalThis.DATA_ROOT = dataRoot;
process.on('exit', () => fs.rmSync(dataRoot, { recursive: true, force: true }));

const { createCampaign, loadCampaign } = await import('../src/boxes-and-kitties/store/campaign-store.js');
const { getCampaign, retryBattleNarration, testing } = await import('../src/boxes-and-kitties/service.js');

function makeBattleAccount(name) {
    const acctRoot = path.join(dataRoot, name);
    const bkRoot = path.join(acctRoot, 'boxes-and-kitties');
    fs.mkdirSync(bkRoot, { recursive: true });
    const report = [
        '<battle_round_outcome round="1" of="10" frame="fight" trust="authoritative">',
        'ORDER: Pip',
        '1 Pip: Strike on Dock Thug. roll 24 vs 50, SUCCESS. 4 harm.',
        'STANDING: Pip 10 of 12. Dock Thug 6 of 10.',
        '</battle_round_outcome>',
    ].join('\n');
    const initialState = {
        turn: 3,
        act: 1,
        mode: 'battle',
        status: 'active',
        phase: 'awaiting-choice',
        clocks: { extra: {} },
        met: [],
        assets: {},
        sheet: { name: 'Pip', health: { now: 10, max: 12 }, resolve: { now: 6, max: 6 } },
        party: { active: ['pc'], reserve: [], members: { pc: { id: 'pc', name: 'Pip', hpMax: 12, guardMax: 4, resource: { now: 6, max: 6 }, speed: 50, rating: 50, status: 'active' } } },
        battle: {
            encounterId: 'enc-pier',
            name: 'Pier Clash',
            frame: 'fight',
            round: 2,
            lastReport: report,
            lastNarration: 'Fallback: Pip lands a hit on Dock Thug.',
            lastNarrationSource: 'template',
            actors: {
                pc: { id: 'pc', side: 'ally', name: 'Pip', hp: 10, maxHp: 12 },
                'foe-1': { id: 'foe-1', side: 'enemy', name: 'Dock Thug', hp: 6, maxHp: 10 },
            },
        },
        scene: { location: 'pier', summary: 'Wet planks under lanterns.' },
    };
    const campaign = createCampaign(bkRoot, {
        title: 'Pier Clash',
        frozen: { gm: { id: 'beau', displayName: 'Beau' }, genreId: 'noir-detective', lengthId: 'short' },
        world: { public: { title: 'Pier Clash', premise: 'Night at the pier.' }, cast: [], sealed: { cast: [] } },
        initialState,
    });
    return { acctRoot, bkRoot, campaign };
}

test('retryBattleNarration preserves fallback on failure, replaces narration only on success, and rejects stale/double/sealed calls', async () => {
    const { acctRoot, bkRoot, campaign } = makeBattleAccount('battle-retry-ok');

    // Even before any in-memory notice exists (fresh reload/restart), template battle round exposes Retry notice.
    const initialView = await getCampaign(acctRoot, campaign.id);
    assert.equal(initialView.storyteller?.notice?.step, 'battle');
    assert.equal(initialView.state.battle?.narrationSource, 'template');

    const before = loadCampaign(bkRoot, campaign.id).state;
    const beforeRound = before.battle.round;
    const beforePcHp = before.battle.actors.pc.hp;
    const beforeFoeHp = before.battle.actors['foe-1'].hp;

    // 0. Stale client round / seq is rejected cleanly without touching state or leaking battleRetries.
    await assert.rejects(
        () => retryBattleNarration(acctRoot, campaign.id, { round: 99 }),
        err => err?.status === 409 && err?.code === 'battle_round_changed',
    );
    await assert.rejects(
        () => retryBattleNarration(acctRoot, campaign.id, { seq: before.seq + 5 }),
        err => err?.status === 409 && err?.code === 'battle_round_changed',
    );

    // 1. Failing mock model preserves fallback, leaves combat state untouched, and returns ok: false.
    testing.setNarrator({
        binding: { source: 'mock', model: 'mock-storyteller' },
        orchestration: 'swift',
        streamStory: false,
        generate: async () => { throw new Error('provider down'); },
    });
    try {
        const failed = await retryBattleNarration(acctRoot, campaign.id);
        assert.equal(failed.status, 200);
        assert.equal(failed.body.ok, false);
        assert.equal(failed.body.storyteller?.notice?.step, 'battle');
        assert.equal(failed.body.state.battle.narrationSource, 'template');
        const afterFail = loadCampaign(bkRoot, campaign.id).state;
        assert.equal(afterFail.battle.lastNarration, 'Fallback: Pip lands a hit on Dock Thug.');
        assert.equal(afterFail.battle.round, beforeRound);
        assert.equal(afterFail.battle.actors.pc.hp, beforePcHp);
        assert.equal(afterFail.battle.actors['foe-1'].hp, beforeFoeHp);

        // 2. Concurrent double-tap is rejected with 409 battle_retry_pending.
        let release;
        let retryCalls = 0;
        const gate = new Promise(resolve => { release = resolve; });
        testing.setNarrator({
            binding: { source: 'mock', model: 'mock-storyteller' },
            orchestration: 'swift',
            streamStory: false,
            generate: async () => {
                retryCalls += 1;
                await gate;
                return { text: '@narrate: Pip drives a solid strike into Dock Thug for 4 harm, knocking him back against the wet piling. Dock Thug drops to 6 of 10 while Pip holds steady at 10 of 12.' };
            },
        });
        const firstPromise = retryBattleNarration(acctRoot, campaign.id);
        await assert.rejects(
            () => retryBattleNarration(acctRoot, campaign.id),
            err => err?.status === 409 && err?.code === 'battle_retry_pending',
        );
        release();
        const retried = await firstPromise;
        assert.equal(retried.status, 200);
        assert.equal(retryCalls, 1, 'retryBattleNarration must invoke the storyteller model');
        assert.equal(retried.body.ok, true, `expected retryBattleNarration to succeed, got ${JSON.stringify(retried.body.storyteller)}`);
        const afterRetry = loadCampaign(bkRoot, campaign.id).state;
        assert.equal(afterRetry.battle.round, beforeRound);
        assert.equal(afterRetry.battle.actors.pc.hp, beforePcHp);
        assert.equal(afterRetry.battle.actors['foe-1'].hp, beforeFoeHp);
        assert.equal(afterRetry.battle.lastNarrationSource, 'model');
        await assert.rejects(
            () => retryBattleNarration(acctRoot, campaign.id),
            err => err?.status === 409 && err?.code === 'battle_already_narrated',
        );
    } finally {
        testing.setNarrator(null);
    }
});
