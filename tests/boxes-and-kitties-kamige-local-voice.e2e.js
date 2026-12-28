import { expect, test } from '@playwright/test';

import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { offeredTalks } from '../src/boxes-and-kitties/rules/dialogue.js';
import { choose } from '../src/boxes-and-kitties/rules/turn-machine.js';
import { newKamige, press } from './boxes-and-kitties-kamige-fixture.js';

for (const role of ['starter', 'guest']) {
    test(`a Written story line uses the exact frozen ${role}'s voice`, () => {
        const play = newKamige();
        const { game } = play;
        const local = game.world.sealed.cast.find(person => person.id === 'ada');
        const description = 'A harbour clerk with ink along her cuffs.';
        const personality = 'Tender, proud and entirely too literal.';
        const voiceSample = 'Mind the tide, darling. It keeps its own hours.';
        const stranger = 'The same name does not make me the same person.';
        game.cast = { members: [
            { id: 'someone-else', name: local.name, role, voiceSample: stranger },
            { id: local.id, name: local.name, role, description, personality, voiceSample },
        ] };
        press(play, offeredTalks(play.state, game).find(card => card.npc === local.id));
        const line = play.state.choices.offered.find(card => card.line?.topic === 'line-c1s1-must');
        expect(line).toBeDefined();
        const { dialogue } = choose(play.state, game, { seq: play.state.seq, choiceId: line.id });
        expect(dialogue.reply.source).toBe('gist');
        expect(dialogue.replyCtx).toMatchObject({ role: local.role, disposition: play.state.npcs[local.id].disposition });
        const prompt = dialogueReplyModule.buildMessages(dialogue.replyCtx).messages.map(message => message.content).join('\n');
        for (const detail of [description, personality, voiceSample]) expect.soft(prompt).toContain(detail);
        expect(prompt).not.toContain(stranger);
        expect(JSON.stringify(dialogue.reply)).not.toContain(voiceSample);
    });
}
