import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
    dialogueFor,
    offeredTalks,
    startPatience,
    talkSummary,
} from '../src/boxes-and-kitties/rules/dialogue.js';
import { GM_TABLE_ID, talkPartners } from '../src/boxes-and-kitties/rules/talk-targets.js';
import { GM_AVATAR_ID, createAvatar } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { allyMember, gmMember } from '../src/boxes-and-kitties/rules/party.js';
import { actOnItem, itemTargets, itemVerbs } from '../src/boxes-and-kitties/rules/items.js';
import { puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { commit } from './boxes-and-kitties-play-harness.js';
import { adventureGame, goTo, settle } from './boxes-and-kitties-puzzle-helpers.js';

const STARTER_ID = 'c-11111111111111111111';
const RESERVE_ID = 'c-22222222222222222222';
const GUEST_ID = 'c-33333333333333333333';

const FROZEN_CAST = {
    members: [
        {
            id: STARTER_ID,
            name: 'Mina Finch',
            role: 'starter',
            description: 'Quick-witted harbour scout with chalk on her cuffs.',
            personality: 'Warm, observant, slightly impatient with riddles.',
            voiceSample: 'Keep your lantern low and your eyes on the tide line.',
        },
        {
            id: RESERVE_ID,
            name: 'Bram Kettle',
            role: 'starter',
            description: 'Stout quartermaster who travels in the reserve pack.',
            personality: 'Dry, steady, fond of good tea.',
            voiceSample: 'Always check the hinges before forcing a latch.',
        },
        {
            id: GUEST_ID,
            name: 'Pip Stray',
            role: 'guest',
            description: 'Passing guest who is not a travelling starter.',
            personality: 'Flighty.',
            voiceSample: 'Just passing through.',
        },
    ],
};

const HOUSE_GM = {
    kind: 'house',
    id: 'beau',
    source: 'house',
    houseId: 'beau',
    displayName: 'Beau',
    asNpc: true,
    personality: 'Energetic, playful, encouraging.',
    voice: { cadence: 'lively', warmth: 'high' },
};

const NARRATOR_GM = {
    kind: 'house',
    id: 'bella',
    source: 'house',
    houseId: 'bella',
    displayName: 'Bella',
    asNpc: false,
    personality: 'Warm, observant narrator.',
};

const CUSTOM_AVATAR_GM = {
    kind: 'custom',
    id: 'custom-marlowe',
    source: 'custom',
    displayName: 'Captain Marlowe',
    asNpc: true,
    personality: 'Dry sea captain with a pocket notebook.',
};

function makeCampaignState({ gm = HOUSE_GM, cast = FROZEN_CAST, npcs = ['ada'], location = 'harbour-office', learn = true, avatarAlive = true, companionLoyalty = 5, reserve = true } = {}) {
    const { game, state: start } = adventureGame({ gm });
    let state = commit(start, puzzleAuthorEvents(start, game), game);
    if (learn) state = settle(state, game);
    state = goTo(state, game, location, npcs);

    const next = structuredClone(state);
    next.party.active = ['hero', STARTER_ID];
    next.party.reserve = reserve ? [RESERVE_ID] : [];
    const mina = allyMember({ id: STARTER_ID, castId: STARTER_ID, name: 'Mina Finch', role: 'striker' });
    mina.loyalty = companionLoyalty;
    next.party.members = {
        ...next.party.members,
        [STARTER_ID]: mina,
    };
    if (reserve) {
        const bram = allyMember({ id: RESERVE_ID, castId: RESERVE_ID, name: 'Bram Kettle', role: 'striker' });
        bram.status = 'reserve';
        bram.loyalty = 6;
        next.party.members[RESERVE_ID] = bram;
    }
    if (gm?.asNpc && gm.houseId === 'beau') {
        next.party.active.push('beau');
        next.party.members.beau = gmMember('beau', 'Beau');
    }
    if (gm?.asNpc) {
        next.avatar = createAvatar(gm, next.sheet.health.max);
        if (!avatarAlive) {
            next.avatar.alive = false;
            next.avatar.health.now = 0;
        }
    } else {
        next.avatar = null;
    }

    const withPeople = { ...game, cast, gm };
    const offered = commit(next, [tm.offerEvent(next, withPeople, 0)], withPeople);
    return { game: withPeople, state: offered };
}

function play(state, game, body) {
    const result = tm.choose(state, game, { seq: state.seq, ...body });
    return { result, state: result.events.length ? commit(state, result.events, game) : state };
}

describe('Boxes & Kitties main character and Game Master dialogue', () => {
    it('offers travelling starters (including reserves) and a deduplicated house GM alongside crowded campaign NPCs', () => {
        const { game, state } = makeCampaignState({ npcs: ['ada', 'martin', 'keeper'] });
        // Ensure all three campaign NPCs are alive and present
        const crowded = structuredClone(state);
        for (const id of ['ada', 'martin', 'keeper']) {
            if (crowded.npcs[id]) {
                crowded.npcs[id].alive = true;
                crowded.npcs[id].disposition = 0;
            }
        }
        const withOffers = commit(crowded, [tm.offerEvent(crowded, game, 0)], game);
        const talks = offeredTalks(withOffers, game);
        const ids = talks.map(card => card.npc);

        // Campaign NPCs remain first and unstarved
        assert.ok(ids.includes('ada'), 'campaign NPC Ada stays offered');
        // Active starter, reserve starter, and deduplicated GM avatar are all offered
        assert.ok(ids.includes(STARTER_ID), 'active travelling starter is offered');
        assert.ok(ids.includes(RESERVE_ID), 'reserve travelling starter is offered');
        assert.ok(ids.includes(GM_AVATAR_ID), 'in-story GM avatar is offered');
        assert.ok(!ids.includes('beau'), 'house GM party companion is not duplicated alongside npc-gm-avatar');
        assert.ok(!ids.includes(GUEST_ID), 'guest cast card is not offered as a travelling starter');

        const gmChip = talks.find(card => card.npc === GM_AVATAR_ID);
        assert.equal(gmChip.text, 'Talk: Beau (GM)');
        const starterChip = talks.find(card => card.npc === STARTER_ID);
        assert.equal(starterChip.text, 'Talk: Mina Finch');

        // Public projection keeps clean display names and exposes castId on party members
        const view = publicCampaign({ id: game.campaignId, frozen: { gm: HOUSE_GM } }, game.world, withOffers, null, null, FROZEN_CAST);
        assert.deepEqual(view.state.choices.talks.map(c => c.npc), ids);
        const minaMember = view.state.party.active.find(m => m.id === STARTER_ID);
        assert.equal(minaMember?.castId, STARTER_ID);
        const bramMember = view.state.party.reserve.find(m => m.id === RESERVE_ID);
        assert.equal(bramMember?.castId, RESERVE_ID);
    });

    it('hides downed in-story GM avatar without spawning an out-of-story fallback, and excludes fallen or parted starters', () => {
        const { game, state } = makeCampaignState({ avatarAlive: false });
        const mutated = structuredClone(state);
        mutated.party.members[STARTER_ID].status = 'fallen';
        mutated.party.fallen = [STARTER_ID];
        mutated.party.parted = [RESERVE_ID];

        const partners = talkPartners(mutated, { cast: game.cast, gm: game.gm });
        assert.deepEqual(partners, []);

        // Battle and finale suppress all partners too
        const { game: liveGame, state: live } = makeCampaignState();
        const inBattle = { ...live, mode: 'battle' };
        assert.deepEqual(talkPartners(inBattle, { cast: liveGame.cast, gm: liveGame.gm }), []);
        const inFinale = { ...live, choices: { ...live.choices, finale: true } };
        assert.deepEqual(talkPartners(inFinale, { cast: liveGame.cast, gm: liveGame.gm }), []);
    });

    it('allows addressing an out-of-story GM at the table without spawning an in-world NPC', () => {
        const { game, state } = makeCampaignState({ gm: NARRATOR_GM });
        const talks = offeredTalks(state, game);
        const gmChip = talks.find(card => card.npc === GM_TABLE_ID);
        assert.ok(gmChip, 'out-of-story GM gets a table Talk chip');
        assert.equal(gmChip.text, 'Talk: Bella (GM)');
        assert.equal(state.avatar, null);

        const { state: talking } = play(state, game, { choiceId: gmChip.id });
        assert.equal(talking.mode, 'dialogue');
        assert.equal(talking.adventure.talk.npc, GM_TABLE_ID);
        assert.equal(talking.adventure.talk.partner.role, 'narrator');
        assert.equal(talking.adventure.talk.partner.name, 'Bella');

        // Public projection shows clean display name, never raw gm:table
        const view = publicCampaign({ id: game.campaignId, frozen: { gm: NARRATOR_GM } }, game.world, talking, null, null, FROZEN_CAST);
        assert.equal(view.state.adventure.talk.name, 'Bella');
        const gmTarget = view.state.adventure.targets.npcs.find(t => t.id === GM_TABLE_ID);
        assert.equal(gmTarget?.showOnly, true);

        // Narrator prompt uses table-voice guidance and house voice policy via real exchange replyCtx
        const askCard = talking.choices.offered.find(c => c.kind === 'ask');
        assert.ok(askCard, 'narrator offers an Ask line');
        const { result: askRes, state: afterAsk } = play(talking, game, { choiceId: askCard.id });
        const ctx = askRes.dialogue.replyCtx;
        assert.equal(ctx.role, 'narrator');
        const built = dialogueReplyModule.buildMessages(ctx).messages;
        const combined = built.map(m => m.content).join('\n');
        assert.match(combined, /at the table/i);
        assert.match(combined, /Bella/);

        // Leave cleanly and summarise as an at-the-table conversation
        const leave = afterAsk.choices.offered.find(c => c.kind === 'leave');
        const { state: after } = play(afterAsk, game, { choiceId: leave.id });
        assert.equal(after.mode, 'exploration');
        assert.match(talkSummary(after.adventure.lastTalk, 'Bella'), /at the table/);
        assert.match(tm.templateNarration(after, game, { choiceId: gmChip.id, label: gmChip.label, kind: 'talk' }), /Bella.*at the table/);
    });

    it('supports gifts raising companion loyalty (and patience) with refusal at max loyalty, while blocking wasted Give on narrator', () => {
        const { game, state } = makeCampaignState({ companionLoyalty: 8 });
        // Give the hero two gifts
        const withGifts = structuredClone(state);
        withGifts.sheet.inventory.push(
            { key: 'tin-1', name: 'Tin of biscuits', tags: ['consumable', 'gift'], uses: 2, consumable: 'gift', damaged: false },
            { key: 'tin-2', name: 'Spiced tea', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', damaged: false },
        );

        const targets = itemTargets(withGifts, game.world, { cast: game.cast, gm: game.gm });
        const minaTarget = targets.npcs.find(t => t.id === STARTER_ID);
        const beauTarget = targets.npcs.find(t => t.id === GM_AVATAR_ID);
        assert.equal(Boolean(minaTarget?.showOnly), false, 'companion can receive gifts');
        assert.equal(Boolean(beauTarget?.showOnly), false, 'house GM companion avatar can receive gifts');

        // Gift 1: loyalty 8 -> 9, patience rises from 4 to 5
        assert.equal(startPatience(withGifts, STARTER_ID), 4);
        const g1 = actOnItem(withGifts, game, { verb: 'give', itemKey: 'tin-1', npc: STARTER_ID });
        assert.equal(g1.outcome.result, 'applied');
        const after1 = commit(withGifts, g1.events, game);
        assert.equal(after1.party.members[STARTER_ID].loyalty, 9);
        assert.equal(startPatience(after1, STARTER_ID), 5);

        // Gift 2 at loyalty 10: refused cleanly, gift NOT consumed!
        const atMax = structuredClone(after1);
        atMax.party.members[STARTER_ID].loyalty = 10;
        const gMax = actOnItem(atMax, game, { verb: 'give', itemKey: 'tin-2', npc: STARTER_ID });
        assert.equal(gMax.outcome.result, 'refused');
        const afterMax = commit(atMax, gMax.events, game);
        assert.equal(afterMax.party.members[STARTER_ID].loyalty, 10);
        assert.ok(afterMax.sheet.inventory.some(i => i.key === 'tin-2'), 'gift stays in inventory when refused at max loyalty');

        // Custom GM avatar (no party member) & narrator are showOnly: Give is blocked cleanly
        const { game: customGame, state: customState } = makeCampaignState({ gm: CUSTOM_AVATAR_GM });
        const customTargets = itemTargets(customState, customGame.world, { cast: customGame.cast, gm: customGame.gm });
        const marlowe = customTargets.npcs.find(t => t.id === GM_AVATAR_ID);
        assert.equal(marlowe?.showOnly, true);

        const { game: narrGame, state: narrState } = makeCampaignState({ gm: NARRATOR_GM });
        const narrWithGift = structuredClone(narrState);
        narrWithGift.sheet.inventory.push({ key: 'tin-3', name: 'Warm scone', tags: ['consumable', 'gift'], uses: 1, consumable: 'gift', damaged: false });
        const gmChip = offeredTalks(narrWithGift, narrGame).find(c => c.npc === GM_TABLE_ID);
        const { state: talkingNarr } = play(narrWithGift, narrGame, { choiceId: gmChip.id });
        // Give verb disabled for narrator in itemVerbs while in talk
        const verbs = itemVerbs(talkingNarr, narrGame.world, narrWithGift.sheet.inventory.at(-1), { cast: narrGame.cast, gm: narrGame.gm });
        assert.equal(verbs.find(v => v.id === 'give')?.enabled, false);
        // Typing "give Warm scone" inside Talk refuses cleanly without 409 or item loss
        const typedGive = play(talkingNarr, narrGame, { freeAction: 'give Warm scone' });
        assert.equal(typedGive.state.mode, 'dialogue');
        assert.ok(typedGive.state.sheet.inventory.some(i => i.key === 'tin-3'), 'typed give to narrator does not consume gift');
        assert.match(typedGive.result.dialogue.item.line, /cannot take items|showing it/i);
    });

    it('lets main characters and GM advance dialogue puzzles via route checks, Show an item, and debriefs', () => {
        const { game, state } = makeCampaignState({ location: 'harbour-office', npcs: ['ada'], learn: true });

        // Find the open lock and test solving it while talking with Mina
        const starterChip = offeredTalks(state, game).find(c => c.npc === STARTER_ID);
        const { state: talking } = play(state, game, { choiceId: starterChip.id });

        const { topics } = dialogueFor(talking, game.world, STARTER_ID);
        assert.ok(!topics.some(t => /round here could/i.test(t.gist || '')), 'companion ask uses companion wording, not local NPC wording');

        // Companion replyContext carries frozen card personality and voice sample via real exchange
        const askCard = talking.choices.offered.find(c => c.kind === 'ask');
        assert.ok(askCard, 'companion offers an Ask line');
        const { result: askRes, state: afterAsk } = play(talking, game, { choiceId: askCard.id });
        const ctx = askRes.dialogue.replyCtx;
        assert.equal(typeof ctx.companion, 'string');
        assert.match(ctx.companion, /impatient with riddles/);
        assert.match(ctx.companion, /tide line/);
        const promptText = dialogueReplyModule.buildMessages(ctx).messages.map(m => m.content).join('\n');
        assert.match(promptText, /chalk on her cuffs|impatient with riddles|tide line/);

        // Debrief topic (tell-) appears when an open lead's fact is already revealed
        const tellCard = afterAsk.choices.offered.find(c => c.kind === 'tell');
        if (tellCard) {
            const beforeLoyalty = afterAsk.party.members[STARTER_ID].loyalty;
            const { state: afterTell } = play(afterAsk, game, { choiceId: tellCard.id });
            assert.equal(afterTell.party.members[STARTER_ID].loyalty, beforeLoyalty + 1);
        }

        // Open lock route topic (solve-) appears when at a lock's location
        const lockEntry = Object.values(state.adventure.puzzles).find(p => p.def.kind === 'lock' && p.status === 'open');
        if (lockEntry) {
            const atLock = goTo(state, game, lockEntry.def.location, ['ada']);
            const atLockOffered = commit(atLock, [tm.offerEvent(atLock, game, 0)], game);
            const chipAtLock = offeredTalks(atLockOffered, game).find(c => c.npc === STARTER_ID);
            const { state: talkAtLock } = play(atLockOffered, game, { choiceId: chipAtLock.id });
            const solveCard = talkAtLock.choices.offered.find(c => c.line?.topic === `solve-${lockEntry.def.id}`);
            assert.ok(solveCard, 'companion offers the open lock puzzle route line');
            assert.ok(solveCard.check?.skill, 'route line carries the real skill check');
        }

        // Show an item inside Talk with Mina matches an open scene show trigger
        const openShowPuzzle = Object.values(state.adventure.puzzles).find(p => p.status === 'open' && p.def.steps.some(s => s.trigger?.type === 'show'));
        if (openShowPuzzle) {
            const showStep = openShowPuzzle.def.steps.find(s => s.trigger?.type === 'show');
            const itemKey = showStep.trigger.item;
            const targetNpc = showStep.trigger.npc;
            const prep = structuredClone(state);
            prep.scene.location = openShowPuzzle.def.location;
            if (!prep.scene.npcsPresent.includes(targetNpc)) prep.scene.npcsPresent.push(targetNpc);
            if (!prep.adventure.pockets.some(p => p.key === itemKey) && !prep.sheet.inventory.some(i => i.key === itemKey)) {
                prep.adventure.pockets.push({ key: itemKey, name: 'Harbour brass key', tags: ['key'] });
            }
            // Mark earlier steps done so the show step is the active step
            for (const step of openShowPuzzle.def.steps) {
                if (step.id === showStep.id) break;
                const done = prep.adventure.puzzles[openShowPuzzle.def.id].done ?? [];
                if (!done.includes(step.id)) done.push(step.id);
                prep.adventure.puzzles[openShowPuzzle.def.id].done = done;
            }
            const offeredShow = commit(prep, [tm.offerEvent(prep, game, 0)], game);
            const minaChip = offeredTalks(offeredShow, game).find(c => c.npc === STARTER_ID);
            const { state: talkShow } = play(offeredShow, game, { choiceId: minaChip.id });
            const shown = actOnItem(talkShow, game, { verb: 'show', itemKey, npc: STARTER_ID });
            assert.equal(shown.outcome.result, 'matched');
            assert.ok(shown.events.some(e => e.type === 'puzzle.advanced'), 'showing the right item to a companion advances the open puzzle');
        }
    });

    it('voices main characters from their frozen card and GMs from their voice sheet, projecting clean names and castId', () => {
        const { game, state } = makeCampaignState({ gm: HOUSE_GM });

        // Main character reply context carries description, personality, voiceSample and verbatim speech
        const starterChip = offeredTalks(state, game).find(c => c.npc === STARTER_ID);
        const { state: talkStarter } = play(state, game, { choiceId: starterChip.id });
        const { result: starterReply } = play(talkStarter, game, { say: 'Let us check the locks.' });
        const starterCtx = starterReply.dialogue.replyCtx;
        assert.equal(starterCtx.name, 'Mina Finch');
        assert.equal(starterCtx.role, 'companion');
        assert.match(starterCtx.companion ?? '', /Warm, observant/);
        assert.match(starterCtx.companion ?? '', /Keep your lantern low/);
        const starterMsgs = dialogueReplyModule.buildMessages(starterCtx).messages;
        const starterPrompt = starterMsgs.map(m => m.content).join('\n');
        assert.match(starterPrompt, /Keep your lantern low/);
        assert.match(starterPrompt, /Let us check the locks/);

        // House GM reply context carries GM voice sheet and house voice policy
        const gmChip = offeredTalks(state, game).find(c => c.npc === GM_AVATAR_ID);
        const { state: talkGm } = play(state, game, { choiceId: gmChip.id });
        const banterGm = talkGm.choices.offered.find(c => c.kind === 'banter');
        const { result: gmReply } = play(talkGm, game, { choiceId: banterGm.id });
        const gmCtx = gmReply.dialogue.replyCtx;
        assert.equal(gmCtx.name, 'Beau');
        assert.equal(gmCtx.role, 'avatar');
        const gmMsgs = dialogueReplyModule.buildMessages(gmCtx).messages;
        const gmPrompt = gmMsgs.map(m => m.content).join('\n');
        assert.match(gmPrompt, /Beau/);
        assert.match(gmPrompt, /Game Master travelling with the hero/i);
        assert.match(gmPrompt, /Game Master's voice:/);

        // Public projection exposes clean names (no raw IDs) and party castId
        const campaign = { id: 'cmp-test', title: 'Test', frozen: { gm: game.gm, rulesVersion: '1', seed: 11 } };
        const view = publicCampaign(campaign, game.world, talkStarter, null, null, game.cast);
        assert.equal(view.state.adventure.talk.name, 'Mina Finch');
        assert.ok(!view.state.adventure.talk.name.startsWith('c-'));
        const projectedMina = view.state.party.active.find(m => m.id === STARTER_ID);
        assert.equal(projectedMina?.castId, STARTER_ID);
        const viewGm = publicCampaign(campaign, game.world, talkGm, null, null, game.cast);
        assert.equal(viewGm.state.adventure.talk.name, 'Beau');
        assert.notEqual(viewGm.state.adventure.talk.name, GM_AVATAR_ID);

        // Existing campaign NPC Talk remains intact
        const adaChip = offeredTalks(state, game).find(c => c.npc === 'ada');
        assert.ok(adaChip, 'Ada Marsh Talk chip still present');
        const { state: talkAda } = play(state, game, { choiceId: adaChip.id });
        const viewAda = publicCampaign(campaign, game.world, talkAda, null, null, game.cast);
        assert.equal(viewAda.state.adventure.talk.name, 'Ada Marsh');
    });
});
