import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './roleplay-transactions-fixture.js';

const { captureRoleplaySource, captureRoleplayStorageSourceLocked, followRoleplaySourceLocked, readRoleplayChat } = await import('../src/generation/roleplay-source.js');
const { roleplayChatFollowHash } = await import('../src/generation/roleplay-chat-follow.js');
const { commitSingleChatWriteLocked } = await import('../src/roleplay-lifecycle.js');
const { roleplayNativeHost } = await import('../src/endpoints/chats.js');
const { withRoleplayAccountLock } = await import('../src/roleplay-store.js');

let saves = 0;

/** An ordinary save through the protected writer, as the browser makes it. */
function save(f, change) {
    withRoleplayAccountLock(f.scope, lease => {
        const captured = captureRoleplayStorageSourceLocked(lease, f.locator);
        const records = structuredClone(captured.saved.records);
        change(records);
        commitSingleChatWriteLocked(lease, { operationKey: `follow-${++saves}`, mode: 'update', sourceKind: 'storage',
            source: captured.source, records, backup: { deferBackup: true } }, roleplayNativeHost);
    });
}

/** What Dialogue Colors writes when it recolours a message: font tags, its colour line and its chat metadata. */
function recolour(records, index) {
    const message = records[index];
    message.mes = `<font color="#528bda">${message.mes}</font>\n[COLORS:Nova=#528bda]`;
    if (Array.isArray(message.swipes)) message.swipes[message.swipe_id ?? 0] = message.mes;
    records[0].chat_metadata = { ...records[0].chat_metadata, dialogue_colors_overrides: { [index]: '#528bda' } };
}

function follow(f, source, options) {
    return withRoleplayAccountLock(f.scope, lease => followRoleplaySourceLocked(lease, source, options));
}

function accepted(f, input = {}) {
    const source = captureRoleplaySource(f.scope, { locator: f.locator, ...input });
    return { source, followHash: roleplayChatFollowHash(readRoleplayChat(f.scope, f.locator)) };
}

test('an append reply follows a Dialogue Colors recolour of an earlier message', t => {
    const f = fixture(t);
    const { source, followHash } = accepted(f);
    save(f, records => recolour(records, 2));
    assert.throws(() => follow(f, source, { effect: 'append' }), { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'chat-saved' });
    const followed = follow(f, source, { effect: 'append', followHash });
    assert.match(followed.saved.records[2].mes, /^<font color="#528bda">Answer<\/font>/);
    assert.notEqual(followed.source.rawHash, source.rawHash);
    assert.deepEqual({ ...followed.source, revision: source.revision, rawHash: source.rawHash }, source);

    // A second recolour is followed from the followed source too, but a later genuine edit is not.
    save(f, records => { records[0].chat_metadata.dialogue_colors_attribution_reviews = { 2: 'checked' }; });
    const again = follow(f, followed.source, { effect: 'append', followHash });
    save(f, records => { records[1].mes = 'Edited prompt'; });
    assert.throws(() => follow(f, again.source, { effect: 'append', followHash }), { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'chat-saved' });
});

test('a user prompt is compared exactly, because Dialogue Colors never writes one', t => {
    const f = fixture(t);
    const { source, followHash } = accepted(f);
    const markup = ['<font color="#528bda">Original</font>', 'Original\n[COLORS:User=#528bda]', '  Original  ', 'Or&amp;iginal'];
    for (const [index, mes] of markup.entries()) {
        save(f, records => { records[1].mes = mes; });
        assert.throws(() => follow(f, source, { effect: 'append', followHash }), { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'chat-saved' },
            mes);
        save(f, records => { records[1].mes = 'Original'; });
        assert.notEqual(follow(f, source, { effect: 'append', followHash }), undefined);
        void index;
    }
});

const GENUINE = {
    'an edited user prompt': records => { records[1].mes = 'Edited prompt'; },
    'a switched swipe': records => { records[2].swipe_id = 1; records[2].mes = 'Other'; },
    'changed reasoning': records => { records[2].swipe_info[0].extra.reasoning = 'different'; },
    'a replaced message': records => { records[2] = { name: 'User', is_user: true, mes: 'Answer', extra: {} }; },
    'changed words with new colours': records => { records[2].mes = '<font color="#528bda">Changed words</font>'; },
    'a changed tracker value': records => { records[0].chat_metadata = { ...records[0].chat_metadata, agent_scene: 'Elsewhere' }; },
    'a deleted message replaced by a new one': records => { records.splice(2, 1, { name: 'Nova', is_user: false, mes: 'New answer', extra: {} }); },
    'a new message': records => { records.push({ name: 'User', is_user: true, mes: 'Another', extra: {} }); },
};

for (const [label, change] of Object.entries(GENUINE)) {
    test(`an append reply does not follow ${label}`, t => {
        const f = fixture(t);
        const { source, followHash } = accepted(f);
        save(f, change);
        assert.throws(() => follow(f, source, { effect: 'append', followHash }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
    });
}

test('a replacement follows a recolour before its range but not of the messages it replaces', t => {
    // An earlier Nova greeting, so the recolour before the range lands on a character message.
    const f = fixture(t);
    save(f, records => records.splice(2, 0, { name: 'Nova', is_user: false, mes: '"Welcome in."', extra: {} }));
    const { source, followHash } = accepted(f, { range: { start: 2, count: 1 } });
    save(f, records => recolour(records, 2));
    assert.throws(() => follow(f, source, { effect: 'replace' }), { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'range' });
    const followed = follow(f, source, { effect: 'replace', followHash });
    assert.equal(followed.source.range.recordsHash, source.range.recordsHash);
    assert.notEqual(followed.source.range.prefixHash, source.range.prefixHash);

    const g = fixture(t);
    save(g, records => records.splice(2, 0, { name: 'Nova', is_user: false, mes: '"Welcome in."', extra: {} }));
    const inside = accepted(g, { range: { start: 2, count: 1 } });
    save(g, records => recolour(records, 3));
    assert.throws(() => follow(g, inside.source, { effect: 'replace', followHash: inside.followHash }), { code: 'ROLEPLAY_SOURCE_CHANGED' });
});

test('a continued or swiped message follows a recolour of an earlier message, not of itself', t => {
    const f = fixture(t);
    save(f, records => records.splice(2, 0, { name: 'Nova', is_user: false, mes: '"Welcome in."', extra: {} }));
    const { source, followHash } = accepted(f, { message: 2 });
    save(f, records => recolour(records, 2));
    assert.equal(follow(f, source, { effect: 'continue', followHash }).saved.records[2].mes.startsWith('<font'), true);
    save(f, records => recolour(records, 3));
    assert.throws(() => follow(f, source, { effect: 'continue', followHash }), { code: 'ROLEPLAY_SOURCE_CHANGED', reason: 'message' });
});
