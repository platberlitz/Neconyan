'use strict';

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';

const extensionRoot = new URL('../public/scripts/extensions/third-party/Neconyan-Story-Mode/', import.meta.url);
const apiPath = '../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/api.js';

function source(relative) {
    return readFileSync(new URL(relative, extensionRoot), 'utf8');
}

const state = {
    settings: {},
    meta: {},
    chat: [],
    outline: [],
    beats: [],
    replies: [],
    requests: [],
    continued: [],
    continueResult: true,
    extensionPrompts: new Map(),
    preparers: new Set(),
};

const context = {
    substituteParams: (text) => String(text).replace(/\{\{char\}\}/gu, 'Mimi').replace(/\{\{user\}\}/gu, 'Ren'),
    setExtensionPrompt: jest.fn((key, value, position, depth, scan, role) => {
        if (value) state.extensionPrompts.set(key, { value, position, depth, scan, role });
        else state.extensionPrompts.delete(key);
    }),
    get chat() {
        return state.chat;
    },
};

jest.unstable_mockModule(apiPath, () => ({
    ctx: () => context,
    toast: jest.fn(),
    getSettings: () => state.settings,
    updateSettings: jest.fn(async (patch) => {
        state.settings = { ...state.settings, ...patch };
        if (!patch.promptConfig) delete state.settings.promptConfig;
    }),
    getStudioMeta: (key) => state.meta[key],
    setStudioMeta: jest.fn(async (patch) => {
        for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === undefined) delete state.meta[key];
            else state.meta[key] = structuredClone(value);
        }
    }),
    getStoryMeta: () => ({ outline: state.outline, beats: state.beats, paper: null }),
    runRoleRequest: jest.fn(async (role, request) => {
        state.requests.push({ role, ...request });
        return state.replies.shift() ?? '';
    }),
    continueStory: jest.fn(async (options) => {
        state.continued.push(options);
        return state.continueResult;
    }),
    addRequestPreparer: jest.fn((preparer) => {
        state.preparers.add(preparer);
        return () => state.preparers.delete(preparer);
    }),
    onPassageUnlocked: jest.fn(() => () => {}),
    onStudioRequest: jest.fn(() => () => {}),
    isBusy: () => false,
    chatKey: () => 'character:1:chat',
}));

const blocks = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/prompt-blocks.js');
const prewriter = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/prewriter.js');
const directions = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/directions.js');
const routing = await import('../public/scripts/extensions/third-party/Neconyan-Story-Mode/src/routing.js');

beforeEach(() => {
    state.settings = {};
    state.meta = {};
    state.chat = [
        { mes: 'The lantern guttered as Mimi reached the bridge.', is_user: false },
        { mes: 'A hidden note.', is_system: true },
        { mes: 'Ren followed, counting the planks under his breath.', is_user: true },
    ];
    state.outline = [];
    state.beats = [];
    state.replies = [];
    state.requests = [];
    state.continued = [];
    state.continueResult = true;
    state.extensionPrompts.clear();
    context.setExtensionPrompt.mockClear();
});

describe('Story Studio role routing for the new roles', () => {
    it('adds the Prewriter and Librarian roles beside the existing four', () => {
        expect(routing.ROLE_PREWRITER).toBe('prewriter');
        expect(routing.ROLE_LIBRARIAN).toBe('librarian');
        expect(routing.ROLE_IDS).toEqual(['continuation', 'selection', 'beats', 'prewriter', 'librarian', 'workshop']);
        expect(routing.ROLE_DEFINITIONS.map((role) => role.label)).toContain('Prewriter');
        expect(routing.ROLE_DEFINITIONS.map((role) => role.label)).toContain('Librarian');
    });

    it('keeps a per-role temperature only when it is a finite number from 0 to 2', () => {
        expect(routing.normalizeTemperature(null)).toBeNull();
        expect(routing.normalizeTemperature(undefined)).toBeNull();
        expect(routing.normalizeTemperature('')).toBeNull();
        expect(routing.normalizeTemperature(0)).toBe(0);
        expect(routing.normalizeTemperature('1.234')).toBe(1.23);
        expect(routing.normalizeTemperature(2)).toBe(2);
        expect(routing.normalizeTemperature(2.01)).toBeNull();
        expect(routing.normalizeTemperature(-0.1)).toBeNull();
        expect(routing.normalizeTemperature(Number.NaN)).toBeNull();
        expect(routing.normalizeTemperature(Infinity)).toBeNull();
    });

    it('routes temperature with or without a saved connection and leaves unset roles untouched', () => {
        const settings = {
            roleBindings: {
                prewriter: { connectionProfileId: 'brief', presetName: 'Cold', temperature: 0.3 },
                librarian: { temperature: 0.2 },
                selection: { connectionProfileId: 'b', presetName: 'spiky' },
                beats: { temperature: 7 },
            },
        };
        expect(routing.resolveRoleRoute(settings, routing.ROLE_PREWRITER)).toEqual({ connectionProfileId: 'brief', presetName: 'Cold', temperature: 0.3, connectionRole: 'prewriter' });
        expect(routing.resolveRoleRoute(settings, routing.ROLE_LIBRARIAN)).toEqual({ temperature: 0.2 });
        expect(routing.resolveRoleRoute(settings, routing.ROLE_SELECTION)).toEqual({ connectionProfileId: 'b', presetName: 'spiky', connectionRole: 'selection' });
        expect(routing.resolveRoleRoute(settings, routing.ROLE_BEATS)).toEqual({});
        expect(routing.normalizeRoleBindings(settings.roleBindings).beats).toBeUndefined();
    });

    it('never mutates the saved bindings when a temperature changes', () => {
        const saved = Object.freeze({ continuation: Object.freeze({ connectionProfileId: 'main', presetName: 'Warm' }) });
        const next = routing.withRoleTemperature(saved, routing.ROLE_CONTINUATION, 1.1);
        expect(next.continuation).toEqual({ connectionProfileId: 'main', presetName: 'Warm', temperature: 1.1 });
        expect(saved.continuation).toEqual({ connectionProfileId: 'main', presetName: 'Warm' });
        expect(routing.withRoleTemperature(next, routing.ROLE_CONTINUATION, null).continuation).toEqual({ connectionProfileId: 'main', presetName: 'Warm' });
    });

    it('lets each Workshop assistant use its own profile and fall back to the Workshop role, then the active connection', () => {
        const settings = {
            roleBindings: { workshop: { connectionProfileId: 'shop', temperature: 0.9 } },
            workshopAssistantProfiles: { miso: { connectionProfileId: 'misoP', temperature: 1.4 }, taro: { temperature: 0.5 } },
        };
        expect(routing.resolveWorkshopRoute(settings, 'miso')).toMatchObject({ connectionProfileId: 'misoP', temperature: 1.4, connectionRole: 'workshop' });
        expect(routing.resolveWorkshopRoute(settings, 'taro')).toMatchObject({ connectionProfileId: 'shop', temperature: 0.5 });
        expect(routing.resolveWorkshopRoute(settings, 'nori')).toMatchObject({ connectionProfileId: 'shop', temperature: 0.9 });
        expect(routing.resolveWorkshopRoute({}, 'nori')).toEqual({});
    });

    it('shows the new roles, temperatures and the prompt block shortcut in the Connection popover', () => {
        const presets = source('src/presets.js');
        expect(presets).toContain('temperatureControl(row)');
        expect(presets).toContain('\'Edit Prompt Blocks\'');
        expect(presets).toContain('export function openConnection(');
        expect(presets).toContain('registerHeaderSlot(\'presetSlot\'');
        expect(presets).not.toContain('accountStorage');
        const api = source('src/api.js');
        expect(api).toContain('temperaturePayload(');
        expect(api).toMatch(/beatId\s*\?\s*'beat'/u);
    });
});

describe('Story Studio prompt blocks', () => {
    it('ships every request template and never evaluates code', () => {
        expect(blocks.TEMPLATE_IDS).toEqual([
            'continue', 'sceneSetting', 'suggestDirections', 'prewriterShort', 'prewriterNormal',
            'prewriterExtensive', 'clarifyQuestions', 'refinePassage', 'summarizeChapter',
            'castFill', 'castSuggest',
            'ideaQuestions', 'ideaAlternatives', 'ideaWhatIf', 'ideaDevelop', 'ideaFoundation',
        ]);
        for (const id of blocks.TEMPLATE_IDS) expect(blocks.DEFAULT_TEMPLATES[id]).toEqual(expect.any(String));
        for (const file of ['prompt-blocks.js', 'prewriter.js', 'directions.js', 'compaction.js', 'debug.js']) {
            const text = source(`src/${file}`);
            expect(text).not.toMatch(/\beval\s*\(/u);
            expect(text).not.toMatch(/new\s+Function\s*\(/u);
        }
    });

    it('normalises blocks with safe defaults and caps the list', () => {
        const block = blocks.normalizeBlock({ id: 'tone', content: 'Keep it cosy.', position: 'sideways', msgRole: 'tool', when: 'later', depth: 999 }, 0);
        expect(block).toMatchObject({ id: 'tone', name: 'Untitled block', roles: ['continuation'], enabled: true, position: 'in_chat', msgRole: 'system', when: 'always', depth: 100 });
        const many = Array.from({ length: 30 }, (_, index) => ({ id: `b${index}`, content: `Block ${index}` }));
        expect(blocks.normalizeBlocks(many)).toHaveLength(blocks.MAX_CUSTOM_BLOCKS);
        expect(blocks.promptConfigProblem({ customBlocks: many })).toBe('Keep to 24 prompt blocks or fewer.');
    });

    it('keeps the saved prompt configuration under 16 KiB', () => {
        const big = Array.from({ length: 20 }, (_, index) => ({ id: `big${index}`, content: 'x'.repeat(3900) }));
        const config = blocks.normalizePromptConfig({ customBlocks: big });
        expect(blocks.promptConfigBytes(config)).toBeLessThanOrEqual(blocks.MAX_PROMPT_CONFIG_BYTES);
        expect(config.customBlocks.length).toBeLessThan(20);
        expect(blocks.promptConfigProblem({ customBlocks: big })).toMatch(/16 KiB/u);
    });

    it('fills Studio variables, drops empty lines and resolves host macros without expanding story text', () => {
        const filled = blocks.fillTemplate('Line {{direction}}\nKeep {{char}}\nTail', { direction: '' });
        expect(filled).toBe('Keep {{char}}\nTail');
        const rendered = blocks.renderTemplate('continue', { direction: 'Let {{user}} speak to {{char}}.' });
        expect(rendered).toContain('Let {{user}} speak to {{char}}.');
        expect(blocks.renderTemplate('suggestDirections', { count: '3', direction: '', story: 'Story for {{char}}' }, {
            templates: { suggestDirections: 'For {{char}}: {{count}} ideas.\n{{story}}' },
        })).toBe('For Mimi: 3 ideas.\nStory for {{char}}');
        expect(blocks.stripUnresolved('A {{mystery}} B')).toBe('A  B');
    });

    it('injects matching blocks through setExtensionPrompt with resolved macros and clears stale ones', () => {
        const config = {
            customBlocks: [
                { id: 'voice', name: 'Voice', content: 'Write as {{char}}.', roles: ['continuation'], position: 'in_chat', depth: 2, msgRole: 'user' },
                { id: 'top', content: 'Story bible.', roles: ['continuation'], position: 'before_chat', msgRole: 'assistant' },
                { id: 'guide', content: 'Guided only.', roles: ['continuation'], when: 'guided' },
                { id: 'off', content: 'Disabled.', roles: ['continuation'], enabled: false },
                { id: 'sel', content: 'For rewrites.', roles: ['selection'] },
            ],
        };
        blocks.applyPromptBlocks({ role: 'continuation', guided: false }, config);
        expect(state.extensionPrompts.get('page_sbstory_blk_00_voice')).toEqual({ value: 'Write as Mimi.', position: 1, depth: 2, scan: false, role: 1 });
        expect(state.extensionPrompts.get('page_sbstory_blk_01_top')).toEqual({ value: 'Story bible.', position: 0, depth: 0, scan: false, role: 2 });
        expect(state.extensionPrompts.has('page_sbstory_blk_02_guide')).toBe(false);
        expect(state.extensionPrompts.has('page_sbstory_blk_03_off')).toBe(false);
        expect(state.extensionPrompts.has('page_sbstory_blk_04_sel')).toBe(false);
        blocks.applyPromptBlocks({ role: 'continuation', guided: true }, { customBlocks: [config.customBlocks[2]] });
        expect(state.extensionPrompts.get('page_sbstory_blk_00_guide').value).toBe('Guided only.');
        expect(state.extensionPrompts.has('page_sbstory_blk_00_voice')).toBe(false);
        for (const key of state.extensionPrompts.keys()) expect(key).toMatch(/^[a-zA-Z0-9_-]{1,120}$/u);
    });

    it('prefers a per-chat configuration over the global default', () => {
        state.settings.promptConfig = { roleOverrides: { prewriter: { system: 'Global planner.' } } };
        expect(blocks.systemPromptFor('prewriter', {})).toContain('Global planner.');
        state.meta.promptConfig = { roleOverrides: { prewriter: { system: 'This chat only.' } } };
        expect(blocks.systemPromptFor('prewriter', {})).toContain('This chat only.');
        expect(blocks.systemPromptFor('prewriter', {})).not.toContain('Global planner.');
    });

    it('imports Errata blocks and keeps scripts as disabled, read-only text', () => {
        const result = blocks.importErrataBlocks({
            blocks: [
                { name: 'Style', content: 'Short sentences.', target: 'writer', placement: 'before' },
                { name: 'Dice', type: 'script', script: 'return roll(20);' },
                { name: 'Empty' },
            ],
        }, []);
        expect(result.error).toBe('');
        expect(result.imported).toBe(2);
        expect(result.scripts).toBe(1);
        const [style, dice] = result.blocks;
        expect(style).toMatchObject({ name: 'Style', roles: ['continuation'], position: 'before_chat', enabled: true });
        expect(dice).toMatchObject({ name: 'Dice (script)', enabled: false, readOnly: true, content: 'return roll(20);' });
        expect(dice.note).toBe('Imported from Errata as text. Scripts never run in Meownuscript.');
        expect(blocks.importErrataBlocks('nope', []).error).toBe('That file has no prompt blocks Meownuscript can read.');
    });

    it('reads JSON arrays from untidy replies', () => {
        expect(blocks.parseJsonArray('<think>hmm [1]</think>```json\n[{"a":1},]\n```')).toEqual([{ a: 1 }]);
        expect(blocks.parseJsonArray('Sure! {"directions": [{"title": "Go"}]}')).toEqual([{ title: 'Go' }]);
        expect(blocks.parseJsonArray('No JSON here.')).toBeNull();
    });

    it('builds a story excerpt from visible passages only', () => {
        expect(blocks.storyExcerpt()).toBe('The lantern guttered as Mimi reached the bridge.\n\nRen followed, counting the planks under his breath.');
        const tail = blocks.storyExcerpt(20);
        expect(tail.length).toBeLessThanOrEqual(20);
        expect('Ren followed, counting the planks under his breath.'.endsWith(tail)).toBe(true);
    });
});

describe('Story Studio Prewriter', () => {
    it('asks for the Prewriter role with the reasoning budget preserved', () => {
        expect(prewriter.PREWRITER_REQUEST).toEqual({ role: 'prewriter', preserveReasoningBudget: true });
        expect(source('src/api.js')).toMatch(/generateRaw\(\{[^}]*preserveReasoningBudget: true/u);
    });

    it('parses two to four clarifying questions with up to three suggestions each', async () => {
        state.replies.push(JSON.stringify([
            { question: 'Who speaks first?', suggestions: ['Mimi', 'Ren', 'Neither', 'Both'] },
            { question: 'Is it night?', suggestions: ['Yes'] },
            { question: 'Does it rain?' },
            { question: 'Any music?' },
            { question: 'A fifth?' },
        ]));
        const questions = await prewriter.askClarifyingQuestions({ direction: 'They cross the bridge.' });
        expect(questions).toHaveLength(4);
        expect(questions[0].suggestions).toEqual(['Mimi', 'Ren', 'Neither']);
        expect(state.requests[0]).toMatchObject({ role: 'prewriter', kind: 'prewriter' });
        expect(state.requests[0].prompt).toContain('They cross the bridge.');
        expect(prewriter.parseQuestions('[{"question":"Only one?"}]')).toEqual([]);
    });

    it('drafts a brief at the chosen level and keeps it in the chat metadata', async () => {
        state.replies.push('<think>plan</think>Mimi stops halfway and listens.');
        const questions = [{ question: 'Who speaks first?', suggestions: [] }];
        const brief = await prewriter.draftBrief({ direction: 'Cross the bridge', questions, answers: ['Mimi'], level: 'extensive' });
        expect(brief).toBe('Mimi stops halfway and listens.');
        expect(state.requests[0].responseLength).toBe(prewriter.BRIEF_LENGTHS.extensive);
        expect(state.requests[0].prompt).toContain('- Who speaks first? Mimi');
        expect(state.meta.prewriter).toMatchObject({ activeBrief: 'Mimi stops halfway and listens.', level: 'extensive' });
        expect(prewriter.getPrewriter().activeBrief).toBe(brief);
    });

    it('caps the active brief at 4000 characters', async () => {
        await prewriter.setActiveBrief('y'.repeat(5000));
        expect(state.meta.prewriter.activeBrief).toHaveLength(prewriter.MAX_BRIEF_CHARS);
    });

    it('writes from the brief through the direction and clears it only on success', async () => {
        await prewriter.setActiveBrief('Mimi hums a song.');
        state.continueResult = false;
        expect(await prewriter.writeFromBrief()).toBe(false);
        expect(state.meta.prewriter.activeBrief).toBe('Mimi hums a song.');
        state.continueResult = true;
        expect(await prewriter.writeFromBrief()).toBe(true);
        expect(state.continued.at(-1)).toMatchObject({ kind: 'continue' });
        expect(state.continued.at(-1).direction).toContain('Mimi hums a song.');
        expect(prewriter.getPrewriter().activeBrief).toBe('');
        await expect(prewriter.writeFromBrief()).rejects.toThrow('Write or draft a brief first.');
    });
});

describe('Story Studio suggested directions', () => {
    it('reads three or four cards and tops up with fallback cards when the reply is thin', () => {
        const reply = JSON.stringify({ directions: [
            { pacing: 'slow', title: 'Linger', description: 'Stay a while.', instruction: 'Linger on the bridge.' },
            { pacing: 'FAST!', title: 'Run', description: 'Something chases them.', instruction: 'A bell rings and they run.' },
        ] });
        const { cards, parsed } = directions.parseDirections(reply, 4);
        expect(parsed).toBe(true);
        expect(cards.length).toBeGreaterThanOrEqual(directions.MIN_DIRECTIONS);
        expect(cards.length).toBeLessThanOrEqual(directions.MAX_DIRECTIONS);
        expect(cards[0]).toEqual({ pacing: 'slow', title: 'Linger', description: 'Stay a while.', instruction: 'Linger on the bridge.' });
        expect(cards[1].pacing).toBe('fast');
        const empty = directions.parseDirections('I cannot help with that.', 3);
        expect(empty.parsed).toBe(false);
        expect(empty.cards).toHaveLength(3);
    });

    it('asks the Prewriter, or Scene Beats when only that role has a connection', async () => {
        state.replies.push('1. Mimi sings.\n2. Ren trips.\n3. The bridge creaks.');
        const { cards } = await directions.suggestDirections({ count: 3 });
        expect(cards.map((card) => card.instruction)).toEqual(['Mimi sings.', 'Ren trips.', 'The bridge creaks.']);
        expect(state.requests[0]).toMatchObject({ role: 'prewriter', kind: 'directions' });
        expect(directions.directionsRole({ roleBindings: { beats: { connectionProfileId: 'beats' } } })).toBe('beats');
        expect(directions.directionsRole({ roleBindings: { beats: { connectionProfileId: 'beats' }, prewriter: { connectionProfileId: 'p' } } })).toBe('prewriter');
    });

    it('continues with a picked card in Guided Mode', async () => {
        await directions.guidedContinue({ instruction: 'Ren finds a key.' });
        expect(state.continued.at(-1)).toMatchObject({ direction: 'Ren finds a key.', kind: 'continue', guided: true });
        expect(await directions.guidedContinue('   ')).toBe(false);
    });

    it('targets the prewrite tray by id', () => {
        expect(directions.TRAY_ID).toBe('sbstory-prewrite-tray');
        expect(source('src/directions.js')).toContain('setUiVisibility(');
    });
});

it('revalidates an inherited profile preset immediately before dispatch', () => {
    const context = { CONNECT_API_MAP: { custom: { selected: 'openai' } },
        extensionSettings: { connectionManager: { profiles: [{ id: 'saved', api: 'custom', preset: 'Harbour' }] } } };
    let preset = { temp_openai: 0.3 };
    context.getPresetManager = () => ({ getAllPresets: () => ['Harbour'], getCompletionPresetByName: () => preset });
    const validate = routing.captureRoleRoute(() => context, { connectionProfileId: 'saved' });
    preset.temp_openai = 0.9;
    expect(validate).toThrow('changed');
    preset = null;
    expect(validate).toThrow('unavailable');
});
