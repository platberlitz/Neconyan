import { describe, expect, test } from '@jest/globals';
import { beatsForTurn, speakerOf, stageActorsForBeat, stageFocusFor } from '../public/scripts/boxes-and-kitties/shared/beats.js';
import { spriteFor } from '../public/scripts/boxes-and-kitties/shared/gm-face.js';

const BEAU_SRC = 'img/boxes-and-kitties/core/gm-beau-neutral.webp';
const BEAU = `/${BEAU_SRC}`;
const NAHIDA_ID = 'c-0123456789abcdef0123';
const NAHIDA = `/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/cast/${NAHIDA_ID}/portrait`;

function sumeruView({ gmSprites = { neutral: BEAU_SRC } } = {}) {
    return {
        id: 'aaaaaaaaaaaaaaaaaaaa',
        frozen: { gm: { id: 'beau', displayName: 'Beau', kind: 'house', sprites: gmSprites } },
        persona: { name: 'Traveller' },
        state: {
            avatar: { id: 'beau', name: 'Beau' },
            party: [{ id: 'beau', name: 'Beau', gm: true }],
            npcs: [{ id: 'tighnari', name: 'Tighnari' }, { id: 'cyno', name: 'Cyno' }],
            cast: [],
        },
        invitedCast: { count: 1, members: [{ id: NAHIDA_ID, name: 'Nahida', role: 'guest', portraitUrl: NAHIDA }] },
    };
}

function stageFor(line, view = sumeruView()) {
    const [beat] = beatsForTurn({ n: 1, lines: [line] }, view);
    const gm = { name: 'Beau', portraitUrl: spriteFor(view.frozen.gm.sprites, 'neutral'), isCatArt: true };
    const stage = stageActorsForBeat(beat, { gm, pageKind: 'beat' });
    const focus = stageFocusFor(beat, 'beat', [stage.primary, stage.secondary]);
    return { beat, stage, focus };
}

describe('Boxes & Kitties speaker and sprite identity', () => {
    test.each([
        ['GM speech tagged gm', { tag: 'say', speaker: 'gm', text: 'Welcome to Sumeru City.' }, 'gm', 'Beau'],
        ['House GM companion id', { tag: 'say', speaker: 'npc-gm-avatar', text: 'Stay close.' }, 'gm', 'Beau'],
        ['legacy gm-avatar id', { tag: 'say', speaker: 'gm-avatar', text: 'Stay close.' }, 'gm', 'Beau'],
        ['GM party member', { tag: 'say', speaker: 'beau', text: 'This way.' }, 'gm', 'Beau'],
        ['narration with a speaker attribute', { tag: 'narrate', speaker: 'tighnari', text: 'Leaves fall.' }, 'gm', 'Beau'],
        ['known NPC', { tag: 'say', speaker: 'tighnari', text: 'Mind the mushrooms.' }, 'tighnari', 'Tighnari'],
        ['invited main character', { tag: 'say', speaker: NAHIDA_ID, text: 'Hello.' }, NAHIDA_ID, 'Nahida'],
        ['unknown speaker', { tag: 'say', speaker: 'alhaitham', text: 'Hm.' }, 'alhaitham', 'Alhaitham'],
    ])('%s keeps nameplate, speaker id and lit sprite on one actor', (_label, line, speakerId, name) => {
        const { beat, stage, focus } = stageFor(line);
        const id = speakerId === 'gm' ? 'gm' : speakerId;
        expect(beat.speakerName).toBe(name);
        expect(beat.speakerName).not.toBe('Gm');
        expect(stage.speakerId).toBe(id);
        const lit = [stage.primary, stage.secondary][focus.indexOf('speaking')];
        if (line.tag === 'narrate') expect(lit).toBeUndefined();
        else expect(lit?.actorId).toBe(id);
        const borrowed = stage.actors.filter(actor => (actor.actorId !== 'gm' && actor.portraitUrl === BEAU)
            || (actor.actorId !== NAHIDA_ID && actor.portraitUrl === NAHIDA));
        expect(borrowed).toEqual([]);
    });

    test('an NPC without art gets its own named crest, never the GM sprite', () => {
        const { stage, focus } = stageFor({ tag: 'say', speaker: 'cyno', text: 'Halt.' });
        expect(stage.primary).toMatchObject({ actorId: 'cyno', name: 'Cyno', portraitUrl: '', state: 'active' });
        expect(stage.primary.monogram).toBeTruthy();
        expect(focus[0]).toBe('speaking');
    });

    test('scene narration puts pictured people who are here on stage with no speaker', () => {
        const view = sumeruView();
        const cyno = '/img/boxes-and-kitties/cyno.webp';
        Object.assign(view.state.npcs[1], { portraitUrl: cyno });
        const cast = ['tighnari', NAHIDA_ID, 'cyno'].map(speaker => speakerOf({ tag: 'say', speaker }, view));
        const { beat } = stageFor({ tag: 'narrate', text: 'Leaves fall.' }, view);
        const options = { gm: { name: 'Beau', portraitUrl: BEAU }, narrationCast: cast };
        const stage = stageActorsForBeat(beat, options);
        expect(stage.speakerId).toBeNull();
        expect(stage.actors.map(actor => [actor.id, actor.portraitUrl])).toEqual([[NAHIDA_ID, NAHIDA], ['cyno', cyno]]);
        expect(stageFocusFor(beat, 'beat', stage.actors)).toEqual(['rest', 'rest']);
        expect(stageActorsForBeat(beat, { ...options, narrationCast: [] }).actors).toEqual([]);
        const persona = { name: 'Traveller', portraitUrl: '/img/boxes-and-kitties/traveller.webp' };
        const withPersona = stageActorsForBeat(beat, { ...options, persona });
        expect(withPersona.actors.map(actor => [actor.id, actor.portraitUrl])).toEqual([[NAHIDA_ID, NAHIDA], ['pc', persona.portraitUrl]]);
        expect(stageFocusFor(beat, 'beat', withPersona.actors)).toEqual(['rest', 'rest']);
        expect(stageActorsForBeat(beat, { ...options, persona, narrationCast: [] }).primary).toMatchObject({ id: 'pc', portraitUrl: persona.portraitUrl });
        expect(stageActorsForBeat(beat, { ...options, persona, personaMode: 'off' }).actors).toEqual(stage.actors);
    });

    test.each([[null], [[]]])('narration keeps the player visible with initials, without making them the speaker (%j)', narrationCast => {
        const { beat } = stageFor({ tag: 'narrate', text: 'Leaves fall.' });
        const options = { gm: { name: 'Beau', portraitUrl: BEAU }, persona: { name: 'Wren Ashdown' }, narrationCast };
        const stage = stageActorsForBeat(beat, options);
        expect(stage.actors.find(actor => actor.id === 'pc')).toMatchObject({ monogram: 'WA', portraitUrl: '', showInitials: true });
        expect(stageFocusFor(beat, 'beat', stage.actors)).not.toContain('speaking');
        expect(stageActorsForBeat(beat, { ...options, personaMode: 'off' }).actors.some(actor => actor.id === 'pc')).toBe(false);
    });

    test('a GM line with the GM sprite missing never promotes the previous speaker', () => {
        const view = sumeruView({ gmSprites: {} });
        stageFor({ tag: 'say', speaker: NAHIDA_ID, text: 'Hello.' }, view);
        const { stage } = stageFor({ tag: 'say', speaker: 'gm', text: 'Onward.' }, view);
        expect(stage.speakerId).toBe('gm');
        expect(stage.actors.some(actor => actor.actorId === NAHIDA_ID)).toBe(false);
        expect(stage.actors.some(actor => actor.portraitUrl === NAHIDA)).toBe(false);
    });

    test('paging is pure: the same beat always stages the same actors', () => {
        const view = sumeruView();
        const first = stageFor({ tag: 'say', speaker: 'tighnari', text: 'One.' }, view).stage;
        stageFor({ tag: 'say', speaker: NAHIDA_ID, text: 'Two.' }, view);
        const again = stageFor({ tag: 'say', speaker: 'tighnari', text: 'One.' }, view).stage;
        expect(again).toEqual(first);
    });

    test('speakerOf names the GM truthfully for every GM alias', () => {
        const view = sumeruView();
        for (const speaker of ['gm', 'gm-avatar', 'npc-gm-avatar', 'beau', '']) {
            expect(speakerOf({ tag: 'say', speaker }, view)).toMatchObject({ id: 'gm', role: 'gm', name: 'Beau', speakerKey: 'gm:beau' });
        }
    });

    test('speakerOf keeps the canonical GM speakerKey across appearance revisions', () => {
        const view = sumeruView();
        view.art = { ...(view.art || {}), gmAppearance: { source: 'pack-genre', revision: 'genre:v1:beau:gothic-mystery' } };
        expect(speakerOf({ tag: 'aside', text: 'Mind the step.' }, view)).toMatchObject({
            id: 'gm',
            role: 'gm',
            speakerKey: 'gm:beau',
        });
    });

    test('kamige without fights hide battle roles but keep story roles', () => {
        const view = sumeruView();
        view.state.kamige = { fights: false };
        Object.assign(view.state.npcs[0], { role: 'Forest Watcher' });
        view.state.cast = [{ id: 'tighnari', name: 'Tighnari', role: 'Striker' }];
        view.state.party.push({ id: 'c-nahida', name: 'Nahida', role: 'support' });
        const says = speaker => speakerOf({ tag: 'say', speaker }, view).roleLabel;
        expect(says('tighnari')).toBe('Forest Watcher');
        expect(says('c-nahida')).toBe('Party');
        view.state.kamige.fights = true;
        expect(says('tighnari')).toBe('Striker');
        expect(says('c-nahida')).toBe('support');
    });

    test('spriteFor falls back expression, neutral, default, then nothing', () => {
        expect(spriteFor({ worried: BEAU_SRC }, 'worried')).toBe(BEAU);
        expect(spriteFor({ neutral: BEAU_SRC }, 'worried')).toBe(BEAU);
        expect(spriteFor({ default: BEAU_SRC }, 'worried')).toBe(BEAU);
        expect(spriteFor({ smug: BEAU_SRC }, 'worried')).toBe('');
        expect(spriteFor({}, 'worried')).toBe('');
    });
});
