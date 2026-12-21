import test from 'node:test';
import assert from 'node:assert/strict';

import { proseCraftBlock } from '../src/boxes-and-kitties/prompts/prose-craft.js';
import battleNarration from '../src/boxes-and-kitties/modules/battle-narration.js';
import { battleImpactModule, battleAftermathModule } from '../src/boxes-and-kitties/modules/story-pieces.js';
import { battleContext } from '../src/boxes-and-kitties/prompts/context.js';
import { createStoryStreamParser } from '../src/boxes-and-kitties/story-stream.js';
import { reduce } from '../src/boxes-and-kitties/store/reducer.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { createBattle } from '../src/boxes-and-kitties/rules/battle.js';
import { buildMember, joinParty } from '../src/boxes-and-kitties/rules/party.js';
import { LANTERN_BELOW_WORLD } from '../src/boxes-and-kitties/content/the-lantern-below.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { beatsForLines } from '../public/scripts/boxes-and-kitties/shared/beats.js';

function makeBattleFixture() {
    const world = structuredClone(LANTERN_BELOW_WORLD);
    const state = createInitialState({
        sheet: {
            name: 'Kestrel',
            classId: 'rogue',
            level: 1,
            health: { now: 14, max: 14 },
            focus: { now: 5, max: 5 },
            resolve: { now: 10, max: 10 },
            attributes: { endurance: 2, grit: 2, wit: 3, charm: 2, luck: 2 },
        },
        world,
        tierId: 'alley-cat',
        lengthId: 'short',
    });
    state.party = joinParty(state.party, buildMember({ id: 'ally-tam', npcId: 'tam', name: 'Tam Wren', role: 'striker' }));
    state.party = joinParty(state.party, buildMember({ id: 'ally-vesper', npcId: 'vesper', name: 'Vesper', role: 'support' }));
    const encounter = world.sealed.encounters[0];
    const battle = createBattle({
        encounter,
        state,
        tierId: 'alley-cat',
        genreId: 'cozy-mystery',
        ctx: { campaignId: 'bk-battle-banter', seed: 'a1b2c3d4e5f60708a1b2c3d4e5f60708', turn: 1 },
    });
    // Mark Vesper as downed to verify fallen fighters are silenced.
    const vesperActor = Object.values(battle.actors).find(a => a.id === 'ally-vesper' || a.name === 'Vesper');
    assert.ok(vesperActor, `Vesper actor missing from battle.actors: ${JSON.stringify(Object.keys(battle.actors))}`);
    vesperActor.downed = true;
    vesperActor.out = 'down';
    vesperActor.hp = 0;
    state.mode = 'battle';
    state.mode = 'battle';
    state.battle = battle;
    const foeActor = Object.values(battle.actors).find(a => (a.side === 'enemy' || a.side === 'foe') && !a.downed);
    const round = {
        round: 1,
        battleName: battle.name,
        report: `Round 1: Tam Wren strikes ${foeActor.name} for 4 harm.`,
        block: {
            round: 1,
            encounter: battle.name,
            frame: battle.frame,
            result: null,
            actions: [{ actor: 'ally-tam', name: 'Tam Wren', action: 'strike', targetName: foeActor.name, outcome: 'HIT', damage: 4, line: 'Tam swings his boathook.' }],
        },
        actors: Object.values(battle.actors),
    };
    const campaign = {
        id: 'bk-battle-banter',
        frozen: {
            scenarioId: 'the-lantern-below',
            tier: 'alley-cat',
            length: 'short',
            gm: { id: 'house-beau', name: 'Beau', sprites: {} },
            limits: { turnCap: 16, rerollsPerTurn: 1, rerollsPerCampaign: null },
        },
    };
    return { world, state, campaign, battle, round, foeActor };
}

test('shared prose rules allow banter and battle prompts ask for 1-2 short in-character spoken lines from standing fighters/foes', () => {
    const compactCraft = proseCraftBlock({ tier: 'compact' });
    const fullCraft = proseCraftBlock({ tier: 'full' });
    assert.doesNotMatch(fullCraft, /no sitcom banter|Avoid sitcom quips and stock banter/i);
    assert.doesNotMatch(compactCraft, /no sitcom banter|Avoid sitcom quips and stock banter/i);
    assert.match(fullCraft, /banter/i);
    assert.match(compactCraft, /banter/i);

    const { world, state, campaign, round, foeActor } = makeBattleFixture();
    const ctx = battleContext({ campaign, state, world, gm: campaign.frozen.gm }, round, 'Round 1 resolves.');

    // Standing speakers include Tam Wren (canonical 'tam' + alias 'ally-tam') and standing foe; downed Vesper is excluded.
    assert.equal(ctx.speakers.tam?.alive, true);
    assert.equal(ctx.speakerAliases['ally-tam'], 'tam');
    assert.equal(ctx.speakers[foeActor.id]?.alive, true);
    assert.equal(ctx.speakers.vesper, undefined);
    assert.ok(ctx.silenced.includes('vesper'));

    const msgText = built => (Array.isArray(built) ? built : built.messages).map(m => m.content).join('\n');
    const battleText = msgText(battleNarration.buildMessages(ctx));
    assert.match(battleText, /1 to 2 short in-character spoken lines/i);
    assert.match(battleText, /standing fighters or foes/i);
    assert.match(battleText, /Tam Wren/);
    assert.match(battleText, new RegExp(foeActor.name));

    const impactText = msgText(battleImpactModule.buildMessages(ctx));
    const aftermathText = msgText(battleAftermathModule.buildMessages(ctx));
    assert.match(impactText, /1 to 2 short in-character spoken lines/i);
    assert.match(aftermathText, /1 to 2 short in-character spoken lines/i);
});

test('battle spoken lines preserve speaker names and expressions through streaming, storage, replay, public projection and beat rendering (even after battle closes)', () => {
    const { world, state, campaign, round, foeActor } = makeBattleFixture();
    const ctx = battleContext({ campaign, state, world, gm: campaign.frozen.gm }, round, 'Round 1 resolves.');

    const raw = [
        '@narrate (grim): Rain hammers the planks as iron meets wood.',
        '@say ally-tam (smug): Watch your ankles, you overgrown barnacle!',
        `@say ${foeActor.id} (furious): Drop that hook before I toss you in the basin!`,
    ].join('\n');

    // 1. Streaming preserves resolved speaker names and alias-mapped expressions.
    const parser = createStoryStreamParser({
        speakers: ctx.speakers,
        names: ctx.names,
        aliases: ctx.speakerAliases,
        gmName: 'Beau',
    });
    parser.push(raw);
    parser.flush();
    const streamed = parser.getEmitted();
    const sayBeats = streamed.filter(ev => ev.tag === 'say');
    assert.equal(sayBeats.length, 2, JSON.stringify(streamed));
    assert.equal(sayBeats[0].speaker, 'tam');
    assert.equal(sayBeats[0].speakerName, 'Tam Wren');
    assert.equal(sayBeats[0].expression, 'smug');
    assert.equal(sayBeats[1].speaker, foeActor.id);
    assert.equal(sayBeats[1].speakerName, foeActor.name);
    assert.equal(sayBeats[1].expression, 'grim');

    // 2. Module parse + validate + toDiff attaches speakerName and mapped expression for storage.
    const parsed = battleNarration.parse(raw, ctx);
    const checked = battleNarration.validate(parsed, ctx);
    assert.equal(checked.ok, true, JSON.stringify(checked));
    const diff = battleNarration.toDiff(checked.value, ctx);
    assert.equal(diff.lines[1].speaker, 'tam');
    assert.equal(diff.lines[1].speakerName, 'Tam Wren');
    assert.equal(diff.lines[1].expression, 'smug');
    assert.equal(diff.lines[2].speaker, foeActor.id);
    assert.equal(diff.lines[2].speakerName, foeActor.name);
    assert.equal(diff.lines[2].expression, 'grim');

    // 3. Storage & replay via reduce + publicCampaign projection during battle AND after battle closes.
    const afterBattleNarrated = reduce(
        state,
        { type: 'battle.narrated', turn: 1, at: '2026-12-19T00:01:00.000Z', data: { round: 1, narration: diff.narration, lines: diff.lines, source: 'model' } },
    );
    const liveView = publicCampaign(campaign, world, afterBattleNarrated);
    assert.equal(liveView.state.battle.lines[1].speakerName, 'Tam Wren');
    assert.equal(liveView.state.battle.lines[1].expression, 'smug');
    assert.equal(liveView.state.battle.lines[2].speakerName, foeActor.name);
    assert.equal(liveView.state.battle.lines[2].expression, 'grim');

    // Close the battle: while narrating the aftermath, battleClose snapshot preserves spoken lines + foe names.
    const afterBattleEnded = reduce(
        { ...afterBattleNarrated, phase: 'narrating', current: { choiceId: 'enc-1' } },
        { type: 'battle.ended', turn: 1, at: '2026-12-19T00:02:00.000Z', data: { result: 'victory', rounds: 1, encounterId: 'enc-quay-ambush', name: 'Quay Ambush', frame: 'fight', report: { round: 1, entries: [] } } },
    );
    const closingView = publicCampaign(campaign, world, afterBattleEnded);
    assert.equal(closingView.state.battleClose.lines[2].speakerName, foeActor.name, 'battleClose snapshot must preserve foe speakerName');
    assert.equal(closingView.state.battleClose.lines[2].expression, 'grim');

    // Record the closing turn narration with the same spoken lines.
    const closedState = reduce(
        afterBattleEnded,
        { type: 'turn.narrated', turn: 1, at: '2026-12-19T00:02:01.000Z', data: { turn: 1, narration: diff.narration, lines: diff.lines, source: 'model' } },
    );
    assert.equal(closedState.battle, null);
    const closedView = publicCampaign(campaign, world, closedState);
    const closedTurn = closedView.state.turns.at(-1);
    assert.equal(closedTurn.lines[2].speakerName, foeActor.name, 'Foe speakerName must survive after battle closes');
    assert.equal(closedTurn.lines[2].expression, 'grim');

    // Client beat builder renders the exact foe name and expression even when state.battle is gone!
    const beats = beatsForLines(closedTurn.lines, closedTurn.narration, closedView);
    const tamBeat = beats.find(b => b.speakerName === 'Tam Wren');
    const foeBeat = beats.find(b => b.speakerId === foeActor.id);
    assert.equal(tamBeat?.speakerName, 'Tam Wren');
    assert.equal(tamBeat?.expression, 'smug');
    assert.equal(foeBeat?.speakerName, foeActor.name);
    assert.equal(foeBeat?.expression, 'grim');
});
