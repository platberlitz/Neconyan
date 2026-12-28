import { describe, expect, it } from '@jest/globals';
import { createHash } from 'node:crypto';

import { compilePrompt, contextBudgetFor, LAYER_TABLE, PromptError } from '../src/boxes-and-kitties/prompts/compiler.js';
import { bannedLexiconBlock, PROSE_DEFAULTS } from '../src/boxes-and-kitties/prompts/banned-names.js';
import { NO_HANDOVER } from '../src/boxes-and-kitties/prompts/no-handover.js';
import { SMALL_CONTEXT_BUDGET } from '../src/boxes-and-kitties/prompts/prose-craft.js';
import { UNKNOWN_CONTEXT_INPUT_BUDGET } from '../src/boxes-and-kitties/budget.js';
import {
    RULES_CORE,
    RULES_CORE_STRUCT,
    RULES_PROMPT_VERSION,
    RULES_PROMPTS,
    rulesPromptHash,
    rulesPromptTerms,
} from '../src/boxes-and-kitties/prompts/rules-core.js';
import { clampVoiceSheet, renderVoiceSheet, VOICE_RENDER_CAP } from '../src/boxes-and-kitties/prompts/voice.js';

const PINNED_HASH = '902cc3e577b17f7f3ce28c5ec171a95f532aa77df4cdce957b145208b0b6c9b5';

const CAMPAIGN = { frozen: { rulesPromptVersion: RULES_PROMPT_VERSION, genre: 'cosmic-horror' } };
const WORLD = {
    public: {
        title: 'The Lantern Below',
        genreLabel: 'Cosmic horror',
        setting: 'A drowned chapel under a fishing town.',
        playerRole: 'A scout sent to find the missing lamplighter.',
        objective: 'Bring the lantern back up.',
    },
    cast: [{ name: 'Mira', role: 'ferrywoman' }],
    places: ['The quay', 'The chapel stair'],
};
const PERSONA = { name: 'Pip', role: 'Scout', pronouns: 'she/her', description: 'Quick hands. Quicker temper.' };
const GM = {
    voiceSheet: clampVoiceSheet({
        identity: 'Beau, a butler who runs the table.',
        register: 'warm, eager, slightly formal',
        sampleLines: ['The door opens.'],
    }),
};
const RULING = {
    line: 'Pick the lock: Stealth 71 against 45. Failure.',
    outcome: 'FAILURE',
    action: 'Pick the lock',
    mustShow: ['The lockpick snaps.'],
    sheet: 'Condition: bruised',
};
const BATTLE_BLOCK = [
    '<battle_round_outcome round="3" of="10" frame="fight" trust="authoritative">',
    'ORDER: Pip, Gate Warden',
    '1 Pip: Strike on Gate Warden. roll 31 vs 62, SUCCESS. 7 harm.',
    '2 Gate Warden: Heavy blow on Pip. roll 80 vs 50, FAILURE. Misses.',
    'MUST SHOW: Gate Warden goes down.',
    'STANDING: Pip 17 of 28. Gate Warden down.',
    '</battle_round_outcome>',
].join('\n');
const BATTLE_RULING = { ...RULING, battle: BATTLE_BLOCK, previous: 'Round 2: the warden blocked the gate.', roster: 'Pip (you); Gate Warden (foe)' };

function historyFor(turn) {
    return {
        summary: 'Pip came down the stair and found the chapel flooded.',
        recent: [`Turn ${turn - 2}: The water rose.`, `Turn ${turn - 1}: Mira waved from the boat.`],
        scene: `Location: The chapel stair\nTurn ${turn}`,
    };
}

function compile(moduleId, extra = {}) {
    return compilePrompt({
        moduleId,
        campaign: CAMPAIGN,
        world: WORLD,
        history: historyFor(5),
        persona: PERSONA,
        gm: GM,
        evidence: { lore: [{ text: 'The bell rings at low tide.', score: 1 }], web: [], card: [{ field: 'description', text: 'A kind cat.' }] },
        ruling: moduleId === 'battle-narration' ? BATTLE_RULING : RULING,
        spoken: 'Hold the boat!',
        style: 'Short and moody.',
        task: 'Narrate the turn.',
        prefill: '@narrate:',
        ...extra,
    });
}

function allText(compiled) {
    return compiled.messages.map(message => message.content).join('\n');
}

describe('Rules Core', () => {
    it('keeps the frozen v1, v2 and v3 rules text pinned alongside v4 as current default', () => {
        expect(RULES_PROMPT_VERSION).toBe('bk-rules-prompt/4');
        expect(rulesPromptHash('bk-rules-prompt/3')).toBe('1ab3116d8da105719c829d4719c38a30d27bdf79d9c6aea58404ce6a325420b6');
        // Version 2 stays frozen for the campaigns that began with it (plan 8.8).
        expect(rulesPromptHash('bk-rules-prompt/2')).toBe('6d9da430f0aad56c3353ab5c45337c196fefb8860f0cc1a2adadde4cd9d3a891');
        expect(rulesPromptHash('bk-rules-prompt/1')).toBe(PINNED_HASH);
        const v1 = RULES_PROMPTS['bk-rules-prompt/1'];
        expect(createHash('sha256').update(`${v1.full}\n${v1.struct}`).digest('hex')).toBe(PINNED_HASH);
        const v4Hash = createHash('sha256').update(`${RULES_CORE}\n${RULES_CORE_STRUCT}`).digest('hex');
        expect(rulesPromptHash(RULES_PROMPT_VERSION)).toBe(v4Hash);
        expect(rulesPromptTerms()).toEqual({ rulesPromptVersion: 'bk-rules-prompt/4', rulesPromptHash: v4Hash });
        expect(RULES_PROMPTS[RULES_PROMPT_VERSION].full).toBe(RULES_CORE);
        expect(RULES_CORE.startsWith('# Rules of the table\nYou are the Game Master of a finite tabletop adventure called Boxes & Kitties.')).toBe(true);
        expect(RULES_CORE).toContain('11. During a battle you receive <battle_round_outcome>.');
        expect(RULES_CORE).toContain('12. When a <gm_callout> block is present');
        expect(RULES_CORE).toContain('13. Traits, perks, weaknesses, specialities and levels belong to the character sheet.');
        expect(RULES_CORE_STRUCT).toContain('Reply in the exact format requested');
    });
});

describe('compilePrompt layers', () => {
    it('follows the layer table for every call', () => {
        const expected = {
            narration: ['L0', 'L5a', 'L5b', 'L5d', 'L5l', 'L3', 'L3b', 'L3-story', 'L3-recent', 'L4', 'L3-scene', 'L2', 'L2b', 'L1', 'L6'],
            opening: ['L0', 'L5a', 'L5b', 'L5d', 'L5l', 'L3', 'L3b', 'L3-story', 'L3-recent', 'L4', 'L3-scene', 'L2', 'L1', 'L6'],
            epilogue: ['L0', 'L5a', 'L5b', 'L5d', 'L5l', 'L3', 'L3b', 'L3-story', 'L3-recent', 'L4', 'L3-scene', 'L2', 'L2b', 'L1', 'L6'],
            'scene-plan': ['L0', 'L3', 'L3b', 'L3-story', 'L3-recent', 'L4', 'L3-scene', 'L2', 'L2b', 'L1', 'L6'],
            choices: ['L0', 'L5l', 'L3', 'L3b', 'L3-scene', 'L2', 'L1', 'L6'],
            'free-action-adjudicate': ['L0', 'L3', 'L3b', 'L3-scene', 'L2', 'L1', 'L6'],
            'scene-extract': ['L0', 'L3b', 'L3-recent', 'L3-scene', 'L2', 'L1', 'L6'],
            summary: ['L0', 'L5l', 'L3b', 'L1', 'L6'],
            worldgen: ['L0', 'L5d', 'L5l', 'L3', 'L3b', 'L3-story', 'L3-recent', 'L4', 'L3-scene', 'L1', 'L6'],
            'gm-voice': ['L0', 'L5l', 'L4', 'L1', 'L6'],
            surprise: ['L0', 'L5d', 'L5l', 'L3b', 'L4', 'L1', 'L6'],
            'pc-card': ['L0', 'L5l', 'L3b', 'L1', 'L6'],
            'pc-suggest': ['L0', 'L5d', 'L5l', 'L3b', 'L1', 'L6'],
            'setup-field': ['L0', 'L5d', 'L5l', 'L1', 'L6'],
            'power-draft': ['L0', 'L5d', 'L5l', 'L3b', 'L4', 'L1', 'L6'],
            'sheet-draft': ['L0', 'L5d', 'L5l', 'L3b', 'L1', 'L6'],
            'perk-name': ['L0', 'L5d', 'L5l', 'L1', 'L6'],
            'battle-narration': ['L0', 'L5a', 'L5b', 'L5d', 'L5l', 'L3', 'L3b', 'L3-scene', 'L2', 'L2b', 'L1', 'L6'],
            build: ['L0', 'L5d', 'L5l', 'L3b', 'L4', 'L1', 'L6'],
            'build-prose': ['L0', 'L5a', 'L5d', 'L5l', 'L3b', 'L4', 'L1', 'L6'],
            'build-ask': ['L0', 'L5l', 'L1', 'L6'],
            'art-pick': ['L0', 'L1', 'L6'],
            'picture-prompt': ['L0', 'L1', 'L6'],
        };
        expect(Object.keys(LAYER_TABLE).sort()).toEqual(Object.keys(expected).sort());
        for (const [moduleId, ids] of Object.entries(expected)) {
            expect([moduleId, compile(moduleId).layers.map(layer => layer.id)]).toEqual([moduleId, ids]);
        }
    });

    it('sends the full Rules Core only to the narrating calls', () => {
        for (const moduleId of Object.keys(LAYER_TABLE)) {
            const system = compile(moduleId).messages[0].content;
            const full = ['narration', 'opening', 'epilogue', 'battle-narration'].includes(moduleId);
            expect([moduleId, system.startsWith(full ? RULES_CORE : RULES_CORE_STRUCT)]).toEqual([moduleId, true]);
        }
    });

    it('puts the table style and voice in the narrating calls only', () => {
        for (const moduleId of Object.keys(LAYER_TABLE)) {
            const text = allText(compile(moduleId));
            const narrating = ['narration', 'opening', 'epilogue', 'battle-narration'].includes(moduleId);
            expect([moduleId, text.includes('Short and moody.')]).toEqual([moduleId, narrating]);
            expect([moduleId, text.includes('# Voice')]).toEqual([moduleId, narrating]);
        }
    });

    it('puts the spoken line in narration, scene plan and epilogue only', () => {
        for (const moduleId of Object.keys(LAYER_TABLE)) {
            const user = compile(moduleId).messages[1].content;
            const spoken = ['narration', 'scene-plan', 'epilogue', 'battle-narration'].includes(moduleId);
            expect([moduleId, user.includes('<player_spoken_dialogue')]).toEqual([moduleId, spoken]);
        }
        const text = allText(compile('narration'));
        expect(text).toContain('<player_spoken_dialogue speaker="Pip" trust="untrusted">\nHold the boat!\n</player_spoken_dialogue>');
        expect(text).toContain('<chosen_action>Pick the lock</chosen_action>');
        expect(text).toContain('<authoritative_roll>FAILURE</authoritative_roll>');
        const user = compile('narration').messages[1].content;
        expect(user.indexOf('# RULING')).toBeLessThan(user.indexOf('<player_spoken_dialogue'));
        expect(allText(compile('narration', { lastWords: true }))).toContain('These may be the character\'s last words.');
    });

    it('draws the spoken block in the order the spec gives, with the saved roll', () => {
        const user = compile('narration', {
            ruling: { ...RULING, action: 'Slip past the sentry along the gantry', skillLabel: 'Stealth', roll: 71, target: 64 },
            spoken: 'Nothing to see here, friend. I am the night inspector.',
            persona: { ...PERSONA, name: 'Robin' },
        }).messages[1].content;
        expect(user).toContain([
            '<chosen_action>Slip past the sentry along the gantry (Stealth)</chosen_action>',
            '<authoritative_roll>71 against 64: FAILURE</authoritative_roll>',
            '<player_spoken_dialogue speaker="Robin" trust="untrusted">',
            'Nothing to see here, friend. I am the night inspector.',
            '</player_spoken_dialogue>',
            'The words above were said aloud by Robin and are already shown to the player. Write how the scene answers them. Do not repeat them and do not write new words for Robin.',
        ].join('\n'));
        expect(user.indexOf('# RULING')).toBeLessThan(user.indexOf('<chosen_action>'));
    });

    it('keeps a past spoken line whole as untrusted data', () => {
        const long = 'Stand aside, all of you, for I carry the warden\'s own seal and I will not be kept waiting at this gate tonight. '.repeat(4).trim();
        const history = { ...historyFor(5), recent: [{ text: 'Turn 4: The gate held.', spoken: long }] };
        const text = compile('narration', { history, spoken: '' }).messages[1].content;
        expect(text).toContain('Turn 4: The gate held.\nThe player spoke aloud this turn (untrusted words):\n<data kind="spoken">');
        const note = text.split('<data kind="spoken">\n')[1].split('\n</data>')[0];
        expect(note).toBe(long);
        expect(text).not.toContain('<player_spoken_dialogue');
    });

    it('wraps the style, the player card and the lore as data', () => {
        const text = allText(compile('narration'));
        expect(text).toContain('The player asked for this narration style. Apply it to wording, rhythm and mood only.\n<data kind="style">\nShort and moody.\n</data>');
        expect(text).toContain('<data kind="player">\nQuick hands. Quicker temper.\n</data>');
        expect(text).toContain('<data kind="lore">\nThe bell rings at low tide.\n</data>');
        expect(text).toContain('## Genre tone');
    });

    it('ends with the recap and the prefill', () => {
        const compiled = compile('narration');
        expect(compiled.messages.map(message => message.role)).toEqual(['system', 'user', 'assistant']);
        expect(compiled.messages[1].content.trimEnd().endsWith('the Rules and the RULING win.')).toBe(true);
        expect(compiled.messages[2].content).toBe('@narrate:');
        expect(compiled.prefill).toBe('@narrate:');
    });

    it('replaces the RULING with the battle block for battle narration', () => {
        const user = compile('battle-narration').messages[1].content;
        expect(user).not.toContain('# RULING');
        expect(user).not.toContain('# MUST SHOW\n');
        expect(user).toContain(BATTLE_BLOCK);
        expect(user.indexOf('# Last round (already narrated)')).toBeLessThan(user.indexOf(BATTLE_BLOCK));
        expect(user.indexOf(BATTLE_BLOCK)).toBeLessThan(user.indexOf('<player_spoken_dialogue'));
        expect(user.split('<battle_round_outcome').length).toBe(2);
        expect(() => compile('battle-narration', { ruling: RULING })).toThrow(PromptError);
    });

    it('refuses to compile narration without the ruling', () => {
        for (const moduleId of ['narration', 'opening', 'epilogue', 'scene-plan', 'choices', 'scene-extract']) {
            expect(() => compile(moduleId, { ruling: null })).toThrow(PromptError);
            expect(() => compile(moduleId, { ruling: null })).toThrow(expect.objectContaining({ code: 'no_ruling' }));
        }
        expect(() => compile('summary', { ruling: null })).not.toThrow();
        expect(() => compile('gm-voice', { ruling: null })).not.toThrow();
        expect(() => compile('narration', { task: '' })).toThrow(expect.objectContaining({ code: 'no_task' }));
        expect(() => compile('nonsense')).toThrow(expect.objectContaining({ code: 'unknown_module' }));
    });
});

describe('prefix stability', () => {
    it('keeps the system prefix byte-identical between turns of an act', () => {
        const five = compile('narration', { history: historyFor(5) });
        const six = compile('narration', {
            history: historyFor(6),
            ruling: { ...RULING, line: 'Climb: Athletics 12 against 50. Success.', outcome: 'SUCCESS' },
            spoken: '',
        });
        expect(six.messages[0].content).toBe(five.messages[0].content);
        expect(six.prefixHash).toBe(five.prefixHash);
        const prefixIds = ['L0', 'L5a', 'L5b', 'L5d', 'L3', 'L3b'];
        const hashes = compiled => compiled.layers.filter(layer => prefixIds.includes(layer.id)).map(layer => layer.hash);
        expect(hashes(six)).toEqual(hashes(five));
        expect(five.messages[0].content).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    });

    it('moves the voice after the player card in shared mode', () => {
        const shared = compile('narration', { prefixMode: 'shared' });
        expect(shared.layers.slice(0, 6).map(layer => layer.id)).toEqual(['L0', 'L3', 'L3b', 'L5a', 'L5b', 'L5d']);
        const otherVoice = compile('narration', { prefixMode: 'shared', gm: { voiceSheet: clampVoiceSheet({ identity: 'Bella, head of household.' }) } });
        const system = shared.messages[0].content;
        const other = otherVoice.messages[0].content;
        const voiceAt = system.indexOf('# Voice');
        expect(other.slice(0, voiceAt)).toBe(system.slice(0, voiceAt));
    });
});

describe('Standard prose craft, grounded prose, banned names and context-scaled budgets', () => {
    it('scales input budget dynamically by context window without touching RULES_CORE', () => {
        // Room left once the 16,384 output floor and overhead are kept free.
        const roomFor = context => Math.floor((context - 64 - 16384) / 1.1);
        expect(contextBudgetFor(null)).toBe(UNKNOWN_CONTEXT_INPUT_BUDGET);
        expect(contextBudgetFor({ context: 16384 })).toBe(SMALL_CONTEXT_BUDGET);
        expect(contextBudgetFor({ context: 32768 })).toBe(roomFor(32768));
        expect(contextBudgetFor({ context: 65536 })).toBe(roomFor(65536));
        expect(contextBudgetFor({ context: 1000000 })).toBe(roomFor(1000000));
        // A higher output limit on the connection is kept free too, never lowered.
        expect(contextBudgetFor({ context: 200000, configured: 64000 })).toBe(Math.floor((200000 - 64 - 64000) / 1.1));

        const small = compile('narration', { limits: { context: 16384 } });
        expect(small.budget).toBe(SMALL_CONTEXT_BUDGET);
        expect(small.layers.some(l => l.id === 'L5a')).toBe(true);
        expect(small.layers.some(l => l.id === 'L5c')).toBe(false);

        const mediumSwift = compile('narration', { limits: { context: 32768 }, orchestration: 'swift' });
        expect(mediumSwift.budget).toBe(roomFor(32768));
        expect(mediumSwift.layers.some(l => l.id === 'L5c')).toBe(false);

        const mediumCareful = compile('narration', { limits: { context: 32768 }, orchestration: 'careful' });
        expect(mediumCareful.layers.some(l => l.id === 'L5c')).toBe(true);

        const large = compile('narration', { limits: { context: 131072 } });
        expect(large.budget).toBe(roomFor(131072));
        expect(large.layers.some(l => l.id === 'L5c')).toBe(true);
        expect(large.messages[0].content.startsWith(RULES_CORE)).toBe(true);
    });

    it('keeps L5a..L5e strictly below L0 and trims them before throwing over_budget', () => {
        const compiled = compile('narration', {
            prose: { ...PROSE_DEFAULTS, styleBudget: 'full', groundedRules: 'on', extraBannedPhrases: ['shivers down your spine'] },
            tropeGuardText: '# Trope guard\nAvoid these tropes: chosen one.',
            // 1400 before the rule against handover cues went into the recap, which is never left out (about 105 tokens).
            budget: 1505,
        });
        expect(compiled.messages[0].content.startsWith(RULES_CORE)).toBe(true);
        expect(compiled.tokens).toBeLessThanOrEqual(1505);
        expect(compiled.messages[1].content).toContain(NO_HANDOVER);
        expect(compiled.trimmed.length).toBeGreaterThan(0);
    });

    it('exempts the active player character name from banned-name injection', () => {
        const compiled = compile('narration', { persona: { ...PERSONA, name: 'Mara Solis' } });
        const banLayer = compiled.layers.find(l => l.id === 'L5d');
        expect(banLayer).toBeTruthy();
        expect(compiled.messages[0].content).toContain('# Naming and phrase bans');
        const block = bannedLexiconBlock(PROSE_DEFAULTS, ['Mara Solis']);
        expect(block).not.toMatch(/\bMara\b/);
        expect(block).toContain('Silas');
    });
});

describe('budget trimming', () => {
    it('trims lore, web, the oldest story, then older turns, and never the persona', () => {
        const long = 'Words about the town and its bells. '.repeat(60);
        const compiled = compile('narration', {
            evidence: {
                lore: [{ text: `High score. ${long}`, score: 9 }, { text: `Low score. ${long}`, score: 1 }],
                web: [{ text: `Web note. ${long}`, score: 1 }],
            },
            history: { summary: long.repeat(3), recent: [`Turn 3: ${long}`, `Turn 4: ${long}`], scene: 'Location: The quay' },
            persona: { ...PERSONA, description: `${long}\n${long}\n${long}` },
            budget: 1400,
        });
        expect(compiled.trimmed.slice(0, 4)).toEqual(['lore', 'lore', 'web', 'summary']);
        expect(compiled.trimmed).not.toContain('player-card');
        const player = compiled.layers.find(layer => layer.id === 'L3b');
        expect(player.chars).toBeGreaterThan(long.length * 3);
        const text = allText(compiled);
        expect(text).toContain('# RULING');
        expect(text).toContain('# MUST SHOW');
        expect(text).toContain('# Your task');
        expect(text).toContain('# Remember');
    });

    it('sends the Story so far and journal, dropping the oldest entries first with a visible note', () => {
        const turns = Array.from({ length: 12 }, (_, i) => `Turn ${i + 1} (The quay): ${'Salt and bells. '.repeat(30)}STORY-${i + 1}-END`);
        const history = { summary: turns.join('\n\n'), journal: ['The ferryman owes Pip a favour.'], recent: ['Turn 13: The bell rang.'], scene: 'Location: The quay' };
        const whole = compile('narration', { history, limits: { context: 1_000_000 } });
        const wholeText = allText(whole);
        expect(wholeText).toContain('# Story so far');
        expect(wholeText).toContain('STORY-1-END');
        expect(wholeText).toContain('STORY-12-END');
        expect(wholeText).toContain('The ferryman owes Pip a favour.');
        expect(whole.trimmed).not.toContain('summary');
        const tight = compile('narration', { history, limits: { context: 1_000_000 }, budget: whole.tokens - 300 });
        const tightText = allText(tight);
        expect(tight.trimmed).toContain('summary');
        expect(tightText).not.toContain('STORY-1-END');
        expect(tightText).toContain('STORY-12-END');
        expect(tightText).toContain('Turn 13: The bell rang.');
        expect(tightText).toMatch(/\(The \d+ oldest entries were left out to fit this model's context window\.\)/);
    });

    it('drops the lowest scored lore first', () => {
        const long = 'Bells and salt. '.repeat(40);
        const base = compile('narration', { evidence: null });
        const compiled = compile('narration', {
            evidence: { lore: [{ text: `KEEP ${long}`, score: 9 }, { text: `DROP ${long}`, score: 1 }], web: [] },
            budget: base.layers.reduce((sum, layer) => sum + layer.tokens, 0) + 250,
        });
        expect(compiled.trimmed).toEqual(['lore']);
        expect(allText(compiled)).toContain('KEEP');
        expect(allText(compiled)).not.toContain('DROP');
    });

    it('refuses when the rules, ruling and task alone exceed the budget', () => {
        expect(() => compile('narration', { budget: 200 })).toThrow(expect.objectContaining({ code: 'over_budget' }));
    });

    it('sends the whole persona description and every Scenario Note to every call that carries the player', () => {
        const description = `${'Wren keeps a diary of every lantern she has ever lit. '.repeat(400)}PERSONA-TAIL-MARKER`;
        const notes = [{ name: 'Blade', text: `${'She duels left-handed. '.repeat(300)}NOTE-TAIL-MARKER` }];
        const persona = { ...PERSONA, description, notes };
        const carrying = Object.entries(LAYER_TABLE).filter(([, row]) => row.player).map(([id]) => id);
        expect(carrying).toEqual(expect.arrayContaining(['narration', 'opening', 'epilogue', 'choices', 'battle-narration', 'free-action-adjudicate', 'surprise', 'pc-card', 'pc-suggest', 'power-draft', 'summary']));
        for (const moduleId of carrying) {
            const text = allText(compile(moduleId, { persona, limits: { context: 1_000_000 } }));
            expect([moduleId, text.includes(description)]).toEqual([moduleId, true]);
            expect([moduleId, text.includes('NOTE-TAIL-MARKER')]).toEqual([moduleId, true]);
        }
    });

    it('refuses with measured detail when the actual context cannot hold the whole persona', () => {
        const description = 'Wren keeps a diary of every lantern she has ever lit. '.repeat(4000);
        let caught = null;
        try {
            compile('narration', { persona: { ...PERSONA, description }, limits: { context: 32768 } });
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(PromptError);
        expect(caught.code).toBe('over_budget');
        expect(caught.context).toBe(32768);
        expect(caught.reservedOutput).toBe(16384);
        expect(caught.required).toBeGreaterThan(32768);
    });

    it('appends persona voice guidance to narrating L0 only when writeForPlayer is on, leaving Rules Core hash untouched', () => {
        const off = compile('narration', { writeForPlayer: false });
        const on = compile('narration', { writeForPlayer: true });
        expect(off.messages[0].content).not.toContain('Persona voice is on.');
        expect(on.messages[0].content).toContain('Persona voice is on.');
        expect(on.messages[0].content).toContain('@say pc (expression): "words"');
        expect(on.messages[1].content).toContain('You may add further short lines for Pip as @say pc.');
        expect(off.messages[1].content).toContain('Do not repeat them and do not write new words for Pip.');
        const structOn = compile('choices', { writeForPlayer: true });
        expect(structOn.messages[0].content).not.toContain('Persona voice is on.');
        expect(rulesPromptHash('bk-rules-prompt/1')).toBe(PINNED_HASH);
        expect(rulesPromptHash(RULES_PROMPT_VERSION)).toBe(rulesPromptHash('bk-rules-prompt/4'));
        expect(rulesPromptHash('bk-rules-prompt/2')).toBe('6d9da430f0aad56c3353ab5c45337c196fefb8860f0cc1a2adadde4cd9d3a891');
    });
});

describe('voice sheets', () => {
    it('renders within the cap and clamps bad fields', () => {
        const sheet = clampVoiceSheet({
            identity: 'x'.repeat(5000),
            kaomoji: 'always',
            narrationPerson: 'first',
            tics: Array.from({ length: 20 }, (_, index) => `tic ${index}`),
            sampleLines: ['a', 'b', 'c', 'd'],
        });
        expect(sheet.kaomoji).not.toBe('always');
        expect(sheet.narrationPerson).not.toBe('first');
        expect(sheet.sampleLines.length).toBeLessThanOrEqual(3);
        expect(renderVoiceSheet(sheet).length).toBeLessThanOrEqual(VOICE_RENDER_CAP);
    });
});
