import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { CREATOR_AUTOSAVE_DELAY, CREATOR_RECOVERY_DELAY, CreatorPendingWrites } from '../public/scripts/creator/autosave.js';

const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

// Mirrors CreatorWorkspace.change() for one text key: the device copy waits for a short pause, the account save for a longer one.
function typing(t, { remember } = {}) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const log = [];
    const errors = [];
    let unsaved = false;
    const writes = new CreatorPendingWrites({
        remember: remember ?? (() => log.push('device')),
        unsaved: () => unsaved,
        onError: error => errors.push(error.message),
    });
    const key = (delay = CREATOR_AUTOSAVE_DELAY) => {
        unsaved = true;
        writes.recover(true);
        // CreatorSession.save() rewrites the device copy before it sends.
        writes.schedule(({ keepalive = false } = {}) => {
            unsaved = false;
            log.push('device', keepalive ? 'account (keepalive)' : 'account');
        }, delay);
    };
    return { writes, log, errors, key, tick: ms => t.mock.timers.tick(ms) };
}

test('a closing page writes the last keys to the device and the account at once', t => {
    const { writes, log, key, tick } = typing(t);
    key();
    tick(CREATOR_RECOVERY_DELAY - 1);
    assert.deepEqual(log, []);
    writes.flush();
    assert.deepEqual(log, ['device', 'account (keepalive)']);
    // Pagehide after visibilitychange, or the timers that would have fired: nothing is written twice.
    writes.flush();
    tick(60000);
    assert.deepEqual(log, ['device', 'account (keepalive)']);
});

test('a page that closes after the device copy but before the account save still saves to the account', t => {
    const { writes, log, key, tick } = typing(t);
    key();
    tick(CREATOR_RECOVERY_DELAY);
    assert.deepEqual(log, ['device']);
    writes.flush();
    assert.deepEqual(log, ['device', 'device', 'account (keepalive)']);
    tick(60000);
    assert.equal(log.length, 3);
});

test('with the account save already started, closing writes only the device copy that is still owed', t => {
    const { writes, log, key, tick } = typing(t);
    // Past the five second cap the account save starts at once, ahead of the device copy timer.
    key(0);
    tick(0);
    assert.deepEqual(log, ['device', 'account']);
    writes.flush();
    assert.deepEqual(log, ['device', 'account', 'device']);
    tick(60000);
    writes.flush();
    assert.equal(log.length, 3);
});

test('steady typing saves once after the pause, and a later close adds nothing', t => {
    const { writes, log, key, tick } = typing(t);
    for (let index = 0; index < 10; index += 1) {
        key();
        tick(100);
    }
    assert.deepEqual(log, []);
    tick(CREATOR_RECOVERY_DELAY - 100);
    assert.deepEqual(log, ['device']);
    tick(CREATOR_AUTOSAVE_DELAY - CREATOR_RECOVERY_DELAY);
    assert.deepEqual(log, ['device', 'device', 'account']);
    writes.flush();
    tick(60000);
    assert.deepEqual(log, ['device', 'device', 'account']);
});

test('a save cancelled for an explicit save is not sent again on close', t => {
    const { writes, log, key, tick } = typing(t);
    key();
    tick(CREATOR_RECOVERY_DELAY);
    writes.cancelSave();
    writes.flush();
    tick(60000);
    assert.deepEqual(log, ['device']);
});

test('a device copy that cannot be written is reported instead of breaking the page event', t => {
    const { writes, errors, key, tick } = typing(t, { remember: () => { throw new Error('The account changed. Reopen Catelier.'); } });
    // The account save was cancelled for an explicit save, so a close only owes the device copy.
    key();
    writes.cancelSave();
    assert.doesNotThrow(() => writes.flush());
    assert.deepEqual(errors, ['The account changed. Reopen Catelier.']);
    tick(60000);
    assert.deepEqual(errors, ['The account changed. Reopen Catelier.']);
    // Non-text edits still throw straight to change(), which reports them beside the field.
    assert.throws(() => writes.recover(false), /Reopen Catelier/);
});

test('Catelier flushes on pagehide and when the page is hidden, without a leave-site prompt', () => {
    const index = source('../public/scripts/creator/index.js');
    assert.match(index, /window\.addEventListener\('pagehide', \(\) => app\?\.writes\.flush\(\)\);/);
    assert.match(index, /document\.addEventListener\('visibilitychange', \(\) => \{\s*if \(document\.visibilityState === 'hidden'\) app\?\.writes\.flush\(\);\s*\}\);/);
    assert.match(index, /export async function mountCreator\(host, \{ avatar = null, draftId = null \} = \{\}\) \{\s+if \(!host\) return;\s+bindPageClose\(\);/);
    for (const file of fs.readdirSync(new URL('../public/scripts/creator/', import.meta.url))) {
        if (!file.endsWith('.js')) continue;
        const text = source(`../public/scripts/creator/${file}`);
        assert.doesNotMatch(text, /addEventListener\(\s*'beforeunload'|onbeforeunload|sendBeacon/, file);
        // Every autosave cancel goes through the pending writes, so a page event cannot resend a cancelled save.
        assert.doesNotMatch(text, /clearTimeout\((?:this|app|workspace)\.timer\)/, file);
    }
});
