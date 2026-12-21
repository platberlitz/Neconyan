/* The one place a styled clue becomes a frame: sandboxed scripts, no same-origin, CSP inside, clamped height. */

import { PROP_DESIGN_CSP, decodePropText, escapePropHtml, propBlockHtml, validatePropDesign } from '../shared/prop-design.js';

const MIN_HEIGHT = 120;
const MAX_HEIGHT = 2400;
const NONCE_RE = /^[a-z0-9]{8,32}$/;
let sequence = 0;
const PALETTE_VARS = {
    parchment: ['#f3e7c9', '#3b2a17', '#8a3b1c', '#c9b28a'],
    ink: ['#1d2230', '#ece6d8', '#d8a74c', '#3a4258'],
    neon: ['#0d0f1a', '#c9fff4', '#ff5aa8', '#2a3452'],
    slate: ['#2b313a', '#e6ebf0', '#86bbdc', '#4a5562'],
    rose: ['#f7e3e6', '#4a2030', '#a8324f', '#dfb4be'],
    moss: ['#e6ecd8', '#263021', '#55752a', '#b5c29c'],
};

const TYPE_FACES = {
    serif: 'Georgia, \'Times New Roman\', serif',
    sans: 'system-ui, -apple-system, Segoe UI, sans-serif',
    mono: 'ui-monospace, Menlo, Consolas, monospace',
    hand: '\'Segoe Print\', \'Bradley Hand\', \'Comic Sans MS\', cursive',
};

const STYLE = [
    '*{box-sizing:border-box}html,body{margin:0;background:transparent}',
    'body{color:var(--i);font:16px/1.5 var(--f);padding:6px;overflow-wrap:anywhere}',
    '.o{position:relative;background:var(--b);border:1px solid var(--e);border-radius:10px;padding:18px 18px 14px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.25)}',
    '.k{display:block;font-size:.72rem;letter-spacing:.14em;text-transform:uppercase;color:var(--a)}',
    'h1{margin:.1em 0 .5em;font-size:1.3rem;line-height:1.25}',
    '.pg p{margin:0 0 .6em}.pg strong,.pg em,.pg code{color:inherit}.pg code{font-family:' + TYPE_FACES.mono + ';background:rgba(127,127,127,.18);padding:0 .25em;border-radius:3px}',
    '.ctl{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}',
    'button{min-height:44px;min-width:44px;padding:0 14px;border-radius:8px;border:1px solid var(--a);background:transparent;color:var(--i);font:inherit;cursor:pointer}',
    'button[aria-pressed=true],button[aria-selected=true]{background:var(--a);color:var(--b)}',
    'button:focus-visible{outline:2px solid var(--a);outline-offset:2px}',
    '@media (hover:hover){button:not([aria-pressed=true],[aria-selected=true]):hover{background:color-mix(in srgb,var(--a) 22%,transparent)}}',
    '.st{align-self:center;font-variant-numeric:tabular-nums;color:var(--a)}',
    '.m{position:absolute;pointer-events:none}',
    '.m-ink-stain{top:-18px;right:-14px;width:84px;height:70px;border-radius:50%;background:radial-gradient(circle at 40% 45%,rgba(20,10,0,.35),rgba(20,10,0,.12) 55%,transparent 70%)}',
    '.m-seal{right:14px;bottom:12px;width:46px;height:46px;border-radius:50%;background:var(--a);opacity:.85;box-shadow:inset 0 0 0 5px rgba(0,0,0,.18)}',
    '.m-stamp{top:14px;right:16px;width:74px;height:30px;border:3px double var(--a);border-radius:4px;transform:rotate(-12deg);opacity:.7}',
    '.m-fold{inset:0;background:linear-gradient(135deg,transparent 49.6%,rgba(0,0,0,.12) 50%,transparent 50.6%)}',
    '.m-tape{top:-6px;left:50%;width:96px;height:22px;margin-left:-48px;background:rgba(255,255,255,.45);transform:rotate(-3deg)}',
    '.m-redaction{left:18px;bottom:16px;width:38%;height:12px;background:var(--i);opacity:.85}',
    '.m-grid{inset:0;background-image:linear-gradient(var(--e) 1px,transparent 1px),linear-gradient(90deg,var(--e) 1px,transparent 1px);background-size:22px 22px;opacity:.35}',
    '.o>*:not(.m){position:relative}',
    '.f-receipt .o{max-width:22rem;margin:0 auto;border-style:dashed none;border-width:2px;border-radius:0}',
    '.f-docket .o{border-width:2px;border-top:10px solid var(--a)}',
    '.f-letter .o{padding:24px 24px 18px}',
    '.f-dial .o{text-align:center}.f-dial .ctl{justify-content:center}',
    '.f-terminal .o{background:#0b0f0c;color:#a7f3c0;border-color:#1f3a2a}.f-terminal .k,.f-terminal .st{color:#5fe39a}.f-terminal{--a:#5fe39a;--b:#0b0f0c;--i:#a7f3c0}',
    '.f-scroll .o{border-width:10px 1px;border-radius:4px}',
    '.f-clipping .o{transform:rotate(-.6deg);border-style:dashed}',
    '.f-map .o{background-image:repeating-linear-gradient(0deg,transparent 0 21px,var(--e) 21px 22px),repeating-linear-gradient(90deg,transparent 0 21px,var(--e) 21px 22px)}',
    '.f-dossier .o{border-left:12px solid var(--a)}',
    '[hidden]{display:none!important}',
    'body:not(.rm) .pg{animation:in .22s ease-out}',
    '@keyframes in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}',
    '@media (prefers-reduced-motion:reduce){*{animation-duration:0s!important;transition-duration:0s!important}}',
].join('');

const SCRIPT = [
    '(function(){var b=document.body,m=b.getAttribute("data-i"),ps=[].slice.call(document.querySelectorAll(".pg")),bs=[].slice.call(document.querySelectorAll(".ctl button")),st=document.querySelector(".st"),i=0;',
    'function h(){try{parent.postMessage({bk:"prop-height",n:N,h:Math.ceil(b.getBoundingClientRect().height)},"*")}catch(e){}}',
    'function set(k){i=(k+ps.length)%ps.length;ps.forEach(function(p,j){p.hidden=m==="reveal"?(j>0&&i===0):j!==i});',
    'bs.forEach(function(x,j){if(m==="tabs")x.setAttribute("aria-selected",String(j===i));else if(m!=="dial"){x.setAttribute("aria-pressed",String(i===1));x.textContent=i===1?x.getAttribute("data-b"):x.getAttribute("data-a")}});',
    'if(st)st.textContent=(i+1)+" / "+ps.length;h()}',
    'bs.forEach(function(x,j){x.addEventListener("click",function(){set(m==="tabs"?j:i+1)})});',
    'if(m!=="none")set(0);if(typeof ResizeObserver==="function")new ResizeObserver(h).observe(b);addEventListener("load",h);h()})();',
].join('');

const LABELS = {
    flip: ['Turn over', 'Turn back'],
    reveal: ['Reveal', 'Hide again'],
    dial: ['Turn the dial'],
};

function panel(prop, list) {
    return `<div class="pg">${list.map(index => `<p>${propBlockHtml(prop.blocks[index]?.text)}</p>`).join('')}</div>`;
}

/**
 * Builds the self-contained document for an `<iframe sandbox="allow-scripts">`.
 * Text is escaped, the CSP meta comes first in head, and the only script is the fixed one above.
 */
export function buildPropDesignDocument(prop, design, { reducedMotion = false, nonce = '', kindLabel = '', labels = {} } = {}) {
    const blocks = Array.isArray(prop?.blocks) ? prop.blocks : [];
    const recipe = validatePropDesign(design, blocks.length);
    if (!recipe) return '';
    const key = NONCE_RE.test(String(nonce)) ? String(nonce) : '';
    const [b, i, a, e] = PALETTE_VARS[recipe.palette];
    const text = { ...LABELS, ...labels };
    const mode = recipe.interaction;
    let panels;
    if (mode === 'flip' || mode === 'reveal') panels = [panel(prop, recipe.front), panel(prop, recipe.back)];
    else if (mode === 'tabs' || mode === 'dial') panels = recipe.front.map(index => panel(prop, [index]));
    else panels = [panel(prop, recipe.front)];
    let controls = '';
    if (mode === 'flip' || mode === 'reveal') {
        const [one, two] = text[mode];
        controls = `<button type="button" aria-pressed="false" data-a="${escapePropHtml(one)}" data-b="${escapePropHtml(two)}">${escapePropHtml(one)}</button>`;
    } else if (mode === 'tabs') {
        controls = panels.map((_, index) => `<button type="button" role="tab" aria-selected="${index === 0}">${index + 1}</button>`).join('');
    } else if (mode === 'dial') {
        controls = `<button type="button">${escapePropHtml(text.dial[0])}</button><span class="st" aria-live="polite">1 / ${panels.length}</span>`;
    }
    const marks = recipe.marks.map(mark => `<i class="m m-${mark}" aria-hidden="true"></i>`).join('');
    const classes = [`f-${recipe.form}`, `p-${recipe.palette}`, `t-${recipe.type}`, reducedMotion ? 'rm' : ''].filter(Boolean).join(' ');
    return '<!doctype html><html lang="en"><head>'
        + `<meta http-equiv="Content-Security-Policy" content="${PROP_DESIGN_CSP}">`
        + '<meta charset="utf-8"><meta name="referrer" content="no-referrer">'
        + '<meta name="viewport" content="width=device-width,initial-scale=1">'
        + `<style>:root{--b:${b};--i:${i};--a:${a};--e:${e};--f:${TYPE_FACES[recipe.type]}}${STYLE}</style>`
        + `</head><body class="${classes}" data-i="${mode}"><article class="o">${marks}`
        + `<header><span class="k">${escapePropHtml(kindLabel || prop?.kind || '')}</span><h1>${escapePropHtml(decodePropText(String(prop?.title ?? '')))}</h1></header>`
        + panels.join('')
        + (controls ? `<div class="ctl"${mode === 'tabs' ? ' role="tablist"' : ''}>${controls}</div>` : '')
        + `</article><script>var N=${JSON.stringify(key)};${SCRIPT}</script></body></html>`;
}

// The nonce only tags height messages; the frame identity check is the real guard.
function makeNonce() {
    sequence += 1;
    return `${Date.now().toString(36)}${sequence.toString(36)}${Math.floor(performance.now() * 1000).toString(36)}`.slice(-32);
}

export function createPropFrame({ prop, design, kindLabel = '', reducedMotion = false } = {}) {
    const nonce = makeNonce();
    const html = buildPropDesignDocument(prop, design, { reducedMotion, nonce, kindLabel });
    if (!html) return null;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', `${kindLabel || 'Object'}: ${prop.title}`);
    frame.className = 'bk-prop-frame';
    const onMessage = (event) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data;
        if (!data || typeof data !== 'object' || data.bk !== 'prop-height' || data.n !== nonce) return;
        const height = Number(data.h);
        if (!Number.isFinite(height)) return;
        const clamped = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)));
        frame.style.setProperty('--bk-prop-frame-h', `${clamped}px`);
        frame.dataset.bkReady = 'true';
    };
    window.addEventListener('message', onMessage);
    frame.srcdoc = html;
    return {
        frame,
        destroy() {
            window.removeEventListener('message', onMessage);
            frame.removeAttribute('srcdoc');
            frame.remove();
        },
    };
}
