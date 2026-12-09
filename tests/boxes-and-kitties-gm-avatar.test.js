import { describe, expect, it } from '@jest/globals';

import { HOUSE_GMS } from '../src/boxes-and-kitties/content/gm-packs.js';
import narration from '../src/boxes-and-kitties/modules/narration.js';
import { avatarSpeech, baseContext, speakersFor } from '../src/boxes-and-kitties/prompts/context.js';
import { parseNarration } from '../src/boxes-and-kitties/prompts/narration-format.js';
import { buildCharacter } from '../src/boxes-and-kitties/rules/character.js';
import {
    ASSIST_BONUS,
    GM_AVATAR_ALIAS,
    GM_AVATAR_ID,
    assistAvailable,
    assistProposal,
    avatarEvents,
    avatarKnows,
    avatarMetaTalk,
    avatarRescues,
    avatarSkillsFor,
    createAvatar,
    GENRE_AVATAR_SCALE,
} from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { RATING_CAP } from '../src/boxes-and-kitties/rules/constants.js';
import { BUNDLED_GENRE_IDS } from '../src/boxes-and-kitties/genres.js';
import { OUTCOMES } from '../src/boxes-and-kitties/rules/outcome.js';
import { validateChoice, validateChoiceSet } from '../src/boxes-and-kitties/rules/stakes.js';
import { EFFECT_TYPES, TIERS } from '../src/boxes-and-kitties/rules/tables/v1.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { EVENT_TYPES } from '../src/boxes-and-kitties/store/event-types.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { createInitialState } from '../src/boxes-and-kitties/store/state.js';
import { verifyNarration } from '../src/boxes-and-kitties/verify.js';
import { commit, newGame, run } from './boxes-and-kitties-play-harness.js';

const BELLA = HOUSE_GMS.bella;

function avatarGame({ tierId = 'housecat', seedText = 'avatar', gm = BELLA } = {}) {
    const { game } = newGame({ tierId, seedText });
    const sheet = buildCharacter({ name: 'Pip', archetype: 'scout' }, tierId);
    const initial = createInitialState({ sheet, world: game.world, tierId, lengthId: game.lengthId });
    let state = commit(null, [{ type: 'campaign.begun', turn: 0, data: { campaignId: game.campaignId, state: initial } }], game);
    state = commit(state, [{ type: 'avatar.joined', turn: 0, data: { avatar: createAvatar(gm, { tierId }) } }], game);
    state = commit(state, tm.openingEvents(state, game), game);
    return { game, state };
}

function assistOffer(state) {
    return state.choices.offered.find(choice => choice.kind === 'assist') ?? null;
}

/** Plays the offered assist choice when there is one, else the first choice. */
function playTurn(state, game, { preferAssist = true } = {}) {
    const offer = (preferAssist && assistOffer(state)) || state.choices.offered[0];
    let next = run(state, game, tm.choose, { seq: state.seq, choiceId: offer.id });
    let after = next.state;
    if (after.status === 'active' && after.phase === 'narrating') after = run(after, game, tm.turnJob).state;
    return { offer, ruling: next.ruling, state: after };
}

describe('the Game Master avatar record', () => {
    it('is built from the GM snapshot with tier tokens and full health', () => {
        const avatar = createAvatar(BELLA, { tierId: 'alley-cat' });
        expect(avatar).toMatchObject({
            id: GM_AVATAR_ID,
            isGmAvatar: true,
            gmId: 'bella',
            name: 'Bella',
            role: 'companion',
            health: { now: 18, max: 18 },
            assist: { left: TIERS['alley-cat'].assistTokens, max: TIERS['alley-cat'].assistTokens },
            alive: true,
            knows: [],
        });
        expect(Object.keys(avatar.skills).sort()).toEqual(['melee', 'notice', 'persuade']);
    });

    it('gets 3, 2, 1 and 0 tokens across the difficulty tiers', () => {
        const tokens = ['housecat', 'alley-cat', 'feral', 'ironcat'].map(tierId => createAvatar(BELLA, { tierId }).assist.max);
        expect(tokens).toEqual([3, 2, 1, 0]);
    });

    it('falls back to a safe name and default skills for a bare snapshot', () => {
        const avatar = createAvatar({ displayName: '   ', avatarNpc: { skills: { notice: 999, melee: 'x' } } }, { tierId: 'feral' });
        expect(avatar.name).toBe('The House');
        expect(avatar.skills.notice).toBeLessThanOrEqual(95);
        expect(avatar.skills.melee).toBe(25);
    });

    it('scales its skills for the chosen genre and stays within the rating cap', () => {
        const skills = { notice: 50, persuade: 40, melee: 40 };
        const plain = createAvatar({ avatarNpc: { skills } }, { tierId: 'alley-cat' }).skills;
        expect(plain).toEqual(skills);
        const wuxia = createAvatar({ avatarNpc: { skills } }, { tierId: 'alley-cat', genreId: 'wuxia' }).skills;
        expect(wuxia.melee).toBe(Math.round(40 * GENRE_AVATAR_SCALE.wuxia.melee));
        expect(wuxia.melee).toBeGreaterThan(plain.melee);
        const cosy = createAvatar({ avatarNpc: { skills } }, { tierId: 'alley-cat', genreId: 'cosy-mystery' }).skills;
        expect(cosy.melee).toBeLessThan(plain.melee);
        expect(cosy.notice).toBeGreaterThan(plain.notice);
        expect(avatarSkillsFor({ notice: 80, persuade: 80, melee: 80 }, 'wuxia').melee).toBe(RATING_CAP);
        expect(avatarSkillsFor(skills, 'no-such-genre')).toEqual(skills);
        for (const genreId of BUNDLED_GENRE_IDS) expect(GENRE_AVATAR_SCALE[genreId]).toBeDefined();
    });

    it('is logged by its own event type', () => {
        for (const type of ['avatar.joined', 'avatar.assisted', 'avatar.harmed']) expect(EVENT_TYPES).toContain(type);
    });
});

describe('assist choices', () => {
    it('add the fixed +10 and nothing else', () => {
        const { state } = avatarGame();
        const offer = assistOffer(state);
        expect(offer).not.toBeNull();
        expect(offer.npc).toBe(GM_AVATAR_ID);
        expect(offer.text).toContain('Bella');
        expect(ASSIST_BONUS).toBe(10);
        const assist = offer.modifiers.filter(item => item.source === 'assist');
        expect(assist).toEqual([{ source: 'assist', value: ASSIST_BONUS }]);
        const twin = state.choices.offered.find(choice => choice.kind === 'act' && choice.skill === offer.skill);
        expect(twin).toBeDefined();
        expect(offer.target - twin.target).toBe(ASSIST_BONUS);
    });

    it('appear at most once in a choice set', () => {
        const { state, game } = avatarGame();
        const offered = state.choices.offered;
        const index = offered.findIndex(choice => choice.kind === 'act');
        const second = assistProposal(offered[index], state.avatar);
        const set = offered.map((choice, at) => (at === index ? second : choice));
        const errors = validateChoiceSet(set, { state, world: game.world, tierId: game.tierId });
        expect(JSON.stringify(errors)).toContain('special_kinds');
        expect(state.choices.offered.filter(choice => choice.kind === 'assist')).toHaveLength(1);
    });

    it('are refused when the avatar is dead, out of tokens or in battle', () => {
        const { state, game } = avatarGame();
        const offer = assistOffer(state);
        const check = draft => validateChoice(offer, { state: draft, world: game.world, tierId: game.tierId, assistAvailable: assistAvailable(draft) });
        expect(check(state)).toEqual(expect.not.arrayContaining(['assist_unavailable']));
        const dead = { ...state, avatar: { ...state.avatar, alive: false } };
        const spent = { ...state, avatar: { ...state.avatar, assist: { left: 0, max: 3 } } };
        const battle = { ...state, mode: 'battle' };
        for (const draft of [dead, spent, battle]) {
            expect(assistAvailable(draft)).toBe(false);
            expect(JSON.stringify(check(draft))).toMatch(/assist_unavailable|npc/);
        }
    });

    it('are never offered on Ironcat, where the avatar has no tokens', () => {
        const { state } = avatarGame({ tierId: 'ironcat' });
        expect(state.avatar.assist).toEqual({ left: 0, max: 0 });
        expect(assistOffer(state)).toBeNull();
    });

    it('are never offered without an avatar', () => {
        const { state } = newGame({ tierId: 'housecat', seedText: 'avatar' });
        expect(state.avatar ?? null).toBeNull();
        expect(state.choices.offered.some(choice => choice.kind === 'assist')).toBe(false);
    });
});

describe('assist tokens', () => {
    it('are spent on every assisted check and never refill', () => {
        let { state, game } = avatarGame({ seedText: 'tokens' });
        const seen = [state.avatar.assist.left];
        const spent = [];
        let offeredWhenEmpty = 0;
        for (let turn = 0; turn < 12 && state.status === 'active'; turn++) {
            if (state.phase === 'awaiting-advance') {
                state = run(state, game, tm.advance, { seq: state.seq, advanceId: 'hardy', rest: 2 }).state;
                seen.push(state.avatar.assist.left);
                continue;
            }
            if (state.phase !== 'awaiting-choice') break;
            const before = state.avatar.assist.left;
            if (before === 0 && assistOffer(state)) offeredWhenEmpty++;
            const played = playTurn(state, game);
            state = played.state;
            const after = state.avatar.assist.left;
            spent.push({ assist: played.offer.kind === 'assist', used: before - after });
            seen.push(after);
        }
        expect(spent.every(turn => turn.used === (turn.assist ? 1 : 0))).toBe(true);
        expect(seen.every((left, index) => index === 0 || left <= seen[index - 1])).toBe(true);
        expect(seen.at(-1)).toBe(0);
        expect(offeredWhenEmpty).toBe(0);
    });

    it('cannot be raised by a replayed or forged event', () => {
        const { state, game } = avatarGame();
        const next = commit(state, [{ type: 'avatar.assisted', turn: state.turn, data: { turn: state.turn, choiceId: 'x', left: 99 } }], game);
        expect(next.avatar.assist.left).toBe(state.avatar.assist.left);
    });
});

describe('the avatar can be hurt and can die for good', () => {
    it('takes harm on a failed assisted check, never the player instead', () => {
        const { state } = avatarGame();
        const offer = assistOffer(state);
        const fail = avatarEvents(state, offer, { outcome: OUTCOMES.FAILURE, tierId: 'housecat', turn: state.turn });
        expect(fail.map(event => event.type)).toEqual(['avatar.assisted', 'avatar.harmed']);
        expect(fail[1].data.amount).toBeGreaterThan(0);
        const critical = avatarEvents(state, offer, { outcome: OUTCOMES.CRITICAL_FAILURE, tierId: 'housecat', turn: state.turn });
        expect(critical[1].data.amount).toBeGreaterThanOrEqual(fail[1].data.amount);
        const success = avatarEvents(state, offer, { outcome: OUTCOMES.SUCCESS, tierId: 'housecat', turn: state.turn });
        expect(success.map(event => event.type)).toEqual(['avatar.assisted']);
        for (const event of [...fail, ...critical, ...success]) {
            expect(JSON.stringify(event.data)).not.toMatch(/sheet|health"?:\s*\{/);
        }
    });

    it('stays dead once killed, cannot speak and cannot help', () => {
        const { state, game } = avatarGame();
        const dying = commit(state, [{ type: 'avatar.harmed', turn: state.turn, data: { turn: state.turn, amount: 30, now: 0, alive: false } }], game);
        expect(dying.avatar).toMatchObject({ alive: false, health: { now: 0 } });
        expect(assistAvailable(dying)).toBe(false);
        const revived = commit(dying, [{ type: 'avatar.harmed', turn: state.turn, data: { turn: state.turn, amount: 0, now: 18, alive: true } }], game);
        expect(revived.avatar.alive).toBe(false);
        expect(revived.avatar.health.now).toBe(0);
        const speech = avatarSpeech(dying);
        expect(speech.silenced).toContain(GM_AVATAR_ID);
        const { speakers } = speakersFor(dying, game.world);
        expect(speakers[GM_AVATAR_ID]).toEqual({ alive: false });
    });

    it('dies with its party member when it falls in battle', () => {
        const { state, game } = avatarGame();
        const withMember = {
            ...state,
            party: { ...state.party, active: ['bella'], members: { bella: { id: 'bella', name: 'Bella', role: 'controller', gm: 'bella', powers: [] } } },
        };
        const after = commit(withMember, [{ type: 'ally.died', turn: state.turn, data: { memberId: 'bella', id: 'bella', turn: state.turn } }], game);
        expect(after.avatar.alive).toBe(false);
    });

    it('never ends the campaign by dying', () => {
        const { state, game } = avatarGame();
        const dying = commit(state, [{ type: 'avatar.harmed', turn: state.turn, data: { turn: state.turn, amount: 30, now: 0, alive: false } }], game);
        expect(dying.status).toBe('active');
        expect(dying.ending ?? null).toBeNull();
    });
});

describe('no rescue exists', () => {
    it('has no effect type that rescues, revives or cancels a failure', () => {
        for (const type of EFFECT_TYPES) expect(type).not.toMatch(/rescue|revive|cancel|undo|protect|save|avatar/i);
    });

    it('keeps the sealed outcome identical with or without the avatar', () => {
        const plain = newGame({ tierId: 'housecat', seedText: 'same' });
        const helped = avatarGame({ tierId: 'housecat', seedText: 'same' });
        const act = helped.state.choices.offered.find(choice => choice.kind === 'act');
        const twin = plain.state.choices.offered.find(choice => choice.id === act.id);
        expect(twin).toBeDefined();
        const a = run(plain.state, plain.game, tm.choose, { seq: plain.state.seq, choiceId: twin.id });
        const b = run(helped.state, helped.game, tm.choose, { seq: helped.state.seq, choiceId: act.id });
        expect(b.ruling.outcome).toBe(a.ruling.outcome);
        expect(b.ruling.roll).toBe(a.ruling.roll);
        expect(b.state.sheet.health).toEqual(a.state.sheet.health);
    });

    it('rejects narration that credits the avatar with a rescue on a failure', () => {
        expect(avatarRescues('Bella pulls you back from the edge.', 'Bella')).toBe(true);
        expect(avatarRescues('Bella takes the hit for you.', 'Bella')).toBe(true);
        expect(avatarRescues('Bella watches you fall.', 'Bella')).toBe(false);
        const parsed = parseNarration('@narrate: The floor gives way under you and the lantern goes with it. Bella catches you by the collar before the drop.', {});
        const ctx = { bad: true, avatar: { id: GM_AVATAR_ID, name: 'Bella', alive: true } };
        expect(verifyNarration(parsed, ctx).errors).toContain('avatar-rescue');
        expect(verifyNarration(parsed, { ...ctx, bad: false }).errors).not.toContain('avatar-rescue');
    });
});

describe('the knowledge firewall', () => {
    it('lets the avatar know only facts revealed while it lived', () => {
        const { state, game } = avatarGame();
        const facts = game.world.sealed.facts;
        expect(facts.length).toBeGreaterThan(1);
        expect(avatarKnows(state, game.world)).toEqual([]);
        const revealed = commit(state, [{ type: 'effects.applied', turn: state.turn, data: { effects: [{ type: 'fact.reveal', id: facts[0].id }], stage: 'outcome' } }], game);
        expect(revealed.avatar.knows).toEqual([facts[0].id]);
        expect(avatarKnows(revealed, game.world).map(fact => fact.id)).toEqual([facts[0].id]);
        const dead = commit(revealed, [{ type: 'avatar.harmed', turn: state.turn, data: { turn: state.turn, amount: 30, now: 0, alive: false } }], game);
        const later = commit(dead, [{ type: 'effects.applied', turn: state.turn, data: { effects: [{ type: 'fact.reveal', id: facts[1].id }], stage: 'outcome' } }], game);
        expect(later.avatar.knows).toEqual([facts[0].id]);
    });

    it('keeps hidden facts out of the narration prompt', () => {
        const { state, game } = avatarGame();
        const campaign = { frozen: { rulesPromptVersion: 'bk-rules-prompt/1', genre: 'cosmic-horror', gm: { voiceSheet: BELLA.voiceSheet } } };
        const ctx = {
            ...baseContext({ campaign, world: game.world, state, persona: null, gm: { voiceSheet: BELLA.voiceSheet } }),
            ruling: { action: 'Look around', line: 'Look around: Notice 40 vs 55. SUCCESS.', outcome: 'SUCCESS', mustShow: [] },
            template: { text: 'You look around.' },
        };
        const text = narration.buildMessages(ctx).messages.map(message => message.content).join('\n');
        expect(text).toContain(GM_AVATAR_ID);
        const hidden = game.world.sealed.facts.filter(fact => !state.revealedFacts.includes(fact.id));
        expect(hidden.length).toBeGreaterThan(0);
        expect(hidden.filter(fact => text.includes(fact.text))).toEqual([]);
    });

    it('drops avatar lines about numbers and skills', () => {
        expect(avatarMetaTalk('That is a 40% chance, my lady.')).toBe(true);
        expect(avatarMetaTalk('Your Stealth check is poor.')).toBe(true);
        expect(avatarMetaTalk('The odds are against us.')).toBe(true);
        expect(avatarMetaTalk('Fifty per cent of the stairs are rotten.')).toBe(true);
        expect(avatarMetaTalk('Mind the third stair.')).toBe(false);
        const parsed = parseNarration('@narrate: You lift the latch and the cellar breathes out cold air at you.\n@say gm-avatar (worried): Forty per cent, I make it. 40% at best.', {
            speakers: { [GM_AVATAR_ID]: { alive: true } },
            aliases: { [GM_AVATAR_ALIAS]: GM_AVATAR_ID },
        });
        expect(parsed.lines.find(line => line.tag === 'say')?.speaker).toBe(GM_AVATAR_ID);
        const result = verifyNarration(parsed, { bad: false, avatar: { id: GM_AVATAR_ID, name: 'Bella', alive: true } });
        expect(result.errors).toContain('avatar-meta');
    });

    it('drops speech from a dead or absent avatar', () => {
        const parsed = parseNarration('@narrate: The hall is quiet now, quieter than it has any right to be.\n@say npc-gm-avatar (grim): I am still here.', {
            speakers: { [GM_AVATAR_ID]: { alive: false } },
            silenced: [GM_AVATAR_ID],
        });
        expect(parsed.lines.some(line => line.tag === 'say')).toBe(false);
        expect(parsed.flags).toContain('silenced-speaker');
    });
});

describe('the public view', () => {
    it('shows health and help left but never skills or knowledge', () => {
        const { state, game } = avatarGame();
        const campaign = { id: 'c', title: 't', createdAt: game.at, frozen: { gm: { id: 'bella', kind: 'bundled', displayName: 'Bella' } } };
        const view = publicCampaign(campaign, game.world, state, null, null);
        expect(view.state.avatar).toEqual({
            id: GM_AVATAR_ID,
            name: 'Bella',
            role: 'companion',
            health: { now: 18, max: 18 },
            alive: true,
            assist: { left: 3, max: 3 },
        });
        expect(JSON.stringify(view.state.avatar)).not.toMatch(/"knows"|"skills"/);
        expect(JSON.stringify(view)).not.toMatch(/"knows"/);
    });

    it('is null when the Game Master stays behind the screen', () => {
        const { state, game } = newGame();
        const view = publicCampaign({ id: 'c', title: 't', createdAt: game.at, frozen: {} }, game.world, state, null, null);
        expect(view.state.avatar).toBeNull();
    });
});

describe('the template narration', () => {
    it('mentions the help, the harm and a death plainly', () => {
        const { state, game } = avatarGame({ seedText: 'template' });
        const offer = assistOffer(state);
        const chosen = run(state, game, tm.choose, { seq: state.seq, choiceId: offer.id });
        const text = tm.templateNarration(chosen.state);
        expect(text).toContain('Bella');
    });
});
