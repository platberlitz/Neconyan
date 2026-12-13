import { h } from '../ui.js';
import {
    classifyBubbleToneDetail,
    isAutoComicEnabled,
    normalizeBubbleTheme,
} from '../shared/bubble-tone.js';

const ROLE_LABELS = Object.freeze({ player: 'You', gm: 'GM', party: 'Party', npc: 'NPC' });
const TAG_LABELS = Object.freeze({
    say: 'Spoken',
    narrate: 'Narration',
    action: 'Action',
    thought: 'Thought',
    whisper: 'Whisper',
    callout: 'Callout',
});
const SVG_NS = 'http://www.w3.org/2000/svg';

// Pure fixed SVG shapes for comic cues (currentColor, no innerHTML).
const CUE_SHAPES = Object.freeze({
    exclaim: ['0 0 28 24', [
        ['polygon', { points: '14,1 17,7 25,4 21,11 27,15 20,17 22,23 14,19 7,23 9,17 1,15 8,11 4,4 11,7', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linejoin': 'round' }],
        ['path', { d: 'M14 7.5v5.5', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }],
        ['circle', { cx: '14', cy: '16.2', r: '1.25', fill: 'currentColor' }],
    ]],
    question: ['0 0 26 24', [
        ['path', { d: 'M9.5 8.5a3.8 3.8 0 0 1 7.2 1.2c0 2.2-2.7 2.8-2.7 4.8', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round' }],
        ['circle', { cx: '14', cy: '18.2', r: '1.3', fill: 'currentColor' }],
        ['path', { d: 'M5 17c-1.8-2-2.4-4.7-1.6-7.4', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', opacity: '0.65' }],
    ]],
    'question-mixed': ['0 0 28 24', [
        ['path', { d: 'M7 8.5a3.5 3.5 0 0 1 6.6 1.1c0 2-2.4 2.5-2.4 4.4', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }],
        ['circle', { cx: '11.2', cy: '17.8', r: '1.25', fill: 'currentColor' }],
        ['path', { d: 'M20 6.5v7.5', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round' }],
        ['circle', { cx: '20', cy: '17.8', r: '1.25', fill: 'currentColor' }],
    ]],
    whisper: ['0 0 28 24', [
        ['path', { d: 'M4 12c2.5-2.2 5-2.2 7.5 0s5 2.2 7.5 0 3.5-1.5 5-1.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-dasharray': '3 2.5' }],
        ['circle', { cx: '7', cy: '17', r: '1.1', fill: 'currentColor', opacity: '0.7' }],
        ['circle', { cx: '14', cy: '17.5', r: '1.1', fill: 'currentColor', opacity: '0.7' }],
        ['circle', { cx: '21', cy: '17', r: '1.1', fill: 'currentColor', opacity: '0.7' }],
    ]],
    thought: ['0 0 28 24', [
        ['path', { d: 'M8 14.5a3.5 3.5 0 0 1 .4-6.9 4.5 4.5 0 0 1 8.5-1.1 3.5 3.5 0 0 1 4.1 5.4A3 3 0 0 1 19.5 16H9.2A2.5 2.5 0 0 1 8 14.5Z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linejoin': 'round' }],
        ['circle', { cx: '9.5', cy: '19.3', r: '1.6', fill: 'currentColor', opacity: '0.8' }],
        ['circle', { cx: '6', cy: '21.8', r: '1.05', fill: 'currentColor', opacity: '0.65' }],
    ]],
    callout: ['0 0 28 24', [
        ['path', { d: 'M14 2.5 25 20.5H3L14 2.5Z', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linejoin': 'round' }],
        ['path', { d: 'M14 8.5v5.5', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }],
        ['circle', { cx: '14', cy: '17.2', r: '1.2', fill: 'currentColor' }],
    ]],
});

function buildCueGlyph(tone, mixed = false) {
    const spec = CUE_SHAPES[tone === 'question' && mixed ? 'question-mixed' : tone];
    if (!spec || typeof document === 'undefined') return null;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', spec[0]);
    svg.setAttribute('width', '26');
    svg.setAttribute('height', '22');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'bk-bubble-cue-svg');
    for (const [tag, attrs] of spec[1]) {
        const el = document.createElementNS(SVG_NS, tag);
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

function makeAvatar(speaker, { kittyless }) {
    const initial = (speaker.name || '?').trim().slice(0, 1).toUpperCase() || '?';
    const fallback = h('span', { class: 'bk-bubble-avatar-fallback', text: initial, 'aria-hidden': 'true' });
    const allowImage = speaker.portraitUrl && !(kittyless && speaker.isCatArt);
    if (!allowImage) {
        return h('span', { class: 'bk-bubble-avatar bk-bubble-avatar--initial', 'aria-hidden': 'true' }, [fallback]);
    }
    const img = h('img', {
        class: 'bk-bubble-avatar-img',
        src: speaker.portraitUrl,
        alt: '',
        decoding: 'async',
        loading: 'eager',
        onerror: () => {
            img.hidden = true;
            fallback.hidden = false;
        },
    });
    fallback.hidden = true;
    return h('span', { class: 'bk-bubble-avatar', 'aria-hidden': 'true' }, [img, fallback]);
}

export function renderBubble(beat, options = {}) {
    const { kittyless = false, compact = false } = options;
    const speaker = beat?.speaker || { role: 'gm', id: 'gm', name: 'Storyteller', roleLabel: 'GM' };
    const role = speaker.role || 'gm';
    const roleBadge = speaker.roleLabel || ROLE_LABELS[role] || 'Story';
    const tag = beat?.tag || 'narrate';
    const tagLabel = TAG_LABELS[tag] || '';
    const { theme, autoComic } = resolveBubbleRuntime(options);
    const classified = beat?.tone
        ? { tone: beat.tone, mixed: Boolean(beat.toneMixed) }
        : classifyBubbleToneDetail(beat);
    const activeTone = autoComic ? classified.tone : 'normal';
    const showCue = autoComic && activeTone !== 'normal';

    const header = h('header', { class: 'bk-bubble-head' }, [
        makeAvatar(speaker, { kittyless }),
        h('div', { class: 'bk-bubble-who' }, [
            h('span', { class: 'bk-bubble-name', text: speaker.name || 'Storyteller' }),
            h('span', { class: 'bk-bubble-role', text: roleBadge }),
            tagLabel && tag !== 'narrate' ? h('span', { class: 'bk-bubble-tag', text: tagLabel }) : null,
        ]),
    ]);

    const paragraphs = String(beat?.text || '')
        .split(/\n{2,}/)
        .map(part => part.trim())
        .filter(Boolean);
    const body = h(
        'div',
        { class: 'bk-bubble-text' },
        paragraphs.length
            ? paragraphs.map(text => h('p', { class: 'bk-bubble-p', text }))
            : [h('p', { class: 'bk-bubble-p', text: '' })],
    );

    const cue = showCue ? buildCueGlyph(activeTone, classified.mixed) : null;
    const classes = ['bk-bubble'];
    if (compact) classes.push('bk-bubble--compact');
    if (beat?.continuation) classes.push('bk-bubble--cont');

    const dataset = {
        bkRole: role,
        bkTag: tag,
        bkKind: beat?.kind || 'narrate',
        bkSpeaker: speaker.id || role,
        bkBubble: theme,
        bkTone: activeTone,
        bkLineTone: classified.tone,
    };
    if (showCue && classified.mixed) dataset.bkToneMixed = 'true';

    return h('article', { class: classes.join(' '), dataset }, [cue, header, body]);
}
