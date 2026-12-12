import { setImageSource } from '../../loaded-images.js';
import { h } from '../ui.js';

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

/**
 * Renders one Visual Novel dialogue or narration bubble with speaker nameplate,
 * role/expression metadata, optional persona provenance badge and portrait or monogram.
 */
export function renderBubble(beat, { kittyless = false, compact = false } = {}) {
    const role = beat?.role || 'gm';
    const tag = beat?.tag || 'narrate';
    const showPortrait = Boolean(beat?.portraitUrl) && !(kittyless && beat?.isCatArt);

    let media;
    if (showPortrait) {
        const img = h('img', {
            class: 'bk-bubble-portrait',
            alt: '',
            loading: 'eager',
            decoding: 'async',
            ...(beat?.isCatArt ? { dataset: { bkKind: 'sprite' } } : {}),
        });
        setImageSource(img, beat.portraitUrl);
        media = h('div', { class: 'bk-bubble-media', 'aria-hidden': 'true' }, [img]);
    } else {
        media = h('div', { class: 'bk-bubble-media bk-bubble-media--mono', 'aria-hidden': 'true' }, [
            h('span', { class: 'bk-bubble-monogram', text: monogramOf(beat?.speakerName) }),
        ]);
    }

    const expr = tag === 'say' || tag === 'player' ? expressionLabel(beat?.expression) : '';
    const headChildren = [
        h('span', { class: 'bk-bubble-name', text: beat?.speakerName || 'Game Master' }),
    ];
    if (beat?.roleLabel && tag !== 'narrate') {
        headChildren.push(h('span', { class: 'bk-bubble-role', text: beat.roleLabel }));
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

    return h('article', {
        class: ['bk-bubble', compact ? 'bk-bubble--compact' : ''].filter(Boolean).join(' '),
        dataset: {
            bkRole: role,
            bkTag: tag,
            bkKind: beat?.kind || 'line',
            bkSpeaker: beat?.speakerId || role,
        },
    }, [
        media,
        h('div', { class: 'bk-bubble-body' }, [
            h('header', { class: 'bk-bubble-head' }, headChildren),
            bodyNode,
        ]),
    ]);
}
