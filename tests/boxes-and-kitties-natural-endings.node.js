// Compiled writing requests let scenes end where they land. The choice cards
// ask for the next decision, so no prompt asks the story to hand the turn over.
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
import { NATURAL_STOP, TURN_END_LINE, TURN_STOP_LINE } from '../src/boxes-and-kitties/prompts/prose-craft.js';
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

// The hashed rules core keeps its original stop rule; it is a place to stop,
// not something the story has to say, and it never conflicts with the recap.
const HASHED_STOP = 'Stop at the moment the next decision is needed.';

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
                    assert.ok(text.includes('The choice cards ask for that decision, so the story itself never does.'), `${label}: choice cards ask`);
                    assert.ok(count(text, HASHED_STOP) <= 1, `${label}: one hashed stop rule at most`);
                    if (proseName !== 'minimal') {
                        assert.ok(text.includes(TURN_END_LINE), `${label}: natural ending`);
                        assert.ok(text.includes(TURN_STOP_LINE), `${label}: player's decision left open`);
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

test('a question at the end is optional and only when a character wants the answer', () => {
    assert.match(TURN_END_LINE, /a remark, an action, a reaction, a consequence, a discovery, a silence, or unresolved tension/);
    assert.match(TURN_END_LINE, /A question or new complication is optional; a character asks one only when they genuinely want the answer\./);
    assert.match(TURN_STOP_LINE, /never recaps, lists options, prompts the player to act, or has everyone pause and turn to them/);
    assert.match(NATURAL_STOP, /^Stop where the scene naturally lands/);
});

test('turn, opening and scene hook tasks stop naturally rather than at a handover', () => {
    const turn = compiled(narration, { prose: PROSE['Dialogue Humaniser off'] });
    const open = compiled(opening, { kind: 'opening', prose: PROSE['Dialogue Humaniser off'] });
    const hook = compiled(openingSceneModule, { kind: 'opening', prose: PROSE['Dialogue Humaniser off'] });
    for (const text of [turn, open]) assert.ok(text.includes(NATURAL_STOP));
    assert.match(hook, /stop where the scene naturally lands\. The choice cards ask for the first decision, so the story itself never does\./);
});

test('Write for me Full keeps the player character in the scene without handing over', () => {
    const text = compiled(narration, { prose: PROSE['Dialogue Humaniser off'], writeForPlayer: true, personaMode: 'full', story: { targetWords: 300, minExchanges: 4 } });
    assert.match(text, /the scene can end on one of their remarks or reactions/);
    assert.match(text, /never decide their next consequential action/);
    assert.match(text, /Leave the next consequential choice to the player and the choice cards\./);
    assert.match(text, /nobody needs to hand the moment back to the player/);
});

test('Talk replies end on a remark, refusal, joke or action and ask only real questions', () => {
    for (const groundedInline of [false, true]) {
        const text = compiled(dialogueReplyModule, { groundedInline });
        assert.match(text, /The reply can end on a remark, a refusal, a joke or a small action; it asks the hero something only when this person genuinely wants to know\./);
        for (const pattern of HANDOVER) assert.doesNotMatch(text, pattern);
    }
});

test('the proofreader keeps endings inside the scene and Dialogue Humaniser off adds no pass', () => {
    const proof = compiled(proofreaderModule, {});
    assert.match(proof, /32\. Natural endings: keep the last beat inside the scene/);
    assert.match(proof, /line where everyone waits on the player/);
    for (const pattern of HANDOVER) assert.doesNotMatch(proof, pattern);
    const humaniser = compiled(dialogueHumaniserModule, {});
    for (const pattern of HANDOVER) assert.doesNotMatch(humaniser, pattern);
    assert.deepEqual(resolvePolishPasses(PROSE['Dialogue Humaniser off']).map(pass => pass.id ?? pass), []);
});
