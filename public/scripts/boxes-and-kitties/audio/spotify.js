import { button, h } from '../ui.js';
import { spotifyEmbedUrl, spotifyOpenUrl } from '../shared/spotify-uri.js';

const SWITCH_MS = 5000;
const POLL_MS = 15000;
const DUCK_GAP_MS = 1500;
const DUCK_PERCENT = 40;
const LINES = Object.freeze({
    'no-device': 'Spotify has no active device. Playing the default music instead.',
    'rate-limited': 'Spotify is busy. Music will switch in a moment.',
    disconnected: 'Spotify is not connected. Playing the default music instead.',
    'not-configured': 'Spotify is not connected. Playing the default music instead.',
    'no-premium': 'Without Spotify Premium, Neconyan cannot start or change Spotify for you. Press play here, or open Spotify.',
    offline: 'Spotify cannot be reached. Playing the default music instead.',
});

export const DEVICE_KEY = 'neconyan:boxes-and-kitties:audio-device:v1';
const savedDevice = () => {
    try {
        return localStorage.getItem(DEVICE_KEY) || '';
    } catch {
        return '';
    }
};
const instances = new WeakMap();

/** The Spotify player for one open Boxes & Kitties page, made the first time a mood links to Spotify. */
export function spotifyFor(state) {
    if (!state?.audio || !state.api) return null;
    let player = instances.get(state.audio);
    if (!player) {
        player = createSpotify(state);
        instances.set(state.audio, player);
    }
    return player;
}

export const spotifyOf = audio => instances.get(audio) || null;

function createSpotify(state) {
    const { root, audio, api } = state;
    const listeners = new Set();
    let mode = 'idle';
    let line = '';
    let slot = null;
    let playingUri = '';
    let device = null;
    let fallback = false;
    let embed = false;
    let lastSwitch = 0;
    let switchTimer = 0;
    let pollTimer = 0;
    let busy = null;
    let ducked = null;
    let lastDuck = 0;
    let duckTimer = 0;
    let disposed = false;
    let intent = 0;
    const live = h('p', { class: 'bk-announce', role: 'status', 'aria-live': 'polite' });
    root.append(live);
    root.dataset.bkSpotify = mode;

    const send = (method, path, body) => api.call(method, `/spotify${path}`, body).catch(error => ({ ok: false, state: error?.body?.state || 'offline' }));
    const musicOn = () => {
        const values = audio.settings();
        return values.musicEnabled && !values.muted;
    };

    function publish(next, text = '') {
        mode = next;
        line = text;
        root.dataset.bkSpotify = mode;
        // Views redraw the root, so put the status line back before it speaks.
        if (!live.isConnected) root.append(live);
        if (live.textContent !== line) live.textContent = line;
        for (const listener of listeners) listener();
    }

    const repick = () => audio.update({}, { save: false });

    function giveUp(result) {
        const reason = result?.state || 'offline';
        playingUri = '';
        clearTimeout(pollTimer);
        if (reason === 'rate-limited') {
            publish(reason, LINES[reason]);
            clearTimeout(switchTimer);
            switchTimer = setTimeout(() => void apply(), Math.min(Number(result.retryAfter) || 5, 600) * 1000);
            return;
        }
        fallback = true;
        publish(reason, LINES[reason] || LINES.offline);
        repick();
    }

    function restoreVolume() {
        clearTimeout(duckTimer);
        if (ducked === null) return;
        const percent = ducked;
        ducked = null;
        if (device?.supportsVolume && device?.id) {
            void send('POST', '/volume', { percent, deviceId: device.id });
        }
    }

    function apply() {
        clearTimeout(switchTimer);
        if (disposed || !slot || fallback || embed || busy || !musicOn() || playingUri === slot.uri) return;
        const wait = lastSwitch + SWITCH_MS - Date.now();
        if (wait > 0) {
            switchTimer = setTimeout(apply, wait);
            return;
        }
        lastSwitch = Date.now();
        const target = slot;
        const run = intent;
        const stale = () => disposed || run !== intent || slot !== target || fallback || embed || !musicOn();
        busy = (async () => {
            const status = await send('GET', '/status');
            if (stale()) return;
            const chosen = status.devices?.find(item => item.id === savedDevice());
            if (status.state !== 'ready' && !(chosen && status.state === 'no-device')) return giveUp(status);
            device = chosen || status.device;
            const sentDevice = device;
            const played = await send('POST', '/play', { uri: target.uri, deviceId: sentDevice?.id });
            if (stale()) {
                if (played.ok) await send('POST', '/pause', sentDevice?.id ? { deviceId: sentDevice.id } : {});
                return;
            }
            if (!played.ok) return giveUp(played);
            playingUri = target.uri;
            publish('playing', `Playing ${target.name || 'your Spotify link'} on ${device?.name || 'Spotify'}.`);
            poll();
        })().catch(() => { if (!stale()) giveUp(null); }).finally(() => {
            busy = null;
            if (!disposed) apply();
        });
    }

    async function stop() {
        clearTimeout(switchTimer);
        clearTimeout(pollTimer);
        if (!playingUri) return;
        playingUri = '';
        restoreVolume();
        if (mode === 'playing') publish('idle');
        await send('POST', '/pause', device?.id ? { deviceId: device.id } : {});
    }

    // Spotify Connect plays on another device, so check now and then that it is still there.
    function poll() {
        clearTimeout(pollTimer);
        pollTimer = setTimeout(async () => {
            if (disposed || !playingUri) return;
            if (document.visibilityState === 'visible') {
                const status = await send('GET', '/status');
                if (disposed || !playingUri) return;
                if (status.state !== 'ready' && status.state !== 'playing') return giveUp(status);
                device = status.device || device;
            }
            poll();
        }, POLL_MS);
    }

    // Voices lower Spotify like they lower the music here, at most once every 1.5 s.
    function duck() {
        clearTimeout(duckTimer);
        if (disposed) return;
        const on = root.dataset.bkVoiceDuck === 'on';
        if (!playingUri || !device?.supportsVolume || on === (ducked !== null)) return;
        const wait = lastDuck + DUCK_GAP_MS - Date.now();
        if (wait > 0) {
            duckTimer = setTimeout(duck, wait);
            return;
        }
        lastDuck = Date.now();
        const before = Number.isInteger(device.volume) ? device.volume : 100;
        const percent = on ? Math.min(DUCK_PERCENT, before) : ducked;
        ducked = on ? before : null;
        void send('POST', '/volume', { percent, deviceId: device.id });
    }

    const watcher = new MutationObserver(duck);
    watcher.observe(root, { attributes: true, attributeFilter: ['data-bk-voice-duck'] });
    const unsubscribe = audio.subscribe(() => {
        if (!musicOn()) {
            intent += 1;
            clearTimeout(switchTimer);
            if (playingUri) void stop();
        }
    });
    state.signal?.addEventListener('abort', () => {
        disposed = true;
        intent += 1;
        watcher.disconnect();
        unsubscribe();
        clearTimeout(switchTimer);
        clearTimeout(duckTimer);
        clearTimeout(pollTimer);
        if (playingUri) {
            playingUri = '';
            restoreVolume();
            void send('POST', '/pause', device?.id ? { deviceId: device.id } : {});
        }
        live.remove();
        delete root.dataset.bkSpotify;
        instances.delete(audio);
    }, { once: true });

    return {
        /** Own music for a Spotify mood: null while Spotify (or its Embed player) has it, undefined for the default music. */
        route(next) {
            if (slot?.uri !== next.uri) {
                fallback = false;
                intent += 1;
            }
            slot = next;
            if (embed) return null;
            if (fallback) return undefined;
            apply();
            return null;
        },
        release() {
            intent += 1;
            slot = null;
            embed = false;
            void stop();
            for (const listener of listeners) listener();
        },
        retry() {
            intent += 1;
            fallback = false;
            embed = false;
            lastSwitch = 0;
            publish('idle');
            repick();
        },
        playHere() {
            intent += 1;
            embed = true;
            void stop();
            publish('embed');
            repick();
        },
        useDefault() {
            intent += 1;
            embed = false;
            fallback = true;
            void stop();
            publish('fallback');
            repick();
        },
        snapshot: () => ({ mode, line, slot }),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

/** The Spotify part of the Sound sheet: what Spotify is doing, Open in Spotify and the Spotify Embed player. */
export function renderSpotifyCard(audio, host) {
    const player = spotifyOf(audio);
    if (!player || !host) return () => {};
    const card = h('section', { class: 'bk-spotify-card', 'aria-label': 'Spotify', dataset: { bkSpotifyCard: 'true' } });
    let shown = '';
    const draw = () => {
        const { mode, line, slot } = player.snapshot();
        const key = slot ? `${mode}|${slot.uri}|${line}` : '';
        if (key === shown) return;
        shown = key;
        card.hidden = !slot;
        if (!slot) return card.replaceChildren();
        const name = slot.name || 'Spotify link';
        const actions = [h('a', { class: 'menu_button bk-button bk-spotify-open', href: spotifyOpenUrl(slot.uri), target: '_blank', rel: 'noopener noreferrer', text: 'Open in Spotify' })];
        const action = (label, iconName, onclick) => actions.push(button(label, { variant: 'menu', iconName, onclick }));
        if (mode === 'embed') {
            action('Use default music instead', 'fa-music', () => player.useDefault());
            return card.replaceChildren(
                h('p', { class: 'bk-quiet', text: LINES['no-premium'] }),
                h('iframe', {
                    class: 'bk-spotify-embed',
                    title: `Spotify player: ${name}`,
                    src: spotifyEmbedUrl(slot.uri),
                    loading: 'lazy',
                    allow: 'encrypted-media; clipboard-write',
                    sandbox: 'allow-scripts allow-same-origin allow-popups',
                    referrerpolicy: 'no-referrer',
                }),
                h('div', { class: 'bk-spotify-actions' }, actions),
            );
        }
        if (mode !== 'playing') action('Play here instead', 'fa-play', () => player.playHere());
        if (!/^(playing|idle)$/.test(mode)) action('Try again', 'fa-rotate', () => player.retry());
        card.replaceChildren(
            h('p', { class: 'bk-sound-track', text: `Spotify: ${name}` }),
            h('p', { class: 'bk-quiet', text: line || (mode === 'idle' ? 'Checking Spotify.' : '') }),
            h('div', { class: 'bk-spotify-actions' }, actions),
        );
    };
    host.append(card);
    draw();
    return player.subscribe(draw);
}
