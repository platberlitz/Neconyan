import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const askToMove = jest.fn();
const askWithoutRoom = jest.fn();
const showUndoToast = jest.fn();
jest.unstable_mockModule('../public/scripts/litterbox/confirm.js', () => ({ askToMove, askWithoutRoom }));
jest.unstable_mockModule('../public/scripts/litterbox/undo-toast.js', () => ({ showUndoToast }));

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const noRoom = () => reply(507, { error: 'No room.', code: 'LITTERBOX_NO_ROOM' });
const receipt = { id: 'item-1', batch: 'batch', kind: 'character', label: 'Alice' };

let policy;
beforeEach(async () => {
    jest.resetModules();
    for (const mock of [askToMove, askWithoutRoom, showUndoToast]) mock.mockReset();
    policy = await import('../public/scripts/litterbox-policy.js');
});

const confirm = today => policy.confirmDelete({ today, ask: { title: 'Move Alice to the Litterbox?' } });

describe('asking before a delete', () => {
    test('while the Litterbox is off, or not known yet, the permanent dialog is shown and nothing extra is sent', async () => {
        const today = jest.fn(async () => ({ ticked: true }));
        const move = await confirm(today);
        policy.setLitterboxPolicy({ enabled: false, retentionDays: 30 });
        await confirm(today);
        expect(today).toHaveBeenCalledTimes(2);
        expect(askToMove).not.toHaveBeenCalled();
        expect([move.ticked, move.request]).toEqual([true, {}]);
        expect(await confirm(async () => false)).toBeNull();
    });

    test('while it is on, the permanent wording never shows, and each action gets its own group', async () => {
        policy.setLitterboxPolicy({ enabled: true, retentionDays: 30 });
        const today = jest.fn();
        askToMove.mockResolvedValue({ ticked: false });
        const [first, second] = [await confirm(today), await confirm(today)];
        expect(today).not.toHaveBeenCalled();
        expect(first.request.batch).toMatch(/^[0-9a-f-]{36}$/);
        expect(second.request.batch).not.toBe(first.request.batch);
        askToMove.mockResolvedValue(null);
        expect(await confirm(today)).toBeNull();
    });
});

describe('sending a delete', () => {
    let move;
    beforeEach(async () => {
        policy.setLitterboxPolicy({ enabled: true, retentionDays: 30 });
        askToMove.mockResolvedValue({ ticked: false });
        move = await confirm();
    });

    test('a delete that throws asks about no room too, and passes on every other refusal', async () => {
        const full = Object.assign(new Error('No room.'), { code: 'LITTERBOX_NO_ROOM' });
        const run = jest.fn(async extra => { if (!extra.disposal) throw full; return 'gone'; });
        askWithoutRoom.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        expect(await policy.runDelete(move, run)).toBeNull();
        expect(await policy.runDelete(move, run)).toBe('gone');
        expect(run.mock.calls.at(-1)).toEqual([{ ...move.request, disposal: 'for-good' }]);
        await expect(policy.runDelete(null, run)).rejects.toBe(full);
        await expect(policy.runDelete(move, async () => { throw new Error('changed'); })).rejects.toThrow('changed');
        expect(askWithoutRoom).toHaveBeenCalledTimes(2);
    });

    test('Undo is offered for what the server says it kept, and only for that', async () => {
        const send = jest.fn(async () => reply(200, { ok: true, litterbox: receipt }));
        const response = await policy.sendDelete(move, send);
        await policy.sendDelete(move, async () => reply(200, { ok: true }));
        await policy.sendDelete(move, async () => reply(409, { litterbox: receipt }));
        expect(send).toHaveBeenCalledWith(move.request);
        expect(await response.json()).toEqual({ ok: true, litterbox: receipt });
        expect(await move.offerUndo()).toBe(true);
        expect(showUndoToast).toHaveBeenCalledWith([receipt]);
    });

    test('without anything kept there is no Undo', async () => {
        await policy.sendDelete(move, async () => new Response('OK'));
        expect(await move.offerUndo()).toBe(false);
        expect(showUndoToast).not.toHaveBeenCalled();
    });

    test('with no room for a copy nothing goes for good unless the user says so', async () => {
        const send = jest.fn(async () => noRoom());
        askWithoutRoom.mockResolvedValue(false);
        expect((await policy.sendDelete(move, send)).status).toBe(507);
        expect(send).toHaveBeenCalledTimes(1);

        askWithoutRoom.mockResolvedValue(true);
        send.mockImplementation(async fields => fields.disposal === 'for-good' ? reply(200, { ok: true }) : noRoom());
        expect((await policy.sendDelete(move, send)).ok).toBe(true);
        expect(send).toHaveBeenLastCalledWith({ ...move.request, disposal: 'for-good' });
        expect(await move.offerUndo()).toBe(false);
    });

    test('a script is never asked, and never deletes for good', async () => {
        const send = jest.fn(async () => noRoom());
        expect((await policy.sendDelete(null, send)).status).toBe(507);
        expect(send.mock.calls).toEqual([[{}]]);
        expect(askWithoutRoom).not.toHaveBeenCalled();
    });

    test('another full-disk answer is not taken for a missing copy', async () => {
        const send = jest.fn(async () => reply(507, { error: 'Disk full.' }));
        await policy.sendDelete(move, send);
        expect(askWithoutRoom).not.toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
    });
});
