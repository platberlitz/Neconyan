import fs from 'node:fs';
import vm from 'node:vm';
import * as prompts from '../public/scripts/extensions/expressions/sprite-prompts.js';

const steady = JSON.parse(fs.readFileSync(new URL('./fixtures/expression-sprite-steady-prompts.json', import.meta.url), 'utf8'));
const SHEET_TILE = ', production-ready expression sheet tile';
const SET_OPENING = 'Create one image in a matching character expression sprite set for Mira.';
const ONE_FIGURE = 'Create one picture of Mira: a single figure, shown once.';
const CARD = 'Description: A lighthouse keeper with copper hair.';
const LABELS = ['admiration', 'amusement', 'anger', 'annoyance', 'approval', 'caring', 'confusion', 'curiosity', 'desire',
    'disappointment', 'disapproval', 'disgust', 'embarrassment', 'excitement', 'fear', 'gratitude', 'grief', 'joy', 'love',
    'nervousness', 'optimism', 'pride', 'realization', 'relief', 'remorse', 'sadness', 'surprise', 'neutral'];
const lively = (label, extra = {}) => prompts.buildExpressionSpritePrompt(label, { characterName: 'Mira', characterCard: CARD, pose: 'lively', ...extra });

describe('steady sprites', () => {
    test('keep the wording recorded before poses existed, character for character', () => {
        expect(prompts.STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT).toBe(steady.standardPrompt);
        for (const item of steady.cases) {
            const context = { characterName: 'Mira', characterCard: CARD, framing: item.framing, background: item.background, pose: 'steady',
                promptTemplate: item.template === 'standard' ? prompts.STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT : item.template };
            // The two deliberate differences: a single picture is no longer called a sheet tile or one of a sprite set.
            // A saved prompt is used as written and is filled with the wording it always had.
            const standard = ['', 'standard'].includes(item.template);
            const single = standard ? item.single.replace(SHEET_TILE, '').replace(SET_OPENING, ONE_FIGURE) : item.single;
            expect(item.single !== single).toBe(standard);
            expect(prompts.buildExpressionSpritePrompt('joy', context)).toBe(single);
            expect(prompts.buildExpressionSpriteSheetPrompt(['joy', 'anger', 'sadness'], context)).toBe(item.sheet);
            expect(prompts.getExpressionSpriteNegative(item.background)).toBe(item.negative);
            expect(prompts.getExpressionSpriteNegative(item.background, 'steady')).toBe(item.negative);
        }
    });

    test('change only the face when they are drawn from the base', () => {
        const prompt = prompts.buildExpressionSpriteEditPrompt('joy', { pose: 'steady', framing: 'full_body' });
        expect(prompt).toContain('Change only the facial expression.');
        expect(prompt).toContain(`Face: ${prompts.EXPRESSION_POSES.joy.face}.`);
        expect(prompt).not.toMatch(/Pose:|Stance:/);
    });
});

describe('lively sprites', () => {
    test('give each default expression its own face, pose and stance without raising the chin', () => {
        expect(Object.keys(prompts.EXPRESSION_POSES).sort()).toEqual([...LABELS].sort());
        for (const row of Object.values(prompts.EXPRESSION_POSES)) {
            for (const text of [row.face, row.pose, row.stance]) {
                expect(text.trim()).not.toBe('');
                expect(text).not.toMatch(/chin (lifted|up)|tilted back|head back|looking up/i);
            }
        }
        expect(new Set(Object.values(prompts.EXPRESSION_POSES).map(row => row.pose)).size).toBe(28);
    });

    test.each(['bust', 'full_body'])('no longer ask for a fixed front view in %s framing', framing => {
        const prompt = lively('joy', { framing });
        expect(prompt).not.toMatch(/straight-on|front-facing|Only the facial expression should change/);
        expect(prompt).toContain('three-quarter view');
        expect(prompt).toContain('chin level');
        expect(prompt.includes('Stance:')).toBe(framing === 'full_body');
    });

    test('drop the turned-pose bans but keep the ones that protect the set', () => {
        const negative = prompts.getExpressionSpriteNegative('green', 'lively').split(', ');
        for (const word of ['three-quarter view', '3/4 view', 'side view', 'looking away', 'rotated shoulders', 'tilted head']) expect(negative).not.toContain(word);
        for (const word of ['profile view', 'low angle', 'cropped hands', 'head thrown back', 'different outfit', 'checkerboard background']) expect(negative).toContain(word);
        const edit = prompts.getExpressionSpriteEditNegative('green', 'lively').split(', ');
        expect(edit).toContain('cropped hands');
        expect(edit).not.toContain('overlapping cells');
    });

    test('ask for one figure shown once, except on a real sheet', () => {
        for (const [label, pose] of [['neutral', 'lively'], ['joy', 'lively'], ['neutral', 'steady'], ['joy', 'steady']]) {
            const prompt = lively(label, { pose });
            expect(prompt).toContain(ONE_FIGURE);
            expect(prompt).not.toMatch(/sprite set|sheet|grid of/i);
        }
        const sheet = prompts.buildExpressionSpriteSheetPrompt(['joy', 'anger'], { characterName: 'Mira', characterCard: CARD, pose: 'lively' });
        expect(sheet).toContain('character expression sheet for Mira');
        expect(sheet).not.toContain('shown once');
    });

    test('leave room around the neutral base only', () => {
        const line = 'This picture is the base for the whole set';
        expect(lively('neutral')).toContain(line);
        expect(lively('joy')).not.toContain(line);
    });

    test('describe expressions the user added themselves', () => {
        const prompt = lively('smug', { framing: 'full_body' });
        expect(prompt).toContain('Face: a clear, strong smug expression.');
        expect(prompt).toContain('Stance: weight and feet placed to suit smug.');
        expect(prompts.getExpressionPose('constructor').face).toBe('a clear, strong constructor expression');
    });

    test('move the body when they are drawn from the base', () => {
        const bust = prompts.buildExpressionSpriteEditPrompt('anger', { pose: 'lively', framing: 'bust', background: 'magenta' });
        expect(bust).toContain('Do not copy the reference pose.');
        expect(bust).toContain('cut at the chest as in the reference');
        expect(bust).toContain('#FF00FF');
        expect(bust).not.toContain('Stance:');
        expect(prompts.buildExpressionSpriteEditPrompt('anger', { pose: 'lively', framing: 'full_body' })).toContain('from head to toe');
    });

    test('keep a sheet short: one line about poses and no line per cell', () => {
        const sheet = prompts.buildExpressionSpriteSheetPrompt(['joy', 'anger'], { pose: 'lively' });
        expect(sheet).toContain('Give each cell a head angle');
        expect(sheet).not.toContain('Face:');
    });

    test.each(['bust', 'full_body'])('stay under the fixed length cap in %s framing', framing => {
        const template = prompts.LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT.replace(/{{\w+}}\n?/g, '');
        const values = { framing, pose: 'lively', background: 'green' };
        const framingText = prompts.buildExpressionSpritePrompt('joy', { ...values, promptTemplate: '{{framingInstructions}}' })
            .split('\n').filter(line => /^(Framing|Camera|Anchor)/.test(line)).join('\n');
        expect(framingText.split('\n')).toHaveLength(3);
        expect(template.length + framingText.length).toBeLessThanOrEqual(1800);
    });
});

test('art cues reach text draws, edits, sheets and custom prompts, cut to a safe length', () => {
    const cues = ' round glasses,\n red scarf ';
    const line = 'Art cues from the user (follow these exactly): round glasses, red scarf';
    for (const pose of ['lively', 'steady']) {
        expect(lively('joy', { cues, pose })).toContain(line);
        expect(lively('joy', { cues, pose, promptTemplate: 'My own prompt.' })).toContain(line);
        expect(prompts.buildExpressionSpriteEditPrompt('joy', { cues, pose })).toContain(line);
        expect(prompts.buildExpressionSpriteSheetPrompt(['joy', 'anger'], { cues, pose })).toContain(line);
        expect(lively('joy', { cues: '  ', pose })).not.toContain('Art cues');
    }
    expect(prompts.cleanArtCues('x'.repeat(900))).toHaveLength(400);
});

test('cues for everyone survive long cues for one person, and a repeat is sent once', () => {
    const joined = prompts.buildExpressionSpritePrompt('joy', { cues: 'a'.repeat(400), globalCues: 'soft ink' });
    expect(joined).toContain(`${'a'.repeat(400)}. soft ink`);
    const repeated = prompts.buildExpressionSpritePrompt('joy', { cues: 'Soft ink, red scarf.', globalCues: 'soft ink' });
    expect(repeated).toContain('exactly): Soft ink, red scarf.\n');
    expect(prompts.buildExpressionSpriteEditPrompt('joy', { globalCues: 'soft ink' })).toContain('exactly): soft ink');
});

describe('saved prompts', () => {
    const source = fs.readFileSync(new URL('../public/scripts/extensions/expressions/index.js', import.meta.url), 'utf8');
    const agent = fs.readFileSync(new URL('../public/scripts/extensions/expressions/expressions-agent.js', import.meta.url), 'utf8');
    const legacy = vm.runInNewContext(agent.slice(agent.indexOf('LEGACY_DEFAULT_EXPRESSION_SPRITE_PROMPT = [') + 'LEGACY_DEFAULT_EXPRESSION_SPRITE_PROMPT = '.length).split(';\n')[0]);
    const body = source.slice(source.indexOf('function migrateSettings() {'));
    const migrate = saved => {
        const expressions = { api: 99, ...saved };
        vm.runInNewContext(`${body.slice(0, body.indexOf('\n}\n') + 2)}; migrateSettings();`, {
            extension_settings: { expressions }, saveSettingsDebounced: () => {}, EXPRESSION_API: { none: 99, local: 0 }, PROMPT_TYPE: { raw: 'raw' },
            DEFAULT_LLM_PROMPT: 'llm', EXPRESSION_SPRITE_FRAMING: { bust: 'bust' }, DEFAULT_EXPRESSION_SPRITE_FRAMING: 'bust',
            EXPRESSION_SPRITE_GENERATION_MODE: { individual: 'individual' }, DEFAULT_EXPRESSION_SPRITE_GENERATION_MODE: 'individual',
            DEFAULT_EXPRESSION_SPRITE_REMOVE_BACKGROUND: true, LEGACY_DEFAULT_EXPRESSION_SPRITE_PROMPT: legacy, ...prompts,
        });
        return expressions;
    };
    const plain = prompts.TRANSPARENT_DEFAULT_EXPRESSION_SPRITE_PROMPT.replace(/true transparent background\.\nIf true alpha.*\n/, 'transparent background.\n');

    test.each([
        ['nothing saved', undefined], ['an empty prompt', ''], ['the first standard prompt', legacy],
        ['the transparent standard prompt', prompts.TRANSPARENT_DEFAULT_EXPRESSION_SPRITE_PROMPT],
        ['the short transparent prompt', plain], ['the white background prompt', plain.replace('transparent background.', 'plain white or transparent background.')],
        ['the steady standard prompt', prompts.STEADY_DEFAULT_EXPRESSION_SPRITE_PROMPT],
        ['the lively standard prompt', prompts.LIVELY_DEFAULT_EXPRESSION_SPRITE_PROMPT],
    ])('%s follows the Pose choice and starts lively', (_name, agentSpritePrompt) => {
        expect(migrate({ agentSpritePrompt })).toMatchObject({ agentSpritePrompt: '', spritePoseVariety: 'lively' });
    });

    test('a prompt the user wrote is kept and starts steady', () => {
        expect(migrate({ agentSpritePrompt: 'My own prompt' })).toMatchObject({ agentSpritePrompt: 'My own prompt', spritePoseVariety: 'steady' });
    });

    test('a saved Pose choice is never replaced', () => {
        expect(migrate({ agentSpritePrompt: 'My own prompt', spritePoseVariety: 'lively' }).spritePoseVariety).toBe('lively');
        expect(migrate({ agentSpritePrompt: '', spritePoseVariety: 'steady' }).spritePoseVariety).toBe('steady');
    });
});
