import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

import { bundledKamige } from '../src/boxes-and-kitties/scenarios.js';
import { testing } from '../src/boxes-and-kitties/service.js';
import { createCastSelection } from '../src/boxes-and-kitties/store/cast.js';
import { setConfigFilePath } from '../src/util.js';
import { call, MIRA_TEXT, moduleOf, startServer } from './boxes-and-kitties-build-run-fixture.js';
import { begin, next, ok, settledState } from './boxes-and-kitties-kamige-server.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

async function fixture(run) {
    const cleanup = [];
    const server = await startServer({ after: restore => cleanup.push(restore) });
    try {
        const { id, revision, manifestHash } = createCastSelection(server.root, { items: [{ key: 'mira.png', name: 'Mira', role: 'starter' }] });
        const campaign = await begin(server, bundledKamige().entries['kneading-you'], { castSelection: { id, revision, manifestHash } });
        const route = `/campaigns/${campaign}`;
        let state = await settledState(server, campaign);
        for (let step = 0; !state.kamige.myParty.roster.length && step < 10; step += 1) {
            await ok(server, 'POST', `${route}/choose`, { seq: state.seq, choiceId: next(state).id });
            state = await settledState(server, campaign);
        }
        const member = state.kamige.myParty.roster.find(person => person.name === 'Mira');
        expect(member).toBeDefined();
        const saved = await ok(server, 'PUT', `${route}/table`, { seq: state.seq, story: { dialogueReplies: 'written' } });
        const current = async () => (await ok(server, 'GET', route)).state;
        const send = (from, message) => {
            const { seq, kamige: { myParty: { visit } } } = from;
            return ok(server, 'POST', `${route}/party-chat`, { seq, visit, person: member.id, ...message });
        };
        const requests = () => server.model.requests.filter(request => moduleOf(request) === 'party-reply');
        await run({ server, campaign, state: saved.state, route, current, send, member, requests });
    } finally {
        for (const restore of cleanup) await restore();
    }
}

test('Written uses one frozen voice, leaves typed words intact and retries a rejected answer without another pip', async () => {
    await fixture(async ({ server, state, route, current, send, member, requests }) => {
        const exact = '  I used to count the lanterns on the way home.  ';
        const input = { text: exact, requestId: 'first-party-line' };
        server.model.answers.set('party-reply', '@say Mira (pleased): The lights always made the walks feel shorter. Your move.');
        await send(state, input);
        await testing.replies();
        let after = await current();
        expect(after.kamige.myParty.log).toEqual([expect.objectContaining({
            name: 'Mira', player: exact, spoken: null, expression: 'pleased',
            reply: 'The lights always made the walks feel shorter.', status: 'written',
        })]);
        expect(requests()).toHaveLength(1);
        const request = requests()[0];
        const prompt = request.messages.map(message => message.content).join('\n');
        expect(prompt).toContain(MIRA_TEXT);
        expect(prompt).toContain('Quiet and stubborn.');
        expect(prompt).toContain(exact);
        expect(request.maxTokens).toBeGreaterThanOrEqual(16384);
        expect((await send(state, input)).duplicate).toBe(true);
        expect(requests()).toHaveLength(1);
        expect(after).toMatchObject({ turn: state.turn, choices: state.choices, clocks: state.clocks });

        server.model.answers.set('party-reply', '@say Somebody Else (pleased): I have a new quest for you.');
        await send(after, { requestId: 'second-party-line', text: 'I liked the green lantern best.' });
        await testing.replies();
        after = await current();
        const failed = after.kamige.myParty.log.at(-1);
        const patience = after.kamige.myParty.roster[0].patience;
        expect(failed).toMatchObject({ status: 'failed', reply: 'I hear you.' });
        expect(requests()).toHaveLength(2);
        server.model.answers.set('party-reply', '@say Mira (thinking): The green light had a steady glow.');
        const decision = { seq: after.seq, visit: failed.visit, person: member.id, number: failed.number, action: 'retry', requestId: 'retry-party-line' };
        await ok(server, 'POST', `${route}/party-chat/answer`, decision);
        await testing.replies();
        after = await current();
        expect(after.kamige.myParty.log.at(-1)).toMatchObject({ status: 'written', reply: 'The green light had a steady glow.' });
        expect(after.kamige.myParty.roster[0].patience).toEqual(patience);
        expect((await ok(server, 'POST', `${route}/party-chat/answer`, decision)).duplicate).toBe(true);
        expect((await call(server, 'POST', `${route}/party-chat/answer`, { ...decision, seq: after.seq, requestId: 'again' })).status).toBe(409);
        expect(requests()).toHaveLength(3);
    });
});

test('a slot restores the Quick answer for a pending line without resuming its writer', async () => {
    await fixture(async ({ server, campaign, state, route, current, send, requests }) => {
        server.model.hold('party-reply');
        server.model.answers.set('party-reply', '@say Mira (pleased): The waiting lantern was always green.');
        const pending = await send(state, { requestId: 'save-pending', text: 'I remember the old lantern.' });
        expect(pending.exchange).toMatchObject({ status: 'pending', reply: null });
        await expect.poll(() => requests().length).toBe(1);
        const before = await current();
        const save = { seq: before.seq, requestId: 'save-slot', confirm: true, slot: '1' };
        await ok(server, 'POST', `${route}/save`, save);
        const loaded = await ok(server, 'POST', `${route}/load`, {
            slot: save.slot, currentId: campaign, currentSeq: (await current()).seq, requestId: 'load-slot', confirm: true,
        });
        expect(loaded.id).not.toBe(campaign);
        const loadState = () => settledState(server, loaded.id);
        const restored = await loadState();
        expect(restored.kamige.myParty.log.at(-1)).toMatchObject({ status: 'kept', reply: 'I hear you.' });
        expect(restored.kamige.myParty.roster[0].patience).toEqual(before.kamige.myParty.roster[0].patience);
        server.model.release('party-reply');
        await testing.replies();
        expect((await loadState()).kamige.myParty).toEqual(restored.kamige.myParty);
        expect(requests()).toHaveLength(1);
    });
});

test('Quick and a Written prompt that cannot fit make no provider request', async () => {
    await fixture(async ({ server, state, route, current, send, requests }) => {
        server.model.modules.profiles.getChatProfileContextLimit = () => 16384;
        await send(state, { requestId: 'too-little-room', prompt: 'wellbeing' });
        await testing.replies();
        const tooSmall = await current();
        expect(tooSmall.kamige.myParty.log.at(-1)).toMatchObject({
            status: 'quick', reason: 'context_too_small', player: 'How are you?', reply: 'I’m here with you.',
        });
        const { state: quick } = await ok(server, 'PUT', `${route}/table`, { seq: tooSmall.seq, story: { dialogueReplies: 'quick' } });
        const sent = await send(quick, { requestId: 'simple-reply', prompt: 'place' });
        expect(sent.exchange).toMatchObject({ status: 'quick', reason: 'quick', reply: 'This is where we are for now.' });
        expect(requests()).toHaveLength(0);
    });
});
