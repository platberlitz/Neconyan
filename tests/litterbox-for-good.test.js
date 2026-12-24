import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const shown = [];
let clock = 0;
let refused = 0;
const answers = [];
const POPUP_RESULT = { AFFIRMATIVE: 1, NEGATIVE: 0, CANCELLED: null };
class Popup {
    constructor(content, type, value, options) {
        Object.assign(this, { content, options, okButton: { classList: { add: name => { options.okClass = name; } } } });
        shown.push(this);
    }

    async show() {
        const answer = answers.shift();
        if (answer?.tick) this.content.box.checked = true;
        if (!answer?.early) this.options.onOpen?.();
        for (let result = answer?.result ?? answer; ; result = POPUP_RESULT.AFFIRMATIVE) {
            clock += answer?.after ?? 1000;
            if (this.options.onClosing?.({ result, cancelButton: { focus: () => { refused++; } } }) !== false) return result;
        }
    }
}
const texts = node => [node?.text, ...(node?.children ?? []).flat(Infinity).flatMap(texts)].filter(Boolean);
const h = (tag, attributes, ...children) => {
    const node = { tag, ...attributes, children: children.flat(Infinity).filter(Boolean) };
    node.box = tag === 'input' ? node : node.children.map(child => child.box).find(Boolean);
    return node;
};
const t = (parts, ...values) => String.raw({ raw: parts }, ...values);
const litterboxToast = jest.fn();
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ getCurrentLocale: () => 'en', localizeMessage: text => String(text ?? ''), t, translate: text => text }));
jest.unstable_mockModule('../public/scripts/popup.js', () => ({ Popup, POPUP_RESULT, POPUP_TYPE: { TEXT: 1, CONFIRM: 2 } }));
jest.unstable_mockModule('../public/scripts/notebooks/dom.js', () => ({ h }));
jest.unstable_mockModule('../public/scripts/litterbox/styles.js', () => ({ loadLitterboxStyles: async () => {} }));
jest.unstable_mockModule('../public/scripts/litterbox/toast.js', () => ({ litterboxToast }));

const { confirmDelete, sendDelete, setLitterboxPolicy } = await import('../public/scripts/litterbox-policy.js');
const { lossOf } = await import('../public/scripts/litterbox/wording.js');
const FOR_GOOD = 100;
const ask = gone => confirmDelete({ today: () => { throw new Error('the old dialog'); }, ask: { title: 'Move Alice to the Litterbox?', checkbox: 'Also move its chats', gone } });
const alice = { kind: 'character', label: 'Alice', chats: 14 };
const ok = body => async () => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
    shown.length = answers.length = refused = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => clock);
    litterboxToast.mockReset();
    setLitterboxPolicy({ enabled: true, retentionDays: 30 });
});

describe('Delete for good', () => {
    test('is offered only where the dialog names what would go', async () => {
        answers.push(POPUP_RESULT.AFFIRMATIVE, POPUP_RESULT.AFFIRMATIVE);
        await ask();
        await ask(alice);
        expect(shown[0].options.customButtons).toBeNull();
        expect(shown[1].options.customButtons.map(button => button.text)).toEqual(['Delete for good']);
    });

    test('the second press of a double tap does not answer the question', async () => {
        answers.push(FOR_GOOD, { result: POPUP_RESULT.AFFIRMATIVE, after: 150 });
        expect((await ask(alice)).request.disposal).toBe('for-good');
        expect(refused).toBe(2);
    });

    test('nor does a press from before the question was on screen, however slow the page is', async () => {
        const popup = {};
        answers.push(FOR_GOOD, POPUP_RESULT.NEGATIVE);
        await ask(alice);
        const { options } = shown[1];
        shown.length = 0;
        answers.push({ result: POPUP_RESULT.NEGATIVE, early: true });
        const { confirmLoss } = await import('../public/scripts/litterbox/dialogs.js');
        await confirmLoss({ title: 'Delete Alice for good?', text: '', action: 'Delete for good' });
        clock += 60_000;
        Object.assign(popup, { result: POPUP_RESULT.AFFIRMATIVE, cancelButton: { focus: () => {} } });
        expect(shown[0].options.onClosing(popup)).toBe(false);
        expect(options.onClosing(popup)).toBe(true);
    });

    test('always asks again, and that question keeps things on Enter', async () => {
        answers.push(FOR_GOOD, POPUP_RESULT.NEGATIVE);
        expect(await ask(alice)).toBeNull();
        expect(shown).toHaveLength(2);
        expect(shown[1].options).toMatchObject({ okButton: 'Delete for good', cancelButton: 'Keep', defaultResult: POPUP_RESULT.NEGATIVE, okClass: 'nn-litterbox-danger' });
        expect(texts(shown[1].content)).toEqual([
            'Delete Alice for good?',
            'This skips the Litterbox and cannot be undone. It removes the character, 14 chats and its Time Machine versions. Chat backups and backups you made yourself may still hold a copy.',
        ]);
    });

    test('closing either question keeps things', async () => {
        answers.push(POPUP_RESULT.CANCELLED);
        expect(await ask(alice)).toBeNull();
        answers.push(FOR_GOOD, POPUP_RESULT.CANCELLED);
        expect(await ask(alice)).toBeNull();
        expect(shown).toHaveLength(3);
    });

    test('the second question knows whether the chats go too', async () => {
        answers.push({ result: FOR_GOOD, tick: true }, POPUP_RESULT.AFFIRMATIVE, FOR_GOOD, POPUP_RESULT.AFFIRMATIVE);
        const gone = jest.fn(async ticked => ({ ...alice, chats: ticked && 2 }));
        expect((await ask(gone)).ticked).toBe(true);
        expect((await ask(gone)).ticked).toBe(false);
        expect(texts(shown[1].content)[1]).toContain('the character, 2 chats and');
        expect(texts(shown[3].content)[1]).toContain('Its chats are kept.');
    });

    test('tells the server, says it is gone, offers no Undo and tells the Time Machine', async () => {
        const events = [];
        global.dispatchEvent = event => events.push(event.type);
        answers.push(FOR_GOOD, POPUP_RESULT.AFFIRMATIVE);
        const move = await ask(alice);
        const send = jest.fn(ok({ ok: true }));
        await sendDelete(move, send);
        expect(send).toHaveBeenCalledWith({ batch: expect.any(String), disposal: 'for-good' });
        expect(move.reported).toBe(true);
        expect(await move.offerUndo()).toBe(true);
        expect(litterboxToast).toHaveBeenCalledWith('Alice deleted for good.');
        expect(events).toEqual(['neconyan:litterbox-purged']);
        delete global.dispatchEvent;
    });

    test('does not claim that all are gone when some were refused', async () => {
        answers.push(FOR_GOOD, POPUP_RESULT.AFFIRMATIVE);
        const move = await ask({ kind: 'chat', count: 2 });
        await sendDelete(move, ok({ ok: true }));
        await sendDelete(move, async () => new Response('{}', { status: 409 }));
        expect(await move.offerUndo()).toBe(false);
        expect(litterboxToast).not.toHaveBeenCalled();
    });

    test('a move to the Litterbox never carries it', async () => {
        answers.push(POPUP_RESULT.AFFIRMATIVE);
        expect((await ask(alice)).request).toEqual({ batch: expect.any(String) });
    });
});

test('every kind has a question, and only the three kinds with saved versions name the Time Machine', () => {
    const kinds = ['character', 'chat', 'group-chat', 'group', 'lorebook', 'preset', 'persona', 'background', 'conversation-dm', 'conversation-group', 'agent', 'agent-group'];
    const named = kinds.filter(kind => {
        const loss = lossOf({ kind, label: 'Cosy' });
        expect(loss.title).toMatch(/^Delete .*Cosy.* for good\?$/);
        expect(loss.removes).not.toBe('');
        return loss.removes.includes('Time Machine');
    });
    expect(named).toEqual(['character', 'lorebook', 'preset']);
    for (const kind of ['character', 'chat', 'group', 'preset', 'background', 'agent']) expect(lossOf({ kind, count: 3 }).title).toMatch(/^Delete 3 .* for good\?$/);
    expect(lossOf({ kind: 'conversation-dm', label: 'Alice' })).toMatchObject({ title: 'Delete your DM with Alice for good?', copies: 'settings' });
});
