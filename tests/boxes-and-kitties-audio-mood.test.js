import { describe, expect, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import {
    AUDIO_MOODS,
    MOOD_BORROW,
    familyForGenre,
    moodForView,
    moodNeedsHold,
    moodShaping,
    pickMusic,
    sliderGain,
} from '../public/scripts/boxes-and-kitties/shared/audio-mood.js';
import {
    QUIET_CUES,
    SFX_CUES,
    SFX_CUE_MAP,
    cuesForEvent,
    indexSfx,
    pickSfx,
    resolveCue,
    viewEvents,
} from '../public/scripts/boxes-and-kitties/shared/audio-slots.js';

const manifest = JSON.parse(readFileSync(new URL('../src/boxes-and-kitties/audio/manifest-v1.json', import.meta.url), 'utf8'));
const asTrack = asset => ({ ...asset, url: `/audio/${asset.chapter}/${asset.file}` });
const coreTracks = manifest.assets.filter(asset => asset.chapter === 'core').map(asTrack);
const allTracks = manifest.assets.map(asTrack);

const table = (state = {}, id = 'camp-1') => ({ id, frozen: { genre: 'high-fantasy' }, state: { phase: 'awaiting-choice', status: 'active', ...state } });
const fight = (battle = {}) => ({ mode: 'battle', battle: { frame: 'fight', round: 1, actors: [], ...battle } });

describe('Boxes & Kitties music moods', () => {
    test('chooses the mood from the screen and the table state', () => {
        expect(moodForView('hall')).toBe('hall');
        expect(moodForView('setup')).toBe('hall');
        expect(moodForView('art-packs')).toBe('hall');
        expect(moodForView('ending')).toBe('epilogue');
        expect(moodForView('table', table())).toBe('story');
        expect(moodForView('table', table({ phase: 'sealed' }))).toBe('epilogue');
        expect(moodForView('table', table({ status: 'ending' }))).toBe('epilogue');
        expect(moodForView('table', table(fight()))).toBe('battle');
        expect(moodForView('table', table(fight({ actors: [{ id: 'a', side: 'foe', role: 'boss' }] })))).toBe('boss');
        expect(moodForView('table', table(fight({ frame: 'showdown', actors: [{ id: 'a', side: 'foe', role: 'elite' }] })))).toBe('boss');
        expect(moodForView('table', table(fight({ actors: [{ id: 'p', side: 'party', kind: 'pc', role: 'boss' }] })))).toBe('battle');
        expect(moodForView('table', table({ scene: { artCue: { mood: 'Tense' } } }))).toBe('tension');
        expect(moodForView('table', table({ clocks: { doom: { now: 6, max: 8 } } }))).toBe('tension');
        expect(moodForView('table', table({ clocks: { doom: { now: 5, max: 8 } } }))).toBe('story');
        expect(moodForView('table', table({ sheet: { health: { now: 2, max: 6 } } }))).toBe('tension');
        expect(moodForView('table', table({ choices: { finale: true } }))).toBe('tension');
    });

    test('holds only between story and tension', () => {
        expect(moodNeedsHold('story', 'tension')).toBe(true);
        expect(moodNeedsHold('tension', 'story')).toBe(true);
        expect(moodNeedsHold('story', 'battle')).toBe(false);
        expect(moodNeedsHold('battle', 'boss')).toBe(false);
    });

    test('maps every genre to its family', () => {
        for (const [family, genres] of Object.entries(manifest.genreFamilies)) {
            for (const genre of genres) expect(familyForGenre(genre)).toBe(family);
        }
        expect(familyForGenre('unknown-genre')).toBe('');
        expect(familyForGenre(undefined)).toBe('');
    });

    test('plays every mood from the bundled loops alone', () => {
        for (const mood of AUDIO_MOODS) {
            const pick = pickMusic(coreTracks, { mood, genre: 'high-fantasy' });
            expect(pick?.track.family).toBe('core');
            expect(pick.track.url).toMatch(/^\/audio\/core\//);
        }
        expect(pickMusic(coreTracks, { mood: 'tension' }).borrowed).toBe(true);
        expect(pickMusic(coreTracks, { mood: 'story' }).borrowed).toBe(false);
        expect(moodShaping('tension', true)).toEqual({ gainDb: -4, lowPassHz: 1400 });
        expect(moodShaping('story', false)).toEqual({ gainDb: 0, lowPassHz: 0 });
    });

    test('prefers the genre pack, then essentials, then the bundled loop', () => {
        const fantasy = pickMusic(allTracks, { mood: 'battle', genre: 'high-fantasy' });
        expect(fantasy.track.family).toBe('fantasy');
        expect(fantasy.borrowed).toBe(false);
        const noGenre = pickMusic(allTracks, { mood: 'battle', genre: '' });
        expect(noGenre.track.family).toBe('essentials');
        const withoutPacks = allTracks.filter(track => track.family !== 'fantasy' && track.family !== 'essentials');
        expect(pickMusic(withoutPacks, { mood: 'battle', genre: 'high-fantasy' }).track.family).toBe('core');
    });

    test('rotates through equal tracks without randomness', () => {
        const ids = [0, 1, 2, 3].map(rotation => pickMusic(allTracks, { mood: 'story', genre: '', rotation }).track.id);
        expect(ids[0]).not.toBe(ids[1]);
        expect(ids[2]).toBe(ids[0]);
        expect(ids[3]).toBe(ids[1]);
        expect(pickMusic(allTracks, { mood: 'story', genre: '', rotation: -1 }).track.id).toBe(ids[1]);
    });

    test('borrows a neighbour when a mood has no music and stays silent with none', () => {
        const storyOnly = coreTracks.filter(track => track.id === 'music-core-story-v1').map(track => ({ ...track, moods: ['story'] }));
        const pick = pickMusic(storyOnly, { mood: 'tension' });
        expect(pick.track.id).toBe('music-core-story-v1');
        expect(pick.borrowed).toBe(true);
        expect(MOOD_BORROW.tension).toBe('story');
        expect(pickMusic([], { mood: 'hall' })).toBeNull();
        expect(pickMusic(null, { mood: 'hall' })).toBeNull();
    });

    test('turns slider values into a squared gain', () => {
        expect(sliderGain(0)).toBe(0);
        expect(sliderGain(100)).toBe(1);
        expect(sliderGain(50)).toBeCloseTo(0.25);
        expect(sliderGain(250)).toBe(1);
        expect(sliderGain('x')).toBe(0);
    });
});

describe('Boxes & Kitties sound effect slots', () => {
    const coreIndex = indexSfx(coreTracks);

    test('knows every cue the manifest ships', () => {
        const cues = new Set(manifest.assets.filter(asset => asset.kind === 'sfx' && asset.chapter === 'core').map(asset => asset.cue));
        for (const cue of cues) expect(SFX_CUE_MAP[cue]).toBeTruthy();
        expect(new Set(SFX_CUES.map(cue => cue.id)).size).toBe(SFX_CUES.length);
    });

    test('every slot plays a bundled sound through its fallbacks', () => {
        for (const { id } of SFX_CUES) {
            const track = pickSfx(coreIndex, id);
            expect(track?.chapter).toBe('core');
        }
        expect(resolveCue('act-break', coreIndex)).toBe('page-next');
        expect(resolveCue('ending-triumph', coreIndex)).toBe('stinger-victory');
        expect(resolveCue('nope', coreIndex)).toBe('');
    });

    test('rotates dice variants in a fixed order', () => {
        const first = pickSfx(coreIndex, 'dice-roll', 0).id;
        const second = pickSfx(coreIndex, 'dice-roll', 1).id;
        expect(first).not.toBe(second);
        expect(pickSfx(coreIndex, 'dice-roll', 2).id).toBe(first);
    });

    test('maps table events to cues', () => {
        expect(cuesForEvent('roll', { outcome: 'critical success' })).toEqual([{ cue: 'dice-roll', delayMs: 0 }, { cue: 'crit-success', delayMs: 650 }]);
        expect(cuesForEvent('roll', { outcome: 'PARTIAL SUCCESS' }).map(item => item.cue)).toEqual(['dice-roll', 'partial']);
        expect(cuesForEvent('page', { direction: -1 })).toEqual([{ cue: 'page-prev', delayMs: 0 }]);
        expect(cuesForEvent('battle', { kind: 'heal' })).toEqual([{ cue: 'battle-heal', delayMs: 0 }]);
        expect(cuesForEvent('battle-end', { result: 'yielded' })[0].cue).toBe('stinger-victory');
        expect(cuesForEvent('battle-end', { result: 'captured' })[0].cue).toBe('stinger-defeat');
        expect(cuesForEvent('battle-end', { result: 'escaped' })).toEqual([]);
        expect(cuesForEvent('ending', { class: 'triumph' })[0].cue).toBe('ending-triumph');
        expect(cuesForEvent('ending', { class: 'death' })[0].cue).toBe('ending-sorrow');
        expect(cuesForEvent('mystery')).toEqual([]);
    });

    test('gives the grand roll its shake, landing and outcome stamp', () => {
        expect(cuesForEvent('roll-shake', { outcome: 'SUCCESS' })).toEqual([{ cue: 'dice-shake', delayMs: 0 }]);
        expect(cuesForEvent('roll-land', { outcome: 'SUCCESS' })).toEqual([{ cue: 'dice-land', delayMs: 0 }]);
        expect(cuesForEvent('roll-stamp', { outcome: 'critical success' })).toEqual([{ cue: 'crit-success', delayMs: 0 }]);
        expect(cuesForEvent('roll-stamp', { outcome: 'PARTIAL SUCCESS' }).map(item => item.cue)).toEqual(['partial']);
    });

    test('gives the item bag a sound for a use, a combination and a refusal', () => {
        expect(cuesForEvent('item-use').map(item => item.cue)).toEqual(['item-equip']);
        expect(cuesForEvent('item-combine').map(item => item.cue)).toEqual(['card-place']);
        expect(cuesForEvent('item-refuse').map(item => item.cue)).toEqual(['door-close']);
    });

    test('fewer sounds drops the small interface clicks only', () => {
        expect(cuesForEvent('page', {}, { fewer: true })).toEqual([]);
        expect(cuesForEvent('choices', {}, { fewer: true })).toEqual([]);
        expect(cuesForEvent('choose', {}, { fewer: true })).toEqual([{ cue: 'choice-confirm', delayMs: 0 }]);
        expect(QUIET_CUES.has('stinger-victory')).toBe(false);
    });

    test('reads battle, act break and ending events from view changes', () => {
        const before = table();
        const started = table(fight({ actors: [{ id: 'hero', side: 'party', hp: 10 }, { id: 'rat', side: 'foe', hp: 6 }] }));
        expect(viewEvents(before, started)).toEqual([{ type: 'battle-start', data: {} }]);
        const hit = table(fight({ round: 2, actors: [{ id: 'hero', side: 'party', hp: 10 }, { id: 'rat', side: 'foe', hp: 3 }] }));
        expect(viewEvents(started, hit)).toEqual([{ type: 'battle', data: { kind: 'hit' } }]);
        const down = table(fight({ round: 3, actors: [{ id: 'hero', side: 'party', hp: 10 }, { id: 'rat', side: 'foe', hp: 0, downed: true }] }));
        expect(viewEvents(hit, down)).toEqual([{ type: 'battle', data: { kind: 'down' } }]);
        const spell = table(fight({ round: 3, report: { round: 3, actions: [{ verb: 'casts', detail: 'a bolt of frost', outcome: 'success' }] }, actors: [{ id: 'hero', side: 'party', hp: 10 }, { id: 'rat', side: 'foe', hp: 3 }] }));
        expect(viewEvents(hit, spell)).toEqual([{ type: 'battle', data: { kind: 'spell' } }]);
        expect(viewEvents(before, table({ phase: 'awaiting-advance' }))).toEqual([{ type: 'act-break', data: {} }]);
        expect(viewEvents(before, table({ status: 'ending', ending: { class: 'victory' } }))).toEqual([{ type: 'ending', data: { class: 'victory' } }]);
        const [quiet] = viewEvents(before, table({ status: 'ending', ending: { class: 'defeat', quiet: true } }));
        expect(cuesForEvent(quiet.type, quiet.data)).toEqual([{ cue: 'page-next', delayMs: 0 }]);
        expect(viewEvents(before, table({ phase: 'awaiting-advance' }, 'camp-2'))).toEqual([]);
        expect(viewEvents(null, before)).toEqual([]);
    });
});
