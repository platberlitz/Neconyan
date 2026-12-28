// Compiled writing requests let scenes end where they land, and none asks the
// story to hand the turn over. boxes-and-kitties-no-handover.node.js covers every writer.
import test from 'node:test';
import assert from 'node:assert/strict';

import narration from '../src/boxes-and-kitties/modules/narration.js';
import opening from '../src/boxes-and-kitties/modules/opening.js';
import epilogue from '../src/boxes-and-kitties/modules/epilogue.js';
import battle from '../src/boxes-and-kitties/modules/battle-narration.js';
import {
    battleAftermathModule,
    battleImpactModule,
    narrationContinuationModule,
    narrationReactionModule,
    openingArrivalModule,
    openingSceneModule,
} from '../src/boxes-and-kitties/modules/story-pieces.js';
import { dialogueReplyModule } from '../src/boxes-and-kitties/modules/dialogue-reply.js';
import { dialogueHumaniserModule, proofreaderModule, resolvePolishPasses } from '../src/boxes-and-kitties/modules/prose-polish.js';
import { normaliseProseSettings } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { NO_HANDOVER } from '../src/boxes-and-kitties/prompts/no-handover.js';
import { RULES_RECAP, rulesPromptTerms } from '../src/boxes-and-kitties/prompts/rules-core.js';
import { PLAIN_VOICE } from '../src/boxes-and-kitties/prompts/voice.js';

const NARRATIVE = {
    opening,
    narration,
    epilogue,
    battle,
    'reaction piece': narrationReactionModule,
    'continuation piece': narrationContinuationModule,
    'arrival piece': openingArrivalModule,
    'scene hook piece': openingSceneModule,
    'impact piece': battleImpactModule,
    'aftermath piece': battleAftermathModule,
};

const PROSE = {
    'Dialogue Humaniser off': normaliseProseSettings({ polishMode: 'off' }),
    'default polish': normaliseProseSettings({}),
    Grounded: normaliseProseSettings({ groundedRules: 'on', polishMode: 'off' }),
    'Grounded inline': normaliseProseSettings({ groundedInline: true, polishMode: 'off' }),
    compact: normaliseProseSettings({ styleBudget: 'compact', polishMode: 'off' }),
    full: normaliseProseSettings({ styleBudget: 'full', polishMode: 'off' }),
    minimal: normaliseProseSettings({ directorStyle: 'minimal', polishMode: 'off' }),
};

const PERSONA = {
    off: { personaMode: 'off' },
    brief: { writeForPlayer: true, personaMode: 'brief' },
    full: { writeForPlayer: true, personaMode: 'full' },
};

// Wording that asked the story itself to close the turn.
const HANDOVER = [
    /concrete handoff/i,
    /meaningful handoff/i,
    /next choice/i,
    /Present the next consequential/i,
    /show the next decision clearly/i,
    /End just before the first decision/i,
    /Handover endings/i,
    /\b(end|close|finish) (on|with) a question\b/i,
    /\bask (the player|them) what\b/i,
];

// The rules core says once where a turn stops; the recap says how it ends.
const CORE_STOP = 'Stop before the next decision, which belongs to the player.';

function ctx(over = {}) {
    return {
        kind: 'turn',
        campaign: { id: 'bk_endings', frozen: { ...rulesPromptTerms(), genre: 'cosmic-horror' } },
        world: { public: { title: 'The Lantern Below', pitch: 'A cellar under a lighthouse.', setting: 'A cold coast.' } },
        history: { summary: '', recent: [], scene: 'Location: the cellar door.' },
        persona: { name: 'Pip', role: 'Scout' },
        gm: { id: 'house-gm', voiceSheet: PLAIN_VOICE },
        ruling: {
            action: 'Force the door',
            line: 'Force the door (Might): SUCCESS',
            outcome: 'SUCCESS',
            mustShow: ['The door opens.'],
            sheet: '',
            battle: '# Battle round 1\n- Pip hits the wrecker for 6. The wrecker falls.',
        },
        block: { mustShow: ['The wrecker falls.'] },
        speakers: { beau: { name: 'Beau', alive: true }, mina: { name: 'Mina', alive: true } },
        names: { beau: 'Beau', mina: 'Mina' },
        template: { text: 'Force the door. It opens.' },
        draftText: '@narrate: The door opens.\n@say mina (worried): "Careful."',
        draftParsed: { lines: [{ tag: 'narrate', text: 'The door opens.' }, { tag: 'say', speaker: 'mina', text: 'Careful.' }] },
        npc: { name: 'Mina', role: 'harbourmaster' },
        gist: 'Mina admits the receipts are forged.',
        ...over,
    };
}

function compiled(module, over) {
    const built = module.buildMessages(ctx(over));
    return built.messages.map(message => message.content).join('\n\n');
}

function count(text, needle) {
    return text.split(needle).length - 1;
}

test('every narrative request, in every mode, lets the scene end where it lands', () => {
    let checked = 0;
    for (const [moduleName, module] of Object.entries(NARRATIVE)) {
        for (const [proseName, prose] of Object.entries(PROSE)) {
            for (const [personaName, persona] of Object.entries(PERSONA)) {
                for (const story of [null, { targetWords: 300, minExchanges: 4 }]) {
                    const label = `${moduleName} / ${proseName} / Write for me ${personaName}${story ? ' / custom length' : ''}`;
                    const text = compiled(module, { prose, groundedInline: prose.groundedInline, story, ...persona });
                    for (const pattern of HANDOVER) assert.doesNotMatch(text, pattern, `${label}: ${pattern}`);
                    assert.ok(text.includes(RULES_RECAP), `${label}: recap`);
                    assert.equal(count(text, NO_HANDOVER), 1, `${label}: the shared rule, once`);
                    assert.equal(count(text, CORE_STOP), 1, `${label}: one stop rule`);
                    if (proseName !== 'minimal') {
                        assert.match(text, /Avoid sitcom-style dialogue and dialogue beats\./, label);
                        assert.match(text, /never to an audience/, label);
                    }
                    checked += 1;
                }
            }
        }
    }
    assert.equal(checked, Object.keys(NARRATIVE).length * Object.keys(PROSE).length * 3 * 2);
});

test('the shared rule names both kinds of line, every kind of cue, and where to stop', () => {
    assert.match(NO_HANDOVER, /in narration or in spoken lines/);
    assert.match(NO_HANDOVER, /a question or look aimed at them/);
    assert.match(NO_HANDOVER, /people waiting or turning to them, expectant silence, a recap of the choices and a list of options/);
    assert.match(NO_HANDOVER, /End on a remark, action, reaction, consequence or discovery of its own/);
    assert.match(NO_HANDOVER, /before any decision, word or deed that belongs to the player/);
    assert.match(NO_HANDOVER, /A question between characters stays when it has its own story content/);
});

test('turn, opening and scene hook tasks leave the ending to the shared rule', () => {
    const turn = compiled(narration, { prose: PROSE['Dialogue Humaniser off'] });
    const open = compiled(opening, { kind: 'opening', prose: PROSE['Dialogue Humaniser off'] });
    const hook = compiled(openingSceneModule, { kind: 'opening', prose: PROSE['Dialogue Humaniser off'] });
    for (const text of [turn, open, hook]) {
        assert.equal(count(text, NO_HANDOVER), 1);
        assert.doesNotMatch(text, /choice cards ask/);
    }
});

test('Write for me Full keeps the player character in the scene without handing over', () => {
    const text = compiled(narration, { prose: PROSE['Dialogue Humaniser off'], writeForPlayer: true, personaMode: 'full', story: { targetWords: 300, minExchanges: 4 } });
    assert.match(text, /the scene can end on one of their remarks or reactions/);
    assert.match(text, /never decide their next consequential action/);
    assert.match(text, /Leave the next consequential choice to the player and the choice cards\./);
    assert.equal(count(text, NO_HANDOVER), 1);
});

test('Talk replies carry the shared rule, with and without lines for the hero', () => {
    for (const groundedInline of [false, true]) {
        for (const persona of Object.values(PERSONA)) {
            const text = compiled(dialogueReplyModule, { groundedInline, line: 'Ask about the receipts', ...persona });
            assert.equal(count(text, NO_HANDOVER), 1);
            for (const pattern of HANDOVER) assert.doesNotMatch(text, pattern);
        }
    }
});

test('the proofreader keeps endings inside the scene and Dialogue Humaniser off adds no pass', () => {
    const proof = compiled(proofreaderModule, {});
    assert.equal(count(proof, NO_HANDOVER), 1);
    assert.match(proof, /32\. Handover cues: cut one from narration; reword one in a spoken line in place, for the same speaker\./);
    for (const pattern of HANDOVER) assert.doesNotMatch(proof, pattern);
    const humaniser = compiled(dialogueHumaniserModule, {});
    assert.equal(count(humaniser, NO_HANDOVER), 1);
    for (const pattern of HANDOVER) assert.doesNotMatch(humaniser, pattern);
    assert.deepEqual(resolvePolishPasses(PROSE['Dialogue Humaniser off']).map(pass => pass.id ?? pass), []);
});
