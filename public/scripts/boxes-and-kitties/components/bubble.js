import { setImageSource } from '../../loaded-images.js';
import { h } from '../ui.js';
import {
    classifyBubbleToneDetail,
    isAutoComicEnabled,
    normalizeBubbleTheme,
} from '../shared/bubble-tone.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Pure fixed SVG shapes for comic cues (currentColor, no innerHTML).
const CUE_SHAPES = Object.freeze({
    exclaim: ['0 0 28 24', [
        ['polygon', { points: '14,1 17,7 25,4 21,11 27,15 20,17 22,23 14,19 7,23 9,17 1,15 8,11 4,4 11,7', 'stroke-width': '1.8' }],
        ['path', { d: 'M14 7.5v5.5', 'stroke-width': '2' }],
        ['circle', { cx: '14', cy: '16.2', r: '1.25' }],
    ]],
    question: ['0 0 26 24', [
        ['path', { d: 'M9.5 8.5a3.8 3.8 0 0 1 7.2 1.2c0 2.2-2.7 2.8-2.7 4.8', 'stroke-width': '2.1' }],
        ['circle', { cx: '14', cy: '18.2', r: '1.3' }],
        ['path', { d: 'M5 17c-1.8-2-2.4-4.7-1.6-7.4', 'stroke-width': '1.4', opacity: '0.65' }],
    ]],
    'question-mixed': ['0 0 28 24', [
        ['path', { d: 'M7 8.5a3.5 3.5 0 0 1 6.6 1.1c0 2-2.4 2.5-2.4 4.4', 'stroke-width': '2' }],
        ['circle', { cx: '11.2', cy: '17.8', r: '1.25' }],
        ['path', { d: 'M20 6.5v7.5', 'stroke-width': '2.1' }],
        ['circle', { cx: '20', cy: '17.8', r: '1.25' }],
    ]],
    whisper: ['0 0 28 24', [
        ['path', { d: 'M4 12c2.5-2.2 5-2.2 7.5 0s5 2.2 7.5 0 3.5-1.5 5-1.5', 'stroke-width': '1.7', 'stroke-dasharray': '3 2.5' }],
        ['circle', { cx: '7', cy: '17', r: '1.1', opacity: '0.7' }],
        ['circle', { cx: '14', cy: '17.5', r: '1.1', opacity: '0.7' }],
        ['circle', { cx: '21', cy: '17', r: '1.1', opacity: '0.7' }],
    ]],
    thought: ['0 0 28 24', [
        ['path', { d: 'M8 14.5a3.5 3.5 0 0 1 .4-6.9 4.5 4.5 0 0 1 8.5-1.1 3.5 3.5 0 0 1 4.1 5.4A3 3 0 0 1 19.5 16H9.2A2.5 2.5 0 0 1 8 14.5Z', 'stroke-width': '1.7' }],
        ['circle', { cx: '9.5', cy: '19.3', r: '1.6', opacity: '0.8' }],
        ['circle', { cx: '6', cy: '21.8', r: '1.05', opacity: '0.65' }],
    ]],
    callout: ['0 0 28 24', [
        ['path', { d: 'M14 2.5 25 20.5H3L14 2.5Z', 'stroke-width': '1.8' }],
        ['path', { d: 'M14 8.5v5.5', 'stroke-width': '2' }],
        ['circle', { cx: '14', cy: '17.2', r: '1.2' }],
    ]],
});

function buildCueGlyph(tone, mixed = false) {
    const spec = CUE_SHAPES[tone === 'question' && mixed ? 'question-mixed' : tone];
    if (!spec || typeof document === 'undefined') return null;
    const svg = document.createElementNS(SVG_NS, 'svg');
    for (const [k, v] of [['viewBox', spec[0]], ['width', '26'], ['height', '22'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true'], ['focusable', 'false'], ['class', 'bk-bubble-cue-svg']]) {
        svg.setAttribute(k, v);
    }
    for (const [tag, attrs] of spec[1]) {
        const el = document.createElementNS(SVG_NS, tag);
        if (tag === 'circle') {
            el.setAttribute('fill', 'currentColor');
            el.setAttribute('stroke', 'none');
        }
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        svg.append(el);
    }
    return h('span', { class: 'bk-bubble-cue', 'aria-hidden': 'true', dataset: { bkCue: tone } }, [svg]);
}

function resolveBubbleRuntime(options = {}) {
    const root = options.root || (typeof document !== 'undefined' ? document.getElementById('bk-root') : null);
    const theme = normalizeBubbleTheme(options.bubbleTheme ?? root?.dataset?.bkBubble);
    const autoComic = typeof options.autoComic === 'boolean'
        ? options.autoComic
        : (options.autoComicMode != null
            ? isAutoComicEnabled({ theme, autoComic: options.autoComicMode })
            : (root?.dataset?.bkComicCues === 'on'
                ? true
                : (root?.dataset?.bkComicCues === 'off' ? false : isAutoComicEnabled({ theme, autoComic: 'auto' }))));
    return { theme, autoComic };
}

function monogramOf(name) {
    const clean = String(name ?? '').trim();
    if (!clean) return '?';
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
    return clean.slice(0, 2).toUpperCase();
}

function expressionLabel(expr) {
    const clean = String(expr ?? '').trim().toLowerCase();
    if (!clean || clean === 'neutral') return '';
    return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function quoteSpeech(text) {
    let clean = String(text ?? '').trim();
    if (clean.length >= 2) {
        const first = clean[0];
        const last = clean[clean.length - 1];
        const paired = (first === '"' && last === '"')
            || (first === '\'' && last === '\'')
            || (first === '\u201c' && last === '\u201d')
            || (first === '\u2018' && last === '\u2019');
        if (paired) clean = clean.slice(1, -1).trim();
    }
    return `\u2018${clean}\u2019`;
}

function fallbackSpeakerKey(beat, role, speakerId) {
    if (beat?.speakerKey) return beat.speakerKey;
    if (role === 'player' || speakerId === 'pc') return 'pc';
    if (role === 'gm') return speakerId && speakerId !== 'gm' ? `gm:${speakerId}` : 'gm:house';
    if (role === 'party') return `party:${speakerId || 'ally'}`;
    return `npc:${speakerId || 'npc'}`;
}

/**
 * Renders one Visual Novel dialogue or narration bubble with speaker nameplate,
 * role/expression metadata, optional persona provenance badge, comic cue and portrait.
 */
export function renderBubble(beat, options = {}) {
    const { kittyless = false, compact = false } = options;
    const tag = beat?.tag || 'narrate';
    const role = beat?.role || beat?.speaker?.role || (tag === 'player' || beat?.speakerId === 'pc' || beat?.speaker?.id === 'pc' ? 'player' : 'gm');
    const speakerName = beat?.speakerName || beat?.speaker?.name || (role === 'player' ? 'You' : 'Game Master');
    const speakerId = beat?.speakerId || beat?.speaker?.id || (role === 'player' ? 'pc' : role);
    const roleLabel = beat?.roleLabel || beat?.speaker?.roleLabel || '';
    const portraitUrl = beat?.portraitUrl || beat?.speaker?.portraitUrl || '';
    const isCatArt = Boolean(beat?.isCatArt ?? beat?.speaker?.isCatArt);
    const showPortrait = Boolean(portraitUrl) && !(kittyless && isCatArt);

    let media;
    if (showPortrait) {
        const img = h('img', {
            class: 'bk-bubble-portrait',
            alt: '',
            loading: 'eager',
            decoding: 'async',
            ...(isCatArt ? { dataset: { bkKind: 'sprite' } } : {}),
        });
        setImageSource(img, portraitUrl);
        media = h('div', { class: 'bk-bubble-media', 'aria-hidden': 'true' }, [img]);
    } else {
        media = h('div', { class: 'bk-bubble-media bk-bubble-media--mono', 'aria-hidden': 'true' }, [
            h('span', { class: 'bk-bubble-monogram', text: monogramOf(speakerName) }),
        ]);
    }

    const expr = (tag === 'say' || tag === 'player' || (tag === 'aside' && role !== 'gm'))
        ? expressionLabel(beat?.expression)
        : '';
    const headChildren = [
        h('span', { class: 'bk-bubble-name', text: speakerName }),
    ];
    if (roleLabel && tag !== 'narrate') {
        headChildren.push(h('span', { class: 'bk-bubble-role', text: roleLabel }));
    }
    if (expr) {
        headChildren.push(h('span', { class: 'bk-bubble-expr', text: expr }));
    }
    if (beat?.badge) {
        headChildren.push(h('span', {
            class: 'bk-bubble-badge',
            dataset: { bkBadge: beat.badgeTone || 'info' },
            text: beat.badge,
        }));
    }
    if (beat?.pageTotal > 1) {
        headChildren.push(h('span', {
            class: 'bk-bubble-part bk-num',
            text: `${beat.pagePart}/${beat.pageTotal}`,
        }));
    }

    let bodyNode;
    if (beat?.kind === 'spoken') {
        bodyNode = h('p', { class: 'bk-bubble-text bk-spoken' }, [
            h('span', { class: 'bk-spoken-line', text: quoteSpeech(beat.text) }),
        ]);
    } else if (beat?.kind === 'report') {
        bodyNode = h('div', { class: 'bk-bubble-text bk-bubble-report' }, [
            beat.fumble ? h('span', { class: 'bk-fumble', text: 'Fumble' }) : null,
            h('p', { class: 'bk-bubble-report-what', text: beat.text }),
            beat.roll ? h('span', { class: 'bk-report-roll bk-num', text: beat.roll }) : null,
            beat.outcomeWord ? h('strong', { class: 'bk-report-outcome', text: beat.outcomeWord }) : null,
            beat.detail ? h('p', { class: 'bk-bubble-report-detail', text: beat.detail }) : null,
        ]);
    } else if (tag === 'say' || tag === 'player') {
        bodyNode = h('p', { class: 'bk-bubble-text bk-say', text: quoteSpeech(beat.text) });
    } else if (tag === 'aside') {
        bodyNode = h('p', { class: 'bk-bubble-text bk-aside', text: beat.text });
    } else {
        bodyNode = h('p', { class: 'bk-bubble-text', text: beat?.text || '' });
    }

    const { theme, autoComic } = resolveBubbleRuntime(options);
    const classified = beat?.tone
        ? { tone: beat.tone, mixed: Boolean(beat.toneMixed) }
        : classifyBubbleToneDetail(beat);
    const activeTone = autoComic ? classified.tone : 'normal';
    const showCue = autoComic && activeTone !== 'normal';
    const cue = showCue ? buildCueGlyph(activeTone, classified.mixed) : null;

    const dataset = {
        bkRole: role,
        bkTag: tag,
        bkKind: beat?.kind || 'line',
        bkSpeaker: speakerId,
        bkSpeakerKey: fallbackSpeakerKey(beat, role, speakerId),
        bkBubble: theme,
        bkTone: activeTone,
        bkLineTone: classified.tone,
    };
    if (showCue && classified.mixed) dataset.bkToneMixed = 'true';

    return h('article', {
        class: ['bk-bubble', compact ? 'bk-bubble--compact' : ''].filter(Boolean).join(' '),
        dataset,
    }, [
        cue,
        media,
        h('div', { class: 'bk-bubble-body' }, [
            h('header', { class: 'bk-bubble-head' }, headChildren),
            bodyNode,
        ]),
    ]);
}

export function renderAside(beat, context, options = {}, node = renderBubble(beat, options)) {
    const prev = context ? renderBubble(context, { ...options, compact: true }) : null;
    if (prev) {
        prev.classList.add('bk-bubble--context');
        prev.dataset.bkContext = 'true';
        prev.setAttribute('aria-hidden', 'true');
    }
    return [prev, h('aside', { class: 'bk-aside-box', role: 'note', 'aria-label': `Aside from ${beat?.speakerName || 'the table'}` }, [node])];
}
