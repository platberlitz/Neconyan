import { describe, expect, test, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { isExpressionSource, readMessageExpression, showLoadedMessageExpressions, writeMessageExpression } from '../public/scripts/expression-history.js';
import { expressionLabelFromFilename, isExpressionLabel } from '../public/scripts/extensions/expressions/expression-labels.js';
import { applyExpressionMemberPrompt, readExpressionSets, resolveExpressionMember } from '../public/scripts/extensions/expressions/expression-sets.js';
import { EventEmitter } from '../public/lib/eventemitter.js';
import { isLocalCompanionAgent } from '../public/scripts/extensions/in-chat-agents/companion/companion-shared.js';
import { defaultSpriteFolderName } from '../public/scripts/extensions/expressions/sprite-folder.js';
import { getCharacterChatName } from '../public/scripts/character-names.js';
import { formatLocaleSlots } from '../public/scripts/localization-format.js';
import { uiText } from '../public/scripts/ui-text.js';

const core = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
const expressions = readFileSync(new URL('../public/scripts/extensions/expressions/index.js', import.meta.url), 'utf8');
const companion = readFileSync(new URL('../public/scripts/extensions/in-chat-agents/companion/companion-runner.js', import.meta.url), 'utf8');
const extract = (source, name) => source.match(new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^}`, 'm'))[0].replace(/^export /, '');
const expressionTargets = state => {
    const runtime = vm.createContext({ ...state, getChatGeneration: () => state.generation, getCurrentChatId: () => state.id,
        getMessageExpressionAvatar: m => m?.avatar, getSavedMessageExpression: m => m?.saved });
    const names = ['followSavedExpressionCopy', 'captureExpressionTarget', 'isExpressionTargetCurrent'];
    vm.runInContext(`const expressionRequests = new WeakMap();\n${names.map(name => extract(core, name)).join('\n')}`, runtime);
    return runtime;
};

describe('exact expression history', () => {
    test('keeps variants and explicit resets independent per swipe through JSON storage', () => {
        const message = { extra: { keep: 1 }, swipe_id: 0, swipe_info: [{ extra: { keep: 2 } }, { extra: {} }] };
        expect(writeMessageExpression(message, 'Cat.png', '/characters/Cat/joy-2.webp?t=1')).toBe(true);
        message.swipe_id = 1;
        expect(readMessageExpression(message, 'Cat.png')).toBeUndefined();
        writeMessageExpression(message, 'Cat.png', null);
        const stored = JSON.parse(JSON.stringify(message));
        expect(readMessageExpression(stored, 'Cat.png').src).toBeNull();
        stored.swipe_id = 0;
        expect(readMessageExpression(stored, 'Cat.png').src).toBe('/characters/Cat/joy-2.webp?t=1');
        expect(stored.extra.keep).toBe(1);
        expect(stored.swipe_info[0].extra.keep).toBe(2);
        expect(readMessageExpression(stored, 'Other.png')).toBeUndefined();
    });

    for (const src of ['https://other.test/a.png', '//other.test/a.png', '/api/secret.png', '/characters/%2e%2e/api/a.png', '/characters/a%5cb.png', '/characters/a.png#x', ' ', undefined]) {
        test(`rejects unsafe imported source ${src}`, () => {
            expect(isExpressionSource(src)).toBe(false);
        });
    }

    test('accepts the server’s unescaped multiword sprite paths', () => {
        expect(isExpressionSource('/characters/Expression Cat/joy variant.png?t=1')).toBe(true);
    });

    test('captures message, swipe, chat load, author and text, and a newer choice invalidates old work', () => {
        const message = { mes: 'same reply', name: 'Cat', avatar: 'Cat.png' };
        const state = { generation: 1, id: 'chat', chat: [message] };
        const runtime = expressionTargets(state);
        const old = runtime.captureExpressionTarget(message);
        expect(runtime.isExpressionTargetCurrent(old)).toBe(true);
        runtime.captureExpressionTarget(message);
        expect(runtime.isExpressionTargetCurrent(old)).toBe(false);
        for (const mutate of [() => state.generation++, () => { state.id += 'x'; }, () => message.swipe_id = 1,
            () => message.mes += ' edited', () => message.name += ' renamed', () => message.avatar = 'Other.png']) {
            const target = runtime.captureExpressionTarget(message);
            mutate();
            expect(runtime.isExpressionTargetCurrent(target)).toBe(false);
        }
    });

    test('a saved copy that replaces the message mid-pick takes over the pick, so the reply is classified once', () => {
        const reply = { mes: 'same reply', name: 'Cat', avatar: 'Cat.png' };
        const state = { generation: 1, id: 'chat', chat: [{ mes: 'hi', is_user: true }, reply] };
        const runtime = expressionTargets(state);
        const target = runtime.captureExpressionTarget(reply);
        const copy = structuredClone(reply);
        state.chat[1] = copy;
        expect(runtime.isExpressionTargetCurrent(target)).toBe(true);
        expect(target.message).toBe(copy);
        expect(target.index).toBe(1);

        // Anything that makes the copy another message, or a newer pick, still drops the old work.
        const cases = [
            ['edited text', next => { next.mes += ' edited'; }],
            ['another swipe', next => { next.swipe_id = 1; }],
            ['another speaker', next => { next.name = 'Dog'; }],
            ['another avatar', next => { next.avatar = 'Dog.png'; }],
            ['its own saved expression', next => { next.saved = { src: '/img/default-expressions/joy.png' }; }],
            ['a newer pick for the copy', next => runtime.captureExpressionTarget(next)],
            ['a newer pick for the original', (next, original) => {
                state.chat[1] = original;
                runtime.captureExpressionTarget(original);
                state.chat[1] = next;
            }],
            ['another chat', () => { state.id += 'x'; }],
            ['a chat reload', () => { state.generation++; }],
        ];
        for (const [name, change] of cases) {
            const original = { mes: 'same reply', name: 'Cat', avatar: 'Cat.png' };
            state.chat[1] = original;
            const pick = runtime.captureExpressionTarget(original);
            const next = structuredClone(original);
            state.chat[1] = next;
            change(next, original);
            expect({ name, current: runtime.isExpressionTargetCurrent(pick), moved: pick.message !== original })
                .toEqual({ name, current: false, moved: false });
        }
    });

    test('loaded messages and existing swipes are read-only, identical new replies still need classification', () => {
        const message = { mes: 'same', swipe_id: 0, swipes: ['same', 'other'] };
        const chat = [message];
        const runtime = vm.createContext({ getContext: () => ({ chat }), getMessageExpressionAvatar: () => 'Cat.png' });
        vm.runInContext(`let processedExpressions = new WeakMap();\n${['getExpressionClassificationSnapshot', 'rememberExpressionMessage', 'seedExpressionHistory', 'needsExpression'].map(name => extract(expressions, name)).join('\n')}`, runtime);
        runtime.seedExpressionHistory();
        expect(runtime.needsExpression(message)).toBe(false);
        message.swipe_id = 1; message.mes = 'other';
        expect(runtime.needsExpression(message)).toBe(false);
        expect(runtime.needsExpression({ mes: 'same' })).toBe(true);
        message.mes = 'edited';
        expect(runtime.needsExpression(message)).toBe(true);
    });

    test('a reply that arrives with a refresh of the same chat still needs its expression', () => {
        const earlier = { mes: 'earlier', swipe_id: 0 };
        const reply = { mes: 'saved reply', swipe_id: 0 };
        const chat = [earlier, reply];
        const runtime = vm.createContext({ getContext: () => ({ chat }), getMessageExpressionAvatar: () => 'Cat.png' });
        vm.runInContext(`let processedExpressions = new WeakMap();\n${['getExpressionClassificationSnapshot', 'rememberExpressionMessage', 'seedExpressionHistory', 'needsExpression'].map(name => extract(expressions, name)).join('\n')}`, runtime);
        runtime.seedExpressionHistory({ except: reply });
        expect(runtime.needsExpression(earlier)).toBe(false);
        expect(runtime.needsExpression(reply)).toBe(true);
    });

    test('the poll skips the character lookup for messages it already processed, and while the page is hidden', () => {
        const chat = Array.from({ length: 50 }, (_, index) => ({ mes: `line ${index}`, swipe_id: 0 }));
        let lookups = 0;
        const runtime = vm.createContext({ getContext: () => ({ chat }), getMessageExpressionAvatar: () => { lookups += 1; return 'Cat.png'; } });
        vm.runInContext(`let processedExpressions = new WeakMap();\n${['getExpressionClassificationSnapshot', 'rememberExpressionMessage', 'seedExpressionHistory', 'needsExpression'].map(name => extract(expressions, name)).join('\n')}`, runtime);
        runtime.seedExpressionHistory();
        expect(chat.some(message => runtime.needsExpression(message))).toBe(false);
        expect(lookups).toBe(0);

        const poll = expressions.slice(expressions.indexOf('setInterval(() => {'), expressions.indexOf('}, UPDATE_INTERVAL);'));
        expect(poll).toContain('if (!hasPendingExpressionWork()) return;');
        expect(poll).toContain('requestExpressionUpdate()');
    });

    test('pending work skips the scan while hidden and once every reply is processed', () => {
        const message = { mes: 'line', swipe_id: 0 };
        const chat = [message];
        const document = { visibilityState: 'hidden' };
        const runtime = vm.createContext({ getContext: () => ({ chat, characterId: 0 }), getMessageExpressionAvatar: () => 'Cat.png', document });
        vm.runInContext(`let processedExpressions = new WeakMap();\n${['getExpressionClassificationSnapshot', 'rememberExpressionMessage', 'seedExpressionHistory', 'needsExpression', 'hasPendingExpressionWork'].map(name => extract(expressions, name)).join('\n')}`, runtime);
        expect(runtime.hasPendingExpressionWork()).toBe(false);
        document.visibilityState = 'visible';
        expect(runtime.hasPendingExpressionWork()).toBe(true);
        runtime.seedExpressionHistory();
        expect(runtime.hasPendingExpressionWork()).toBe(false);
    });

    for (const name of ['runSingleCompanionAgent', 'runBatchCompanionAgents']) {
        test(`${name} discards delayed results without cancellation writes to the new swipe`, async () => {
            const message = { mes: 'old', swipe_id: 0 };
            const agent = { id: 'expression', companion: {} };
            let release;
            const request = new Promise(resolve => { release = resolve; });
            const write = jest.fn();
            const runtime = vm.createContext({ chat: [message], getChatGeneration: () => 1, getCurrentChatId: () => 'chat',
                captureMessageTargetState: message => ({ swipe: message.swipe_id }),
                isMessageTargetCurrent: (message, state) => message.swipe_id === state.swipe,
                getAgentPostProcessingTarget: () => undefined,
                areAgentsGloballyEnabled: () => true, getCompanionReferenceIds: () => [], MEMORY_SHARD_TEMPLATE_ID: 'tpl-memory-shard',
                isValidCompanionTargetMessage: () => true, isAgentRuntimeAllowed: () => true, getCompanionConfig: () => ({ maxTokens: 100 }),
                getCompanionResultContent: () => '', getCompanionResults: () => ({}), getAgentGenerationCancelRevision: () => 0,
                buildCompanionPromptMessages: async () => [], buildBatchPromptPayload: async () => ({ promptMessages: [], taskPayloads: [] }),
                getUnitExtraContextSections: () => [], requestPromptTransform: () => request, MAX_AGENT_MAX_TOKENS: 100,
                setCompanionResult: write, restoreCompanionResult: write, emitCompanionResultsUpdated: write, DOMException,
                isLocalCompanionAgent,
                isCompanionRunStopped: run => Boolean(run?.controller?.signal.aborted),
                watchBatchCompanionStops: () => ({ signal: undefined, release() {} }),
                settleStoppedBatchMember: async () => false,
            });
            vm.runInContext(`${extract(companion, 'captureCompanionTarget')}\n${extract(companion, name)}`, runtime);
            const pending = runtime[name](name.includes('Batch') ? [agent] : agent, 0, 'normal', 0);
            await Promise.resolve();
            message.swipe_id = 1;
            release({ output: 'joy' });
            await pending;
            expect(write).not.toHaveBeenCalled();
        });
    }
});

describe('expression asset snapshots', () => {
    test('persona generation uses its description and keeps its captured identity when selection changes', () => {
        const persona = { name: 'Robin', avatar: 'robin.png', folder: '__personas/one' };
        const personaTargets = new Map([[persona.avatar, persona]]);
        const power_user = { persona_descriptions: { 'robin.png': { description: 'Blue eyes and a green coat.' } } };
        const runtime = vm.createContext({ personaTargets, power_user, getLastCharacterMessage: () => ({}),
            getPersonaExpressionSpritePromptContext: (name, description) => ({ characterName: name, characterCard: description }) });
        vm.runInContext(extract(expressions, 'getExpressionGenerationTarget'), runtime);
        const target = runtime.getExpressionGenerationTarget(persona.folder);
        personaTargets.clear();
        power_user.persona_descriptions['robin.png'].description = 'Changed';
        expect(target.characterName).toBe('Robin');
        expect(target.characterAvatar).toBeNull();
        expect(target.promptContext.characterCard).toBe('Blue eyes and a green coat.');
    });

    test('generation follows the folder owner rather than a later group speaker or an imported duplicate', () => {
        const member = { id: 'mira', name: 'Mira', folder: 'cast/mira', description: 'Original notes' };
        const original = { name: 'Original cast', avatar: 'original.png', data: { extensions: { expression_sets: { members: [member], active: 'mira' } } } };
        const copy = { name: 'Imported cast', avatar: 'copy.png', data: { extensions: { expression_sets: { members: [{ ...member, description: 'Imported notes' }], active: 'mira' } } } };
        const nova = { name: 'Nova', avatar: 'nova.png' };
        let message = { name: copy.name, original_avatar: copy.avatar };
        const characters = [original, copy, nova];
        const runtime = vm.createContext({ getContext: () => ({ characters, groupId: 'group' }), getLastCharacterMessage: () => message,
            getExpressionCharacter: (target = message) => characters.find(character => character.avatar === target.original_avatar),
            readExpressionSets, applyExpressionMemberPrompt, extension_settings: { expressionOverrides: [] }, personaTargets: new Map(),
            getExpressionSpritePromptContext: name => ({ characterName: name, characterCard: name }), defaultSpriteFolderName, getCharacterChatName,
        });
        const helpers = ['getExpressionFolderCharacter', 'getExpressionGenerationTarget'];
        vm.runInContext(helpers.map(name => extract(expressions, name)).join('\n'), runtime);
        expect(runtime.getExpressionGenerationTarget('cast/mira').characterAvatar).toBe('copy.png');
        expect(runtime.getExpressionGenerationTarget('cast/mira').promptContext.characterCard).toContain('Imported notes');
        message = { name: 'Nova', original_avatar: 'nova.png' };
        expect(runtime.getExpressionGenerationTarget('Original cast').characterAvatar).toBe('original.png');
        expect(runtime.getExpressionGenerationTarget('cast/mira', { original_avatar: 'copy.png' }).characterAvatar).toBe('copy.png');
    });

    test('failed classifications release their settings listener and later schemas include custom labels', async () => {
        const eventSource = new EventEmitter();
        const generateRaw = jest.fn().mockRejectedValueOnce(new Error('Failed before settings were prepared'));
        const runtime = vm.createContext({ eventSource, event_types: { TEXT_COMPLETION_SETTINGS_READY: 'ready' },
            extension_settings: { expressions: { api: 2, promptType: 0, fallback_expression: 'neutral' } },
            EXPRESSION_API: { local: 0, llm: 2, webllm: 3, agent: 4, none: 99 }, PROMPT_TYPE: { raw: 0, full: 1 },
            sampleClassifyText: text => text, waitUntilCondition: async () => {}, online_status: 'connected',
            getExpressionsList: async () => ['joy', 'joy-soft'], substituteParamsExtended: () => 'Classify',
            generateRaw, isJsonSchemaSupported: () => true, parseLlmResponse: response => response,
            toastr: { error: jest.fn() }, console: { error: jest.fn() }, t: (strings, ...values) => String.raw({ raw: strings }, ...values),
        });
        vm.runInContext(`let inApiCall = false;\n${['getJsonSchema', 'onTextGenSettingsReady', 'formatLlmLabels', 'getCustomLlmPrompt', 'getLlmPrompt', 'isExpressionGenerationAbortError', 'getExpressionLabel'].map(name => extract(expressions, name)).join('\n')}`, runtime);
        expect(await runtime.getExpressionLabel('Hello')).toBe('neutral');
        expect(eventSource.events.ready).toHaveLength(0);
        const args = {};
        generateRaw.mockImplementationOnce(async () => { await eventSource.emit('ready', args); return 'joy-soft'; });
        expect(await runtime.getExpressionLabel('Hello again')).toBe('joy-soft');
        expect(args.json_schema.properties.emotion.enum).toEqual(['joy', 'joy-soft']);
        expect(eventSource.events.ready).toHaveLength(0);
    });

    test('uploads and the last-expression lookup use the displayed card name, including folder overrides', () => {
        const overrides = [];
        const runtime = vm.createContext({ resolveExpressionMember, defaultSpriteFolderName, extension_settings: { expressionOverrides: overrides } });
        vm.runInContext(extract(expressions, 'spriteFolderNameFromCharacter'), runtime);
        const character = { name: 'Mira and Sol', avatar: 'cast-2.png' };
        expect(runtime.spriteFolderNameFromCharacter(character)).toBe('Mira and Sol');
        overrides.push({ name: 'cast-2', path: 'cast/formal' });
        expect(runtime.spriteFolderNameFromCharacter(character)).toBe('cast/formal');
    });

    test('a solo chat, uploads and generation share the server sprite folder when the Character name differs', () => {
        const character = { name: 'Kris | The One Who Purrs', avatar: 'kris.png', data: { name: 'Kris | The One Who Purrs', nickname: 'Kris' } };
        const message = { name: 'Kris', is_user: false };
        const context = { characters: [character], characterId: 0, groupId: null, name2: 'Kris' };
        const runtime = vm.createContext({ getContext: () => context, getLastCharacterMessage: () => message, getSavedMessageExpression: () => null,
            getCharaFilename: () => 'kris', resolveExpressionMember, readExpressionSets, applyExpressionMemberPrompt, defaultSpriteFolderName, getCharacterChatName,
            extension_settings: { expressionOverrides: [] }, personaTargets: new Map(),
            getExpressionSpritePromptContext: name => ({ characterName: name, characterCard: name }),
        });
        const helpers = ['getExpressionCharacter', 'getFolderNameByMessage', 'getSpriteFolderName', 'spriteFolderNameFromCharacter', 'getExpressionFolderCharacter', 'getExpressionGenerationTarget'];
        vm.runInContext(helpers.map(name => extract(expressions, name)).join('\n'), runtime);
        const folder = defaultSpriteFolderName(character.name, character.avatar);
        expect(folder).toBe('Kris  The One Who Purrs');
        expect(runtime.getSpriteFolderName(message, message.name)).toBe(folder);
        expect(runtime.spriteFolderNameFromCharacter(character)).toBe(folder);
        const target = runtime.getExpressionGenerationTarget(folder, message);
        expect(target.characterAvatar).toBe('kris.png');
        expect(target.characterName).toBe('Kris');
        character.name = '...';
        expect(runtime.getSpriteFolderName(message, message.name)).toBe('kris');
        expect(runtime.spriteFolderNameFromCharacter(character)).toBe('kris');
        expect(runtime.getExpressionGenerationTarget('kris', message).characterAvatar).toBe('kris.png');
    });

    test('a newly added custom label wins over a stale server label before settings finish saving', () => {
        const runtime = vm.createContext({ expressionLabelFromFilename, extension_settings: { expressions: { custom: ['joy-soft'] } } });
        vm.runInContext(extract(expressions, 'getExpressionImageData'), runtime);
        const image = runtime.getExpressionImageData({ label: 'joy', path: '/characters/cast/joy-soft-2%20variant.png?t=12' });
        expect(image.expression).toBe('joy-soft');
        expect(image.fileName).toBe('joy-soft-2 variant.png');
        expect(image.isCustom).toBe(true);
    });

    test('switching cards while an image is generated keeps its original person, prompt and destination', async () => {
        const member = { id: 'mira', name: 'Mira', folder: 'cast/mira', description: 'Silver hair.' };
        const character = { name: 'Mira and Sol', avatar: 'cast.png', data: { extensions: { expression_sets: { members: [member], active: 'mira' } } } };
        let context = { characters: [character], characterId: 0 };
        let release;
        const generation = new Promise(resolve => { release = resolve; });
        const build = jest.fn(() => ({}));
        const draw = jest.fn(() => generation);
        const refresh = jest.fn(async () => {});
        const runtime = vm.createContext({ getContext: () => context, getLastCharacterMessage: () => ({ name: 'Mira and Sol', original_avatar: 'cast.png' }),
            getExpressionCharacter: () => context.characters[context.characterId],
            readExpressionSets, applyExpressionMemberPrompt, getExpressionSpritePromptContext: () => ({ characterName: 'Mira and Sol', characterCard: 'Shared history' }), defaultSpriteFolderName, getCharacterChatName,
            spriteCache: {}, extension_settings: { expressions: {}, expressionOverrides: [] }, personaTargets: new Map(), buildDrawRequest: build, drawAndWait: draw, refreshSpriteFolder: refresh,
            throwIfExpressionGenerationStopped: () => {},
        });
        vm.runInContext(['getExpressionFolderCharacter', 'getExpressionGenerationTarget', 'generateAndUploadExpressionSprite'].map(name => extract(expressions, name)).join('\n'), runtime);
        const pending = runtime.generateAndUploadExpressionSprite('joy', member.folder);
        context = { characters: [{ name: 'Another character', avatar: 'other.png' }], characterId: 0 };
        member.description = 'Changed during generation';
        release(true);
        expect(await pending).toBe(true);
        expect(build).toHaveBeenCalledTimes(1);
        const [, folder, target, faces] = build.mock.calls[0];
        expect(folder).toBe('cast/mira');
        expect(target.promptContext.characterName).toBe('Mira');
        expect(target.promptContext.characterCard).toContain('Silver hair.');
        expect(faces).toEqual([{ label: 'joy' }]);
        expect(refresh).toHaveBeenCalledWith('cast/mira');
    });
});

describe('sprite upload failures are not reported as success', () => {
    function uploadRuntime(fetchImpl) {
        const spriteCache = { Cat: [] };
        const toastr = { error: jest.fn(), success: jest.fn() };
        const runtime = vm.createContext({
            console: { debug: jest.fn(), error: jest.fn() },
            fetch: fetchImpl,
            File: class { constructor() {} },
            FormData: class { #m = new Map(); append(k, v) { this.#m.set(k, v); } get(k) { return this.#m.get(k); } },
            toastr,
            t: (strings, ...values) => String.raw({ raw: strings }, ...values),
            formatLocaleSlots,
            uiText,
            MODULE_NAME: 'expressions',
            spriteCache,
            failedSpriteFolders: new Set(),
            getChatGeneration: () => 1,
            getCurrentChatId: () => 'chat',
            $: () => ({ data: () => 'Cat' }),
            getRequestHeaders: () => ({}),
            fetchImagesNoCache: async () => {},
            validateImages: async () => {},
            validateExpressionSpriteName: () => true,
            isExpressionLabel,
            getLastCharacterMessage: () => ({ name: 'Cat', original_avatar: 'Cat.png' }),
            findChar: () => ({ name: 'Cat' }),
            spriteFolderNameFromCharacter: () => 'Cat',
        });
        vm.runInContext(`${extract(expressions, 'handleFileUpload')}\n${extract(expressions, 'uploadSpriteCommand')}`, runtime);
        return { runtime, toastr };
    }

    test('a rejected server upload throws instead of returning a sprite name', async () => {
        const { runtime, toastr } = uploadRuntime(async (url) => url === 'blob:image'
            ? { blob: async () => new Uint8Array() }
            : { ok: false, status: 500 });
        await expect(runtime.uploadSpriteCommand({ name: 'Cat', label: 'joy', folder: 'Cat' }, 'blob:image')).rejects.toThrow('Sprite upload failed');
        expect(toastr.error).toHaveBeenCalledWith('Could not upload the image. Try again.');
    });

    test('an accepted upload still returns the sprite name', async () => {
        const { runtime } = uploadRuntime(async (url) => url === 'blob:image'
            ? { blob: async () => new Uint8Array() }
            : { ok: true, json: async () => ({}) });
        await expect(runtime.uploadSpriteCommand({ name: 'Cat', label: 'joy', folder: 'Cat' }, 'blob:image')).resolves.toBe('joy');
    });
});

describe('unchanged expression pictures stay on screen', () => {
    function spriteStub(src) {
        const classes = new Set();
        const writes = [];
        let current = src;
        const sprite = {
            length: 1,
            0: { complete: true, naturalWidth: 64, isConnected: true },
            classes,
            writes,
            hasClass: name => classes.has(name),
            attr(name, value) {
                if (value === undefined) return current;
                writes.push(value);
                current = value;
                return sprite;
            },
            toggleClass(name, on) {
                if (on) classes.add(name);
                else classes.delete(name);
                return sprite;
            },
            addClass: () => sprite,
            removeClass: () => sprite,
            stop: () => sprite,
            off: () => sprite,
            css: () => sprite,
            animate: () => ({ promise: async () => {} }),
        };
        return sprite;
    }

    test('a reply that keeps the sprite neither loads nor rewrites it, a new expression still does', async () => {
        const loads = [];
        const runtime = vm.createContext({
            Image: class { set src(value) { loads.push(value); } async decode() {} },
            document: { body: { classList: { contains: () => true } } },
            window: { matchMedia: () => ({ matches: true }) },
        });
        vm.runInContext(extract(expressions, 'setImage'), runtime);
        const sprite = spriteStub('/img/default-expressions/joy.png');

        expect(await runtime.setImage(sprite, '/img/default-expressions/joy.png', { force: true })).toBe('/img/default-expressions/joy.png');
        expect(loads).toEqual([]);
        expect(sprite.writes).toEqual([]);
        expect(sprite.classes.has('default')).toBe(true);

        expect(await runtime.setImage(sprite, '/characters/Cat/sad.png')).toBe('/characters/Cat/sad.png');
        expect(loads).toEqual(['/characters/Cat/sad.png']);
        expect(sprite.writes).toEqual(['/characters/Cat/sad.png']);
        expect(sprite.classes.has('default')).toBe(false);
    });

    test('a mood without its own sprite keeps the default picture on screen, a broken one tries again', async () => {
        const loads = [];
        const runtime = vm.createContext({
            Image: class { set src(value) { loads.push(value); } async decode() {} },
            document: { body: { classList: { contains: () => true } } },
            window: { matchMedia: () => ({ matches: true }) },
        });
        vm.runInContext(extract(expressions, 'setImage'), runtime);
        const sprite = spriteStub('/img/default-expressions/joy.png');

        expect(await runtime.setImage(sprite, null, { fallback: '/img/default-expressions/joy.png' })).toBe('/img/default-expressions/joy.png');
        expect(loads).toEqual([]);
        expect(sprite.writes).toEqual([]);

        sprite[0].naturalWidth = 0;
        expect(await runtime.setImage(sprite, null, { fallback: '/img/default-expressions/joy.png' })).toBe('/img/default-expressions/joy.png');
        expect(loads).toEqual(['/img/default-expressions/joy.png']);
        expect(sprite.writes).toEqual(['/img/default-expressions/joy.png']);
    });

    test('a saved reply refreshing the same chat keeps the sprite, a chat change clears it', () => {
        const start = expressions.indexOf('eventSource.on(event_types.CHAT_CHANGED, (_chatId, change) => {');
        const handlerSource = expressions.slice(start, expressions.indexOf('\n    });', start) + '\n    });'.length);
        class HTMLImageElement {
            src = '/characters/Cat/joy.png';
        }
        const sprite = new HTMLImageElement();
        const cache = { Cat: [] };
        const handlers = new Map();
        const wrapper = { empty: jest.fn() };
        const reply = { mes: 'Saved reply' };
        const runtime = vm.createContext({
            eventSource: { on: (type, handler) => handlers.set(type, handler) },
            event_types: { CHAT_CHANGED: 'chat_changed' },
            HTMLImageElement,
            document: { getElementById: id => id === 'expression-image' ? sprite : null },
            spriteCache: cache,
            failedSpriteFolders: new Set(),
            lastExpression: {},
            getLastCharacterMessage: () => reply,
            getSavedMessageExpression: message => message.saved,
            seedExpressionHistory: jest.fn(),
            removeExpression: jest.fn(),
            getManagedPersona: () => null,
            refreshManagedExpressions: jest.fn(),
            cleanupExpressionAgentSpinner: jest.fn(),
            setExpressionOverrideHtml: jest.fn(),
            isVisualNovelMode: () => true,
            $: jest.fn(() => wrapper),
            updateVisualNovelModeDebounced: jest.fn(),
            requestExpressionUpdate: jest.fn(),
            restoreExpressionHistory: jest.fn(),
            updateMobileExpressionDisplay: jest.fn(),
        });
        vm.runInContext(handlerSource, runtime);
        const changed = handlers.get('chat_changed');

        changed('chat', { sameChat: true });
        expect(runtime.seedExpressionHistory).toHaveBeenLastCalledWith({ except: reply });
        reply.saved = { src: '/characters/Cat/joy.png' };
        changed('chat', { sameChat: true });
        expect(runtime.seedExpressionHistory).toHaveBeenLastCalledWith({ except: null });
        expect(runtime.removeExpression).not.toHaveBeenCalled();
        expect(sprite.src).toBe('/characters/Cat/joy.png');
        expect(runtime.spriteCache).toBe(cache);
        expect(wrapper.empty).not.toHaveBeenCalled();
        expect(runtime.restoreExpressionHistory).toHaveBeenLastCalledWith({ keepShown: true });

        delete reply.saved;
        changed('other chat');
        expect(runtime.seedExpressionHistory).toHaveBeenLastCalledWith({ except: null });
        expect(runtime.removeExpression).toHaveBeenCalledTimes(1);
        expect(sprite.src).toBe('');
        expect(runtime.spriteCache).not.toBe(cache);
        expect(wrapper.empty).toHaveBeenCalledTimes(1);
        expect(runtime.restoreExpressionHistory).toHaveBeenLastCalledWith({ keepShown: false });
    });

    test('a saved reply without an expression yet leaves the sprite, a swipe without one clears it', async () => {
        const reply = { mes: 'Saved reply' };
        const setImage = jest.fn(async () => null);
        const runtime = vm.createContext({
            extension_settings: {},
            MODULE_NAME: 'expressions',
            isVisualNovelMode: () => false,
            getLastCharacterMessage: () => reply,
            getSavedMessageExpression: message => message.saved,
            getChatGeneration: () => 1,
            $: selector => selector,
            setImage,
        });
        vm.runInContext(extract(expressions, 'restoreExpressionHistory'), runtime);

        await runtime.restoreExpressionHistory({ keepShown: true });
        expect(setImage).not.toHaveBeenCalled();

        await runtime.restoreExpressionHistory();
        expect(setImage).toHaveBeenLastCalledWith('#expression-image', null, expect.objectContaining({ force: true }));

        reply.saved = { src: '/img/default-expressions/joy.png' };
        await runtime.restoreExpressionHistory({ keepShown: true });
        expect(setImage).toHaveBeenLastCalledWith('#expression-image', '/img/default-expressions/joy.png', expect.objectContaining({ force: true }));
    });

    test('a restored expression shows the sprite holder, which nothing else reveals for a fully saved chat', async () => {
        const reply = { mes: 'Saved reply', saved: { src: '/characters/Kris/smile.webp' } };
        const holder = { style: { display: 'none' } };
        const setImage = jest.fn(async (_img, path) => path);
        const runtime = vm.createContext({
            extension_settings: {},
            MODULE_NAME: 'expressions',
            isVisualNovelMode: () => false,
            getLastCharacterMessage: () => reply,
            getSavedMessageExpression: message => message.saved,
            getChatGeneration: () => 1,
            $: selector => selector,
            setImage,
            document: { getElementById: id => id === 'expression-holder' ? holder : null },
        });
        vm.runInContext(extract(expressions, 'restoreExpressionHistory'), runtime);

        await runtime.restoreExpressionHistory();
        expect(holder.style.display).toBe('');

        // A swipe or a newer reply without a saved picture gives no sprite to show.
        holder.style.display = 'none';
        setImage.mockResolvedValue(null);
        await runtime.restoreExpressionHistory();
        expect(holder.style.display).toBe('none');

        // A restore abandoned for a newer chat leaves the holder alone.
        setImage.mockResolvedValue(undefined);
        await runtime.restoreExpressionHistory();
        expect(holder.style.display).toBe('none');
    });

    test('a redrawn row shows the expression picture it took over from the previous row', () => {
        const holder = () => ({ classList: { names: new Set(), add(name) { this.names.add(name); } } });
        const [loaded, loading, broken] = [holder(), holder(), holder()];
        const selectors = [];
        showLoadedMessageExpressions({
            querySelectorAll: selector => {
                selectors.push(selector);
                return [
                    { complete: true, naturalWidth: 64, parentElement: loaded },
                    { complete: false, naturalWidth: 0, parentElement: loading },
                    { complete: true, naturalWidth: 0, parentElement: broken },
                ];
            },
        });
        expect(selectors).toEqual(['img.neconyan-expression-avatar, img.neconyan-expression-portrait']);
        expect([...loaded.classList.names]).toEqual(['has-expression']);
        expect(loading.classList.names.size + broken.classList.names.size).toBe(0);
    });
});
