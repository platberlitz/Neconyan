/* global globalThis */
import assert from 'node:assert/strict';
import test from 'node:test';

import { installFakeDom } from './boxes-and-kitties-fake-dom.js';

const tick = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

function setupAudioEnv() {
    const doc = installFakeDom();
    if (!globalThis.MutationObserver) {
        globalThis.MutationObserver = class {
            constructor(cb) { this.cb = cb; }
            observe() {}
            disconnect() {}
        };
    }
    doc.hidden = false;
    return doc;
}

function makeLine(doc, text = 'A new page turns.') {
    const el = doc.createElement('div');
    el.className = 'bk-bubble';
    el.dataset.bkSpeakerKey = 'narrator';
    const body = doc.createElement('span');
    body.className = 'bk-bubble-text';
    body.textContent = text;
    const btn = doc.createElement('button');
    btn.className = 'bk-speak-btn';
    el.append(body, btn);
    const origQs = el.querySelector.bind(el);
    el.querySelector = sel => (sel.includes(':scope') ? btn : origQs(sel));
    return el;
}

test('BK09 (system): muted or zero volume blocks speechSynthesis.speak before line, cancels mid-line, and speaks after unmute', async () => {
    const doc = setupAudioEnv();
    const { mountVoice, stopVoice } = await import('../public/scripts/boxes-and-kitties/audio/voice.js');
    const prevFetch = globalThis.fetch;
    const prevUtter = globalThis.SpeechSynthesisUtterance;
    const prevSynth = globalThis.speechSynthesis;
    const events = [];
    let audioSettings = { muted: true, master: 0, voice: 0 };
    const subs = new Set();
    const audio = {
        settings: () => audioSettings,
        subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    };
    const emitAudio = next => { audioSettings = next; for (const fn of subs) fn(); };
    globalThis.fetch = async url => {
        if (String(url).includes('/csrf-token')) return Response.json({ token: 't' });
        if (String(url).includes('/voices')) return Response.json({ active: { mode: 'auto', provider: 'system' } });
        events.push(`fetch:${url}`);
        return Response.json({});
    };
    globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    globalThis.speechSynthesis = {
        getVoices: () => [{ name: 'Mock', lang: 'en-US' }],
        speak: u => events.push(`speak:${u.text}`),
        cancel: () => events.push('cancel'),
    };
    const ctl = new AbortController();
    const root = doc.createElement('div');
    const origQsa = root.querySelectorAll.bind(root);
    root.querySelectorAll = sel => (sel.includes(':is(') ? origQsa('.bk-bubble') : origQsa(sel));
    root.append(makeLine(doc, 'Quiet line.'));
    doc.body.append(root);
    try {
        mountVoice(
            { signal: ctl.signal, current: { view: 'table', campaignId: 'bk09-sys' }, root },
            audio,
            () => ({ context: { state: 'running', currentTime: 0 }, duck: { gain: { setTargetAtTime() {} } } }),
        );
        await tick(260);
        assert.deepEqual(events.filter(e => e.startsWith('speak:')), [], 'muted system voice must not speak');

        emitAudio({ muted: false, master: 1, voice: 1 });
        await tick(260);
        assert.ok(events.some(e => e.startsWith('speak:')), 'unmuting allows auto-speak');

        emitAudio({ muted: true, master: 1, voice: 1 });
        await tick(20);
        assert.ok(events.includes('cancel'), 'muting cancels active system speech');
    } finally {
        stopVoice();
        ctl.abort();
        globalThis.fetch = prevFetch;
        globalThis.SpeechSynthesisUtterance = prevUtter;
        globalThis.speechSynthesis = prevSynth;
    }
});

test('BK09 (paid openai): muted or zero volume blocks POST /voice/speak and unmuting allows speaking', async () => {
    const doc = setupAudioEnv();
    const { mountVoice, stopVoice } = await import('../public/scripts/boxes-and-kitties/audio/voice.js');
    const prevFetch = globalThis.fetch;
    const speakCalls = [];
    let audioSettings = { muted: true, master: 1, voice: 0 };
    const subs = new Set();
    const audio = {
        settings: () => audioSettings,
        subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    };
    const emitAudio = next => { audioSettings = next; for (const fn of subs) fn(); };
    globalThis.fetch = async url => {
        const u = String(url);
        if (u.includes('/csrf-token')) return Response.json({ token: 't' });
        if (u.includes('/voices')) return Response.json({ active: { mode: 'auto', provider: 'openai' } });
        if (u.includes('/voice/speak')) {
            speakCalls.push(u);
            return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
        }
        return Response.json({});
    };
    const ctl = new AbortController();
    const root = doc.createElement('div');
    const origQsa = root.querySelectorAll.bind(root);
    root.querySelectorAll = sel => (sel.includes(':is(') ? origQsa('.bk-bubble') : origQsa(sel));
    root.append(makeLine(doc, 'Paid line.'));
    doc.body.append(root);
    try {
        mountVoice(
            { signal: ctl.signal, current: { view: 'table', campaignId: 'bk09-paid' }, root },
            audio,
            () => ({
                context: {
                    state: 'running',
                    currentTime: 0,
                    decodeAudioData: async () => ({ duration: 1 }),
                    createBufferSource: () => ({ connect() {}, start() {}, stop() {}, onended: null }),
                },
                bus: {},
                duck: { gain: { setTargetAtTime() {} } },
            }),
        );
        await tick(260);
        assert.deepEqual(speakCalls, [], 'zero voice volume must not POST /voice/speak');

        emitAudio({ muted: false, master: 1, voice: 1 });
        await tick(260);
        assert.equal(speakCalls.length, 1, 'unmuting allows paid /voice/speak');
    } finally {
        stopVoice();
        ctl.abort();
        globalThis.fetch = prevFetch;
    }
});

test('BK10: spotifyFor suppresses late /spotify/play after mute and restores ducked volume + pauses on abort', async () => {
    const doc = setupAudioEnv();
    let observe;
    const prevObserver = globalThis.MutationObserver;
    globalThis.MutationObserver = class {
        constructor(cb) { observe = cb; }
        observe() {}
        disconnect() {}
    };
    const { spotifyFor } = await import('../public/scripts/boxes-and-kitties/audio/spotify.js');
    try {
        // Case A: mute during in-flight /spotify/status
        let muted = false;
        let onAudio;
        let releaseStatus;
        const ctlA = new AbortController();
        const callsA = [];
        const playerA = spotifyFor({
            root: doc.createElement('div'),
            audio: { settings: () => ({ musicEnabled: true, muted }), subscribe(fn) { onAudio = fn; return () => {}; }, update() {} },
            signal: ctlA.signal,
            api: {
                call: async (_method, p, b) => {
                    callsA.push([p, b]);
                    if (p.includes('status')) {
                        await new Promise(r => { releaseStatus = r; });
                        return { state: 'ready', device: { id: 'kitchen', volume: 70, supportsVolume: true } };
                    }
                    return { ok: true };
                },
            },
        });
        playerA.route({ uri: 'spotify:track:testA' });
        muted = true;
        onAudio();
        releaseStatus();
        await tick(30);
        ctlA.abort();
        await tick(20);
        assert.deepEqual(callsA.filter(([p]) => p.includes('/spotify/play')), [], 'BK10a: no /spotify/play after mute');

        // Case B: duck volume 70 -> 40, then abort restores 70 and pauses
        let releaseB;
        const ctlB = new AbortController();
        const callsB = [];
        const rootB = doc.createElement('div');
        const playerB = spotifyFor({
            root: rootB,
            audio: { settings: () => ({ musicEnabled: true, muted: false }), subscribe() { return () => {}; }, update() {} },
            signal: ctlB.signal,
            api: {
                call: async (_method, p, b) => {
                    callsB.push([p, b]);
                    if (p.includes('status')) {
                        await new Promise(r => { releaseB = r; });
                        return { state: 'ready', device: { id: 'kitchen', volume: 70, supportsVolume: true } };
                    }
                    return { ok: true };
                },
            },
        });
        playerB.route({ uri: 'spotify:track:testB' });
        releaseB();
        await tick(30);
        rootB.dataset.bkVoiceDuck = 'on';
        observe?.();
        await tick(30);
        ctlB.abort();
        await tick(30);
        const restore = callsB.find(([p, b]) => p.includes('/volume') && b?.percent === 70);
        const paused = callsB.find(([p]) => p.includes('/pause'));
        assert.ok(restore, `BK10b: expected volume restore to 70, saw ${JSON.stringify(callsB)}`);
        assert.ok(paused, `BK10b: expected /pause on abort, saw ${JSON.stringify(callsB)}`);
    } finally {
        globalThis.MutationObserver = prevObserver;
    }
});
