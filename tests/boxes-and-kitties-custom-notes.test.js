import { beforeAll, describe, expect, test } from '@jest/globals';
import { installMiniDom, settle } from './boxes-and-kitties-mini-dom.js';

let createPersonaPicker;
let dom;

beforeAll(async () => {
    dom = installMiniDom();
    ({ createPersonaPicker } = await import('../public/scripts/boxes-and-kitties/views/persona-picker.js'));
});

function fixturePersonas() {
    return {
        personas: [{ id: 'p1', name: 'Kris', portrait: '', notes: [] }],
        caps: { campaignNotes: 1000 },
        recentId: 'p1',
        maxNotes: 3,
    };
}

function fixtureNotes() {
    return {
        notes: [
            { id: 'n1', name: 'Murder mystery', text: 'Kurisu got locked inside by sheer bad luck.', personaId: null },
            { id: 'n2', name: 'Space courier', text: 'Delivering an unmarked parcel.', personaId: null },
        ],
    };
}

function makeApi(calls) {
    return {
        createNote: async body => {
            calls.push({ op: 'create', body });
            return { note: { id: `n-${calls.length + 10}`, name: body.name, text: body.text, personaId: body.personaId } };
        },
        deleteNote: async id => {
            calls.push({ op: 'delete', id });
            return { removed: true, id };
        },
    };
}

describe('Boxes & Kitties saved campaign notes QoL', () => {
    test('loads a saved note, supports Undo swap, updates safely (create before delete), and requires 2-tap remove', async () => {
        const calls = [];
        const picker = createPersonaPicker({
            personas: fixturePersonas(),
            notes: fixtureNotes(),
            caps: { campaignNotes: 1000 },
            api: makeApi(calls),
        });
        dom.mount(picker.element);

        // Type unsaved draft first
        const ta = picker.element.querySelector('#bk-setup-campaign-notes');
        ta.value = 'Unsaved draft text';
        ta.dispatchEvent({ type: 'input', target: ta });

        // Click Murder mystery -> replaces draft, marks active, exposes Undo swap & Update
        const firstChip = picker.element.querySelector('[data-bk-preset="n1"] .bk-preset-apply');
        firstChip.click();
        expect(picker.element.querySelector('#bk-setup-campaign-notes').value).toBe('Kurisu got locked inside by sheer bad luck.');
        expect(picker.element.querySelector('[data-bk-preset="n1"]').dataset.bkActive).toBe('true');
        expect(picker.element.querySelector('#bk-setup-preset-name').value).toBe('Murder mystery');
        expect(picker.element.querySelector('.bk-preset-save').textContent).toContain('Update');
        expect(picker.element.querySelector('.bk-preset-save-new')).not.toBe(null);

        // Undo swap restores original draft cleanly
        picker.element.querySelector('.bk-preset-undo').click();
        expect(picker.element.querySelector('#bk-setup-campaign-notes').value).toBe('Unsaved draft text');

        // Re-select Murder mystery, edit text, click Update -> creates replacement BEFORE deleting old id
        picker.element.querySelector('[data-bk-preset="n1"] .bk-preset-apply').click();
        const editTa = picker.element.querySelector('#bk-setup-campaign-notes');
        editTa.value = 'Updated mystery premise.';
        editTa.dispatchEvent({ type: 'input', target: editTa });
        picker.element.querySelector('.bk-preset-save').click();
        await settle();
        expect(calls.map(c => c.op)).toEqual(['create', 'delete']);
        expect(calls[0].body.name).toBe('Murder mystery');
        expect(calls[0].body.text).toBe('Updated mystery premise.');
        expect(calls[1].id).toBe('n1');

        // 2-tap delete confirm on Space courier
        picker.element.querySelector('[data-bk-preset="n2"] .bk-preset-delete').click();
        expect(calls.filter(c => c.op === 'delete')).toHaveLength(1);
        expect(picker.element.querySelector('[data-bk-preset="n2"] .bk-preset-delete').dataset.bkConfirm).toBe('true');
        picker.element.querySelector('[data-bk-preset="n2"] .bk-preset-delete').click();
        await settle();
        expect(calls.filter(c => c.op === 'delete').map(c => c.id)).toEqual(['n1', 'n2']);
        expect(picker.element.querySelector('[data-bk-preset="n2"]')).toBe(null);
    });

    test('Clear removes current text and supports Undo swap without deleting saved notes', () => {
        const calls = [];
        const picker = createPersonaPicker({
            personas: fixturePersonas(),
            notes: fixtureNotes(),
            caps: { campaignNotes: 1000 },
            api: makeApi(calls),
        });
        dom.mount(picker.element);

        picker.element.querySelector('[data-bk-preset="n1"] .bk-preset-apply').click();
        picker.element.querySelector('.bk-notes-clear').click();
        expect(picker.element.querySelector('#bk-setup-campaign-notes').value).toBe('');
        expect(calls).toHaveLength(0);
        picker.element.querySelector('.bk-preset-undo').click();
        expect(picker.element.querySelector('#bk-setup-campaign-notes').value).toBe('Kurisu got locked inside by sheer bad luck.');
    });
});
