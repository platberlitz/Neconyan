// Shared campaign build fixtures for the Node runner tests.

import fs from 'node:fs';

import { newBuild, setPart } from '../src/boxes-and-kitties/builder/model.js';
import { buildSkeleton, partsFromWords } from '../src/boxes-and-kitties/builder/compile.js';

export const AT = '2026-12-21T10:00:00.000Z';
export const ID = 'abcdefghijklmnopqrst';
export const CROWN = JSON.parse(fs.readFileSync(new URL('../default/content/boxes-and-kitties/scenarios/crown-of-thistles.json', import.meta.url), 'utf8'));
export const MODEL = { kind: 'model', label: 'Mock model' };

/** Exactly n entries: the list's own, then made-up ones. */
export function fit(list, n, make) {
    return Array.from({ length: n }, (_, i) => list[i] ?? make(i));
}

/**
 * A complete build, written as a model would write it: the Crown of Thistles
 * words for a style pack world, or the same story told as the player's own world.
 */
export function completeBuild({ genre = 'high-fantasy', seed = 'fixture-seed', words = CROWN.words, id = ID, length = CROWN.scenario.length } = {}) {
    const scenario = CROWN.scenario;
    const parts = partsFromWords(words);
    delete parts.puzzles;
    parts.premise = {
        status: 'edited',
        value: {
            title: scenario.title, pitch: scenario.pitch, genre, length, recommendedTier: scenario.recommendedTier,
            intensity: scenario.content.intensity, ...scenario.premise, notes: '',
        },
    };
    if (genre === 'open-table') delete parts.ally;
    let { build } = newBuild({ id, seed, at: AT, parts });
    const slots = buildSkeleton(build);
    build = setPart(build, 'places', slots.places.map((place, i) => ({ about: '', actions: fit(build.parts.places.value[i]?.actions ?? [], place.actions.length, n => `Look around the place, try ${n + 1}`) })), { by: MODEL });
    build = setPart(build, 'loot', fit(build.parts.loot.value, slots.loot.length, n => `Useful find ${n + 1}`), { by: MODEL });
    build = setPart(build, 'calamities', fit(build.parts.calamities.value, slots.calamities.length, n => ({ title: `Bad luck ${n + 1}`, mustDepict: 'Something goes wrong on the road.' })), { by: MODEL });
    build = setPart(build, 'endings', fit(build.parts.endings.value, slots.endings.length, n => ({ title: `Ending ${n + 1}`, epilogue: 'The road goes quiet.' })), { by: MODEL });
    build = setPart(build, 'encounters', slots.encounters.map((encounter, i) => ({
        title: words.encounters[i]?.title ?? `Battle ${i + 1}`,
        prompt: words.encounters[i]?.prompt ?? 'Riders block the road.',
        foes: encounter.foes.map((template, at) => `${['Thornguard', 'Wolf Rider', 'Hill Troll'][i]} ${template === 'minion' ? 'Squire' : at ? 'Second' : 'Captain'}`),
    })), { by: MODEL });
    build = setPart(build, 'bestiary', slots.bestiary.map((template, i) => ({ look: `Thorn-cloaked ${template} number ${i + 1}, armoured in grey.`, weak: ['ranged'], resist: ['intimidate'] })), { by: MODEL });
    return build;
}

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc ^= buf[i];
        for (let b = 0; b < 8; b += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const BASE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/** A PNG character card (chara_card_v2 in a tEXt chunk): 1x1 unless it is given a picture. */
export function makeCharacterPng(card, picture = BASE_PNG) {
    const payload = Buffer.from(JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: card }), 'utf8').toString('base64');
    const textChunk = pngChunk('tEXt', Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(payload, 'latin1')]));
    const iendOffset = picture.length - 12;
    return Buffer.concat([picture.subarray(0, iendOffset), textChunk, picture.subarray(iendOffset)]);
}
