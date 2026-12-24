import assert from 'node:assert/strict';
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
    const origRename = fs.renameSync;
    let trippedSidecar = false;
    const mockSidecar = t.mock.method(fs, 'renameSync', (src, dest, ...rest) => {
        if (!trippedSidecar && String(dest).endsWith('.story-studio.json')) {
            trippedSidecar = true;
            throw Object.assign(new Error('Simulated sidecar write error'), { code: 'EIO' });
        }
        return origRename.call(fs, src, dest, ...rest);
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
    const mockMem = t.mock.method(fs, 'renameSync', (src, dest, ...rest) => {
        if (!trippedMem && String(dest).endsWith(STANDALONE_ARCHIVE)) {
            trippedMem = true;
            throw Object.assign(new Error('Simulated memory write error'), { code: 'EIO' });
        }
        return origRename.call(fs, src, dest, ...rest);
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
