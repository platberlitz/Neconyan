import { expect, test } from '@jest/globals';
import {
    mergePreset, recognisePreset, updateNotice, suggestCopyName, mergeLines, sameValue, buildManifest, composeUpdateMaps,
} from '../public/scripts/preset-update.js';
import { reconcilePromptOptions, hasPromptOptions } from '../public/scripts/prompt-options.js';
import {
    FAMILY, IDS_17, MY_PROMPT_ID, NAME_16, NAME_17, NAME_18,
    editedCopy16, editedCopy17, ethereality, idOf, manifestWith17, orderOf, pristine16,
    optionConflicts, promptById, recreatedCopy16, rowOf, simulated17, simulated18, stamped,
} from './preset-update-fixtures.js';

const clone = value => JSON.parse(JSON.stringify(value));
const ORIGIN_17 = { family: FAMILY, version: '17.0' };
const withoutStamp = preset => {
    const copy = clone(preset);
    if (copy.extensions) delete copy.extensions.neconyan_preset_origin;
    return copy;
};
const sortedPrompts = preset => ({ ...preset, prompts: [...preset.prompts].sort((a, b) => a.identifier.localeCompare(b.identifier)) });
const item = (merge, key) => merge.items.find(entry => entry.key === key);
const update16 = (choices = {}, mine = editedCopy16().preset) => {
    const incoming = simulated17();
    return mergePreset({ base: pristine16(), mine, incoming: incoming.preset, maps: incoming.maps, choices, origin: ORIGIN_17 });
};

test('recognition: which copies get an update offer', () => {
    const manifest = manifestWith17();
    const pristine = recognisePreset(pristine16(), NAME_16, manifest);
    expect([pristine.family, pristine.version, pristine.status, pristine.how]).toEqual([FAMILY, '16.0', 'older', 'fingerprint']);

    const renamed = recognisePreset(editedCopy16().preset, 'My RP setup', manifest);
    expect([renamed.version, renamed.status]).toEqual(['16.0', 'older']);

    expect(recognisePreset(ethereality(), 'The Ethereality Express 1.1', manifest)).toBeNull();
    expect(recognisePreset({ prompts: [] }, 'Empty', manifest)).toBeNull();

    expect(recognisePreset(simulated17().preset, NAME_17, manifest).status).toBe('current');
    const updated = recognisePreset(update16().result, `${NAME_17} (mine)`, manifest);
    expect([updated.status, updated.how]).toEqual(['current', 'stamp']);

    expect(recognisePreset(stamped(pristine16(), '18.0'), 'Anything', manifest).status).toBe('newer');
    expect(recognisePreset(pristine16(), NAME_18, manifest).status).toBe('newer');
    const unknownBase = recognisePreset(stamped(pristine16(), '15.0'), 'Old copy', manifest);
    expect([unknownBase.status, unknownBase.exact]).toEqual(['older', false]);
});

test('notice: one per version, remembered when dismissed, back for the next version', () => {
    const manifest = manifestWith17();
    const older = recognisePreset(editedCopy16().preset, 'My RP setup', manifest);
    const notice = updateNotice(older, []);
    expect(notice).toEqual({ key: `${FAMILY}@17.0`, family: FAMILY, from: '16.0', to: '17.0' });
    expect(updateNotice(older, [notice.key])).toBeNull();
    expect(updateNotice(null, [])).toBeNull();
    expect(updateNotice(recognisePreset(simulated17().preset, NAME_17, manifest), [])).toBeNull();
    expect(updateNotice(recognisePreset(stamped(pristine16(), '18.0'), 'x', manifest), [])).toBeNull();

    const next = buildManifest([{
        id: FAMILY, name: 'Pura\'s Director Preset', namePattern: '^Pura\'s Director Preset (\\d+(?:\\.\\d+)*)', latest: '18.0',
        versions: [
            { version: '16.0', name: NAME_16, preset: pristine16() },
            { version: '17.0', name: NAME_17, preset: simulated17().preset },
            { version: '18.0', name: NAME_18, preset: simulated18().preset },
        ],
    }]);
    const again = updateNotice(recognisePreset(editedCopy16().preset, 'My RP setup', next), [notice.key]);
    expect(again.key).toBe(`${FAMILY}@18.0`);
});

test('inputs are never changed and the result is the same every time', () => {
    const base = pristine16();
    const mine = editedCopy16().preset;
    const incoming = simulated17();
    const before = JSON.stringify([base, mine, incoming.preset]);
    const first = mergePreset({ base, mine, incoming: incoming.preset, maps: incoming.maps, origin: ORIGIN_17 });
    const second = mergePreset({ base, mine, incoming: incoming.preset, maps: incoming.maps, origin: ORIGIN_17 });
    expect(JSON.stringify([base, mine, incoming.preset])).toBe(before);
    expect(JSON.stringify(first.result)).toBe(JSON.stringify(second.result));
    expect(JSON.stringify(first.items)).toBe(JSON.stringify(second.items));
});

test('an untouched 16.0 copy becomes exactly 17.0', () => {
    const merge = update16({}, pristine16());
    expect(merge.mode).toBe('three-way');
    expect(merge.counts.open).toBe(0);
    expect(merge.counts.conflicts).toBe(0);
    expect(sameValue(sortedPrompts(withoutStamp(merge.result)), sortedPrompts(simulated17().preset))).toBe(true);
    expect(merge.result.extensions.neconyan_preset_origin).toEqual(ORIGIN_17);
});

test('when the new version changes nothing, my copy comes out unchanged', () => {
    const mine = editedCopy16().preset;
    const merge = mergePreset({ base: pristine16(), mine, incoming: pristine16(), origin: { family: FAMILY, version: '16.0' } });
    expect(merge.counts.open).toBe(0);
    expect(sameValue(withoutStamp(merge.result), withoutStamp(mine))).toBe(true);
});

test('defaults keep everything that is mine and take what only the new version changed', () => {
    const { preset: mine, facts } = editedCopy16();
    const incoming = simulated17().preset;
    const merge = update16();
    const result = merge.result;
    const text = id => promptById(result, id)?.content;

    expect(merge.counts.conflicts).toBe(5);
    expect(merge.counts.needsLook).toBe(1);

    // mine, untouched by the new version
    expect(text(facts.editedOnlyByMe)).toBe(promptById(mine, facts.editedOnlyByMe).content);
    expect(text(MY_PROMPT_ID)).toBe('No time skips unless I ask for one.');
    expect(rowOf(result, MY_PROMPT_ID).enabled).toBe(true);
    // same-field conflicts default to mine
    expect(text(facts.conflictText)).toBe(promptById(mine, facts.conflictText).content);
    expect(text('main')).toBe(promptById(mine, 'main').content);
    expect(text('enhanceDefinitions')).toBe(promptById(mine, 'enhanceDefinitions').content);
    expect(hasPromptOptions(promptById(result, 'enhanceDefinitions'))).toBe(false);
    expect(result.openai_max_tokens).toBe(4096);
    // my personal settings
    expect(result.stream_openai).toBe(facts.settings.stream_openai);
    expect(result.temperature).toBe(0.85);
    expect(result.top_p).toBe(0.95);
    expect(result.openai_model).toBe('my-own-model');
    // removed by me stays removed, also when the new version changed it
    expect(promptById(result, facts.removed.gooner)).toBeUndefined();
    expect(promptById(result, facts.removed.nightmare)).toBeUndefined();
    expect(item(merge, `prompt:${facts.removed.nightmare}`).changedInIncoming).toBe(true);
    // detached stays detached but the prompt itself is kept
    expect(promptById(result, facts.detached)).toBeDefined();
    expect(rowOf(result, facts.detached)).toBeUndefined();
    // my order
    const ids = orderOf(result).map(row => row.identifier);
    expect(ids.indexOf(facts.moved) < ids.indexOf(idOf(mine, 'User Is Not A Character'))).toBe(true);
    // my switches, also across a replaced identifier
    expect(rowOf(result, facts.genre).enabled).toBe(false);
    expect(rowOf(result, IDS_17.summary).enabled).toBe(true);
    expect(rowOf(result, IDS_17.stats).enabled).toBe(true);
    expect(rowOf(result, 'enhanceDefinitions').enabled).toBe(true);
    // pins and prompt tags follow the replaced identifier
    expect(result.extensions.neconyan_pinned_prompts.identifiers).toEqual(['enhanceDefinitions', IDS_17.summary, facts.genre]);
    expect(result.extensions.promptTags.rules.main.tag).toBe('my_director');
    expect(result.extensions.promptTags.rules[MY_PROMPT_ID]).toBeTruthy();
    // edited by me, removed by the new version: kept
    expect(text(facts.geminiKept)).toBe(promptById(mine, facts.geminiKept).content);
    // edited row that the new version turned into an option: row kept, option off, so nothing is sent twice
    expect(text(facts.mediumKept)).toBe(promptById(mine, facts.mediumKept).content);
    const length = promptById(result, IDS_17.length).neconyan_options.sets[0].options;
    expect(length.find(option => option.id === 'medium').on).toBe(false);
    // unedited rows turned into options: my switch state is carried (Flexible off, Short on)
    expect(length.find(option => option.id === 'short').on).toBe(true);
    expect(length.find(option => option.id === 'flexible').on).toBe(false);
    expect(promptById(result, idOf(mine, 'Short'))).toBeUndefined();
    expect(promptById(result, IDS_17.length).content.includes('End immediately after 3-5 short paragraphs.')).toBeDefined();
    expect(promptById(result, IDS_17.length).content.includes('Flexible length')).toBe(false);

    // taken from the new version
    expect(text('jailbreak')).toBe(promptById(incoming, 'jailbreak').content);
    expect(text(IDS_17.summary)).toBe(promptById(incoming, IDS_17.summary).content);
    expect(promptById(result, IDS_17.pacing)).toBeDefined();
    expect(rowOf(result, IDS_17.pacing).enabled).toBe(true);
    expect(result.reasoning_effort).toBe('medium');
    expect(promptById(result, idOf(pristine16(), 'Experimental Anti-Overthinking Prefill'))).toBeUndefined();
    expect(promptById(result, facts.summary)).toBeUndefined();
    expect(result.extensions.neconyan_preset_origin).toEqual(ORIGIN_17);

    // every row points at a prompt and no prompt is listed twice
    for (const list of result.prompt_order) {
        const seen = new Set();
        for (const row of list.order) {
            expect(promptById(result, row.identifier)).toBeDefined();
            expect(seen.has(row.identifier)).toBe(false);
            seen.add(row.identifier);
        }
    }
});

test('explicit choices: use the new one, combine both, restore, remove', () => {
    const { preset: mine, facts } = editedCopy16();
    const incoming = simulated17().preset;
    const defaults = update16();
    const mainItem = item(defaults, 'prompt:main:content');
    expect(mainItem.choices).toEqual(['mine', 'incoming', 'combine']);
    expect(item(defaults, `prompt:${facts.conflictText}:content`).choices).toEqual(['mine', 'incoming']);

    const merge = update16({
        'prompt:main:content': 'combine',
        [`prompt:${facts.conflictText}:content`]: 'incoming',
        'prompt:enhanceDefinitions:content': 'incoming',
        'setting:openai_max_tokens': 'incoming',
        [`prompt:${facts.removed.nightmare}`]: 'incoming',
        [`prompt:${facts.geminiKept}`]: 'incoming',
        [`prompt:${facts.mediumKept}`]: 'incoming',
    });
    const result = merge.result;
    const main = promptById(result, 'main').content;
    expect(main.includes('(my note: third person only)') && main.includes('Keep scenes moving.')).toBe(true);
    expect(promptById(result, facts.conflictText).content).toBe(promptById(incoming, facts.conflictText).content);
    expect(sameValue(promptById(result, 'enhanceDefinitions').neconyan_options, promptById(incoming, 'enhanceDefinitions').neconyan_options)).toBe(true);
    expect(promptById(result, 'enhanceDefinitions').content).toBe(promptById(incoming, 'enhanceDefinitions').content);
    expect(rowOf(result, 'enhanceDefinitions').enabled).toBe(true);
    expect(result.openai_max_tokens).toBe(48000);
    expect(promptById(result, facts.removed.nightmare).content).toBe(promptById(incoming, facts.removed.nightmare).content);
    expect(rowOf(result, facts.removed.nightmare)).toBeDefined();
    expect(promptById(result, facts.geminiKept)).toBeUndefined();
    expect(promptById(result, facts.mediumKept)).toBeUndefined();
    // untouched choices still default to mine
    expect(promptById(result, facts.editedOnlyByMe).content).toBe(promptById(mine, facts.editedOnlyByMe).content);
    expect(promptById(result, facts.removed.gooner)).toBeUndefined();
});

test('updating the updated copy again finds nothing to do', () => {
    const incoming = simulated17();
    const first = update16();
    const second = mergePreset({ base: incoming.preset, mine: first.result, incoming: incoming.preset, origin: ORIGIN_17 });
    expect(second.counts.open).toBe(0);
    expect(second.counts.conflicts).toBe(0);
    expect(sameValue(second.result, first.result)).toBe(true);
});

test('prompts with options stay consistent with their switches', () => {
    const results = [update16().result, update16({ '*': 'incoming' }).result];
    const next = simulated18();
    results.push(mergePreset({ base: simulated17().preset, mine: editedCopy17().preset, incoming: next.preset, maps: next.maps }).result);
    let checked = 0;
    for (const result of results) {
        for (const prompt of result.prompts.filter(hasPromptOptions)) {
            const copy = clone(prompt);
            expect(reconcilePromptOptions(copy)).toBe(false);
            expect(copy.content).toBe(prompt.content);
            checked++;
        }
    }
    expect(checked >= 5).toBe(true);
});

test('no original to compare with: nothing of mine changes unless I say so', () => {
    const { preset: mine, facts } = editedCopy16();
    const incoming = simulated17();
    const merge = mergePreset({ mine, incoming: incoming.preset, maps: incoming.maps, origin: ORIGIN_17 });
    const result = merge.result;
    expect(merge.mode).toBe('two-way');
    expect(merge.counts.differences > 0).toBe(true);
    for (const prompt of mine.prompts) {
        const kept = promptById(result, prompt.identifier) ?? promptById(result, incoming.maps.renamedPrompts[prompt.identifier]);
        expect(kept).toBeTruthy();
        expect(kept.content).toBe(prompt.content);
    }
    for (const key of Object.keys(mine)) {
        if (['prompts', 'prompt_order', 'extensions'].includes(key)) continue;
        expect(result[key]).toEqual(mine[key]);
    }
    for (const row of orderOf(mine)) {
        const id = incoming.maps.renamedPrompts[row.identifier] ?? row.identifier;
        expect(rowOf(result, id)?.enabled).toBe(row.enabled);
    }
    // new prompts arrive switched off, so what is sent does not change
    expect(promptById(result, IDS_17.pacing)).toBeDefined();
    expect(rowOf(result, IDS_17.pacing).enabled).toBe(false);
    expect(rowOf(result, IDS_17.length).enabled).toBe(false);
    // without an original the app cannot know I removed this on purpose: it comes back, switched off, and is listed
    expect(rowOf(result, facts.removed.gooner).enabled).toBe(false);
    expect(item(merge, `prompt:${facts.removed.gooner}`).kind).toBe('new-prompt');
    // every difference can be switched to the new version, one by one or all at once
    const all = mergePreset({ mine, incoming: incoming.preset, maps: incoming.maps, choices: { '*': 'incoming' }, origin: ORIGIN_17 });
    expect(promptById(all.result, facts.conflictText).content).toBe(promptById(incoming.preset, facts.conflictText).content);
    expect(promptById(all.result, MY_PROMPT_ID).content).toBe('No time skips unless I ask for one.');
});

test('a prompt I deleted and made again is matched by its name', () => {
    const { preset: mine, oldId, newId } = recreatedCopy16();
    const merge = update16({}, mine);
    expect(merge.matches.some(match => match.from === newId || match.to === oldId)).toBe(true);
    const genre = promptById(merge.result, oldId);
    expect(genre).toBeTruthy();
    expect(genre.content.includes('Cosy mystery.')).toBe(true);
    expect(promptById(merge.result, newId)).toBeUndefined();
    expect(merge.result.prompts.filter(prompt => prompt.name === 'Genre').length).toBe(1);
});

test('next update, 17.0 to 18.0: options merge per option', () => {
    const next = simulated18();
    const merge = mergePreset({ base: simulated17().preset, mine: editedCopy17().preset, incoming: next.preset, maps: next.maps, origin: { family: FAMILY, version: '18.0' } });
    const sets = promptById(merge.result, 'enhanceDefinitions').neconyan_options.sets;
    const genre = sets.find(set => set.id === 'genre').options;
    const pacing = sets.find(set => set.id === 'pacing').options;
    const by = (list, id) => list.find(option => option.id === id);
    expect(by(genre, 'romance').on).toBe(true);
    expect(by(genre, 'mine1')).toBeDefined();
    expect(by(genre, 'mine1').on).toBe(true);
    expect(by(genre, 'horror')).toBeDefined();
    expect(by(genre, 'horror').on).toBe(false);
    expect(by(genre, 'comedy').text).toBe('- Lean into comedy, wit and comic timing.');
    expect(by(pacing, 'fast').on).toBe(true);
    expect(by(pacing, 'slow').on).toBe(false);
    expect(by(pacing, 'fast').text).toBe('- Skip travel and small talk.');
    const conflict = item(merge, 'prompt:enhanceDefinitions:option:pacing:fast:text');
    expect(conflict.state).toBe('conflict');
    const length = promptById(merge.result, IDS_17.length).neconyan_options.sets[0].options;
    expect(length.filter(option => option.on).map(option => option.id)).toEqual(['long']);

    const taken = mergePreset({ base: simulated17().preset, mine: editedCopy17().preset, incoming: next.preset, choices: { [conflict.key]: 'incoming' } });
    const fast = by(promptById(taken.result, 'enhanceDefinitions').neconyan_options.sets.find(set => set.id === 'pacing').options, 'fast');
    expect(fast.text).toBe('- Move briskly between scenes.');
    expect(fast.on).toBe(true);
});

test('the copy gets a free name and line merging refuses overlaps', () => {
    expect(suggestCopyName(NAME_17, [NAME_16, NAME_17])).toBe(`${NAME_17} (mine)`);
    expect(suggestCopyName(NAME_17, [NAME_17, `${NAME_17} (MINE)`])).toBe(`${NAME_17} (mine 2)`);
    expect(mergeLines('a\nb\nc', 'a2\nb\nc', 'a\nb\nc2')).toBe('a2\nb\nc2');
    expect(mergeLines('a\nb\nc', 'a\nmine\nc', 'a\ntheirs\nc')).toBeNull();
    expect(mergeLines('a\nb', 'a\nb', 'a\nb\nc')).toBe('a\nb\nc');
});

test('without a shipped record nothing is recognised', () => {
    for (const manifest of [null, undefined, { families: [] }]) {
        expect(recognisePreset(pristine16(), NAME_16, manifest)).toBeNull();
        expect(recognisePreset(stamped(pristine16(), '16.0'), NAME_16, manifest)).toBeNull();
    }
});

test('a copy that skipped a version follows each row through every step', () => {
    const steps = [
        { from: '17.0', to: '18.0', renamedPrompts: { length: 'size', tone2: 'tone3' }, movedToOptions: { mood: { prompt: 'feel', set: 'feel', option: 'calm' } } },
        { from: '16.0', to: '17.0', renamedPrompts: { tone: 'tone2', oldMood: 'mood' }, movedToOptions: { short: { prompt: 'length', set: 'length', option: 'short' } } },
    ];
    expect(composeUpdateMaps(steps, '16.0', '18.0')).toEqual({
        renamedPrompts: { tone: 'tone3', length: 'size' },
        movedToOptions: {
            short: { prompt: 'size', set: 'length', option: 'short' },
            oldMood: { prompt: 'feel', set: 'feel', option: 'calm' },
        },
    });
    expect(composeUpdateMaps(steps, '17.0', '18.0').movedToOptions).toEqual({ mood: { prompt: 'feel', set: 'feel', option: 'calm' } });
    expect(composeUpdateMaps(steps, '16.0', '17.0').renamedPrompts).toEqual({ tone: 'tone2', oldMood: 'mood' });
    const unknown = composeUpdateMaps(steps, null, '18.0');
    expect(unknown.renamedPrompts).toEqual({ tone: 'tone3', tone2: 'tone3', length: 'size' });
    expect(Object.keys(unknown.movedToOptions).sort()).toEqual(['mood', 'oldMood', 'short']);
    expect(composeUpdateMaps(undefined, null, '18.0')).toEqual({ renamedPrompts: {}, movedToOptions: {} });
});

test('option conflicts keep their English label and hand over the plain names for a translated title', () => {
    const [base, mine, incoming] = optionConflicts();
    const { items } = mergePreset({ base, mine, incoming, maps: {} });
    expect(Object.fromEntries(items.filter(entry => entry.title).map(entry => [entry.label, entry.title]))).toEqual({
        'Director: set name': { form: 'set-name', prompt: 'Director' },
        'Director: set \'Mood\' mode': { form: 'set-mode', prompt: 'Director', name: 'Mood' },
        'Director: set \'Extras\'': { form: 'set', prompt: 'Director', name: 'Extras' },
        'Director: option \'My fast\' name': { form: 'option-name', prompt: 'Director', name: 'My fast' },
        'Director: option \'My fast\' text': { form: 'option-text', prompt: 'Director', name: 'My fast' },
        'Director: option \'Slow\'': { form: 'option', prompt: 'Director', name: 'Slow' },
    });
});
