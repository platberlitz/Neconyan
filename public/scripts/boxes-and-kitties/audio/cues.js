import { cuesForEvent, indexSfx, pickSfx, viewEvents } from '../shared/audio-slots.js';
import { dbToGain } from '../shared/audio-mood.js';

const BUFFER_CAP = 40;

/**
 * Plays sound effects through one bus. Buffers are decoded once and kept, oldest dropped
 * after BUFFER_CAP; a file that fails to load is skipped quietly from then on.
 */
export function createCuePlayer({ context, bus, signal }) {
    let index = new Map();
    let own = {};
    const buffers = new Map();
    const loading = new Map();
    const failed = new Set();
    const turns = new Map();

    const remember = (url, buffer) => {
        buffers.delete(url);
        buffers.set(url, buffer);
        while (buffers.size > BUFFER_CAP) buffers.delete(buffers.keys().next().value);
    };

    const load = url => {
        if (buffers.has(url)) return Promise.resolve(buffers.get(url));
        if (failed.has(url) || !context()) return Promise.resolve(null);
        if (!loading.has(url)) {
            const job = fetch(url, { credentials: 'same-origin', signal })
                .then(response => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(`audio ${response.status}`))))
                .then(bytes => context().decodeAudioData(bytes))
                .then(buffer => {
                    remember(url, buffer);
                    return buffer;
                })
                .catch(() => {
                    failed.add(url);
                    return null;
                })
                .finally(() => loading.delete(url));
            loading.set(url, job);
        }
        return loading.get(url);
    };

    const start = (track, delayMs) => load(track.url).then(buffer => {
        const ctx = context();
        if (!buffer || !ctx || ctx.state !== 'running' || signal?.aborted) return false;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        gain.gain.value = dbToGain(track.gainDb);
        source.connect(gain).connect(bus());
        source.onended = () => {
            source.disconnect();
            gain.disconnect();
        };
        source.start(ctx.currentTime + Math.max(0, delayMs) / 1000);
        return true;
    });

    return {
        setTracks(tracks) {
            index = indexSfx(tracks);
        },
        // Library sounds chosen in the Workshop; a missing file falls back to the default.
        setOverrides(map) {
            own = map && typeof map === 'object' ? map : {};
        },
        has: cue => index.has(cue) || own[cue]?.type === 'library',
        events: viewEvents,
        play(cue, delayMs = 0) {
            const slot = own[cue];
            if (slot?.type === 'off') return Promise.resolve(false);
            const turn = turns.get(cue) || 0;
            turns.set(cue, turn + 1);
            const track = pickSfx(index, cue, turn);
            const fallback = () => (track ? start(track, delayMs) : false);
            if (slot?.type === 'library' && slot.url) return start({ url: slot.url, gainDb: 0 }, delayMs).then(played => played || fallback());
            return Promise.resolve(fallback());
        },
        event(type, data, options) {
            for (const { cue, delayMs } of cuesForEvent(type, data, options)) void this.play(cue, delayMs);
        },
        warm(cues) {
            for (const cue of cues) {
                const track = own[cue]?.url ? own[cue] : pickSfx(index, cue, 0);
                if (track) void load(track.url);
            }
        },
        clear() {
            buffers.clear();
        },
    };
}
