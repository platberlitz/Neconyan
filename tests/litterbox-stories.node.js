import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { keyToEnv, setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

const { router: storyStudioRouter, defaultStoryStudioState, storyStudioSidecarPath } = await import('../src/endpoints/story-studio.js');
const { router: worldInfoRouter } = await import('../src/endpoints/worldinfo.js');
const { router: litterboxRouter, recoverLitterbox } = await import('../src/endpoints/litterbox.js');
const { router: mewmoryRouter } = await import('../src/endpoints/mewmory.js');
const { sweepLitterbox } = await import('../src/litterbox/sweeper.js');
const { LITTERBOX_KIND_HOOKS } = await import('../src/litterbox/kinds.js');
const { recoverLitterboxLocked } = await import('../src/litterbox/recovery.js');
const { restoreStepLocked } = await import('../src/litterbox/restore.js');
const { beginRestoreLocked, readItem, releaseItem } = await import('../src/litterbox/store.js');
const { initialiseRoleplayAccount, roleplayStoreDirectory, withRoleplayAccount } = await import('../src/roleplay-store.js');
const { USER_DIRECTORY_TEMPLATE } = await import('../src/constants.js');
const {
    MANUSCRIPT_PREVIOUS_FILE, MANUSCRIPT_STORY_FILE, manuscriptDirectory, readManuscript, listManuscripts, listManuscriptTimelines,
} = await import('../src/story-studio/manuscripts.js');
const { STANDALONE_ARCHIVE, STANDALONE_RECOVERY, listStories, mutateState, readState, standaloneHasMemories, statePath } = await import('../src/mewmory/store.js');
const { standaloneLocator } = await import('../src/mewmory/standalone-source.js');
const { captureAccountBackup } = await import('../src/operations/account-backup.js');
const { captureAccountImport } = await import('../src/operations/account-import.js');
const { runOperation } = await import('../src/operations/jobs.js');
const { admitOperation, finalizeOperation, readOperation } = await import('../src/operations/store.js');
const { retainUploadedArchive } = await import('../src/operations/input-files.js');
const { openSavedBinary } = await import('../src/operations/binary-files.js');

const SECRET_PASSAGE = 'PRIVATE_PASSAGE_MARKER_991';
const SECRET_NOTE = 'PRIVATE_NOTE_MARKER_992';
const SECRET_OFF_PERSON = 'PRIVATE_OFF_PERSON_993';
const SECRET_IDEA = 'PRIVATE_UNCHOSEN_IDEA_994';

function fileBytes(folder) {
    const map = {};
    if (!fs.existsSync(folder)) return map;
    const walk = current => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile()) map[path.relative(folder, full).split(path.sep).join('/')] = fs.readFileSync(full);
        }
    };
    walk(folder);
    return map;
}

async function prepared(t, { owner = 'litterbox-stories', enabled = true } = {}) {
    const flag = keyToEnv('litterbox.enabled');
    process.env[flag] = String(enabled);
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-litterbox-stories-'));
    t.after(() => {
        delete process.env[flag];
        fs.rmSync(temp, { recursive: true, force: true });
    });
    const root = path.join(temp, owner);
    const directories = {
        ...Object.fromEntries(Object.entries(USER_DIRECTORY_TEMPLATE).map(([key, value]) => [key, path.join(root, value)])),
        root,
    };
    for (const folder of Object.values(directories)) fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ name1: 'Kris' }));
    const account = initialiseRoleplayAccount({ owner, directories });
    const base = { owner, directories };
    const scope = { accountId: account.accountId, dataEpoch: account.dataEpoch };
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((request, _response, next) => {
        request.user = { directories, profile: { handle: owner } };
        next();
    });
    app.use('/api/story-studio', storyStudioRouter);
    app.use('/api/worldinfo', worldInfoRouter);
    app.use('/api/litterbox', litterboxRouter);
    app.use('/api/mewmory', mewmoryRouter);
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => {
        server.closeAllConnections();
        server.close(resolve);
    }));

    const post = async (url, body = {}, headers = {}) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${url}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Neconyan-Account': owner, ...headers },
            body: JSON.stringify(body),
        });
        return { status: response.status, json: await response.json() };
    };

    const items = async () => (await post('litterbox/list')).json.items;

    const createRichStory = async ({ title = 'The Glass Harbour', lorebook = '', withMemories = true, withSidecar = true } = {}) => {
        const created = await post('story-studio/manuscripts/create', { title });
        assert.equal(created.status, 200);
        const id = created.json.story.id;
        let revision = created.json.story.revision;

        if (lorebook) {
            const bookPath = path.join(directories.worlds, `${lorebook}.json`);
            if (!fs.existsSync(bookPath)) {
                fs.writeFileSync(bookPath, JSON.stringify({
                    entries: { '0': { uid: 0, key: ['harbour'], content: 'Fog rolls in at dusk.' } },
                }));
            }
        }

        const header = {
            user_name: 'Kris',
            character_name: 'Story',
            create_date: '2026-04-01 @10h 00m 00s',
            chat_metadata: {
                ...(lorebook ? { world_info: lorebook } : {}),
                story_mode: {
                    settings: { pov: 'third', tense: 'past', tone: 'quiet' },
                    outline: { chapters: [{ id: 'ch-1', title: 'Chapter One', notes: SECRET_NOTE }] },
                    binder: { activeTab: 'outline', notes: SECRET_NOTE },
                    cast: {
                        story: id,
                        people: [
                            { id: 'p-on', name: 'Mina', state: 'on', summary: 'Harbourmaster' },
                            { id: 'p-off', name: SECRET_OFF_PERSON, state: 'off', summary: 'Hidden watcher' },
                        ],
                    },
                    ideas: {
                        open: [{ id: 'idea-1', title: SECRET_IDEA, text: 'Secret unchosen idea' }],
                        chosen: [{ id: 'idea-2', title: 'The lantern goes out', text: 'Chosen beat' }],
                        discarded: [],
                    },
                },
            },
        };
        const messages = [
            { name: 'Kris', is_user: true, mes: 'Open at the pier.' },
            { name: 'Story', is_user: false, mes: `Salt wind rattled the shutter. ${SECRET_PASSAGE}` },
        ];
        // Save twice so manuscript.previous.jsonl is also written.
        const header1 = { ...header, manuscript: { id, title, revision: crypto.randomUUID() } };
        const save1 = await post('story-studio/manuscripts/save', { id, revision, chat: [header1, messages[0]] });
        assert.equal(save1.status, 200, JSON.stringify(save1.json));
        revision = save1.json.story.revision;
        const header2 = { ...header, manuscript: { id, title, revision: crypto.randomUUID() } };
        const save2 = await post('story-studio/manuscripts/save', { id, revision, chat: [header2, ...messages] });
        assert.equal(save2.status, 200, JSON.stringify(save2.json));

        if (withSidecar) {
            const sidecarPath = storyStudioSidecarPath(directories, { scope: 'standalone', chatId: id });
            fs.mkdirSync(path.dirname(sidecarPath), { recursive: true });
            const state = defaultStoryStudioState(id);
            state.archive = [{ id: 'arch-1', text: SECRET_PASSAGE, note: SECRET_NOTE }];
            state.ideas = { version: 1, items: [{ id: 'idea-1', title: SECRET_IDEA, text: 'Secret unchosen idea', status: 'open' }] };
            fs.writeFileSync(sidecarPath, JSON.stringify(state, null, 2));
        }

        if (withMemories) {
            await mutateState(directories, standaloneLocator(id), state => {
                state.enabled = true;
                state.records.push({
                    id: 'mem-1',
                    kind: 'event',
                    summary: 'Mina locked the lighthouse gate.',
                    importance: 8,
                    keywords: ['mina', 'lighthouse'],
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                });
            });
        }
        return { id, title, revision: save2.json.story.revision };
    };

    return { temp, root, owner, directories, scope, base, post, items, createRichStory };
}

test('deleting a blank story moves it to the Litterbox without leaking private content, and restoring brings everything back', async t => {
    const p = await prepared(t);
    const story = await p.createRichStory({ title: 'The Glass Harbour', lorebook: 'Harbour Lore' });
    const folder = manuscriptDirectory(p.directories, story.id);
    const sidecarPath = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: story.id });
    assert.equal(fs.existsSync(path.join(folder, MANUSCRIPT_PREVIOUS_FILE)), true);
    assert.equal(fs.existsSync(path.join(folder, STANDALONE_ARCHIVE)), true);
    assert.equal(fs.existsSync(path.join(folder, STANDALONE_RECOVERY)), true);
    assert.equal(fs.existsSync(sidecarPath), true);

    const beforeSidecar = fs.readFileSync(sidecarPath, 'utf8');
    const beforeRecovery = fs.readFileSync(path.join(folder, STANDALONE_RECOVERY), 'utf8');
    const beforePrevious = fs.readFileSync(path.join(folder, MANUSCRIPT_PREVIOUS_FILE), 'utf8');

    const opKey = 'delete-story-op-1';
    const deleted = await p.post('story-studio/manuscripts/delete', { id: story.id, roleplay: { operationKey: opKey } });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json.ok, true);
    assert.equal(deleted.json.story.backup, null);
    assert.equal(deleted.json.litterbox.kind, 'story');
    assert.equal(fs.existsSync(folder), false);
    assert.equal(fs.existsSync(sidecarPath), false);
    assert.deepEqual(fs.readdirSync(p.directories.backups), [], 'no legacy backup copy left behind');

    // Idempotent retry returns the same receipt instead of 404.
    const retried = await p.post('story-studio/manuscripts/delete', { id: story.id, roleplay: { operationKey: opKey } });
    assert.equal(retried.status, 200);
    assert.equal(retried.json.litterbox.id, deleted.json.litterbox.id);

    // Litterbox listing exposes only title/metadata — zero private story content.
    const listResponse = await p.post('litterbox/list');
    assert.equal(listResponse.status, 200);
    const listJson = JSON.stringify(listResponse.json);
    for (const secret of [SECRET_PASSAGE, SECRET_NOTE, SECRET_OFF_PERSON, SECRET_IDEA]) {
        assert.equal(listJson.includes(secret), false, `Litterbox list must not expose ${secret}`);
    }
    const [row] = listResponse.json.items;
    assert.equal(row.kind, 'story');
    assert.equal(row.label, 'The Glass Harbour');
    assert.equal(row.origin?.storyId, story.id);
    assert.deepEqual(row.counts, {});

    // Restore brings back passages, title, settings, outline, binder, cast, ideas, lorebook link, previous copy, sidecar, and Mewmory files.
    const restored = await p.post('litterbox/restore', { id: row.id });
    assert.equal(restored.status, 200);
    assert.equal(restored.json.kind, 'story');
    assert.equal(restored.json.recordId, story.id);
    assert.equal(restored.json.name, 'The Glass Harbour');
    assert.deepEqual(await p.items(), []);

    const reopened = readManuscript(p.directories, story.id);
    assert.equal(reopened.title, 'The Glass Harbour');
    assert.equal(reopened.chat[0].chat_metadata.world_info, 'Harbour Lore');
    assert.equal(reopened.chat[0].chat_metadata.story_mode.settings.pov, 'third');
    assert.equal(reopened.chat[0].chat_metadata.story_mode.outline.chapters[0].notes, SECRET_NOTE);
    assert.equal(reopened.chat[0].chat_metadata.story_mode.cast.people[1].name, SECRET_OFF_PERSON);
    assert.equal(reopened.chat[0].chat_metadata.story_mode.ideas.open[0].title, SECRET_IDEA);
    const messages = reopened.chat.slice(1);
    assert.equal(messages.length, 2);
    assert.ok(messages[1].mes.includes(SECRET_PASSAGE));
    assert.equal(fs.readFileSync(sidecarPath, 'utf8'), beforeSidecar);
    assert.equal(fs.readFileSync(path.join(folder, MANUSCRIPT_PREVIOUS_FILE), 'utf8'), beforePrevious);
    assert.equal(fs.readFileSync(path.join(folder, STANDALONE_RECOVERY), 'utf8'), beforeRecovery);

    // Restored memories work again (read + write).
    assert.equal(standaloneHasMemories(p.directories, story.id), true);
    const memState = readState(p.directories, standaloneLocator(story.id));
    assert.equal(memState.records.length, 1);
    await mutateState(p.directories, standaloneLocator(story.id), state => {
        state.records.push({
            id: 'mem-2', kind: 'event', summary: 'The ferry arrived after restore.', importance: 7, keywords: ['ferry'], createdAt: Date.now(), updatedAt: Date.now(),
        });
    });
    assert.equal(readState(p.directories, standaloneLocator(story.id)).records.length, 2);
});

test('failures during delete or restore lose nothing, and permanent delete and expiry purge work cleanly', async t => {
    const p = await prepared(t);
    const story = await p.createRichStory({ title: 'Fragile Draft' });
    const folder = manuscriptDirectory(p.directories, story.id);
    const sidecarPath = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: story.id });

    // 1. Delete fails when disk has no room: story stays intact, nothing left in Litterbox.
    const noRoom1 = t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
    const noRoomDelete = await p.post('story-studio/manuscripts/delete', { id: story.id });
    noRoom1.mock.restore();
    assert.equal(noRoomDelete.status, 507);
    assert.equal(noRoomDelete.json.code, 'LITTERBOX_NO_ROOM');
    assert.equal(fs.existsSync(folder), true);
    assert.equal(fs.existsSync(sidecarPath), true);
    assert.equal(standaloneHasMemories(p.directories, story.id), true);
    assert.deepEqual(await p.items(), []);

    // Move to Litterbox once room is available.
    const deleted = await p.post('story-studio/manuscripts/delete', { id: story.id });
    assert.equal(deleted.status, 200);
    const itemId = deleted.json.litterbox.id;

    // 2. Restore fails when disk has no room: Litterbox item stays committed, no partial story folder.
    const noRoom2 = t.mock.method(fs, 'statfsSync', () => ({ bavail: 0, bsize: 4096 }));
    const noRoomRestore = await p.post('litterbox/restore', { id: itemId });
    noRoom2.mock.restore();
    assert.equal(noRoomRestore.status, 507);
    assert.equal(noRoomRestore.json.code, 'LITTERBOX_NO_ROOM');
    assert.equal(fs.existsSync(folder), false);
    assert.equal((await p.items()).length, 1);

    // 3. Restore fails when payload is damaged: Litterbox item stays in place, no partial story folder.
    const payloadMain = path.join(p.directories.root, 'litterbox', 'items', itemId, 'payload', 'story-studio', 'manuscripts', story.id, MANUSCRIPT_STORY_FILE);
    const originalPayload = fs.readFileSync(payloadMain);
    fs.writeFileSync(payloadMain, 'corrupted-bytes');
    const damagedRestore = await p.post('litterbox/restore', { id: itemId });
    assert.equal(damagedRestore.status, 409);
    assert.equal(damagedRestore.json.code, 'LITTERBOX_PAYLOAD_DAMAGED');
    assert.equal(fs.existsSync(folder), false);
    assert.equal((await p.items()).length, 1);

    // Repair payload and verify permanent delete from Litterbox works.
    fs.writeFileSync(payloadMain, originalPayload);
    const purged = await p.post('litterbox/delete', { id: itemId });
    assert.equal(purged.status, 200);
    assert.deepEqual(await p.items(), []);
    assert.equal(fs.existsSync(folder), false);

    // 4. Delete for good skips Litterbox completely and leaves no recovery copy.
    const forGoodStory = await p.createRichStory({ title: 'Burn After Reading' });
    const forGood = await p.post('story-studio/manuscripts/delete', { id: forGoodStory.id, disposal: 'for-good' });
    assert.equal(forGood.status, 200);
    assert.equal(forGood.json.litterbox, undefined);
    assert.equal(forGood.json.story.backup, null);
    assert.equal(fs.existsSync(manuscriptDirectory(p.directories, forGoodStory.id)), false);
    assert.deepEqual(fs.readdirSync(p.directories.backups), [], 'explicit Delete for good leaves no recovery copy');
    assert.deepEqual(await p.items(), []);

    // 5. Litterbox switched off keeps one recovery copy by default, while explicit Delete for good leaves none.
    const envKey = keyToEnv('litterbox.enabled');
    const priorEnv = process.env[envKey];
    process.env[envKey] = 'false';
    try {
        const offDefault = await p.createRichStory({ title: 'Safe With Bin Off' });
        const offRes = await p.post('story-studio/manuscripts/delete', { id: offDefault.id });
        assert.equal(offRes.status, 200);
        assert.equal(offRes.json.litterbox, undefined);
        assert.ok(offRes.json.story.backup, 'Litterbox off keeps one recovery copy');
        const backupFiles = fs.readdirSync(p.directories.backups).filter(name => name.startsWith('chat_meownuscript_'));
        assert.equal(backupFiles.length, 1);
        assert.deepEqual(await p.items(), []);

        const offForGood = await p.createRichStory({ title: 'No Copy When For Good' });
        const offForGoodRes = await p.post('story-studio/manuscripts/delete', { id: offForGood.id, disposal: 'for-good' });
        assert.equal(offForGoodRes.status, 200);
        assert.equal(offForGoodRes.json.litterbox, undefined);
        assert.equal(offForGoodRes.json.story.backup, null);
        const backupFilesAfter = fs.readdirSync(p.directories.backups).filter(name => name.startsWith('chat_meownuscript_'));
        assert.equal(backupFilesAfter.length, 1, 'explicit Delete for good leaves no extra recovery copy');
    } finally {
        if (priorEnv === undefined) delete process.env[envKey];
        else process.env[envKey] = priorEnv;
    }

    // 6. Expiry sweep permanently removes expired blank stories after the notice window.
    const expiring = await p.createRichStory({ title: 'Old Note' });
    const moved = await p.post('story-studio/manuscripts/delete', { id: expiring.id });
    assert.equal(moved.status, 200);
    const day = 24 * 60 * 60 * 1000;
    const baseNow = Date.now();
    const sweepAt = async when => sweepLitterbox({
        owners: () => [p.owner],
        directoriesFor: () => p.directories,
        recover: (lease, directories) => recoverLitterboxLocked(lease, directories, LITTERBOX_KIND_HOOKS),
        kinds: LITTERBOX_KIND_HOOKS,
        now: () => when,
    });
    await sweepAt(baseNow);
    await sweepAt(baseNow + 31 * day);
    await sweepAt(baseNow + 33 * day);
    assert.deepEqual(await p.items(), []);
});

test('staged delete crash recovery finishes or rolls back without losing the story', async t => {
    const p = await prepared(t);
    const { captureStory } = await import('../src/litterbox/story-kind.js');

    // 1. Delete stops after staging with the story still whole: recovery discards the staged item and keeps the story whole.
    const whole = await p.createRichStory({ title: 'Staged Whole Story' });
    const wholeFolder = manuscriptDirectory(p.directories, whole.id);
    const wholeSidecar = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: whole.id });
    const wholeStaged = await captureStory({ owner: p.owner, directories: p.directories, id: whole.id });
    releaseItem(wholeStaged);
    recoverLitterbox({ owner: p.owner, directories: p.directories });
    assert.deepEqual(await p.items(), []);
    assert.equal(readManuscript(p.directories, whole.id).title, 'Staged Whole Story');
    assert.equal(fs.existsSync(wholeSidecar), true);
    assert.equal(standaloneHasMemories(p.directories, whole.id), true);

    // 2. Delete stops after staging with some child files already removed (main file still present): recovery puts missing files back.
    const partial = await p.createRichStory({ title: 'Staged Partial Story' });
    const partialFolder = manuscriptDirectory(p.directories, partial.id);
    const partialSidecar = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: partial.id });
    const beforeMem = fs.readFileSync(path.join(partialFolder, STANDALONE_ARCHIVE), 'utf8');
    const partialStaged = await captureStory({ owner: p.owner, directories: p.directories, id: partial.id });
    releaseItem(partialStaged);
    fs.rmSync(partialSidecar, { force: true });
    fs.rmSync(path.join(partialFolder, STANDALONE_ARCHIVE), { force: true });
    recoverLitterbox({ owner: p.owner, directories: p.directories });
    assert.deepEqual(await p.items(), []);
    assert.equal(readManuscript(p.directories, partial.id).title, 'Staged Partial Story');
    assert.equal(fs.existsSync(partialSidecar), true);
    assert.equal(fs.readFileSync(path.join(partialFolder, STANDALONE_ARCHIVE), 'utf8'), beforeMem);

    // 3. Delete stops after staging with the main file already removed while children remain: recovery finishes delete and commits item.
    const goneMain = await p.createRichStory({ title: 'Staged Main Gone Story' });
    const goneFolder = manuscriptDirectory(p.directories, goneMain.id);
    const goneSidecar = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: goneMain.id });
    const stagedItem = await captureStory({ owner: p.owner, directories: p.directories, id: goneMain.id });
    releaseItem(stagedItem);
    fs.rmSync(path.join(goneFolder, MANUSCRIPT_STORY_FILE), { force: true });
    recoverLitterbox({ owner: p.owner, directories: p.directories });
    const [committed] = await p.items();
    assert.equal(committed.id, stagedItem.manifest.id);
    assert.equal(committed.state, 'committed');
    assert.equal(fs.existsSync(goneFolder), false);
    assert.equal(fs.existsSync(goneSidecar), false);
    const restored = await p.post('litterbox/restore', { id: committed.id });
    assert.equal(restored.status, 200);
    assert.equal(readManuscript(p.directories, goneMain.id).title, 'Staged Main Gone Story');
    assert.equal(standaloneHasMemories(p.directories, goneMain.id), true);
    assert.ok(fs.existsSync(wholeFolder));
});

test('cut-off restores recover cleanly without duplicating stories, lorebooks or memories', async t => {
    const p = await prepared(t);
    const stepOnServer = itemId => withRoleplayAccount(p.base, null, lease => {
        const res = restoreStepLocked(lease, itemId, {}, LITTERBOX_KIND_HOOKS);
        const manifestPath = path.join(p.directories.root, 'litterbox', 'items', itemId, 'manifest.json');
        if (fs.existsSync(manifestPath)) {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (manifest.restore) {
                manifest.restore.saved = false;
                fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
            }
        }
        return res;
    });
    const planOnServer = itemId => withRoleplayAccount(p.base, null, lease => {
        const item = readItem(p.directories, itemId);
        const plan = LITTERBOX_KIND_HOOKS.story.planRestoreLocked(lease, item, {});
        const started = beginRestoreLocked(lease, itemId, plan.steps, plan);
        releaseItem(started);
        return readItem(p.directories, itemId).manifest.restore;
    });
    const unmarkStep = (itemId, stepIndex) => {
        const manifestPath = path.join(p.directories.root, 'litterbox', 'items', itemId, 'manifest.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        manifest.restore.steps[stepIndex].done = false;
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    };

    // 1. Restore stops mid-write between files (leftover temp folder), before story step finishes: list ignores temp folder, recovery cleans it up and finishes once.
    await t.test('mid-file leftover temp folder is ignored by list and cleaned up by recovery', async () => {
        const midFiles = await p.createRichStory({ title: 'Mid-File Story', lorebook: 'Harbour Lore' });
        const midDel = await p.post('story-studio/manuscripts/delete', { id: midFiles.id });
        const midItemId = midDel.json.litterbox.id;
        planOnServer(midItemId);
        const tempDir = path.join(p.directories.root, 'story-studio', 'manuscripts', `.restoring-${midItemId}`);
        fs.mkdirSync(tempDir, { recursive: true });
        fs.writeFileSync(path.join(tempDir, MANUSCRIPT_STORY_FILE), '{"partial":true}\n');
        assert.deepEqual(listManuscripts(p.directories), [], 'half-written temp folder never appears in story list');
        recoverLitterbox({ owner: p.owner, directories: p.directories });
        assert.equal(fs.existsSync(tempDir), false, 'leftover temp folder is cleaned up');
        assert.deepEqual(await p.items(), []);
        assert.equal(listManuscripts(p.directories).length, 1);
        assert.equal(readManuscript(p.directories, midFiles.id).chat[0].chat_metadata.world_info, 'Harbour Lore');
        assert.equal(standaloneHasMemories(p.directories, midFiles.id), true);
        await p.post('story-studio/manuscripts/delete', { id: midFiles.id, disposal: 'for-good' });
    });

    // 2. Restore stops right AFTER the story step wrote the folder, BEFORE step 1 is recorded done (same ID).
    await t.test('after story step finishes before being recorded (same ID)', async () => {
        const sameId = await p.createRichStory({ title: 'Same ID Repeat', lorebook: 'Harbour Lore' });
        const sameDel = await p.post('story-studio/manuscripts/delete', { id: sameId.id });
        const sameItemId = sameDel.json.litterbox.id;
        planOnServer(sameItemId);
        stepOnServer(sameItemId, 1);
        unmarkStep(sameItemId, 0);
        recoverLitterbox({ owner: p.owner, directories: p.directories });
        assert.deepEqual(await p.items(), []);
        assert.deepEqual(listManuscripts(p.directories).map(s => s.id), [sameId.id], 'exact same single story, not a duplicate');
        assert.equal(readManuscript(p.directories, sameId.id).title, 'Same ID Repeat');
        assert.equal(readManuscript(p.directories, sameId.id).chat[0].chat_metadata.world_info, 'Harbour Lore');
        assert.equal(standaloneHasMemories(p.directories, sameId.id), true);
        await p.post('story-studio/manuscripts/delete', { id: sameId.id, disposal: 'for-good' });
    });

    // 3. Restore stops right AFTER the story step with a FRESH ID and its OWN lorebook, BEFORE step 1 is recorded done.
    await t.test('after story step finishes before being recorded (fresh ID and own lorebook)', async () => {
        const clashOrig = await p.createRichStory({ title: 'Own Book Clash' });
        const ownBook = `Chat Book ${clashOrig.id}`;
        fs.writeFileSync(path.join(p.directories.worlds, `${ownBook}.json`), JSON.stringify({
            entries: { '0': { uid: 0, key: ['compass'], content: 'Own lorebook entry.' } },
        }));
        await p.post('story-studio/manuscripts/lorebook', { id: clashOrig.id, from: '', to: ownBook });
        const clashDel = await p.post('story-studio/manuscripts/delete', { id: clashOrig.id });
        const clashItemId = clashDel.json.litterbox.id;

        // Put a different live story into clashOrig.id so restore must choose a fresh id and copy its own lorebook.
        const liveFolder = manuscriptDirectory(p.directories, clashOrig.id);
        fs.mkdirSync(liveFolder, { recursive: true });
        fs.writeFileSync(path.join(liveFolder, MANUSCRIPT_STORY_FILE), [
            JSON.stringify({ chat_metadata: {}, user_name: 'Writer', character_name: 'Story', create_date: '2026-01-01', manuscript: { id: clashOrig.id, title: 'Live Occupant', revision: 'rev-occ' } }),
            JSON.stringify({ is_user: false, is_system: false, name: 'Story', mes: 'Occupant text.' }),
        ].join('\n') + '\n');
        fs.writeFileSync(path.join(liveFolder, 'meta.json'), JSON.stringify({ title: 'Live Occupant', created: 1, updated: 1, words: 2, passages: 1 }));

        const clashPlan = planOnServer(clashItemId);
        stepOnServer(clashItemId, 1);
        const chosenId = readItem(p.directories, clashItemId).manifest.restore.recordId;
        assert.notEqual(chosenId, clashOrig.id);
        const worldsBeforeRepeat = fs.readdirSync(p.directories.worlds).sort();
        unmarkStep(clashItemId, 0);
        // Simulate crash before memory step too: recoverLitterbox replays step 1, then runs sidecar & memory steps.
        recoverLitterbox({ owner: p.owner, directories: p.directories });
        assert.deepEqual(await p.items(), []);
        const allStories = listManuscripts(p.directories);
        assert.equal(allStories.length, 2, 'exactly the occupant plus one restored story, never a second duplicate');
        assert.ok(allStories.some(s => s.id === chosenId && s.title === 'Own Book Clash'));
        assert.deepEqual(fs.readdirSync(p.directories.worlds).sort(), worldsBeforeRepeat, 'no second copied own lorebook');
        const restoredFresh = readManuscript(p.directories, chosenId);
        assert.equal(restoredFresh.chat[0].chat_metadata.world_info, `Chat Book ${chosenId}`);
        assert.equal(standaloneHasMemories(p.directories, chosenId), true);
        assert.equal(readState(p.directories, standaloneLocator(chosenId)).records.length, 1);
        assert.equal(clashPlan.steps.length, 3);
        await p.post('story-studio/manuscripts/delete', { id: chosenId, disposal: 'for-good' });
        await p.post('story-studio/manuscripts/delete', { id: clashOrig.id, disposal: 'for-good' });
    });

    // 4. Restore stops before the memory step (and after sidecar/memory files already landed): finishes cleanly with no 'newer' reports.
    await t.test('before memory step and repeated sidecar/memory steps report no newer', async () => {
        const beforeMem = await p.createRichStory({ title: 'Before Memory Step' });
        const beforeMemDel = await p.post('story-studio/manuscripts/delete', { id: beforeMem.id });
        const beforeMemId = beforeMemDel.json.litterbox.id;
        planOnServer(beforeMemId);
        stepOnServer(beforeMemId, 1);
        stepOnServer(beforeMemId, 2);
        // Also simulate sidecar step repeating after writing its own file.
        unmarkStep(beforeMemId, 1);
        const repeatSidecar = stepOnServer(beforeMemId, 2);
        assert.deepEqual(repeatSidecar.report ?? [], [], 'repeating own sidecar step must not report newer');
        // Now run memory step, unmark it, and run recovery to prove repeating own memory step never reports newer.
        stepOnServer(beforeMemId, 3);
        unmarkStep(beforeMemId, 2);
        recoverLitterbox({ owner: p.owner, directories: p.directories });
        assert.deepEqual(await p.items(), []);
        assert.equal(standaloneHasMemories(p.directories, beforeMem.id), true);
        assert.equal(readState(p.directories, standaloneLocator(beforeMem.id)).records.length, 1);
    });
});

test('errors in sidecar or memory restore steps keep the Litterbox item and a second restore completes it', async t => {
    const p = await prepared(t);

    // 1. Sidecar step fails on first restore attempt -> Litterbox item stays, second restore completes cleanly.
    const sidecarFail = await p.createRichStory({ title: 'Sidecar Fault Story' });
    const sidecarDel = await p.post('story-studio/manuscripts/delete', { id: sidecarFail.id });
    const sidecarItemId = sidecarDel.json.litterbox.id;
    const origOpen = fs.openSync;
    let trippedSidecar = false;
    const mockSidecar = t.mock.method(fs, 'openSync', (target, ...rest) => {
        const text = String(target);
        if (!trippedSidecar && !text.includes(`${path.sep}litterbox${path.sep}`) && text.includes('.story-studio.json')) {
            trippedSidecar = true;
            throw Object.assign(new Error('Simulated sidecar write error'), { code: 'EIO' });
        }
        return origOpen.call(fs, target, ...rest);
    });
    const failed1 = await p.post('litterbox/restore', { id: sidecarItemId });
    mockSidecar.mock.restore();
    assert.equal(trippedSidecar, true);
    assert.notEqual(failed1.status, 200);
    assert.equal(readItem(p.directories, sidecarItemId).manifest.state, 'restoring', 'Litterbox item stays in place after sidecar error');

    const recovered1 = await p.post('litterbox/restore', { id: sidecarItemId });
    assert.equal(recovered1.status, 200);
    assert.deepEqual(await p.items(), []);
    assert.equal(readManuscript(p.directories, sidecarFail.id).title, 'Sidecar Fault Story');
    assert.equal(fs.existsSync(storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: sidecarFail.id })), true);
    assert.equal(standaloneHasMemories(p.directories, sidecarFail.id), true);
    assert.deepEqual(recovered1.json.report ?? [], []);

    // 2. Memory step fails on first restore attempt -> Litterbox item stays, second restore completes cleanly.
    const memFail = await p.createRichStory({ title: 'Memory Fault Story' });
    const memDel = await p.post('story-studio/manuscripts/delete', { id: memFail.id });
    const memItemId = memDel.json.litterbox.id;
    let trippedMem = false;
    const mockMem = t.mock.method(fs, 'openSync', (target, ...rest) => {
        const text = String(target);
        if (!trippedMem && !text.includes(`${path.sep}litterbox${path.sep}`) && text.includes(STANDALONE_ARCHIVE)) {
            trippedMem = true;
            throw Object.assign(new Error('Simulated memory write error'), { code: 'EIO' });
        }
        return origOpen.call(fs, target, ...rest);
    });
    const failed2 = await p.post('litterbox/restore', { id: memItemId });
    mockMem.mock.restore();
    assert.equal(trippedMem, true);
    assert.notEqual(failed2.status, 200);
    assert.equal(readItem(p.directories, memItemId).manifest.state, 'restoring', 'Litterbox item stays in place after memory error');

    const recovered2 = await p.post('litterbox/restore', { id: memItemId });
    assert.equal(recovered2.status, 200);
    assert.deepEqual(await p.items(), []);
    assert.equal(readManuscript(p.directories, memFail.id).title, 'Memory Fault Story');
    assert.equal(standaloneHasMemories(p.directories, memFail.id), true);
    assert.deepEqual(recovered2.json.report ?? [], []);
});

test('restore settles title clashes and ID clashes without overwriting existing stories, memories or own lorebooks', async t => {
    const p = await prepared(t);

    // 1. Title clash: live story holds the same title under a different ID.
    const first = await p.createRichStory({ title: 'Shared Title' });
    const movedFirst = await p.post('story-studio/manuscripts/delete', { id: first.id });
    const liveSameTitle = await p.createRichStory({ title: 'Shared Title', withMemories: false });

    const restoredTitleClash = await p.post('litterbox/restore', { id: movedFirst.json.litterbox.id });
    assert.equal(restoredTitleClash.status, 200);
    assert.equal(restoredTitleClash.json.recordId, first.id);
    assert.equal(restoredTitleClash.json.name, 'Shared Title (restored)');
    assert.equal(restoredTitleClash.json.renamedFrom, 'Shared Title');
    assert.equal(readManuscript(p.directories, liveSameTitle.id).title, 'Shared Title');
    assert.equal(readManuscript(p.directories, first.id).title, 'Shared Title (restored)');

    // 2. ID clash: live folder already occupies the exact same ms_<id> AND has its own memories and Chat Book.
    const ownBook = `Chat Book ${first.id}`;
    fs.writeFileSync(path.join(p.directories.worlds, `${ownBook}.json`), JSON.stringify({
        entries: { '0': { uid: 0, key: ['lantern'], content: 'Original story lore.' } },
    }));
    const relink = await p.post('story-studio/manuscripts/lorebook', { id: first.id, from: '', to: ownBook });
    assert.equal(relink.status, 200);
    const movedForIdClash = await p.post('story-studio/manuscripts/delete', { id: first.id });
    assert.equal(movedForIdClash.status, 200);

    // Recreate a DIFFERENT live story at the exact same ID folder (simulating import or clash).
    const clashFolder = manuscriptDirectory(p.directories, first.id);
    fs.mkdirSync(clashFolder, { recursive: true });
    const occupantHeader = {
        user_name: 'Kris',
        character_name: 'Story',
        create_date: '2026-04-02 @10h 00m 00s',
        chat_metadata: { world_info: ownBook },
        manuscript: { id: first.id, title: 'Occupant Story', revision: 1 },
    };
    const occupantText = `${JSON.stringify(occupantHeader)}\n${JSON.stringify({ name: 'Story', is_user: false, mes: 'Live occupant stays safe.' })}\n`;
    fs.writeFileSync(path.join(clashFolder, MANUSCRIPT_STORY_FILE), occupantText);
    await mutateState(p.directories, standaloneLocator(first.id), state => {
        state.records.push({
            id: 'mem-occupant', kind: 'event', summary: 'Occupant memory stays untouched.', importance: 9, keywords: ['occupant'], createdAt: Date.now(), updatedAt: Date.now(),
        });
    });

    const restoredIdClash = await p.post('litterbox/restore', { id: movedForIdClash.json.litterbox.id });
    assert.equal(restoredIdClash.status, 200);
    const newId = restoredIdClash.json.recordId;
    assert.notEqual(newId, first.id);

    // Occupant story & its memories are completely untouched.
    assert.equal(fs.readFileSync(path.join(clashFolder, MANUSCRIPT_STORY_FILE), 'utf8'), occupantText);
    assert.equal(readState(p.directories, standaloneLocator(first.id)).records[0].id, 'mem-occupant');

    // Restored story got its new ID, copied own lorebook, updated sidecar, and refiled memories.
    const restoredStory = readManuscript(p.directories, newId);
    assert.equal(restoredStory.chat[0].manuscript.id, newId);
    assert.equal(restoredStory.chat[0].chat_metadata.story_mode.cast.story, newId);
    assert.equal(restoredStory.chat[0].chat_metadata.world_info, `Chat Book ${newId}`);
    assert.equal(fs.existsSync(path.join(p.directories.worlds, `Chat Book ${newId}.json`)), true);
    assert.equal(fs.existsSync(path.join(p.directories.worlds, `${ownBook}.json`)), true);

    const newSidecarPath = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: newId });
    assert.equal(JSON.parse(fs.readFileSync(newSidecarPath, 'utf8')).chatId, newId);
    assert.equal(standaloneHasMemories(p.directories, newId), true);
    const refiledMem = readState(p.directories, standaloneLocator(newId));
    assert.equal(refiledMem.locator.chat, newId);
    assert.equal(refiledMem.records.length, 1);
});

test('linked lorebook rename, delete, Litterbox and later restore keep links working', async t => {
    const p = await prepared(t);

    // Case A: Lorebook renamed while story is in Litterbox -> story restores linked to renamed lorebook.
    const sRenamed = await p.createRichStory({ title: 'Renamed Book Story', lorebook: 'Old Lore' });
    const delA = await p.post('story-studio/manuscripts/delete', { id: sRenamed.id });
    assert.equal((await p.post('worldinfo/rename', { oldName: 'Old Lore', newName: 'New Lore', data: { entries: {} } })).status, 200);
    const resA = await p.post('litterbox/restore', { id: delA.json.litterbox.id });
    assert.equal(resA.status, 200);
    assert.equal(readManuscript(p.directories, sRenamed.id).chat[0].chat_metadata.world_info, 'New Lore');

    // Case B: Lorebook deleted for good while story is in Litterbox -> story restores unlinked with report.
    const sGone = await p.createRichStory({ title: 'Gone Book Story', lorebook: 'Doomed Lore' });
    const delB = await p.post('story-studio/manuscripts/delete', { id: sGone.id });
    assert.equal((await p.post('worldinfo/delete', { name: 'Doomed Lore', disposal: 'for-good' })).status, 200);
    const resB = await p.post('litterbox/restore', { id: delB.json.litterbox.id });
    assert.equal(resB.status, 200);
    assert.equal(readManuscript(p.directories, sGone.id).chat[0].chat_metadata.world_info, undefined);
    assert.ok(resB.json.report.some(r => r.code === 'story-lorebook-missing' && r.name === 'Doomed Lore'));

    // Case C: Story deleted, THEN lorebook deleted to Litterbox -> story restores (reports in-litterbox), then restoring lorebook gives linked story to relink!
    const sAfter = await p.createRichStory({ title: 'Book Deleted Later', lorebook: 'Shared Lore C' });
    const delC = await p.post('story-studio/manuscripts/delete', { id: sAfter.id });
    const delBookC = await p.post('worldinfo/delete', { name: 'Shared Lore C' });
    assert.equal(delBookC.status, 200);
    const resC = await p.post('litterbox/restore', { id: delC.json.litterbox.id });
    assert.equal(resC.status, 200);
    assert.equal(readManuscript(p.directories, sAfter.id).chat[0].chat_metadata.world_info, undefined);
    assert.ok(resC.json.report.some(r => r.code === 'story-lorebook-in-litterbox' && r.name === 'Shared Lore C'));

    const resBookC = await p.post('litterbox/restore', { id: delBookC.json.litterbox.id });
    assert.equal(resBookC.status, 200);
    assert.ok(resBookC.json.linked?.lorebookLinks?.stories?.some(s => s.id === sAfter.id), 'lorebook restore carries the restored story to link again');

    // Case D: Lorebook deleted to Litterbox FIRST (and unlinked from story + annotated on lorebook), THEN story deleted -> story restores and lorebook later relinks it!
    const sBefore = await p.createRichStory({ title: 'Book Deleted First', lorebook: 'Shared Lore D' });
    const delBookD = await p.post('worldinfo/delete', { name: 'Shared Lore D' });
    assert.equal(delBookD.status, 200);
    await p.post('litterbox/annotate', {
        id: delBookD.json.litterbox.id,
        linked: { lorebookLinks: { main: [], extra: [], chats: [], conversations: [], stories: [{ id: sBefore.id, title: sBefore.title }] } },
    });
    await p.post('story-studio/manuscripts/lorebook', { id: sBefore.id, from: 'Shared Lore D', to: '' });
    const delD = await p.post('story-studio/manuscripts/delete', { id: sBefore.id });
    assert.equal(delD.status, 200);

    const resD = await p.post('litterbox/restore', { id: delD.json.litterbox.id });
    assert.equal(resD.status, 200);
    assert.ok(resD.json.report.some(r => r.code === 'story-lorebook-in-litterbox' && r.name === 'Shared Lore D'));

    const resBookD = await p.post('litterbox/restore', { id: delBookD.json.litterbox.id });
    assert.equal(resBookD.status, 200);
    assert.ok(resBookD.json.linked?.lorebookLinks?.stories?.some(s => s.id === sBefore.id));

    // Case E: Lorebook deleted to Litterbox, story deleted, lorebook restored FIRST, then story restored -> story links directly!
    const sBookFirst = await p.createRichStory({ title: 'Book Restored First', lorebook: 'Shared Lore E' });
    const delE = await p.post('story-studio/manuscripts/delete', { id: sBookFirst.id });
    const delBookE = await p.post('worldinfo/delete', { name: 'Shared Lore E' });
    assert.equal((await p.post('litterbox/restore', { id: delBookE.json.litterbox.id })).status, 200);
    const resE = await p.post('litterbox/restore', { id: delE.json.litterbox.id });
    assert.equal(resE.status, 200);
    assert.equal(readManuscript(p.directories, sBookFirst.id).chat[0].chat_metadata.world_info, 'Shared Lore E');
});

test('branches and their parent stay linked when either or both are deleted and restored', async t => {
    const p = await prepared(t);
    const parent = await p.createRichStory({ title: 'Main Trunk' });
    const branched = await p.post('story-studio/manuscripts/branch', { id: parent.id, mesId: 1, label: 'Alt Ending' });
    assert.equal(branched.status, 200);
    const branchId = branched.json.story.id;

    // Delete parent -> branch survives -> restore parent -> branch still points at parent.
    const delParent = await p.post('story-studio/manuscripts/delete', { id: parent.id });
    assert.equal(delParent.status, 200);
    assert.equal(listManuscripts(p.directories).map(s => s.id).includes(branchId), true);
    const resParent = await p.post('litterbox/restore', { id: delParent.json.litterbox.id });
    assert.equal(resParent.status, 200);
    let timelines = listManuscriptTimelines(p.directories);
    assert.equal(timelines.find(s => s.id === branchId)?.timeline?.parentChatId, parent.id);

    // Delete branch -> parent survives -> restore branch -> branch still points at parent.
    const delBranch = await p.post('story-studio/manuscripts/delete', { id: branchId });
    assert.equal(delBranch.status, 200);
    const resBranch = await p.post('litterbox/restore', { id: delBranch.json.litterbox.id });
    assert.equal(resBranch.status, 200);
    timelines = listManuscriptTimelines(p.directories);
    assert.equal(timelines.find(s => s.id === branchId)?.timeline?.parentChatId, parent.id);
});

test('memory writes never recreate a deleted story folder, and card/group memory files keep exact names and bytes', async t => {
    const p = await prepared(t);
    const cardLocator = { chat: 'CardChat', avatar: 'Mina.png', group: false };
    const groupLocator = { chat: 'GroupChat', avatar: null, group: true };
    await mutateState(p.directories, cardLocator, state => {
        state.records.push({ id: 'card-m1', kind: 'fact', summary: 'Mina likes tea.', importance: 7, keywords: ['tea'], createdAt: Date.now(), updatedAt: Date.now() });
    });
    await mutateState(p.directories, groupLocator, state => {
        state.records.push({ id: 'group-m1', kind: 'fact', summary: 'The crew met at noon.', importance: 7, keywords: ['crew'], createdAt: Date.now(), updatedAt: Date.now() });
    });
    const mewmoryDir = path.join(p.directories.root, 'mewmory');
    const mewmoryBefore = fileBytes(mewmoryDir);
    assert.ok(Object.keys(mewmoryBefore).length >= 2, 'card and group memory files exist');
    const protectedRoot = roleplayStoreDirectory({ owner: p.owner, directories: p.directories });
    const protectedBefore = fileBytes(protectedRoot);

    const story = await p.createRichStory({ title: 'Memory Guarded Story' });
    const folder = manuscriptDirectory(p.directories, story.id);
    const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(folder), false);
    assert.equal(standaloneHasMemories(p.directories, story.id), false);
    assert.equal(listStories(p.directories).some(s => s.locator?.chat === story.id), false);

    // Attempt memory write against deleted story: must fail 409 and never recreate folder.
    assert.throws(
        () => mutateState(p.directories, standaloneLocator(story.id), state => {
            state.records.push({ id: 'ghost', kind: 'fact', summary: 'Should never save', importance: 5, keywords: [], createdAt: Date.now(), updatedAt: Date.now() });
        }),
        error => error?.status === 409,
    );
    assert.equal(fs.existsSync(folder), false);

    // Card/group memory files and protected roleplay store stay byte-for-byte identical.
    assert.deepEqual(fileBytes(mewmoryDir), mewmoryBefore);
    assert.deepEqual(fileBytes(protectedRoot), protectedBefore);

    // Restore, then delete and purge -> card/group memory files and protected store still untouched.
    const res = await p.post('litterbox/restore', { id: del.json.litterbox.id });
    assert.equal(res.status, 200);
    assert.equal(fs.existsSync(statePath(p.directories, cardLocator)), true);
    assert.equal(fs.existsSync(statePath(p.directories, groupLocator)), true);
    assert.deepEqual(fileBytes(mewmoryDir), mewmoryBefore);
    assert.deepEqual(fileBytes(protectedRoot), protectedBefore);

    const del2 = await p.post('story-studio/manuscripts/delete', { id: story.id });
    await p.post('litterbox/delete', { id: del2.json.litterbox.id });
    assert.deepEqual(fileBytes(mewmoryDir), mewmoryBefore);
    assert.deepEqual(fileBytes(protectedRoot), protectedBefore);
});

test('account backup, full import and selective import keep working with a deleted blank story in the Litterbox', async t => {
    const src = await prepared(t, { owner: 'src-account' });
    const liveStory = await src.createRichStory({ title: 'Live Story', withMemories: true });
    const binnedStory = await src.createRichStory({ title: 'Binned Story', withMemories: true });
    const del = await src.post('story-studio/manuscripts/delete', { id: binnedStory.id });
    assert.equal(del.status, 200);

    // 1. Account backup ZIP captures the live story AND the Litterbox blank story.
    const backupPlan = captureAccountBackup(src.base, src.scope, { handle: src.owner }, { includeSecrets: false });
    assert.ok(backupPlan.files.some(f => f.relative.startsWith(`litterbox/items/${del.json.litterbox.id}/`)), 'backup includes Litterbox story');
    assert.ok(backupPlan.files.some(f => f.relative.startsWith(`story-studio/manuscripts/${liveStory.id}/`)), 'backup includes live story');

    const backup = admitOperation(src.base, src.scope, { key: 'backup-with-story', kind: 'account-backup', input: {}, plan: backupPlan, label: 'Test backup' });
    await runOperation({ ...src.base, job: backup.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(src.base, 'backup-with-story').state, 'completed');
    const output = openSavedBinary(src.base, 'backup-with-story');
    let backupBytes;
    try { backupBytes = fs.readFileSync(output.fd); } finally { fs.closeSync(output.fd); }

    // 2. Full import from the backup ZIP into a fresh account preserves the Litterbox story and allows restoring it.
    const fullDst = await prepared(t, { owner: 'full-import-dst' });
    const fullUploadPath = path.join(fullDst.temp, 'backup-full.zip');
    fs.writeFileSync(fullUploadPath, backupBytes);
    const retainedFull = await retainUploadedArchive(fullDst.base, fullDst.scope, 'full-upload', fullUploadPath);
    const fullInput = { mode: 'zip', inputId: retainedFull.id, content: 'all' };
    const fullPlan = await captureAccountImport(fullDst.base, fullDst.scope, fullInput, { defaults: { directories: [], files: [] } });
    const fullAccepted = admitOperation(fullDst.base, fullDst.scope, {
        key: 'full-import-story', kind: 'account-import', input: fullInput, plan: fullPlan, label: 'Full import', applyTarget: { kind: 'account', id: 'import' },
    });
    finalizeOperation({ ...fullDst.base, job: fullAccepted.job });
    await runOperation({ ...fullDst.base, job: fullAccepted.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(fullDst.base, 'full-import-story').state, 'completed');

    const importedItems = await fullDst.items();
    assert.equal(importedItems.length, 1);
    assert.equal(importedItems[0].kind, 'story');
    assert.equal(importedItems[0].label, 'Binned Story');

    const restoredInDst = await fullDst.post('litterbox/restore', { id: importedItems[0].id });
    assert.equal(restoredInDst.status, 200);
    assert.equal(readManuscript(fullDst.directories, binnedStory.id).title, 'Binned Story');
    assert.equal(standaloneHasMemories(fullDst.directories, binnedStory.id), true);

    // 3. Selective import (content: 'core', parts: ['stories']) imports the live blank story cleanly and skips the Litterbox item.
    const selDst = await prepared(t, { owner: 'selective-import-dst' });
    const selUploadPath = path.join(selDst.temp, 'backup-sel.zip');
    fs.writeFileSync(selUploadPath, backupBytes);
    const retainedSel = await retainUploadedArchive(selDst.base, selDst.scope, 'sel-upload', selUploadPath);
    const selInput = { mode: 'zip', inputId: retainedSel.id, content: 'core', parts: ['stories'] };
    const selPlan = await captureAccountImport(selDst.base, selDst.scope, selInput, { defaults: { directories: [], files: [] } });
    const selAccepted = admitOperation(selDst.base, selDst.scope, {
        key: 'sel-import-story', kind: 'account-import', input: selInput, plan: selPlan, label: 'Selective import', applyTarget: { kind: 'account', id: 'import' },
    });
    finalizeOperation({ ...selDst.base, job: selAccepted.job });
    await runOperation({ ...selDst.base, job: selAccepted.job, signal: new AbortController().signal, progress: async () => {} });
    assert.equal(readOperation(selDst.base, 'sel-import-story').state, 'completed');
    assert.deepEqual(listManuscripts(selDst.directories).map(s => s.title), ['Live Story']);
    assert.deepEqual(await selDst.items(), []);
});

test('review 1: damaged sidecar or memory file does not block story restore (same id and fresh id)', async t => {
    const p = await prepared(t);

    const corruptPayload = (itemId, relPath) => {
        const target = path.join(p.directories.root, 'litterbox', 'items', itemId, 'payload', relPath);
        fs.writeFileSync(target, 'corrupted-side-file-bytes');
    };
    const occupy = id => {
        const dir = manuscriptDirectory(p.directories, id);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, MANUSCRIPT_STORY_FILE), [
            JSON.stringify({ chat_metadata: {}, user_name: 'Writer', character_name: 'Story', create_date: '2026-01-01', manuscript: { id, title: `Occupant ${id}`, revision: 'rev-occ' } }),
            JSON.stringify({ is_user: false, is_system: false, name: 'Story', mes: 'Occupant.' }),
        ].join('\n') + '\n');
        fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title: `Occupant ${id}`, created: 1, updated: 1, words: 1, passages: 1 }));
    };

    // 1a. Same id, damaged sidecar: story still restores and reports file-damaged for story-sidecar.
    await t.test('same id with damaged sidecar', async () => {
        const story = await p.createRichStory({ title: 'Damaged Sidecar Same' });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const item = readItem(p.directories, del.json.litterbox.id);
        const sidecarEntry = item.manifest.files.find(f => f.role === 'story-sidecar');
        corruptPayload(item.id, sidecarEntry.path);
        const res = await p.post('litterbox/restore', { id: item.id });
        assert.equal(res.status, 200);
        assert.equal(res.json.recordId, story.id);
        assert.equal(readManuscript(p.directories, story.id).title, 'Damaged Sidecar Same');
        assert.ok(res.json.report.some(r => r.code === 'file-damaged' && r.role === 'story-sidecar'));
        assert.equal(standaloneHasMemories(p.directories, story.id), true);
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
    });

    // 1b. Same id, damaged memory archive WITH intact guard: guard rescues memories into working archive.
    await t.test('same id with damaged archive and intact guard rescues memories', async () => {
        const story = await p.createRichStory({ title: 'Guard Rescue Same' });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const item = readItem(p.directories, del.json.litterbox.id);
        const archiveEntry = item.manifest.files.find(f => f.role === 'memory-archive');
        corruptPayload(item.id, archiveEntry.path);
        const res = await p.post('litterbox/restore', { id: item.id });
        assert.equal(res.status, 200);
        assert.equal(res.json.recordId, story.id);
        const restoredState = readState(p.directories, standaloneLocator(story.id));
        assert.equal(restoredState.enabled, true, 'intact guard rescues Mewmory into a working state');
        assert.ok(res.json.report.some(r => r.code === 'file-damaged' && r.role === 'memory'), 'damaged archive is never skipped silently');
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
    });

    // 1c. Same id, damaged memory archive AND damaged guard: story restores and reports file-damaged (never silent).
    await t.test('same id with both memory files damaged reports file-damaged', async () => {
        const story = await p.createRichStory({ title: 'Both Memories Damaged Same' });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const item = readItem(p.directories, del.json.litterbox.id);
        for (const f of item.manifest.files.filter(f => f.role === 'memory-archive' || f.role === 'memory-guard')) {
            corruptPayload(item.id, f.path);
        }
        const res = await p.post('litterbox/restore', { id: item.id });
        assert.equal(res.status, 200);
        assert.equal(res.json.recordId, story.id);
        assert.ok(res.json.report.some(r => r.code === 'file-damaged' && r.role === 'memory'));
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
    });

    // 1d. Fresh id, damaged sidecar AND damaged archive WITH intact guard: story restores under fresh id, sidecar reported, guard rescues memories.
    await t.test('fresh id with damaged sidecar and archive rescued by intact guard', async () => {
        const story = await p.createRichStory({ title: 'Guard Rescue Fresh' });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const item = readItem(p.directories, del.json.litterbox.id);
        corruptPayload(item.id, item.manifest.files.find(f => f.role === 'story-sidecar').path);
        corruptPayload(item.id, item.manifest.files.find(f => f.role === 'memory-archive').path);
        occupy(story.id);
        const res = await p.post('litterbox/restore', { id: item.id });
        assert.equal(res.status, 200);
        assert.notEqual(res.json.recordId, story.id);
        assert.ok(res.json.report.some(r => r.code === 'file-damaged' && r.role === 'story-sidecar'));
        assert.ok(res.json.report.some(r => r.code === 'file-damaged' && r.role === 'memory'));
        const restoredState = readState(p.directories, standaloneLocator(res.json.recordId));
        assert.equal(restoredState.enabled, true);
        assert.equal(restoredState.locator.chat, res.json.recordId);
        await p.post('story-studio/manuscripts/delete', { id: res.json.recordId, disposal: 'for-good' });
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
    });

    // 1e. Fresh id, damaged memory archive AND damaged guard: story restores under fresh id and reports file-damaged.
    await t.test('fresh id with both memory files damaged reports file-damaged', async () => {
        const story = await p.createRichStory({ title: 'Both Memories Damaged Fresh' });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const item = readItem(p.directories, del.json.litterbox.id);
        for (const f of item.manifest.files.filter(f => f.role === 'memory-archive' || f.role === 'memory-guard')) {
            corruptPayload(item.id, f.path);
        }
        occupy(story.id);
        const res = await p.post('litterbox/restore', { id: item.id });
        assert.equal(res.status, 200);
        assert.notEqual(res.json.recordId, story.id);
        assert.ok(res.json.report.some(r => r.code === 'file-damaged' && r.role === 'memory'));
        await p.post('story-studio/manuscripts/delete', { id: res.json.recordId, disposal: 'for-good' });
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
    });
});

test('review 2: unreadable manuscript.jsonl, meta.json or sidecar falls back to previous file and restores without JSON.parse error', async t => {
    const p = await prepared(t);
    fs.writeFileSync(path.join(p.directories.worlds, 'Harbour Lore.json'), JSON.stringify({ entries: {} }));
    const story = await p.createRichStory({ title: 'Recovered From Previous', lorebook: 'Harbour Lore', withMemories: false });
    const folder = manuscriptDirectory(p.directories, story.id);
    const sidecarPath = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: story.id });

    // Save a second time so manuscript.previous.jsonl carries the full valid header + lorebook.
    const validPrevious = fs.readFileSync(path.join(folder, MANUSCRIPT_STORY_FILE), 'utf8');
    fs.writeFileSync(path.join(folder, MANUSCRIPT_PREVIOUS_FILE), validPrevious);
    // Corrupt manuscript.jsonl, meta.json, and sidecar before deleting.
    fs.writeFileSync(path.join(folder, MANUSCRIPT_STORY_FILE), '{not-valid-json\n');
    fs.writeFileSync(path.join(folder, 'meta.json'), '{broken-meta');
    fs.writeFileSync(sidecarPath, '{broken-sidecar');

    const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
    assert.equal(del.status, 200);
    const item = readItem(p.directories, del.json.litterbox.id);
    assert.equal(item.manifest.label, 'Recovered From Previous', 'label falls back to manuscript.previous.jsonl');
    assert.equal(item.manifest.linked?.storyLorebook?.current, 'Harbour Lore', 'lorebook link falls back to manuscript.previous.jsonl');

    // Force BOTH id clash and title clash so restore must rewrite jsonl, meta.json, and sidecar.
    const blocker = await p.createRichStory({ title: 'Recovered From Previous', withMemories: false });
    const occDir = manuscriptDirectory(p.directories, story.id);
    fs.mkdirSync(occDir, { recursive: true });
    fs.writeFileSync(path.join(occDir, MANUSCRIPT_STORY_FILE), [
        JSON.stringify({ chat_metadata: {}, user_name: 'Writer', character_name: 'Story', create_date: '2026-01-01', manuscript: { id: story.id, title: 'ID Blocker', revision: 'rev-occ' } }),
        JSON.stringify({ is_user: false, is_system: false, name: 'Story', mes: 'Occ.' }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(occDir, 'meta.json'), JSON.stringify({ title: 'ID Blocker', created: 1, updated: 1, words: 1, passages: 1 }));

    const res = await p.post('litterbox/restore', { id: item.id });
    assert.equal(res.status, 200);
    assert.notEqual(res.json.recordId, story.id);
    assert.equal(res.json.name, 'Recovered From Previous (restored)');
    const restoredFolder = manuscriptDirectory(p.directories, res.json.recordId);
    assert.equal(fs.readFileSync(path.join(restoredFolder, MANUSCRIPT_STORY_FILE), 'utf8'), '{not-valid-json\n');
    assert.equal(fs.readFileSync(path.join(restoredFolder, 'meta.json'), 'utf8'), '{broken-meta');
    assert.equal(fs.readFileSync(storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: res.json.recordId }), 'utf8'), '{broken-sidecar');
    const prevHeader = JSON.parse(fs.readFileSync(path.join(restoredFolder, MANUSCRIPT_PREVIOUS_FILE), 'utf8').split('\n')[0]);
    assert.equal(prevHeader.manuscript.id, res.json.recordId);
    assert.equal(prevHeader.manuscript.title, 'Recovered From Previous (restored)');
    assert.equal(prevHeader.chat_metadata.world_info, 'Harbour Lore');
    assert.ok(blocker.id);
});

test('review 3: error after rename (lorebook note or fsync failure) cleans up so next restore makes one story and one lorebook', async t => {
    const p = await prepared(t);

    // 3a. Lorebook still in Litterbox: fail once when writing the lorebook's manifest note after story folder rename.
    await t.test('lorebook note failure after rename cleans up folder so next restore makes one story', async () => {
        const bookName = 'Note Failure Book';
        fs.writeFileSync(path.join(p.directories.worlds, `${bookName}.json`), JSON.stringify({ entries: {} }));
        const story = await p.createRichStory({ title: 'Note Failure Story', lorebook: bookName, withMemories: false });
        const bookDel = await p.post('worldinfo/delete', { name: bookName });
        assert.equal(bookDel.status, 200);
        const bookItemId = bookDel.json.litterbox.id;
        await p.post('litterbox/annotate', { id: bookItemId, linked: { lorebookLinks: { stories: [{ id: story.id, title: story.title }] } } });
        await p.post('story-studio/manuscripts/lorebook', { id: story.id, from: bookName, to: '' });

        const storyDel = await p.post('story-studio/manuscripts/delete', { id: story.id });
        assert.equal(storyDel.status, 200);
        const storyItemId = storyDel.json.litterbox.id;

        const bookManifestPath = path.join(p.directories.root, 'litterbox', 'items', bookItemId, 'manifest.json');
        const realRename = fs.renameSync;
        let failedOnce = false;
        const mockRename = t.mock.method(fs, 'renameSync', (from, to) => {
            if (!failedOnce && path.resolve(String(to)) === path.resolve(bookManifestPath)) {
                failedOnce = true;
                throw Object.assign(new Error('Simulated lorebook note write failure'), { code: 'EIO' });
            }
            return realRename.call(fs, from, to);
        });
        const firstTry = await p.post('litterbox/restore', { id: storyItemId });
        mockRename.mock.restore();
        assert.equal(failedOnce, true);
        assert.notEqual(firstTry.status, 200);
        assert.equal(listManuscripts(p.directories).length, 0, 'failed attempt must not leave story folder behind');

        const secondTry = await p.post('litterbox/restore', { id: storyItemId });
        assert.equal(secondTry.status, 200);
        assert.equal(secondTry.json.recordId, story.id);
        assert.equal(listManuscripts(p.directories).length, 1, 'exactly one story after retry');
        const bookAfter = readItem(p.directories, bookItemId);
        assert.deepEqual(bookAfter.manifest.linked.lorebookLinks.stories, [{ id: story.id, title: 'Note Failure Story' }]);
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
        await p.post('litterbox/delete', { id: bookItemId });
    });

    // 3b. Fresh id + own lorebook: fsyncDirectorySync throws once right after rename -> cleans up BOTH folder AND copied own lorebook.
    await t.test('fsync error after rename cleans up folder and copied own lorebook', async () => {
        const story = await p.createRichStory({ title: 'Fsync Failure Own Book', withMemories: false });
        const ownBook = `Chat Book ${story.id}`;
        fs.writeFileSync(path.join(p.directories.worlds, `${ownBook}.json`), JSON.stringify({ entries: { '0': { uid: 0, key: ['k'], content: 'v' } } }));
        await p.post('story-studio/manuscripts/lorebook', { id: story.id, from: '', to: ownBook });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const itemId = del.json.litterbox.id;

        const occDir = manuscriptDirectory(p.directories, story.id);
        fs.mkdirSync(occDir, { recursive: true });
        fs.writeFileSync(path.join(occDir, MANUSCRIPT_STORY_FILE), [
            JSON.stringify({ chat_metadata: {}, user_name: 'Writer', character_name: 'Story', create_date: '2026-01-01', manuscript: { id: story.id, title: 'Occupant', revision: 'rev-o' } }),
            JSON.stringify({ is_user: false, is_system: false, name: 'Story', mes: 'Occ.' }),
        ].join('\n') + '\n');
        fs.writeFileSync(path.join(occDir, 'meta.json'), JSON.stringify({ title: 'Occupant', created: 1, updated: 1, words: 1, passages: 1 }));

        const manuscriptsDir = path.resolve(p.directories.root, 'story-studio', 'manuscripts');
        const worldsBefore = fs.readdirSync(p.directories.worlds).sort();
        const realOpen = fs.openSync;
        let failedFsync = false;
        const mockOpen = t.mock.method(fs, 'openSync', (target, ...args) => {
            if (!failedFsync && path.resolve(String(target)) === manuscriptsDir && listManuscripts(p.directories).length > 1) {
                failedFsync = true;
                throw Object.assign(new Error('Simulated fsync failure after rename'), { code: 'EIO' });
            }
            return realOpen.call(fs, target, ...args);
        });
        const firstTry = await p.post('litterbox/restore', { id: itemId });
        mockOpen.mock.restore();
        assert.equal(failedFsync, true);
        assert.notEqual(firstTry.status, 200);
        assert.equal(listManuscripts(p.directories).length, 1, 'only occupant remains after failed rename post-step');
        assert.deepEqual(fs.readdirSync(p.directories.worlds).sort(), worldsBefore, 'copied own lorebook cleaned up on post-rename error');

        const secondTry = await p.post('litterbox/restore', { id: itemId });
        assert.equal(secondTry.status, 200);
        assert.equal(listManuscripts(p.directories).length, 2, 'occupant plus exactly one restored story');
        const extraBooks = fs.readdirSync(p.directories.worlds).filter(name => !worldsBefore.includes(name));
        assert.deepEqual(extraBooks, [`Chat Book ${secondTry.json.recordId}.json`], 'exactly one copied own lorebook');
    });
});

test('review 4: copied own lorebook never leaks on crash before save, title clash, or error after reuse', async t => {
    const p = await prepared(t);
    const { beginRestoreLocked, readItem: readLBItem, releaseItem } = await import('../src/litterbox/store.js');
    const { withRoleplayAccount } = await import('../src/roleplay-store.js');

    const occupy = (id, title = 'Occupant') => {
        const dir = manuscriptDirectory(p.directories, id);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, MANUSCRIPT_STORY_FILE), [
            JSON.stringify({ chat_metadata: {}, user_name: 'Writer', character_name: 'Story', create_date: '2026-01-01', manuscript: { id, title, revision: 'rev-occ' } }),
            JSON.stringify({ is_user: false, is_system: false, name: 'Story', mes: 'Occ.' }),
        ].join('\n') + '\n');
        fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ title, created: 1, updated: 1, words: 1, passages: 1 }));
    };
    const planOnServer = itemId => withRoleplayAccount(p.base, null, lease => {
        const item = readLBItem(p.directories, itemId);
        try {
            const plan = LITTERBOX_KIND_HOOKS.story.planRestoreLocked(lease, item, {});
            beginRestoreLocked(lease, itemId, plan.steps, plan);
            return plan;
        } finally { releaseItem(item); }
    });
    const stepOnServer = (itemId, n) => withRoleplayAccount(p.base, null, lease => {
        const item = readLBItem(p.directories, itemId);
        try {
            return LITTERBOX_KIND_HOOKS.story.runRestoreStepLocked(lease, item, item.manifest.restore.steps[n - 1]);
        } finally { releaseItem(item); }
    });

    // 4a. Crash between copyStoryLorebook and saveRestorePlanLocked: existing identical Chat Book <recordId>.json is reused, not duplicated.
    await t.test('reuses identical own lorebook left by crash before saveRestorePlanLocked', async () => {
        const story = await p.createRichStory({ title: 'Pre-Save Crash Book', withMemories: false });
        const ownBook = `Chat Book ${story.id}`;
        const bookContent = JSON.stringify({ entries: { '0': { uid: 0, key: ['anchor'], content: 'Unique own book.' } } });
        fs.writeFileSync(path.join(p.directories.worlds, `${ownBook}.json`), bookContent);
        await p.post('story-studio/manuscripts/lorebook', { id: story.id, from: '', to: ownBook });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const itemId = del.json.litterbox.id;
        occupy(story.id);

        const plan = planOnServer(itemId);
        const expectedCopy = `Chat Book ${plan.recordId}.json`;
        // Simulate copyStoryLorebook having completed right before a crash prior to saveRestorePlanLocked.
        fs.writeFileSync(path.join(p.directories.worlds, expectedCopy), bookContent);
        const worldsBefore = fs.readdirSync(p.directories.worlds).sort();

        recoverLitterbox({ owner: p.owner, directories: p.directories });
        assert.deepEqual(await p.items(), []);
        assert.deepEqual(fs.readdirSync(p.directories.worlds).sort(), worldsBefore, 'no second Chat Book <id> 2.json created');
        assert.equal(readManuscript(p.directories, plan.recordId).chat[0].chat_metadata.world_info, `Chat Book ${plan.recordId}`);
        await p.post('story-studio/manuscripts/delete', { id: plan.recordId, disposal: 'for-good' });
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
        fs.rmSync(path.join(p.directories.worlds, expectedCopy), { force: true });
        fs.rmSync(path.join(p.directories.worlds, `${ownBook}.json`), { force: true });
    });

    // 4b. Title clash after storyPlan already copied own lorebook: keeps and reuses that single copy, never orphans a second copy.
    await t.test('title clash on repeat keeps copied own lorebook instead of making a second one', async () => {
        const story = await p.createRichStory({ title: 'Title Clash Own Book', withMemories: false });
        const ownBook = `Chat Book ${story.id}`;
        const bookContent = JSON.stringify({ entries: { '0': { uid: 0, key: ['bell'], content: 'Bell tower.' } } });
        fs.writeFileSync(path.join(p.directories.worlds, `${ownBook}.json`), bookContent);
        await p.post('story-studio/manuscripts/lorebook', { id: story.id, from: '', to: ownBook });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const itemId = del.json.litterbox.id;
        occupy(story.id, 'Occupant A');

        const plan = planOnServer(itemId);
        stepOnServer(itemId, 1);
        // Simulate crash before rename took effect, while storyPlan (with copiedLorebook) was already saved, and another story took the title meanwhile.
        fs.rmSync(manuscriptDirectory(p.directories, plan.recordId), { recursive: true, force: true });
        const rival = await p.createRichStory({ title: 'Title Clash Own Book', withMemories: false });
        const worldsBefore = fs.readdirSync(p.directories.worlds).sort();

        recoverLitterbox({ owner: p.owner, directories: p.directories });
        assert.deepEqual(await p.items(), []);
        assert.deepEqual(fs.readdirSync(p.directories.worlds).sort(), worldsBefore, 'no second copied own lorebook after title clash');
        const restored = readManuscript(p.directories, plan.recordId);
        assert.equal(restored.title, 'Title Clash Own Book (restored)');
        assert.equal(restored.chat[0].chat_metadata.world_info, `Chat Book ${plan.recordId}`);
        await p.post('story-studio/manuscripts/delete', { id: plan.recordId, disposal: 'for-good' });
        await p.post('story-studio/manuscripts/delete', { id: rival.id, disposal: 'for-good' });
        await p.post('story-studio/manuscripts/delete', { id: story.id, disposal: 'for-good' });
        fs.rmSync(path.join(p.directories.worlds, `Chat Book ${plan.recordId}.json`), { force: true });
        fs.rmSync(path.join(p.directories.worlds, `${ownBook}.json`), { force: true });
    });

    // 4c. Error after reusing an earlier copied own lorebook cleans up that reused copy too.
    await t.test('error after reusing an earlier copied own lorebook removes that copy', async () => {
        const story = await p.createRichStory({ title: 'Reuse Error Own Book', withMemories: false });
        const ownBook = `Chat Book ${story.id}`;
        const bookContent = JSON.stringify({ entries: { '0': { uid: 0, key: ['oak'], content: 'Oak tree.' } } });
        fs.writeFileSync(path.join(p.directories.worlds, `${ownBook}.json`), bookContent);
        await p.post('story-studio/manuscripts/lorebook', { id: story.id, from: '', to: ownBook });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const itemId = del.json.litterbox.id;
        occupy(story.id, 'Occupant B');

        const plan = planOnServer(itemId);
        stepOnServer(itemId, 1);
        const copiedPath = path.join(p.directories.worlds, `Chat Book ${plan.recordId}.json`);
        assert.equal(fs.existsSync(copiedPath), true);
        // Remove the placed folder so step 1 reuses the saved copiedLorebook, then make folder rename fail.
        fs.rmSync(manuscriptDirectory(p.directories, plan.recordId), { recursive: true, force: true });
        const finalFolder = path.resolve(manuscriptDirectory(p.directories, plan.recordId));
        const realRename = fs.renameSync;
        const mockRename = t.mock.method(fs, 'renameSync', (from, to) => {
            if (path.resolve(String(to)) === finalFolder) {
                throw Object.assign(new Error('Simulated rename failure after reusing lorebook'), { code: 'EIO' });
            }
            return realRename.call(fs, from, to);
        });
        const failRes = await p.post('litterbox/restore', { id: itemId });
        mockRename.mock.restore();
        assert.notEqual(failRes.status, 200);
        assert.equal(fs.existsSync(copiedPath), false, 'reused copied own lorebook must be cleaned up on error');
    });
});

test('review 5: guard with no archive restored under a fresh id refiles into a working archive', async t => {
    const p = await prepared(t);
    const story = await p.createRichStory({ title: 'Guard Only Fresh' });
    const folder = manuscriptDirectory(p.directories, story.id);
    // Remove mewmory.json leaving only mewmory.recovery.json before deleting to Litterbox.
    assert.equal(fs.existsSync(path.join(folder, STANDALONE_RECOVERY)), true);
    fs.rmSync(path.join(folder, STANDALONE_ARCHIVE), { force: true });

    const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
    assert.equal(del.status, 200);

    // Occupy original id so restore chooses a fresh id.
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, MANUSCRIPT_STORY_FILE), [
        JSON.stringify({ chat_metadata: {}, user_name: 'Writer', character_name: 'Story', create_date: '2026-01-01', manuscript: { id: story.id, title: 'Occupant', revision: 'rev-occ' } }),
        JSON.stringify({ is_user: false, is_system: false, name: 'Story', mes: 'Occ.' }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(folder, 'meta.json'), JSON.stringify({ title: 'Occupant', created: 1, updated: 1, words: 1, passages: 1 }));

    const res = await p.post('litterbox/restore', { id: del.json.litterbox.id });
    assert.equal(res.status, 200);
    const newId = res.json.recordId;
    assert.notEqual(newId, story.id);
    const restoredFolder = manuscriptDirectory(p.directories, newId);
    assert.equal(fs.existsSync(path.join(restoredFolder, STANDALONE_ARCHIVE)), true, 'working mewmory.json archive created');
    assert.equal(fs.existsSync(path.join(restoredFolder, STANDALONE_RECOVERY)), true, 'mewmory.recovery.json guard created');
    const state = readState(p.directories, standaloneLocator(newId));
    assert.equal(state.enabled, true);
    assert.equal(state.locator.chat, newId);
    await mutateState(p.directories, standaloneLocator(newId), draft => {
        draft.records.push({
            id: 'after-guard-restore', kind: 'event', summary: 'Mewmory works after guard-only fresh-id restore.', importance: 7, keywords: ['guard'], createdAt: Date.now(), updatedAt: Date.now(),
        });
    });
    assert.equal(readState(p.directories, standaloneLocator(newId)).records.length, 1);
});

test('review 6: freeStoryId avoids existing sidecars, roleplayError keeps code/status order, and freeStoryTitle preserves emoji', async t => {
    const p = await prepared(t);

    // 6a. Pre-existing sidecar at origId (with no story folder) forces fresh id and stays untouched.
    await t.test('freeStoryId avoids an id whose sidecar file already exists', async () => {
        const story = await p.createRichStory({ title: 'Sidecar Clash Story', withMemories: false });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const sidecarPath = storyStudioSidecarPath(p.directories, { scope: 'standalone', chatId: story.id });
        fs.mkdirSync(path.dirname(sidecarPath), { recursive: true });
        fs.writeFileSync(sidecarPath, '{"foreign":"sidecar"}');

        const res = await p.post('litterbox/restore', { id: del.json.litterbox.id });
        assert.equal(res.status, 200);
        assert.notEqual(res.json.recordId, story.id, 'must not reuse id whose sidecar already exists');
        assert.equal(fs.readFileSync(sidecarPath, 'utf8'), '{"foreign":"sidecar"}', 'existing sidecar must stay untouched');
    });

    // 6b. freeStoryTitle cuts by codepoint (Array.from) so emoji are never split into lone surrogates.
    await t.test('freeStoryTitle never splits an emoji across UTF-16 boundary', async () => {
        // 188 ASCII + 12 emoji = 200 codepoints (212 UTF-16 code units). Subtracting ' (restored)' (11) lands on 189th char (inside emoji).
        const emojiTitle = `${'a'.repeat(188)}${'🐱'.repeat(12)}`;
        const story = await p.createRichStory({ title: emojiTitle, withMemories: false });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const live = await p.createRichStory({ title: emojiTitle, withMemories: false });

        const res = await p.post('litterbox/restore', { id: del.json.litterbox.id });
        assert.equal(res.status, 200);
        assert.equal(res.json.name.isWellFormed(), true, 'restored title must not contain split UTF-16 surrogate');
        assert.ok(Array.from(res.json.name).length <= 200);
        assert.ok(live.id);
    });

    // 6c. roleplayError argument order (code string, message string, numeric status).
    await t.test('roleplayError uses (code, message, status) order when freeStoryId runs out of ids', async () => {
        const story = await p.createRichStory({ title: 'Exhausted Id Story', withMemories: false });
        const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
        const itemId = del.json.litterbox.id;
        const occDir = manuscriptDirectory(p.directories, story.id);
        fs.mkdirSync(occDir, { recursive: true });
        fs.writeFileSync(path.join(occDir, MANUSCRIPT_STORY_FILE), [
            JSON.stringify({ chat_metadata: {}, user_name: 'W', character_name: 'S', create_date: '2026-01-01', manuscript: { id: story.id, title: 'Occupant', revision: 'r1' } }),
            JSON.stringify({ is_user: false, is_system: false, name: 'S', mes: 'hi' }),
        ].join('\n') + '\n');
        fs.writeFileSync(path.join(occDir, 'meta.json'), JSON.stringify({ title: 'Occupant', created: 1, updated: 1, words: 1, passages: 1 }));

        const fixedBytes = Buffer.from(story.id.slice(3), 'hex');
        const mockRand = t.mock.method(crypto, 'randomBytes', () => fixedBytes);
        try {
            const res = await p.post('litterbox/restore', { id: itemId });
            assert.equal(res.status, 409);
            assert.equal(res.json.code, 'LITTERBOX_INVALID');
        } finally {
            mockRand.mock.restore();
        }
    });
});

test('review 7: temporary folder writes flush story files durably before rename', async t => {
    const p = await prepared(t);
    const story = await p.createRichStory({ title: 'Durable Write Story', withMemories: false });
    const del = await p.post('story-studio/manuscripts/delete', { id: story.id });
    const itemId = del.json.litterbox.id;
    const tempPrefix = path.resolve(p.directories.root, 'story-studio', 'manuscripts', `.restoring-${itemId}`) + path.sep;

    const realOpen = fs.openSync;
    const realClose = fs.closeSync;
    const realFsync = fs.fsyncSync;
    const trackedFds = new Map();
    const syncedTempPaths = [];
    const mockOpen = t.mock.method(fs, 'openSync', (target, ...args) => {
        const fd = realOpen.call(fs, target, ...args);
        const resolved = path.resolve(String(target));
        if (resolved.startsWith(tempPrefix)) trackedFds.set(fd, resolved);
        return fd;
    });
    const mockClose = t.mock.method(fs, 'closeSync', fd => {
        trackedFds.delete(fd);
        return realClose.call(fs, fd);
    });
    const mockFsync = t.mock.method(fs, 'fsyncSync', fd => {
        if (trackedFds.has(fd)) syncedTempPaths.push(trackedFds.get(fd));
        return realFsync.call(fs, fd);
    });
    const res = await p.post('litterbox/restore', { id: itemId });
    mockOpen.mock.restore();
    mockClose.mock.restore();
    mockFsync.mock.restore();
    assert.equal(res.status, 200);
    assert.ok(syncedTempPaths.length >= 3, `expected durable fsync on each story file inside temp folder, got ${syncedTempPaths.length}`);
});
