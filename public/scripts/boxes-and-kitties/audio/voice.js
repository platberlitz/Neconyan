import { getExtensionCapability } from '../../neconyan-conversation/extension-capabilities.js';
import { button, h, icon, sectionTitle } from '../ui.js';

const LINES = ':is(.bk-pages, .bk-scroll-beats, .bk-party-chat-pages) .bk-bubble[data-bk-speaker-key]:not([data-bk-context]), .bk-ending .bk-epilogue > p, .bk-report-line';
const FAIL = 'The voice service did not answer.';
const NO_SERVICE = 'Choose a voice service in Workshop first.';
const MODES = [['off', 'Off'], ['tap', 'Tap to speak'], ['auto', 'Auto-speak']];
const spoken = new Set();
const syncs = new Set();
let token, info, job, voice, spare, demoted, duckTimer, autoTimer;
let fails = 0;

async function call(method, path, body, signal) {
    token ||= fetch('/csrf-token').then(r => r.json()).then(d => d.token, () => (token = null, ''));
    const response = await fetch('/api/boxes-and-kitties' + path, {
        method, signal, cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await token },
        body: body && JSON.stringify(body),
    });
    const data = /json/.test(response.headers.get('content-type')) ? await response.json().catch(() => ({})) : await response.blob();
    if (!response.ok) throw new Error(data.message || FAIL);
    return data;
}

const hash = text => [...text].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
const norm = key => String(key || '').replace(/^((?:gm|party|npc|enemy):[^:]+):.*$/, '$1');
const voiceAudible = () => {
    const s = voice?.audio?.settings?.();
    return !s || (!s.muted && Number(s.master) > 0 && Number(s.voice) > 0);
};
const live = el => el?.isConnected && !el.closest('[data-bk-active="false"], [inert], [aria-hidden="true"]');
const lineKey = el => [el.dataset.bkPartyLine, el.dataset.bkSpeakerKey, lineText(el)].join('|');
const mode = () => (v => demoted && v === 'auto' ? 'tap' : v)(info?.active?.mode || 'off');
const graph = () => voice?.graph() || (spare ||= (c => ({ context: c, bus: c.destination }))(new AudioContext()));

function announce(text) {
    const node = voice?.root.querySelector('.bk-announce');
    if (node) node.textContent = text;
}

function pick(provider, key, narrator, pool) {
    for (const k of narrator ? ['narrator', key] : [key]) {
        for (const entry of [info?.campaign?.entries?.[k], info?.account?.entries?.[k]]) if (entry?.provider === provider && entry.voiceId) return entry.voiceId;
    }
    return pool[hash(key) % pool.length] || '';
}

function lineText(el) {
    const text = (el.querySelector('.bk-bubble-text') || el).textContent.replace(/\s+/g, ' ').trim();
    const cut = text.slice(0, 600);
    return text.length > 600 && /[.!?]/.test(cut) ? cut.replace(/[^.!?]*$/, '') : cut;
}

function setState(el, state) {
    if (!el) return;
    el.dataset.bkVoiceState = state;
    const btn = el.querySelector(':scope > .bk-speak-btn');
    if (!btn) return;
    const busy = /loading|speaking/.test(state);
    btn.dataset.state = state;
    btn.setAttribute('aria-pressed', busy);
    btn.setAttribute('aria-label', btn.title = busy ? 'Stop reading' : 'Read this line aloud');
}

function duck(on) {
    clearTimeout(duckTimer);
    const apply = value => {
        const g = voice?.graph();
        g?.duck.gain.setTargetAtTime(value, g.context.currentTime, value < 1 ? 0.06 : 0.2);
        if (voice) voice.root.dataset.bkVoiceDuck = value < 1 ? 'on' : 'off';
    };
    if (on) apply(0.25);
    else duckTimer = setTimeout(apply, 500, 1);
}

async function playBlob(run, blob) {
    const { context: c, bus } = graph();
    const buffer = await c.decodeAudioData(await blob.arrayBuffer()).catch(() => { throw new Error(FAIL); });
    if (run.ctl.signal.aborted) return;
    const source = c.createBufferSource();
    const gain = c.createGain();
    source.buffer = buffer;
    source.connect(gain).connect(bus);
    return new Promise(resolve => {
        source.onended = resolve;
        run.stop = () => {
            gain.gain.setTargetAtTime(0, c.currentTime, 0.02);
            try { source.stop(c.currentTime + 0.06); } catch { resolve(); }
        };
        run.on();
        source.start();
    });
}

function systemVoices() {
    const all = globalThis.speechSynthesis?.getVoices() || [], en = all.filter(v => /^en/i.test(v.lang));
    return en.length ? en : all;
}

function speakSystem(run, text, name) {
    const synth = globalThis.speechSynthesis;
    if (!synth) throw new Error('This browser has no built-in voices.');
    const line = new SpeechSynthesisUtterance(text);
    line.voice = systemVoices().find(v => v.name === name) || null;
    return new Promise((resolve, reject) => {
        line.onstart = run.on;
        line.onend = resolve;
        line.onerror = event => /interrupted|canceled/.test(event.error) ? resolve() : reject(new Error(FAIL));
        run.stop = () => { synth.cancel(); resolve(); };
        synth.speak(line);
    });
}

function kokoro() {
    const tts = getExtensionCapability('tts');
    if (!tts?.synthesise) throw new Error('Kokoro needs the TTS extension turned on.');
    return tts;
}

export async function browserVoices(provider) {
    if (provider === 'system') return systemVoices().map(v => v.name);
    return provider === 'kokoro' ? (await kokoro().kokoroVoices?.()) || [] : [];
}

async function utter(run, { provider, key, narrator, text, voiceId, campaignId }) {
    const { signal } = run.ctl;
    const silent = () => signal.aborted || (run.el && !voiceAudible());
    const name = () => browserVoices(provider).then(pool => voiceId || pick(provider, key, narrator, pool));
    if (provider === 'system') {
        const chosen = await name();
        if (silent()) return;
        return speakSystem(run, text, chosen);
    }
    const blobs = provider === 'kokoro'
        ? await (async () => {
            const chosen = await name();
            if (silent()) return [];
            return kokoro().synthesise(text, chosen, { signal });
        })()
        : await (async () => {
            if (silent()) return [];
            return [await call('POST', '/voice/speak', { campaignId: campaignId || undefined, speakerKey: key, narrator, text, ...(voiceId && { provider, voiceId }) }, signal)];
        })();
    for (const blob of blobs) if (!silent()) await playBlob(run, blob);
}

export function stopVoice() {
    const run = job;
    if (!run) return;
    job = null;
    run.ctl.abort();
    run.stop?.();
    setState(run.el, 'idle');
    duck(false);
}

async function start(el, options) {
    stopVoice();
    const run = job = { el, ctl: new AbortController(), on: () => { if (job === run) { setState(el, 'speaking'); duck(true); } } };
    setState(el, 'loading');
    try {
        if (!options.provider) throw new Error(NO_SERVICE);
        await utter(run, options);
        fails = 0;
    } catch (error) {
        if (run.ctl.signal.aborted) return;
        if (!el) throw error;
        if (++fails > 2 && mode() === 'auto') { demoted = true; sync(); }
        setState(el, 'error');
        announce(error.message);
        setTimeout(() => el.dataset.bkVoiceState === 'error' && setState(el, 'idle'), 3000);
    } finally {
        if (job === run) {
            job = null;
            duck(false);
            if (el?.dataset.bkVoiceState !== 'error') setState(el, 'idle');
            queueAuto();
        }
    }
}

function speak(el) {
    if (!voiceAudible()) {
        announce('Sound is muted or voice volume is off.');
        return Promise.resolve();
    }
    const key = norm(el.dataset.bkSpeakerKey) || 'narrator';
    spoken.add(lineKey(el));
    return start(el, {
        provider: info?.active?.provider,
        key,
        narrator: key === 'narrator' || el.dataset.bkTag === 'narrate',
        text: lineText(el),
        campaignId: voice?.state.current?.campaignId,
    });
}

export function previewVoice({ provider, voiceId, speakerKey = 'narrator', text, campaignId }) {
    return start(null, { provider, voiceId, key: norm(speakerKey), narrator: speakerKey === 'narrator', text, campaignId });
}

function queueAuto() {
    clearTimeout(autoTimer);
    if (voice && mode() === 'auto' && voiceAudible()) autoTimer = setTimeout(() => {
        if (job || mode() !== 'auto' || document.hidden || !voiceAudible() || voice?.graph()?.context.state !== 'running') return;
        const scope = voice.root.querySelector('.bk-party-chat[open]') || voice.root;
        const next = [...scope.querySelectorAll(LINES)]
            .find(el => live(el) && !el.closest('[data-bk-live="true"], .bk-report-line') && !spoken.has(lineKey(el)));
        if (next) speak(next);
    }, 180);
}

function scan() {
    if (!voice) return;
    const { root, state } = voice;
    if (!/^(table|ending)$/.test(state.current?.view)) return stopVoice();
    if ((state.current.campaignId || '') !== voice.campaignId) return void load();
    const value = root.dataset.bkVoice = mode();
    const lines = root.querySelectorAll(LINES);
    for (const el of lines) {
        const btn = el.querySelector(':scope > .bk-speak-btn');
        if (value === 'off') {
            btn?.remove();
            delete el.dataset.bkVoiceLine;
        } else if (!btn) {
            el.dataset.bkVoiceLine = 'true';
            el.append(h('button', {
                type: 'button',
                class: 'bk-speak-btn',
                onclick: event => { event.stopPropagation(); job?.el === el ? stopVoice() : speak(el); },
            }, [icon('fa-volume-high')]));
            setState(el, el.dataset.bkVoiceState || 'idle');
        }
    }
    if (!voice.primed) {
        voice.primed = true;
        for (const el of lines) if (el.closest('.bk-scroll-beats')) spoken.add(lineKey(el));
    }
    queueAuto();
}

function sync() {
    for (const draw of syncs) draw();
}

async function load() {
    const id = voice.campaignId = voice.state.current?.campaignId || '';
    voice.primed = false;
    spoken.clear();
    info = await call('GET', '/voices' + (id && `?campaign=${encodeURIComponent(id)}`)).catch(() => null);
    sync();
    scan();
}

async function setMode(id) {
    try {
        info = { ...await call('PUT', '/voices', { mode: id }), campaign: info?.campaign };
        demoted = false;
        fails = 0;
        if (id === 'auto' && voice) {
            spoken.clear();
            voice.primed = false;
        }
    } catch (error) {
        announce(error.message);
    }
    if (mode() === 'off') stopVoice();
    sync();
    scan();
}

function voiceControls() {
    const group = h('div', { class: 'bk-voice-modes', role: 'group', 'aria-label': 'Voices' });
    const hint = h('p', { class: 'bk-sound-hint' });
    const section = h('section', { class: 'bk-voice-controls', 'aria-label': 'Voices' }, [sectionTitle('Voices'), group, hint]);
    const draw = () => {
        if (!section.isConnected && section.dataset.bkShown) return void syncs.delete(draw);
        if (section.isConnected) section.dataset.bkShown = 'true';
        group.replaceChildren(...MODES.map(([id, label]) => button(label, {
            variant: 'menu',
            className: 'bk-voice-mode',
            'aria-pressed': String(mode() === id),
            dataset: { bkVoiceMode: id },
            onclick: () => void setMode(id),
        })));
        hint.textContent = !info?.active?.provider ? NO_SERVICE : demoted ? 'Auto-speak is paused after three misses. Tap a line to hear it.' : '';
        hint.hidden = !hint.textContent;
    };
    syncs.add(draw);
    draw();
    if (!info) refreshVoices().catch(() => {});
    return section;
}

export async function refreshVoices() {
    if (voice) return load();
    info = { ...await call('GET', '/voices'), campaign: info?.campaign };
    sync();
}

const controller = Object.freeze({ controls: voiceControls, refresh: refreshVoices, stop: stopVoice });

export function mountVoice(state, audio, graphOf) {
    if (voice?.state === state) {
        scan();
        return controller;
    }
    const root = state.root;
    const observer = new MutationObserver(() => {
        if (job?.el && !live(job.el)) stopVoice();
        voice.frame ||= requestAnimationFrame(() => { if (voice) { voice.frame = 0; scan(); } });
    });
    voice = { state, root, audio, graph: graphOf, campaignId: null };
    audio.loadStyles?.();
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-bk-active', 'inert'] });
    const hide = () => document.hidden && stopVoice();
    document.addEventListener('visibilitychange', hide);
    let wasAudible = voiceAudible();
    const unsubscribe = audio.subscribe?.(() => {
        const audible = voiceAudible();
        if (!audible) {
            clearTimeout(autoTimer);
            if (job?.el) stopVoice();
        } else if (!wasAudible) {
            queueAuto();
        }
        wasAudible = audible;
    }) || (() => {});
    state.signal?.addEventListener('abort', () => {
        observer.disconnect();
        unsubscribe();
        document.removeEventListener('visibilitychange', hide);
        stopVoice();
        clearTimeout(autoTimer);
        voice = null;
    }, { once: true });
    load();
    return controller;
}
