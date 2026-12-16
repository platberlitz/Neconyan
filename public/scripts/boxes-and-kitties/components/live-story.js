/* Live story streaming into real VN bubbles and live stage actors. */

import { h } from '../ui.js';
import { classifyBubbleToneDetail } from '../shared/bubble-tone.js';
import { speakerOf } from '../shared/beats.js';
import { pendingPage } from '../views/story-pages.js';
import { quoteSpeech, renderAside, renderBubble } from './bubble.js';

const clean = value => (typeof value === 'string' ? value.trim() : '');
const HEAD = ['tag', 'speaker', 'speakerName', 'expression'];

function makeBeat(raw, view) {
    const tag = raw.tag || 'narrate';
    const text = typeof raw.text === 'string' ? raw.text : '';
    const speaker = speakerOf({ tag, speaker: raw.speaker || '', expression: raw.expression || 'neutral', text }, view || {});
    const isGm = speaker.role === 'gm';
    const detail = classifyBubbleToneDetail({ tag, role: speaker.role, expression: speaker.expression, text });
    return {
        kind: 'line',
        tag,
        role: speaker.role,
        speakerId: speaker.id,
        speakerKey: speaker.speakerKey,
        speakerName: (!isGm && clean(raw.speakerName)) || speaker.name,
        roleLabel: speaker.roleLabel,
        expression: speaker.expression,
        portraitUrl: speaker.portraitUrl,
        isSpriteArt: Boolean(speaker.isSpriteArt),
        isCatArt: speaker.isCatArt,
        text,
        tone: detail.tone,
        toneMixed: detail.mixed,
        badge: tag === 'player' ? 'Written by the Game Master' : (tag === 'aside' && !isGm ? 'Aside' : ''),
        badgeTone: tag === 'player' ? 'gm-voice' : (tag === 'aside' && !isGm ? 'aside' : ''),
        source: 'live',
        live: true,
    };
}

function syncTextInPlace(entry, text, kittyless) {
    const p = entry.textNode;
    if (!p) return;
    const beat = entry.beat;
    const shown = (beat.tag === 'say' || beat.tag === 'player') && text.trim() ? quoteSpeech(text) : text;
    const node = p.firstChild;
    if (node && node.nodeType === 3) {
        if (node.nodeValue !== shown) node.nodeValue = shown;
    } else {
        p.insertBefore(document.createTextNode(shown), p.firstChild || null);
    }
    if (!entry.done) {
        if (!entry.caret) entry.caret = h('span', { class: 'bk-working-dot bk-live-caret', 'aria-hidden': 'true' });
        if (entry.caret.parentNode !== p) p.appendChild(entry.caret);
    } else if (entry.caret && entry.caret.parentNode === p) {
        p.removeChild(entry.caret);
    }
    for (const copy of entry.copies || []) {
        const t = copy.querySelector('.bk-bubble-text');
        if (t) t.textContent = shown;
    }
    const detail = classifyBubbleToneDetail({ tag: beat.tag, role: beat.role, expression: beat.expression, text });
    const changed = detail.tone !== beat.tone || detail.mixed !== beat.toneMixed;
    beat.text = text;
    beat.tone = detail.tone;
    beat.toneMixed = detail.mixed;
    if (changed && entry.node) {
        const fresh = renderBubble({ ...beat, portraitUrl: '' }, { kittyless });
        for (const key of ['bkTone', 'bkLineTone', 'bkToneMixed']) {
            if (fresh.dataset[key]) entry.node.dataset[key] = fresh.dataset[key];
            else delete entry.node.dataset[key];
        }
        entry.node.querySelector('.bk-bubble-cue')?.remove();
        const cue = fresh.querySelector('.bk-bubble-cue');
        if (cue) entry.node.prepend(cue);
    }
}

export function createLiveStoryController({ getView, kittyless = false, onChange, onProp } = {}) {
    let list = [];
    let prop = null;

    const latestBeat = () => (list.length ? list[list.length - 1].beat : null);
    const notify = structural => onChange?.({ structural });
    const sync = (entry, text) => syncTextInPlace(entry, text, kittyless);
    const setProp = next => { prop = next; onProp?.(next); };

    function buildNode(entry) {
        entry.beat = makeBeat(entry.raw, typeof getView === 'function' ? getView() : {});
        const node = renderBubble(entry.beat, { kittyless });
        node.dataset.bkLive = 'true';
        node.dataset.bkBeatIndex = String(entry.index);
        entry.node = node;
        entry.textNode = node.querySelector('.bk-bubble-text');
        entry.caret = null;
        entry.copies = [];
        sync(entry, entry.raw.text);
        return entry;
    }

    function ensure(index, raw) {
        const hit = list.find(e => e.index === index);
        if (hit) return hit;
        const entry = {
            index,
            done: Boolean(raw.done),
            raw: {
                tag: raw.tag || 'narrate',
                speaker: raw.speaker || '',
                speakerName: raw.speakerName || '',
                expression: raw.expression || 'neutral',
                text: typeof raw.text === 'string' ? raw.text : '',
            },
            beat: null,
            node: null,
            textNode: null,
            caret: null,
        };
        buildNode(entry);
        list.push(entry);
        list.sort((a, b) => a.index - b.index);
        return entry;
    }

    function apply(event) {
        if (!event || typeof event !== 'object') return false;
        const { type } = event;
        if (type === 'story-start' || type === 'story-reset') {
            list = [];
            setProp(null);
            notify(true);
            return true;
        }
        if (type === 'story-snapshot') {
            list = [];
            for (const beat of Array.isArray(event.beats) ? event.beats : []) {
                ensure(Number.isInteger(beat.beatIndex) ? beat.beatIndex : list.length, { ...beat, text: beat.text ?? beat.fullText ?? '' });
            }
            setProp(event.prop || null);
            notify(true);
            return true;
        }
        if (type === 'story-prop') {
            if (event.prop && typeof event.prop === 'object') setProp(event.prop);
            return true;
        }
        if (type === 'beat-start') {
            ensure(Number.isInteger(event.beatIndex) ? event.beatIndex : list.length, event).done = false;
            notify(true);
            return true;
        }
        if (type === 'story-chunk' || type === 'beat-delta') {
            const idx = Number.isInteger(event.beatIndex) ? event.beatIndex : Math.max(0, list.length - 1);
            const existed = list.some(e => e.index === idx);
            const entry = ensure(idx, event);
            entry.raw.text = typeof event.fullText === 'string' ? event.fullText : `${entry.raw.text}${event.delta ?? event.text ?? ''}`;
            sync(entry, entry.raw.text);
            notify(!existed);
            return true;
        }
        if (type === 'beat-end') {
            const idx = Number.isInteger(event.beatIndex) ? event.beatIndex : Math.max(0, list.length - 1);
            const entry = ensure(idx, event);
            entry.done = true;
            if (typeof event.fullText === 'string' || typeof event.text === 'string') entry.raw.text = event.fullText ?? event.text;
            sync(entry, entry.raw.text);
            notify(false);
            return true;
        }
        if (type === 'beat-replace') {
            const idx = Number.isInteger(event.beatIndex) ? event.beatIndex : -1;
            if (event.removed) {
                const prev = list.length;
                list = list.filter(e => e.index !== idx);
                if (list.length !== prev) notify(true);
                return true;
            }
            const hit = list.find(e => e.index === idx);
            const nextRaw = {
                tag: event.tag || hit?.raw.tag || 'narrate',
                speaker: event.speaker ?? hit?.raw.speaker ?? '',
                speakerName: event.speakerName ?? hit?.raw.speakerName ?? '',
                expression: (event.expression ?? hit?.raw.expression) || 'neutral',
                text: event.fullText ?? event.text ?? hit?.raw.text ?? '',
            };
            if (!hit) {
                const created = ensure(idx >= 0 ? idx : list.length, { ...nextRaw, done: true });
                created.done = true;
                sync(created, nextRaw.text);
                notify(true);
                return true;
            }
            const headChanged = HEAD.some(key => hit.raw[key] !== nextRaw[key]);
            hit.raw = nextRaw;
            hit.done = true;
            if (headChanged) {
                const oldNode = hit.node;
                buildNode(hit);
                if (oldNode?.parentNode) oldNode.parentNode.replaceChild(hit.node, oldNode);
                notify(true);
            } else {
                sync(hit, nextRaw.text);
                notify(false);
            }
            return true;
        }
        return false;
    }

    function buildPages({ view, state, battle, battleView, isOpeningWaiting, pendingRuling, shortReport, tray, names, rolledShown, setRolledShown, allBeats, pageLimit }) {
        if (!list.length) return null;
        const pages = [];
        const add = (cls, firstPrefix = null, dataset = null) => {
            let main = null;
            list.forEach((entry, i) => {
                const beat = entry.beat;
                const aside = beat.tag === 'aside';
                allBeats.push(beat);
                entry.copies = [];
                const props = { class: `bk-page-inner ${cls} is-live${aside ? ' bk-page-inner--aside' : ''}`, 'data-i18n-ignore': 'true' };
                if (dataset || aside) props.dataset = aside ? { ...dataset, bkAsideSide: beat.role === 'player' ? 'end' : 'start' } : dataset;
                const body = aside ? renderAside(beat, main?.beat, { kittyless }, entry.node) : [entry.node];
                if (aside && body[0]) main.copies.push(body[0]);
                if (!aside) main = entry;
                pages.push({ kind: 'beat', live: true, label: beat.speakerName, beat, node: h('div', props, [i === 0 ? firstPrefix : null, ...body].filter(Boolean)) });
            });
        };
        if (battle && state.phase === 'narrating') {
            const rBeats = battleView?.reportBeats?.(view, { short: shortReport }) || [];
            allBeats.push(...rBeats);
            for (const beat of rBeats) pages.push({ kind: 'beat', label: beat.speakerName, beat, node: h('div', { class: 'bk-page-inner bk-entry is-battle', 'data-i18n-ignore': 'true' }, [renderBubble(beat, { kittyless })]) });
            add('bk-entry is-battle');
            const baseKey = `battle:${battle.encounterId}:${battle.round}:${battle.report?.round || 0}:${pageLimit}`;
            return { pages, baseKey, contentKey: `${baseKey}:${state.phase}:live:${list.length}`, dockWorking: true };
        }
        if (isOpeningWaiting) {
            add('bk-opening');
            const baseKey = `opening:${pageLimit}`;
            return { pages, baseKey, contentKey: `${baseKey}:live:${list.length}`, dockWorking: true };
        }
        const turns = Array.isArray(state.turns) ? state.turns : [];
        if (pendingRuling && !turns.some(t => t.n === pendingRuling.n)) {
            const ruling = tray(pendingRuling, names);
            if (ruling && rolledShown !== pendingRuling.n) ruling.dataset.bkFresh = 'true';
            setRolledShown(pendingRuling.n);
            const ds = { turn: String(pendingRuling.n) };
            if (pendingRuling.spoken) {
                pages.push(pendingPage(view, pendingRuling, ruling, kittyless, allBeats));
                add('bk-entry', null, ds);
            } else {
                add('bk-entry', ruling, ds);
            }
            const baseKey = `turn:${pendingRuling.n}:${pageLimit}`;
            return { pages, baseKey, contentKey: `${baseKey}:${state.phase}:live:${list.length}`, dockWorking: state.phase === 'narrating' };
        }
        const isEnding = state.status === 'ending' || state.phase === 'ending';
        if (state.phase === 'narrating' || isEnding) {
            add('bk-entry');
            const turnNum = Number(state.turn) || (turns.reduce((m, t) => Math.max(m, Number(t.n) || 0), 0) + 1);
            const baseKey = isEnding ? `epilogue:${pageLimit}` : `turn:${turnNum}:${pageLimit}`;
            return { pages, baseKey, contentKey: `${baseKey}:${state.phase}:live:${list.length}`, dockWorking: true };
        }
        return null;
    }

    function scrollNodes(className = 'bk-scroll-beats is-live') {
        return list.length ? h('div', { class: className, 'data-i18n-ignore': 'true' }, list.map((e) => {
            e.copies = [];
            return e.beat.tag === 'aside' ? renderAside(e.beat, null, { kittyless }, e.node)[1] : e.node;
        })) : null;
    }

    return {
        apply,
        buildPages,
        clear() { list = []; prop = null; },
        entries: () => list,
        hasBeats: () => list.length > 0,
        latestBeat,
        prop: () => prop,
        scrollNodes,
    };
}
