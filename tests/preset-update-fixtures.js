/**
 * Sample data for the preset update tests.
 * Real: Pura's Director Preset 16.0 and The Ethereality Express 1.1, as shipped.
 * Invented: 'simulated' versions, which only exercise the comparison and are not drafts of a release.
 */
import { existsSync, readFileSync } from 'node:fs';
import { compilePromptOptions } from '../public/scripts/prompt-options.js';
import { buildManifest, PINNED_FIELD, PRESET_ORIGIN_FIELD } from '../public/scripts/preset-update.js';

const CONTENT = new URL('../default/content/', import.meta.url);
/** Reads a shipped preset, whether it is still bundled or already archived. */
function read(name) {
    const path = ['presets/openai/', 'preset-archive/'].map(folder => new URL(folder + encodeURIComponent(name), CONTENT)).find(existsSync);
    if (!path) throw new Error(`${name} is neither bundled nor archived`);
    return JSON.parse(readFileSync(path, 'utf8'));
}
const clone = value => structuredClone(value);

export const FAMILY = 'pura-director';
export const NAME_16 = 'Pura\'s Director Preset 16.0';
export const NAME_17 = 'Pura\'s Director Preset 17.0';
export const NAME_18 = 'Pura\'s Director Preset 18.0';

export const pristine16 = () => read('Pura\'s Director Preset 16.0.json');
export const ethereality = () => read('The Ethereality Express 1.1.json');

const plain = text => String(text ?? '').replace(/[\u2018\u2019]/g, '\'');
export function promptByName(preset, name) {
    const found = preset.prompts.filter(prompt => plain(prompt.name) === name || plain(prompt.name).endsWith(` ${name}`));
    if (found.length !== 1) throw new Error(`Expected one prompt named ${name}, found ${found.length}`);
    return found[0];
}
export const idOf = (preset, name) => promptByName(preset, name).identifier;
export const promptById = (preset, id) => preset.prompts.find(prompt => prompt.identifier === id);
export const orderOf = (preset, characterId = 100001) => preset.prompt_order.find(entry => Number(entry.character_id) === characterId).order;
export const rowOf = (preset, id, characterId = 100001) => orderOf(preset, characterId).find(row => row.identifier === id);

function removePrompt(preset, id) {
    preset.prompts = preset.prompts.filter(prompt => prompt.identifier !== id);
    for (const entry of preset.prompt_order) entry.order = entry.order.filter(row => row.identifier !== id);
}
function addPromptAfter(preset, prompt, afterId, enabled) {
    const at = preset.prompts.findIndex(item => item.identifier === afterId);
    preset.prompts.splice(at + 1, 0, prompt);
    const order = orderOf(preset);
    order.splice(order.findIndex(row => row.identifier === afterId) + 1, 0, { identifier: prompt.identifier, enabled });
}
function replaceId(preset, oldId, newId) {
    promptById(preset, oldId).identifier = newId;
    for (const entry of preset.prompt_order) for (const row of entry.order) if (row.identifier === oldId) row.identifier = newId;
    const rules = preset.extensions?.promptTags?.rules;
    if (rules && Object.hasOwn(rules, oldId)) {
        rules[newId] = rules[oldId];
        delete rules[oldId];
    }
}
function editLine(text, find, replacement) {
    if (!text.includes(find)) throw new Error(`Line not found: ${find}`);
    return text.replace(find, replacement);
}
function withOptions(prompt, template, options) {
    const compiled = compilePromptOptions(template, options);
    if (compiled.errors.length) throw new Error(`Options did not compile: ${compiled.errors.join(', ')}`);
    prompt.content = compiled.content;
    prompt.neconyan_options = compiled.options;
}
const lengthText = prompt => /\{\{setvar::length::([\s\S]*)\}\}\s*$/.exec(prompt.content)[1].trim();

export const IDS_17 = {
    pacing: '17000000-0000-4000-8000-000000000001',
    summary: '17000000-0000-4000-8000-000000000002',
    stats: '17000000-0000-4000-8000-000000000003',
    length: '17000000-0000-4000-8000-000000000004',
};
export const MY_PROMPT_ID = 'aaaaaaaa-0000-4000-8000-00000000000a';

/** SIMULATED next version, built from the real 16.0. Returns the preset and the maps its author would declare. */
export function simulated17() {
    const preset = pristine16();
    const main = promptById(preset, 'main');
    const mainLines = main.content.split('\n');
    const last = mainLines.findLastIndex(line => line.trim());
    mainLines[last] = `${mainLines[last]} Keep scenes moving.`;
    main.content = mainLines.join('\n');

    const formatting = promptByName(preset, 'Formatting');
    formatting.content = editLine(formatting.content, '- No chapter headings.', '- No chapter headings or titles.');

    promptById(preset, 'jailbreak').content += '\n- Vary sentence openings.';
    promptByName(preset, 'Nightmare Difficulty Increase').content += '\nConsequences persist between scenes.';

    addPromptAfter(preset, {
        identifier: IDS_17.pacing, name: 'Scene Pacing', role: 'system', system_prompt: false, marker: false,
        content: '{{// How quickly scenes move}}{{trim}}\n{{setvar::pacing::Let scenes breathe before moving on.}}',
        injection_position: 0, injection_depth: 4, injection_order: 100, forbid_overrides: false,
    }, idOf(preset, 'Genre'), true);

    removePrompt(preset, idOf(preset, 'Experimental Anti-Overthinking Prefill'));
    removePrompt(preset, idOf(preset, 'Gemini Prefill'));

    const renamedPrompts = { [idOf(preset, 'Summary')]: IDS_17.summary };
    promptByName(preset, 'Summary').content += '\nKeep the summary under 200 words.';
    replaceId(preset, idOf(preset, 'Summary'), IDS_17.summary);
    replaceId(preset, idOf(preset, 'Diegetic Stats Mode'), IDS_17.stats);

    preset.openai_max_tokens = 48000;
    preset.reasoning_effort = 'medium';

    withOptions(promptById(preset, 'enhanceDefinitions'),
        '{{// Add any user instructions you\'d like to complement the main prompt. This takes precedence by default.}}{{trim}}\n{{setvar::custom::\n### Director Instructions\n{{options}}\n}}',
        { version: 1, sets: [
            { id: 'genre', name: 'Genre', pick: 'any', options: [
                { id: 'comedy', name: 'Comedy', text: '- Lean into comedy and comic timing.', on: false },
                { id: 'romance', name: 'Romance', text: '- Let romance develop where it fits.', on: false },
            ] },
            { id: 'pacing', name: 'Pacing', pick: 'one', options: [
                { id: 'slow', name: 'Slow burn', text: '- Keep it slow burn.', on: true },
                { id: 'fast', name: 'Fast', text: '- Move quickly between scenes.', on: false },
            ] },
        ] });

    const rows = { flexible: 'Flexible', short: 'Short', medium: 'Medium', long: 'Long' };
    const movedToOptions = {};
    const options = Object.entries(rows).map(([id, name]) => {
        const row = promptByName(preset, name);
        movedToOptions[row.identifier] = { prompt: IDS_17.length, set: 'length', option: id };
        return { id, name, text: lengthText(row), on: rowOf(preset, row.identifier).enabled === true };
    });
    const header = promptByName(preset, 'Length (Toggle Only One)');
    const lengthPrompt = {
        identifier: IDS_17.length, name: 'Length', role: 'system', system_prompt: false, marker: false, content: '',
        injection_position: 0, injection_depth: 4, injection_order: 100, forbid_overrides: false,
    };
    withOptions(lengthPrompt, '{{// How long replies run}}{{trim}}\n{{setvar::length::{{options}}}}',
        { version: 1, sets: [{ id: 'length', name: '', pick: 'one', options }] });
    addPromptAfter(preset, lengthPrompt, header.identifier, true);
    for (const id of [header.identifier, ...Object.keys(movedToOptions)]) removePrompt(preset, id);

    return { preset, maps: { renamedPrompts, movedToOptions } };
}

/** A realistic personal copy of the real 16.0. Records what was changed so tests can check survival. */
export function editedCopy16() {
    const preset = pristine16();
    const ids = name => idOf(preset, name);

    promptByName(preset, 'NSFW Mode').content += '\n- My own limit: fade to black.';
    const formatting = promptByName(preset, 'Formatting');
    formatting.content = editLine(formatting.content, '- No chapter headings.', '- Chapter headings allowed.');

    const main = promptById(preset, 'main');
    const mainLines = main.content.split('\n');
    const early = mainLines.findIndex((line, index) => index > 1 && line.trim().length > 20);
    mainLines[early] = `${mainLines[early]} (my note: third person only)`;
    main.content = mainLines.join('\n');

    addPromptAfter(preset, {
        identifier: MY_PROMPT_ID, name: 'My house rules', role: 'system', system_prompt: false, marker: false,
        content: 'No time skips unless I ask for one.', injection_position: 0, injection_depth: 4, injection_order: 100, forbid_overrides: false,
    }, ids('Genre'), true);

    const removed = { gooner: ids('Gooner Mode'), nightmare: ids('Nightmare Difficulty Increase') };
    removePrompt(preset, removed.gooner);
    removePrompt(preset, removed.nightmare);

    const detached = ids('Reasoning Encouragement');
    for (const entry of preset.prompt_order) entry.order = entry.order.filter(row => row.identifier !== detached);

    const order = orderOf(preset);
    const moved = ids('Name Randomiser + Banned Names');
    const [row] = order.splice(order.findIndex(item => item.identifier === moved), 1);
    order.splice(order.findIndex(item => item.identifier === ids('User Is Not A Character')), 0, row);

    const switches = { [ids('Genre')]: false, [ids('Summary')]: true, [ids('Diegetic Stats Mode')]: true, [ids('Flexible')]: false, [ids('Short')]: true, enhanceDefinitions: true };
    for (const [id, enabled] of Object.entries(switches)) rowOf(preset, id).enabled = enabled;

    preset.openai_max_tokens = 4096;
    preset.stream_openai = !preset.stream_openai;
    Object.assign(preset, { temperature: 0.85, top_p: 0.95, openai_model: 'my-own-model' });

    preset.extensions[PINNED_FIELD] = { version: 1, identifiers: ['enhanceDefinitions', ids('Summary'), ids('Genre')] };
    const rules = preset.extensions.promptTags.rules;
    rules.main = { ...rules.main, tag: 'my_director' };
    rules[MY_PROMPT_ID] = { enabled: true, tag: 'house_rules', template: '', advanced: false };

    promptById(preset, 'enhanceDefinitions').content = '{{setvar::custom::\n### My instructions\n- Always describe the weather.\n}}';
    promptByName(preset, 'Gemini Prefill').content += '\n(my tweak)';
    promptByName(preset, 'Medium').content = '{{setvar::length::End after 6 paragraphs, my way.}}';

    return {
        preset,
        facts: {
            myPrompt: MY_PROMPT_ID, removed, detached, moved, switches,
            editedOnlyByMe: ids('NSFW Mode'), conflictText: ids('Formatting'), geminiKept: ids('Gemini Prefill'), mediumKept: ids('Medium'),
            summary: ids('Summary'), stats: ids('Diegetic Stats Mode'), genre: ids('Genre'),
            settings: { openai_max_tokens: 4096, stream_openai: preset.stream_openai, temperature: 0.85, top_p: 0.95, openai_model: 'my-own-model' },
        },
    };
}

/** The same personal copy after the user deleted 'Genre' and made it again by hand (new identifier, same name). */
export function recreatedCopy16() {
    const preset = pristine16();
    const oldId = idOf(preset, 'Genre');
    const newId = 'bbbbbbbb-0000-4000-8000-00000000000b';
    replaceId(preset, oldId, newId);
    promptById(preset, newId).content = '{{setvar::genre::\n## Genre\nCosy mystery.\n}}';
    return { preset, oldId, newId };
}

export function stamped(preset, version, family = FAMILY) {
    const copy = clone(preset);
    copy.extensions = { ...copy.extensions, [PRESET_ORIGIN_FIELD]: { family, version } };
    return copy;
}

/** What the app would know after an update that bundles the SIMULATED 17.0 and archives the real 16.0. */
export function manifestWith17() {
    return buildManifest([{
        id: FAMILY, name: 'Pura\'s Director Preset', namePattern: '^Pura\'s Director Preset (\\d+(?:\\.\\d+)*)', latest: '17.0',
        versions: [{ version: '16.0', name: NAME_16, preset: pristine16() }, { version: '17.0', name: NAME_17, preset: simulated17().preset }],
    }]);
}

/** SIMULATED 18.0 for the second step: every side already has options. */
export function simulated18() {
    const preset = simulated17().preset;
    const custom = promptById(preset, 'enhanceDefinitions');
    const options = clone(custom.neconyan_options);
    const genre = options.sets.find(set => set.id === 'genre');
    genre.options.push({ id: 'horror', name: 'Horror', text: '- Build dread slowly.', on: false });
    genre.options.find(option => option.id === 'comedy').text = '- Lean into comedy, wit and comic timing.';
    options.sets.find(set => set.id === 'pacing').options.find(option => option.id === 'fast').text = '- Move briskly between scenes.';
    withOptions(custom, '{{// Add any user instructions you\'d like to complement the main prompt. This takes precedence by default.}}{{trim}}\n{{setvar::custom::\n### Director Instructions\n{{options}}\n}}', options);
    return { preset, maps: {} };
}

/** A personal copy of the SIMULATED 17.0 with changed option switches, an added option and edited option text. */
export function editedCopy17() {
    const preset = stamped(simulated17().preset, '17.0');
    const custom = promptById(preset, 'enhanceDefinitions');
    const options = clone(custom.neconyan_options);
    const genre = options.sets.find(set => set.id === 'genre');
    genre.options.find(option => option.id === 'romance').on = true;
    genre.options.push({ id: 'mine1', name: 'Cosy', text: '- Keep the mood cosy.', on: true });
    const pacing = options.sets.find(set => set.id === 'pacing');
    pacing.options.find(option => option.id === 'slow').on = false;
    const fast = pacing.options.find(option => option.id === 'fast');
    fast.on = true;
    fast.text = '- Skip travel and small talk.';
    withOptions(custom, '{{// Add any user instructions you\'d like to complement the main prompt. This takes precedence by default.}}{{trim}}\n{{setvar::custom::\n### Director Instructions\n{{options}}\n}}', options);
    const length = promptById(preset, IDS_17.length);
    const lengthOptions = clone(length.neconyan_options);
    for (const option of lengthOptions.sets[0].options) option.on = option.id === 'long';
    withOptions(length, '{{// How long replies run}}{{trim}}\n{{setvar::length::{{options}}}}', lengthOptions);
    return { preset };
}

/** Base, own copy and new version of an invented preset whose option sets clash in all six ways. */
export function optionConflicts() {
    const option = (id, name, text) => ({ id, name, text, on: false });
    const preset = sets => {
        const { content, options } = compilePromptOptions('Direct the scene.\n{{options}}', { version: 1, sets });
        return { prompts: [{ identifier: 'director', name: 'Director', role: 'system', content, neconyan_options: options }],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'director', enabled: true }] }] };
    };
    const extras = text => ({ id: 'extras', name: 'Extras', pick: 'any', options: [option('rain', 'Rain', text)] });
    const mood = pick => ({ id: 'mood', name: 'Mood', pick, options: [option('calm', 'Calm', '- Calm.')] });
    return [
        preset([{ id: 'pace', name: 'Pace', pick: 'any', options: [option('fast', 'Fast', '- Fast.'), option('slow', 'Slow', '- Slow.')] }, extras('- Rain.')]),
        preset([{ id: 'pace', name: 'My pace', pick: 'any', options: [option('fast', 'My fast', '- My fast.'), option('slow', 'Slow', '- My slow.')] }, mood('any'), extras('- My rain.')]),
        preset([{ id: 'pace', name: 'New pace', pick: 'any', options: [option('fast', 'New fast', '- New fast.')] }, mood('one')]),
    ];
}
