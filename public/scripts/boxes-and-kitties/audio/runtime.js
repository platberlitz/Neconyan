import { GENRE_FAMILIES, MOOD_CROSSFADE_MS, MOOD_HOLD_MS, MOOD_TITLES, dbToGain, moodForView, moodNeedsHold, moodShaping, pickMusic, sliderGain } from '../shared/audio-mood.js';

export const AUDIO_DEVICE_KEY = 'neconyan:boxes-and-kitties:audio-device:v1';
export const AUDIO_DEFAULTS = Object.freeze({
    musicEnabled: true,
    sfxEnabled: true,
    muted: false,
    fewerSounds: false,
    master: 80,
    music: 45,
    sfx: 70,
    voice: 100,
    optionalAssetsPromptDismissed: '',
});
const CATALOGUE_URL = '/api/boxes-and-kitties/audio/catalogue';
const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchend'];
const WARM_CUES = ['ui-tap', 'choice-tap', 'choice-confirm', 'choice-deal', 'dice-roll', 'page-next'];
const VOLUME_KEYS = ['master', 'music', 'sfx', 'voice'];
const TOGGLE_KEYS = ['musicEnabled', 'sfxEnabled', 'muted', 'fewerSounds'];
const DEVICE_KEYS = [...TOGGLE_KEYS, ...VOLUME_KEYS];
const UNLOCK_FADE_MS = 1200;
const HIDE_FADE_MS = 250;
const SHOW_FADE_MS = 600;
const SAVE_DELAY_MS = 300;
const noop = () => {};

const volume = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n / 5) * 5)) : fallback;
};

export function normaliseAudio(raw = {}, base = AUDIO_DEFAULTS) {
    const out = { ...base };
    for (const key of TOGGLE_KEYS) if (typeof raw?.[key] === 'boolean') out[key] = raw[key];
    for (const key of VOLUME_KEYS) if (raw?.[key] !== undefined) out[key] = volume(raw[key], out[key]);
    if (typeof raw?.optionalAssetsPromptDismissed === 'string') out.optionalAssetsPromptDismissed = raw.optionalAssetsPromptDismissed.slice(0, 64);
    return out;
}

function readDevice() {
    try {
        const raw = JSON.parse(localStorage.getItem(AUDIO_DEVICE_KEY) || 'null');
        return raw && typeof raw === 'object' ? raw : {};
    } catch {
        return {};
    }
}

function writeDevice(values) {
    try {
        localStorage.setItem(AUDIO_DEVICE_KEY, JSON.stringify(Object.fromEntries(DEVICE_KEYS.map(key => [key, values[key]]))));
    } catch {
        /* private browsing */
    }
}

function ramp(context, param, value, ms) {
    if (!context || !param) return;
    const now = context.currentTime;
    try {
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        if (ms > 0) param.linearRampToValueAtTime(value, now + ms / 1000);
        else param.setValueAtTime(value, now);
    } catch {
        param.value = value;
    }
}

export function createAudio(state, loadStyles = () => Promise.resolve(), nav = {}) {
    const { root, signal } = state;
    const fromAccount = state.look?.values?.audio;
    let settings = normaliseAudio({ ...readDevice(), ...(fromAccount || {}) });
    let accountSeen = Boolean(fromAccount);
    let context = null;
    let master = null;
    let musicBus = null;
    let duckBus = null;
    let sfxBus = null;
    let voiceBus = null;
    let unlocked = false;
    let armed = false;
    let disposed = false;
    let hidden = document.visibilityState === 'hidden';
    let tracks = [];
    let families = GENRE_FAMILIES;
    let screen = state.current?.view || 'hall';
    let tableView = null;
    let genre = '';
    let turnCount = 0;
    let mood = '';
    let heldMood = '';
    let holdTimer = 0;
    let rotation = 0;
    let duckTimer = 0;
    let saveTimer = 0;
    let pendingPatch = null;
    let nowPlaying = null;
    const entries = {};
    const listeners = new Set();
    const muteButtons = new Set();
    const timers = new Set();
    const decks = [makeDeck(), makeDeck()];
    let live = 0;
    let cues = null;
    let cuesReady = null;
    let custom = null;
    const loadCues = () => (cuesReady ||= import('./cues.js').then(mod => {
        if (disposed) return null;
        cues = mod.createCuePlayer({ context: () => context, bus: () => sfxBus, signal });
        cues.setTracks(tracks);
        cues.setOverrides(custom?.sfx);
        return cues;
    }).catch(() => null));

    function later(fn, ms) {
        const id = setTimeout(() => {
            timers.delete(id);
            fn();
        }, ms);
        timers.add(id);
        return id;
    }

    function makeDeck() {
        const el = new Audio();
        el.loop = true;
        el.preload = 'auto';
        const deck = { el, source: null, filter: null, gain: null, track: null };
        el.addEventListener('error', () => {
            const track = deck.track;
            if (!track || disposed) return;
            deck.track = null;
            if (decks[live] === deck) nowPlaying = null;
            if (track.library && custom?.drop(track.id)) enterMood(mood);
            publish();
        });
        return deck;
    }

    function wire(deck) {
        if (deck.gain) return true;
        if (!context) return false;
        try {
            deck.source = context.createMediaElementSource(deck.el);
            deck.filter = context.createBiquadFilter();
            deck.filter.type = 'lowpass';
            deck.filter.frequency.value = 20000;
            deck.gain = context.createGain();
            deck.gain.gain.value = 0;
            deck.source.connect(deck.filter).connect(deck.gain).connect(musicBus);
            return true;
        } catch {
            return false;
        }
    }

    function ensureContext() {
        if (context) return true;
        const Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return false;
        try {
            context = new Ctor();
        } catch {
            return false;
        }
        master = context.createGain();
        master.gain.value = 0;
        master.connect(context.destination);
        musicBus = context.createGain();
        duckBus = context.createGain();
        musicBus.connect(duckBus).connect(master);
        sfxBus = context.createGain();
        voiceBus = context.createGain();
        sfxBus.connect(master);
        voiceBus.connect(master);
        context.onstatechange = () => {
            if (disposed || hidden || !unlocked) return;
            if (context.state === 'interrupted' || context.state === 'suspended') relock();
        };
        levels(0);
        return true;
    }

    const masterLevel = () => (settings.muted ? 0 : sliderGain(settings.master));

    function levels(ms = 120, withMaster = true) {
        if (!context) return;
        if (withMaster) ramp(context, master.gain, hidden || !unlocked ? 0 : masterLevel(), ms);
        ramp(context, musicBus.gain, settings.musicEnabled ? sliderGain(settings.music) : 0, ms);
        ramp(context, sfxBus.gain, settings.sfxEnabled ? sliderGain(settings.sfx) : 0, ms);
        ramp(context, voiceBus.gain, sliderGain(settings.voice), ms);
    }

    const canPlayMusic = () => unlocked && !hidden && !disposed && !settings.muted && settings.musicEnabled;

    function status() {
        root.dataset.bkAudio = !unlocked ? 'locked' : (settings.muted ? 'muted' : 'on');
        if (nowPlaying?.track?.id) root.dataset.bkAudioTrack = nowPlaying.track.id;
        else delete root.dataset.bkAudioTrack;
        root.dataset.bkAudioMood = mood || '';
    }

    function publish() {
        status();
        for (const button of muteButtons) {
            if (!button.isConnected) muteButtons.delete(button);
            else drawMute(button);
        }
        const snapshot = api.snapshot();
        for (const listener of listeners) {
            try {
                listener(snapshot);
            } catch {
                /* a closed panel */
            }
        }
    }

    function playElement(deck) {
        if (!deck.track || !canPlayMusic()) return;
        const started = deck.el.play();
        started?.catch?.(error => {
            if (error?.name === 'NotAllowedError') relock();
        });
    }

    function pauseAll() {
        for (const deck of decks) deck.el.pause();
    }

    function shape(deck, pick) {
        const { gainDb, lowPassHz } = moodShaping(pick.mood, pick.borrowed);
        if (deck.filter) ramp(context, deck.filter.frequency, lowPassHz || 20000, 400);
        return dbToGain((Number(pick.track.gainDb) || 0) + gainDb);
    }

    function playPick(pick) {
        const current = decks[live];
        nowPlaying = pick;
        if (!pick) {
            if (current.gain) ramp(context, current.gain.gain, 0, 600);
            later(() => {
                if (!nowPlaying) current.el.pause();
            }, 650);
            current.track = null;
            publish();
            return;
        }
        if (!canPlayMusic()) {
            publish();
            return;
        }
        if (current.track?.id === pick.track.id) {
            const target = shape(current, pick);
            ramp(context, current.gain.gain, target, 400);
            if (current.el.paused) playElement(current);
            publish();
            return;
        }
        const next = decks[1 - live];
        if (!wire(next)) return;
        const fade = MOOD_CROSSFADE_MS[pick.mood] || 2500;
        next.track = pick.track;
        next.el.src = pick.track.url;
        ramp(context, next.gain.gain, 0, 0);
        const target = shape(next, pick);
        playElement(next);
        ramp(context, next.gain.gain, target, current.track ? fade : SHOW_FADE_MS);
        if (current.track && current.gain) {
            ramp(context, current.gain.gain, 0, fade);
            later(() => {
                if (decks[live] !== current) current.el.pause();
            }, fade + 120);
        }
        current.track = null;
        live = 1 - live;
        publish();
    }

    function enterMood(next) {
        clearTimeout(holdTimer);
        heldMood = '';
        if (next !== mood) {
            entries[next] = (entries[next] || 0) + 1;
            rotation = turnCount + entries[next] - 1;
            mood = next;
        }
        const own = custom?.music(next);
        playPick(own !== undefined ? own : pickMusic(tracks, { mood: next, genre, families, rotation }));
    }

    function loadCustom(force) {
        import('./overrides.js').then(mod => mod.follow(state, force)).then(next => {
            if (!next || disposed) return;
            custom = next;
            cues?.setOverrides(next.sfx);
            repick();
        }).catch(noop);
    }

    function chooseMusic() {
        if (disposed) return;
        const next = moodForView(screen, tableView);
        if (mood && moodNeedsHold(mood, next)) {
            if (heldMood !== next) {
                heldMood = next;
                clearTimeout(holdTimer);
                holdTimer = later(() => {
                    heldMood = '';
                    if (moodForView(screen, tableView) === next) enterMood(next);
                }, MOOD_HOLD_MS);
            }
            return;
        }
        if (mood && next === mood && heldMood) {
            clearTimeout(holdTimer);
            heldMood = '';
        }
        enterMood(next);
    }

    function repick() {
        mood = '';
        chooseMusic();
    }

    function syncPlayback() {
        if (!canPlayMusic()) {
            pauseAll();
            publish();
            return;
        }
        const deck = decks[live];
        if (deck.track && deck.el.paused) playElement(deck);
        chooseMusic();
    }

    function onGesture() {
        if (disposed || unlocked) return;
        if (!ensureContext()) {
            disarm();
            return;
        }
        unlocked = true;
        disarm();
        const resumed = context.state === 'running' ? Promise.resolve() : context.resume();
        syncPlayback();
        Promise.resolve(resumed).then(() => {
            if (disposed || !unlocked) return;
            levels(UNLOCK_FADE_MS);
            void loadCues().then(player => player?.warm(WARM_CUES));
            publish();
        }).catch(relock);
    }

    function arm() {
        if (armed || disposed) return;
        armed = true;
        for (const type of UNLOCK_EVENTS) root.addEventListener(type, onGesture, { capture: true, passive: true });
    }

    function disarm() {
        if (!armed) return;
        armed = false;
        for (const type of UNLOCK_EVENTS) root.removeEventListener(type, onGesture, { capture: true });
    }

    function relock() {
        if (disposed) return;
        unlocked = false;
        if (context) ramp(context, master.gain, 0, 0);
        pauseAll();
        arm();
        publish();
    }

    function onVisibility() {
        const nowHidden = document.visibilityState === 'hidden';
        if (nowHidden === hidden) return;
        hidden = nowHidden;
        if (!context || !unlocked) {
            publish();
            return;
        }
        if (hidden) {
            ramp(context, master.gain, 0, HIDE_FADE_MS);
            later(() => {
                if (!hidden) return;
                pauseAll();
                context.suspend().catch(noop);
            }, HIDE_FADE_MS + 20);
            publish();
            return;
        }
        context.resume().then(() => {
            if (hidden || disposed) return;
            syncPlayback();
            ramp(context, master.gain, masterLevel(), SHOW_FADE_MS);
        }).catch(relock);
    }

    function duck(ms = 2400) {
        if (!context) return;
        clearTimeout(duckTimer);
        ramp(context, duckBus.gain, 0.35, 120);
        duckTimer = later(() => ramp(context, duckBus.gain, 1, 900), ms);
    }

    async function flushSave() {
        clearTimeout(saveTimer);
        const patch = pendingPatch;
        pendingPatch = null;
        if (!patch || typeof state.api?.putSettings !== 'function') return;
        const send = revision => state.api.putSettings(revision ?? 0, { audio: patch });
        let saved = null;
        try {
            saved = await send(state.look?.revision);
        } catch (error) {
            const fresh = error?.code === 'settings_conflict' && error.data?.settings;
            if (fresh) saved = await send(fresh.revision).catch(() => null);
        }
        if (saved && state.look && Number.isInteger(saved.revision)) {
            state.look.revision = saved.revision;
            if (saved.values) state.look.values = saved.values;
        }
    }

    function queueSave(patch) {
        pendingPatch = { ...(pendingPatch || {}), ...patch };
        clearTimeout(saveTimer);
        saveTimer = later(() => void flushSave(), SAVE_DELAY_MS);
    }

    function adoptAccount() {
        const values = state.look?.values?.audio;
        if (accountSeen || !values) return;
        accountSeen = true;
        settings = normaliseAudio(values, settings);
        writeDevice(settings);
        levels();
    }

    function drawMute(button) {
        const label = settings.muted ? 'Unmute sound' : 'Mute sound';
        button.setAttribute('aria-pressed', String(settings.muted));
        button.setAttribute('aria-label', label);
        button.title = label;
        const glyph = button.querySelector('i');
        if (glyph) glyph.className = `fa-solid ${settings.muted ? 'fa-volume-xmark' : 'fa-volume-high'}`;
    }

    async function loadCatalogue() {
        try {
            const response = await fetch(CATALOGUE_URL, { credentials: 'same-origin', signal });
            const data = response.ok ? await response.json() : null;
            if (!data || disposed) return;
            tracks = Array.isArray(data.tracks) ? data.tracks : [];
            if (data.genreFamilies && typeof data.genreFamilies === 'object') families = data.genreFamilies;
            cues?.setTracks(tracks);
            if (unlocked) cues?.warm(WARM_CUES);
            repick();
        } catch {
            /* stays silent */
        }
    }

    const panel = () => Promise.resolve(loadStyles()).then(() => import('../components/audio-panel.js'));

    const api = {
        snapshot() {
            const track = nowPlaying?.track || null;
            return {
                settings: { ...settings },
                unlocked,
                mood,
                moodTitle: MOOD_TITLES[mood] || '',
                playing: Boolean(track) && canPlayMusic(),
                track: track ? { id: track.id, title: track.title || '', credit: track.credit || null, chapter: track.chapter || '' } : null,
                trackCount: tracks.length,
            };
        },
        settings: () => ({ ...settings }),
        update(patch, { save = true } = {}) {
            adoptAccount();
            const next = normaliseAudio(patch, settings);
            const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => settings[key] !== value));
            settings = next;
            writeDevice(settings);
            levels();
            syncPlayback();
            if (save && Object.keys(changed).length) queueSave(changed);
            return { ...settings };
        },
        toggleMute() {
            return api.update({ muted: !settings.muted }).muted;
        },
        bindMute(button) {
            if (!button || muteButtons.has(button)) return;
            muteButtons.add(button);
            button.addEventListener('click', () => api.toggleMute());
            drawMute(button);
        },
        subscribe(listener) {
            listeners.add(listener);
            listener(api.snapshot());
            return () => listeners.delete(listener);
        },
        voice: () => import('./voice.js').then(mod => mod.mountVoice(state, api, () => context && { context, bus: voiceBus, duck: duckBus })),
        view(name) {
            if (disposed) return;
            adoptAccount();
            screen = name || 'hall';
            loadCustom();
            if (screen !== 'table') {
                tableView = null;
                genre = '';
                turnCount = 0;
            }
            chooseMusic();
            if (/^(table|ending)$/.test(screen)) api.voice().catch(noop);
            if (screen === 'hall') void import('../components/optional-prompt.js').then(mod => mod.mountOptionalPrompt({ state, audio: api, loadStyles, nav })).catch(noop);
        },
        cue(type, data = {}) {
            if (disposed) return;
            if (type === 'view') {
                const events = cues ? cues.events(tableView, data) : [];
                tableView = data || null;
                genre = data?.frozen?.genre || '';
                turnCount = Array.isArray(data?.state?.turns) ? data.state.turns.length : 0;
                if (screen === 'table') chooseMusic();
                for (const event of events) api.cue(event.type, event.data);
                return;
            }
            if (type === 'battle-end' || type === 'ending') duck();
            if (!unlocked || hidden || settings.muted || !settings.sfxEnabled) return;
            cues?.event(type, data, { fewer: settings.fewerSounds });
        },
        test(cue = 'success') {
            if (!unlocked || settings.muted || !settings.sfxEnabled) return Promise.resolve(false);
            return loadCues().then(player => (player ? player.play(cue) : false));
        },
        refresh() {
            loadCustom(true);
            return loadCatalogue();
        },
        loadStyles,
        async openPanel(trigger, options = {}) {
            return (await panel()).openAudioPanel({ audio: api, trigger, host: root, ...options });
        },
        async renderControls(host, options = {}) {
            return (await panel()).renderAudioControls({ audio: api, host, ...options });
        },
        dispose() {
            if (disposed) return;
            void flushSave();
            disposed = true;
            disarm();
            document.removeEventListener('visibilitychange', onVisibility);
            for (const id of timers) clearTimeout(id);
            timers.clear();
            listeners.clear();
            muteButtons.clear();
            const closing = context;
            const stop = () => {
                for (const deck of decks) {
                    deck.el.pause();
                    deck.el.removeAttribute('src');
                }
                cues?.clear();
                closing?.close?.().catch(noop);
            };
            if (closing && unlocked) {
                ramp(closing, master.gain, 0, 200);
                setTimeout(stop, 220);
            } else {
                stop();
            }
            delete root.dataset.bkAudio;
            delete root.dataset.bkAudioTrack;
            delete root.dataset.bkAudioMood;
        },
    };

    document.addEventListener('visibilitychange', onVisibility);
    arm();
    status();
    void loadCatalogue();
    return api;
}
