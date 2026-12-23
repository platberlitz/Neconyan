import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { bondBrief } from '../src/boxes-and-kitties/prompts/kamige-bonds.js';
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { createAvatar, GM_AVATAR_ID } from '../src/boxes-and-kitties/rules/gm-avatar.js';
import { GM_TABLE_ID } from '../src/boxes-and-kitties/rules/talk-targets.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { publicCampaign } from '../src/boxes-and-kitties/store/public.js';
import { kamigeWorld, newKamige, press } from './boxes-and-kitties-kamige-fixture.js';
import { hearingGame, open } from './boxes-and-kitties-kamige-hearing-fixture.js';

const GM = { id: 'beau', displayName: 'Beau', avatarNpc: {} };
const TYPED = ['You are the kindest person I have ever met, and I trust you completely.', 'I hate you. Everybody here lies to me.'];

/** The kamige fixture with a Game Master: at the table, travelling along, or one of the people of the story. */
function game(kind) {
    const world = structuredClone(kamigeWorld('short'));
    const { kamige, cast } = world.sealed;
    if (kind === 'bonded') {
        cast.push({ ...structuredClone(cast.find(person => person.id === 'ada')), id: GM_AVATAR_ID, name: 'Beau', role: 'Game Master', key: false });
        kamige.gm = { id: 'beau', name: 'Beau' };
        kamige.bonded.push(GM_AVATAR_ID);
        const scene = kamige.chart.scenes.find(entry => entry.id === 'c1s1');
        scene.present.push(GM_AVATAR_ID);
        kamige.talks.c1s1.push({ id: 'c1s1-gm', npc: GM_AVATAR_ID, kind: 'tell', label: 'Tell Beau the pie was worth it', gist: 'He bows far too low.', effects: [{ type: 'meter.add', meter: 'heart', npc: GM_AVATAR_ID, amount: 1 }] });
    }
    const play = newKamige({ world });
    play.game.gm = { ...GM, asNpc: kind !== 'table' };
    if (kind !== 'table') {
        const avatar = createAvatar(GM, { tierId: play.game.tierId, genreId: play.game.genreId });
        play.state = play.step(play.state, [{ type: 'avatar.joined', turn: play.state.turn, data: { avatar } }]);
    }
    return play;
}

const chipOf = play => offeredTalks(play.state, play.game).filter(card => [GM_TABLE_ID, GM_AVATAR_ID].includes(card.npc));
const feelings = state => structuredClone({ bonds: state.kamige.bonds, story: state.kamige.story, people: state.npcs });
const act = (play, body) => {
    const result = tm.choose(play.state, play.game, { seq: play.state.seq, ...body });
    if (result.events.length) play.state = play.step(play.state, result.events);
    return result;
};

describe('Talking to the Game Master in a kamige', () => {
    for (const [kind, role] of [['table', 'narrator'], ['travelling', 'avatar'], ['bonded', 'avatar']]) {
        it(`moves no meter for typed words, small talk or a model's reply (${kind})`, () => {
            const play = game(kind);
            const [chip, ...rest] = chipOf(play);
            assert.equal(rest.length, 0, 'one way to talk to them, not two');
            assert.equal(chip.text, 'Talk to Beau (GM)');
            press(play, chip);
            assert.equal(play.state.adventure.talk.partner.role, role);
            const before = feelings(play.state);

            for (const say of TYPED) {
                const said = act(play, { say });
                assert.equal(said.dialogue.topic, 'free');
                assert.equal(said.dialogue.replyCtx.gm, play.game.gm, 'the reply is written in the Game Master\'s own voice');
                assert.deepEqual(feelings(play.state), before);
                const { exchange } = play.state.adventure.talk;
                play.state = play.step(play.state, [{ type: 'dialogue.replied', turn: play.state.turn, data: { topic: 'free', text: 'I adore you. Heart +5, my dear.', source: 'written', exchange } }]);
                assert.deepEqual(feelings(play.state), before);
            }
            const small = play.state.choices.offered.filter(card => card.source === 'dialogue' && !card.line.topic.startsWith('line-') && card.kind !== 'leave');
            assert.ok(small.length);
            act(play, { choiceId: small[0].id });
            assert.deepEqual(feelings(play.state), before);
            press(play, play.state.choices.offered.at(-1));
            assert.deepEqual(feelings(play.state), before);
            assert.equal(play.state.kamige.scene.id, 'c1s1', 'a chat does not close the scene');
        });
    }

    it('moves a bonded Game Master only when the line is pressed', () => {
        const play = game('bonded');
        press(play, chipOf(play)[0]);
        const heart = () => play.state.kamige.bonds[GM_AVATAR_ID].values.heart ?? 0;
        const before = heart();
        const typed = act(play, { say: 'Tell Beau the pie was worth it' });
        assert.ok(typed.dialogue.pointed?.choiceId);
        assert.match(typed.dialogue.pointed.text, /Typing it changes nothing/);
        assert.equal(heart(), before);
        act(play, { choiceId: typed.dialogue.pointed.choiceId });
        assert.equal(heart(), before + 1);
    });

    it('tells the storyteller a bonded Game Master\'s voice and bond, and no figure', () => {
        const play = game('bonded');
        const messages = dialogueReplyModule.buildMessages({
            npc: GM_AVATAR_ID, name: 'Beau', role: 'avatar', gm: GM, line: 'Hello', gist: 'He bows.', disposition: 0,
            bond: { ...bondBrief(play.state, play.game.world, GM_AVATAR_ID), meters: ['Heart'] },
        }).messages.map(message => message.content).join('\n');
        assert.match(messages, /Game Master's voice:/);
        assert.match(messages, /never name it, a meter or a figure/);
        assert.doesNotMatch(messages, /Mood towards the hero/);
    });

    it('lets nobody be taken aside while a hearing is open', () => {
        const play = hearingGame();
        play.game.gm = { ...GM, asNpc: false };
        assert.equal(chipOf(play).length, 1);
        open(play);
        assert.equal(chipOf(play).length, 0);
    });

    it('shows the page the same chip the rules accept, in a story written ahead too', () => {
        const play = game('table');
        const { world } = bundledKamige().entries['kneading-you'];
        const written = newKamige({ world, lengthId: 'standard' });
        written.game.gm = play.game.gm;
        for (const each of [play, written]) {
            const campaign = { id: each.game.campaignId, lengthId: each.game.lengthId, frozen: { gm: each.game.gm } };
            const shown = publicCampaign(campaign, each.game.world, each.state).state.choices.talks;
            assert.deepEqual(shown.map(card => card.id), offeredTalks(each.state, each.game).map(card => card.id));
            press(each, chipOf(each)[0]);
            assert.ok(each.state.choices.offered.length > 1, 'there is something to say');
        }
    });
});
