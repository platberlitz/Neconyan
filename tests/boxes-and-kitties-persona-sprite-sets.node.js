import '../src/fetch-patch.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { setConfigFilePath } from '../src/util.js';
import { Jimp } from '../src/jimp.js';
import {
    beginCampaign,
    listPersonasFor,
    rememberDirectories,
    testing,
    workshopClear,
    workshopLibrary,
    workshopRoster,
    workshopUpload,
} from '../src/boxes-and-kitties/service.js';
import {
    libraryKey,
    mergePersonaSets,
    personaNoteOutfit,
    readLibrary,
    resolvePersonaSprites,
    targetLibraryKey,
} from '../src/boxes-and-kitties/art/library.js';
import { readAssetManifest } from '../src/boxes-and-kitties/art/store.js';
import { loadCampaign, readPersona } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignDir, featureRoot } from '../src/boxes-and-kitties/store/paths.js';
import { SCHEMAS } from '../src/endpoints/boxes-and-kitties.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));

async function png(colour, size = 16) {
    const image = new Jimp({ width: size, height: size, color: colour });
    return Buffer.from(await image.getBuffer('image/png'));
}

const dataUrl = bytes => `data:image/png;base64,${bytes.toString('base64')}`;

async function setup(t) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'neconyan-bk-sprite-sets-'));
    const accountRoot = path.join(base, 'default-user');
    const avatars = path.join(accountRoot, 'User Avatars');
    const userImages = path.join(accountRoot, 'user', 'images');
    fs.mkdirSync(avatars, { recursive: true });
    fs.mkdirSync(userImages, { recursive: true });
    const directories = { root: accountRoot, avatars, userImages };
    fs.writeFileSync(path.join(avatars, 'wren.png'), await png(0xff0000ff));
    const settings = {
        user_avatar: 'wren.png',
        power_user: {
            personas: { 'wren.png': 'Wren Hollow' },
            persona_descriptions: {
                'wren.png': {
                    description: 'Wren is a quiet archivist who reads old maps by candlelight.',
                    appendices: [
                        { id: 'blade', name: 'Duelling days', description: 'Wren once fought duels with a sword and a shield.' },
                        { id: 'catboy', name: 'Catboy', description: 'Wren wakes up with ears and a tail and leans into it.' },
                    ],
                    activeAppendices: [],
                },
            },
        },
    };
    fs.writeFileSync(path.join(accountRoot, 'settings.json'), JSON.stringify(settings, null, 4));
    rememberDirectories(accountRoot, directories);
    t.after(async () => {
        await testing.idle();
        testing.restart();
        fs.rmSync(base, { recursive: true, force: true });
    });
    return {
        accountRoot,
        directories,
        root: featureRoot(accountRoot),
        images: {
            plain: dataUrl(await png(0x2040a0ff)),
            plainPleased: dataUrl(await png(0x30c050ff)),
            catboy: dataUrl(await png(0xe08020ff)),
            catboyGrim: dataUrl(await png(0x802080ff)),
        },
    };
}

const BEGIN = {
    scenarioId: 'the-lantern-below',
    tier: 'housecat',
    length: 'short',
    character: { name: 'Placeholder', archetype: 'scholar' },
    accept: true,
};

const persona = (extra = {}) => ({ kind: 'persona', owner: 'wren.png', name: 'Wren Hollow', ...extra });
const catboy = persona({ noteId: 'catboy', noteName: 'Catboy' });
const PC_ROW = { base: 'pc', name: 'Wren Hollow', lib: { kind: 'persona', owner: 'wren.png' } };

async function upload(accountRoot, target, expression, data) {
    return workshopUpload(accountRoot, { target, expression, data, cutout: false });
}

async function begin(accountRoot, personaChoice) {
    const begun = await beginCampaign(accountRoot, { ...BEGIN, persona: { id: 'wren.png', ...personaChoice } });
    assert.equal(begun.status, 201);
    await testing.idle();
    return begun.body.campaignId;
}

function pcFaces(root, campaignId) {
    const assigned = loadCampaign(root, campaignId).state?.assets ?? {};
    const items = readAssetManifest(campaignDir(root, campaignId)).items;
    const sha = slot => (assigned[slot]?.assetId ? items[assigned[slot].assetId]?.sha256 ?? 'missing' : null);
    return { neutral: sha('pc:neutral'), pleased: sha('pc:pleased'), grim: sha('pc:grim') };
}

test('note sprite sets get their own versioned key and the Default key stays byte-for-byte', () => {
    assert.equal(libraryKey('persona', 'wren.png'), libraryKey('persona', 'wren.png', ''));
    assert.equal(targetLibraryKey({ kind: 'persona', owner: 'wren.png' }), libraryKey('persona', 'wren.png'));
    const outfit = personaNoteOutfit('wren.png', 'catboy');
    assert.match(outfit, /^note-[0-9a-f]{32}$/);
    assert.equal(personaNoteOutfit('wren.png', 'catboy'), outfit, 'stable across calls');
    assert.notEqual(personaNoteOutfit('wren.pn', 'gcatboy'), outfit, 'length-delimited, so ids cannot slide into each other');
    assert.notEqual(personaNoteOutfit('ash.png', 'catboy'), outfit, 'a note id is scoped to its persona');
    assert.equal(targetLibraryKey({ kind: 'persona', owner: 'wren.png', noteId: 'catboy' }), libraryKey('persona', 'wren.png', outfit));
    assert.notEqual(targetLibraryKey({ kind: 'persona', owner: 'wren.png', noteId: 'catboy' }), libraryKey('persona', 'wren.png'));
});

test('resolution picks the first selected note with a set and falls back per expression to Default', () => {
    const face = assetId => ({ assetId, width: 1, height: 1, sha256: assetId, source: 'upload', createdAt: 'x' });
    const sets = {
        [libraryKey('persona', 'wren.png')]: { name: 'Wren', faces: { neutral: face('d-neutral'), pleased: face('d-pleased') } },
        [libraryKey('persona', 'wren.png', personaNoteOutfit('wren.png', 'catboy'))]: { name: 'Catboy', faces: { grim: face('c-grim'), neutral: face('c-neutral') } },
    };
    const notes = [{ id: 'blade', name: 'Duelling days' }, { id: 'catboy', name: 'Catboy' }];
    const auto = resolvePersonaSprites(sets, 'wren.png', notes, { mode: 'auto' });
    assert.equal(auto.mode, 'auto');
    assert.equal(auto.noteId, 'catboy', 'blade has no set, so auto moves on to the next selected note');
    assert.equal(auto.label, 'Catboy');
    assert.equal(auto.set.faces.neutral.assetId, 'c-neutral');
    assert.equal(auto.set.faces.grim.assetId, 'c-grim');
    assert.equal(auto.set.faces.pleased.assetId, 'd-pleased', 'a face the note set lacks comes from Default');
    assert.equal(auto.sources.pleased, 'default');
    assert.equal(auto.sources.grim, 'note');

    const forced = resolvePersonaSprites(sets, 'wren.png', notes, { mode: 'default' });
    assert.equal(forced.label, 'Default');
    assert.equal(forced.noteId, '');
    assert.equal(forced.set.faces.neutral.assetId, 'd-neutral');
    assert.equal(forced.set.faces.grim, undefined, 'Default never borrows a note face');

    const none = resolvePersonaSprites(sets, 'wren.png', [{ id: 'blade', name: 'Duelling days' }], { mode: 'auto' });
    assert.equal(none.label, 'Default', 'auto with no note set uses Default');

    const merged = mergePersonaSets(sets[libraryKey('persona', 'wren.png')], null);
    assert.deepEqual(Object.keys(merged.set.faces).sort(), ['neutral', 'pleased']);
});

test('the endpoint schemas accept sprite choices and reject bad ones', () => {
    const workshop = SCHEMAS.workshop;
    assert.doesNotThrow(() => workshop({ campaignId: 'c1', target: {}, action: 'use', spriteChoice: { mode: 'note', noteId: 'catboy' } }));
    assert.doesNotThrow(() => workshop({ campaignId: 'c1', target: {}, action: 'use', spriteChoice: { mode: 'auto' } }));
    for (const bad of [{ mode: 'note' }, { mode: 'auto', noteId: 'x' }, { mode: 'wild' }, { mode: 'note', noteId: 'x', extra: 1 }, 'auto']) {
        assert.throws(() => workshop({ campaignId: 'c1', target: {}, action: 'use', spriteChoice: bad }), error => error.code === 'bad_sprite_set');
    }
});

test('Workshop keeps a separate note sprite set and Setup counts it', async t => {
    const { accountRoot, directories, root, images } = await setup(t);
    await upload(accountRoot, persona(), 'neutral', images.plain);
    await upload(accountRoot, catboy, 'grim', images.catboyGrim);

    const library = readLibrary(root);
    const noteSet = library.sets[targetLibraryKey(catboy)];
    assert.ok(noteSet, 'the note set is its own Library entry');
    assert.deepEqual(noteSet.variant, { kind: 'note', noteId: 'catboy', label: 'Catboy' });
    assert.deepEqual(Object.keys(noteSet.faces), ['grim']);
    assert.deepEqual(Object.keys(library.sets[libraryKey('persona', 'wren.png')].faces), ['neutral'], 'Default keeps only its own faces');

    const roster = await workshopRoster(accountRoot, {});
    const row = roster.groups.flatMap(group => group.people).find(person => person.lib?.kind === 'persona' && person.lib.owner === 'wren.png');
    assert.ok(row);
    const note = row.notes.find(item => item.id === 'catboy');
    assert.equal(note.name, 'Catboy');
    assert.deepEqual(Object.keys(note.faces), ['grim']);

    const listed = await listPersonasFor(accountRoot, directories);
    const wren = listed.personas.find(item => item.id === 'wren.png');
    assert.equal(wren.spriteCount, 1);
    assert.deepEqual(wren.notes.map(item => [item.id, item.spriteCount]), [['blade', 0], ['catboy', 1]]);

    await workshopClear(accountRoot, { target: catboy, expression: 'grim' });
    assert.equal(Object.keys(readLibrary(root).sets[targetLibraryKey(catboy)]?.faces ?? {}).length, 0);
    assert.equal(Object.keys(readLibrary(root).sets[libraryKey('persona', 'wren.png')].faces).length, 1, 'clearing a note face leaves Default alone');
});

test('Begin auto-selects the first note set and fills missing faces from Default', async t => {
    const { accountRoot, root, images } = await setup(t);
    await upload(accountRoot, persona(), 'neutral', images.plain);
    await upload(accountRoot, persona(), 'pleased', images.plainPleased);
    await upload(accountRoot, catboy, 'neutral', images.catboy);
    await upload(accountRoot, catboy, 'grim', images.catboyGrim);
    const sets = readLibrary(root).sets;
    const def = sets[libraryKey('persona', 'wren.png')].faces;
    const cat = sets[targetLibraryKey(catboy)].faces;

    const campaignId = await begin(accountRoot, { noteIds: ['blade', 'catboy'] });
    const saved = readPersona(campaignDir(root, campaignId));
    assert.deepEqual(saved.spriteChoice, { mode: 'auto' });
    assert.equal(saved.spriteSet.label, 'Catboy');
    assert.equal(saved.spriteSet.noteId, 'catboy');
    assert.equal(saved.spriteSet.faces.pleased.sourceVariant, 'default');
    assert.equal(saved.spriteSet.faces.grim.sourceVariant, 'note');

    const faces = pcFaces(root, campaignId);
    assert.equal(faces.neutral, cat.neutral.sha256, 'the note neutral wins');
    assert.equal(faces.pleased, def.pleased.sha256, 'pleased falls back to Default');
    assert.equal(faces.grim, cat.grim.sha256);

    const row = (await workshopRoster(accountRoot, { campaignId })).groups.flatMap(group => group.people).find(person => person.base === 'pc');
    assert.deepEqual(row.spriteSet, { mode: 'auto', noteId: 'catboy', label: 'Catboy' });
    assert.equal(row.faces.pleased.inherited, true, 'Workshop marks the Default face as inherited');
    assert.notEqual(row.faces.grim.inherited, true);
    assert.deepEqual(row.notes.map(note => note.id), ['blade', 'catboy']);
});

test('Default override and switching in the campaign Workshop clear stale note faces', async t => {
    const { accountRoot, root, images } = await setup(t);
    await upload(accountRoot, persona(), 'neutral', images.plain);
    await upload(accountRoot, catboy, 'grim', images.catboyGrim);

    const forcedDefault = await begin(accountRoot, { noteIds: ['catboy'], spriteChoice: { mode: 'default' } });
    let saved = readPersona(campaignDir(root, forcedDefault));
    assert.equal(saved.spriteSet.label, 'Default');
    assert.equal(pcFaces(root, forcedDefault).grim, null, 'Default never shows a note face');

    const used = await workshopLibrary(accountRoot, {
        campaignId: forcedDefault,
        target: PC_ROW,
        action: 'use',
        spriteChoice: { mode: 'note', noteId: 'catboy' },
    });
    assert.equal(used.ok, true);
    assert.match(used.message, /Using Catboy sprites/);
    assert.ok(pcFaces(root, forcedDefault).grim, 'switching to the note brings its face in');
    saved = readPersona(campaignDir(root, forcedDefault));
    assert.equal(saved.spriteSet.noteId, 'catboy');

    await workshopLibrary(accountRoot, {
        campaignId: forcedDefault,
        target: PC_ROW,
        action: 'use',
        spriteChoice: { mode: 'default' },
    });
    const back = pcFaces(root, forcedDefault);
    assert.equal(back.grim, null, 'switching back clears the note-only face');
    assert.ok(back.neutral, 'Default neutral stays');

    await assert.rejects(workshopLibrary(accountRoot, {
        campaignId: forcedDefault,
        target: PC_ROW,
        action: 'use',
        spriteChoice: { mode: 'note', noteId: 'blade' },
    }), error => error.status === 400 && error.code === 'bad_sprite_set');

    await assert.rejects(beginCampaign(accountRoot, {
        ...BEGIN,
        persona: { id: 'wren.png', noteIds: ['blade'], spriteChoice: { mode: 'note', noteId: 'catboy' } },
    }), error => error.status === 400 && error.code === 'bad_sprite_set');
});
