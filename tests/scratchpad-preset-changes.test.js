import { beforeEach, expect, jest, test } from '@jest/globals';

let selected;
let live;
let saved;
let orderId;
const savePreset = jest.fn(async (_name, next, options) => {
    if (!options.isCurrent()) throw new Error('stale');
    saved = structuredClone(next);
    live = structuredClone(next);
});
// The real i18n.js needs a browser. This t reads a test dictionary, so a German frame can be checked without one.
const german = new Map();
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => {
        const key = strings.reduce((text, part, index) => text + part + (index < values.length ? `\${${index}}` : ''), '');
        return (german.get(key) ?? key).replace(/\$\{(\d+)\}/g, (_, index) => values[index]);
    },
}));
jest.unstable_mockModule('../public/scripts/preset-manager.js', () => ({ getPresetManager: () => ({
    getPresetSettings: () => live, getCompletionPresetByName: () => saved, savePreset,
}) }));
jest.unstable_mockModule('../public/scripts/scratchpad/preset.js', () => ({
    currentPresetTargets: () => selected, currentPromptOrderId: ({ globalOnly = false } = {}) => (globalOnly ? 100 : orderId),
}));
const { preparePresetChange, undoPresetChange } = await import('../public/scripts/scratchpad/preset-changes.js');
const { normaliseChange } = await import('../public/scripts/scratchpad/proposals.js');
const shared = [{ api: 'openai', name: 'Lantern' }];
const proposal = { type: 'preset', action: 'replace', api: 'openai', preset: 'Lantern', module: 'main', field: 'content', value: 'New {{char}} text.' };

beforeEach(() => {
    selected = structuredClone(shared);
    orderId = 7;
    live = { temperature: 0.8, prompts: [{ identifier: 'main', content: 'Old text.', role: 'system' }, { identifier: 'slot', marker: true }],
        prompt_order: [{ character_id: 7, order: [{ identifier: 'main', enabled: true }, { identifier: 'slot', enabled: true }] },
            { character_id: 8, order: [{ identifier: 'main', enabled: false }] },
            { character_id: 100, order: [{ identifier: 'main', enabled: true }] }] };
    saved = { ...structuredClone(live), extensionData: { keep: true } };
    savePreset.mockClear();
    german.clear();
});

test('reviews without mutation, then saves edited raw text with a conditional write and preserves unrelated settings', async () => {
    const expected = structuredClone(saved);
    const plan = preparePresetChange(normaliseChange(proposal), shared);
    expect(plan).toMatchObject({ before: 'Old text.', after: 'New {{char}} text.', editable: true });
    expect(savePreset).not.toHaveBeenCalled();
    await plan.commit('  Reviewed {{char}}.\n');
    expect(saved.prompts[0].content).toBe('  Reviewed {{char}}.\n');
    expect(saved).toMatchObject({ temperature: 0.8, extensionData: { keep: true }, prompt_order: expected.prompt_order });
    expect(savePreset.mock.calls[0][2].expectedPreset).toEqual(expected);
});

test('changes only the active prompt order when toggling a module or slot', async () => {
    for (const module of ['main', 'slot']) {
        const plan = preparePresetChange(normaliseChange({ ...proposal, module, field: 'enabled', value: false }), shared);
        expect(plan.editable).toBe(false);
        await plan.commit('false');
        expect(saved.prompt_order[0].order.find(item => item.identifier === module).enabled).toBe(false);
    }
    expect(saved.prompt_order[1].order).toEqual([{ identifier: 'main', enabled: false }]);
    expect(saved.prompts[0].content).toBe('Old text.');
});

test('refuses a preset that was not shared', () => {
    expect(() => preparePresetChange(normaliseChange(proposal), [])).toThrow(/Share/);
    expect(savePreset).not.toHaveBeenCalled();
});

test.each(['selected', 'live', 'saved', 'order', 'guard'])('refuses a %s target change before saving', async kind => {
    let allowed = true;
    const guard = () => { if (!allowed) throw new Error('Sharing was turned off'); };
    const plan = preparePresetChange(normaliseChange(proposal), shared, guard);
    if (kind === 'selected') selected = [{ api: 'openai', name: 'Other' }];
    if (kind === 'live') live.temperature = 0.9;
    if (kind === 'saved') saved.temperature = 0.9;
    if (kind === 'order') orderId = 8;
    if (kind === 'guard') allowed = false;
    await expect(plan.commit('Edited')).rejects.toThrow();
    expect(savePreset).not.toHaveBeenCalled();
});

test('rejects module text for a slot and a module outside the current order', () => {
    expect(() => preparePresetChange(normaliseChange({ ...proposal, module: 'slot' }), shared)).toThrow(/placeholder/);
    live.prompt_order[0].order = [];
    expect(() => preparePresetChange(normaliseChange(proposal), shared)).toThrow(/no longer/);
});

test.each([
    ['sysprompt', 'post_history'], ['context', 'story_string'], ['instruct', 'input_sequence'],
])('saves %s template %s as literal text', async (api, field) => {
    selected = [{ api, name: 'Template' }];
    live = { [field]: 'Old', untouched: 'Keep' };
    saved = structuredClone(live);
    const plan = preparePresetChange(normaliseChange({ ...proposal, api, preset: 'Template', field, value: '\n{{char}}\n' }), selected);
    await plan.commit(plan.after);
    expect(saved).toEqual({ [field]: '\n{{char}}\n', untouched: 'Keep' });
});

test.each([
    { field: 'enabled', value: 'false' }, { field: 'injection_depth', value: -1 }, { field: 'role', value: 'tool' },
    { field: 'temperature', value: 1 }, { field: '__proto__', value: {} }, { api: '__proto__' }, { module: '' },
])('rejects malformed preset proposal %j', value => {
    expect(() => normaliseChange({ ...proposal, ...value })).toThrow();
});

test('a failed save leaves the live preset untouched and may be retried', async () => {
    const plan = preparePresetChange(normaliseChange(proposal), shared);
    savePreset.mockRejectedValueOnce(new Error('Conflict on disk'));
    await expect(plan.commit('Reviewed')).rejects.toThrow('Conflict on disk');
    expect(live.prompts[0].content).toBe('Old text.');
    await plan.commit('Reviewed');
    expect(live.prompts[0].content).toBe('Reviewed');
});

test('undo puts back the previous module text and prompt-order toggle', async () => {
    const plan = preparePresetChange(normaliseChange(proposal), shared);
    const { undo } = await plan.commit('Reviewed {{char}}.');
    expect(undo).toMatchObject({ kind: 'preset', api: 'openai', preset: 'Lantern', module: 'main', field: 'content', orderId: 7, missing: false, before: 'Old text.', after: 'Reviewed {{char}}.' });
    await undoPresetChange(undo);
    expect(saved.prompts[0].content).toBe('Old text.');
    expect(saved.extensionData).toEqual({ keep: true });
    const toggle = await preparePresetChange(normaliseChange({ ...proposal, field: 'enabled', value: false }), shared).commit('false');
    expect(saved.prompt_order[0].order[0].enabled).toBe(false);
    await undoPresetChange(toggle.undo);
    expect(saved.prompt_order[0].order[0].enabled).toBe(true);
});

test('undo stops when the preset was edited after the save, or is not selected', async () => {
    const { undo } = await preparePresetChange(normaliseChange(proposal), shared).commit('Reviewed.');
    live.prompts[0].content = 'Edited by hand.';
    saved = structuredClone(live);
    savePreset.mockClear();
    await expect(undoPresetChange(undo)).rejects.toMatchObject({ conflict: true, message: expect.stringContaining('automatic undo was stopped') });
    selected = [];
    await expect(undoPresetChange(undo)).rejects.toThrow(/Select the preset Lantern first/);
    expect(savePreset).not.toHaveBeenCalled();
    expect(live.prompts[0].content).toBe('Edited by hand.');
});

test('Conversation edits the account prompt order, never the open character\'s own order, and undo keeps that choice', async () => {
    const plan = preparePresetChange(normaliseChange({ ...proposal, field: 'enabled', value: false }), shared, undefined, { globalOnly: true });
    const { undo } = await plan.commit('false');
    expect(undo).toMatchObject({ kind: 'preset', orderId: 100, globalOnly: true });
    expect(saved.prompt_order[2].order[0].enabled).toBe(false);
    expect(saved.prompt_order[0].order[0].enabled).toBe(true);
    orderId = 8;
    await undoPresetChange(undo);
    expect(saved.prompt_order[2].order[0].enabled).toBe(true);
    expect(saved.prompt_order[1].order).toEqual([{ identifier: 'main', enabled: false }]);
    const roleplay = await preparePresetChange(normaliseChange(proposal), shared).commit('Roleplay.');
    expect(roleplay.undo).not.toHaveProperty('globalOnly');
});

test('a refused undo is built in the interface language and keeps a preset named like a dictionary word as typed', async () => {
    german.set('Select the preset ${0} first, then undo again.', 'Wähle zuerst das Preset ${0} aus und mache die Änderung dann erneut rückgängig.');
    const history = [{ api: 'openai', name: 'History' }];
    selected = structuredClone(history);
    const { undo } = await preparePresetChange(normaliseChange({ ...proposal, preset: 'History' }), history).commit('Reviewed.');
    const refused = 'Wähle zuerst das Preset History aus und mache die Änderung dann erneut rückgängig.';
    selected = [];
    await expect(undoPresetChange(undo)).rejects.toThrow(refused);
    // The second refusal: the preset is selected, but another prompt order is active.
    selected = structuredClone(history);
    orderId = 8;
    await expect(undoPresetChange(undo)).rejects.toThrow(refused);
    expect(live.prompts[0].content).toBe('Reviewed.');
});

test('a plain-English undo error is left for the page localiser, even when the dictionary holds it', async () => {
    const conflict = 'This preset was edited after Scratchpad saved it, so automatic undo was stopped to avoid overwriting your later changes. Open Change history to see the previous text.';
    german.set(conflict, 'Dieses Preset wurde bearbeitet.');
    const { undo } = await preparePresetChange(normaliseChange(proposal), shared).commit('Reviewed.');
    live.prompts[0].content = 'Edited by hand.';
    saved = structuredClone(live);
    await expect(undoPresetChange(undo)).rejects.toMatchObject({ conflict: true, message: conflict });
});

test('keeps the options of a prompt working after a text change and its undo', async () => {
    const { compilePromptOptions } = await import('../public/scripts/prompt-options.js');
    const { content, options } = compilePromptOptions('Old text.', { sets: [{ id: 'genre1', name: 'Genre', pick: 'any', options: [
        { id: 'comedy', name: 'Comedy', text: 'Be funny.', on: true }] }] });
    Object.assign(live.prompts[0], { content, neconyan_options: options });
    saved = structuredClone(live);
    const { undo } = await preparePresetChange(normaliseChange({ ...proposal, value: 'New text.' }), shared).commit('New text.');
    expect(saved.prompts[0].content).toBe('New text.{{// nn-options}}\nBe funny.{{// /nn-options}}');
    await undoPresetChange(undo);
    expect(saved.prompts[0].content).toBe(content);
});
