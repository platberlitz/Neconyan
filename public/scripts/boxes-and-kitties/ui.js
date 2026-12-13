export function h(tag, props = {}, children = []) {
    const element = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') element.className = value;
        else if (key === 'text') element.textContent = value;
        else if (key === 'dataset') Object.assign(element.dataset, value);
        else if (key === 'style') element.setAttribute('style', value);
        else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
        else if (value === true) element.setAttribute(key, '');
        else element.setAttribute(key, String(value));
    }
    append(element, children);
    return element;
}

export function append(element, children) {
    for (const child of [].concat(children ?? [])) {
        if (child === null || child === undefined || child === false) continue;
        element.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return element;
}

export function clear(element) {
    while (element?.firstChild) element.firstChild.remove();
    return element;
}

export function icon(name, extra = '') {
    return h('i', { class: ['fa-solid', name, extra].filter(Boolean).join(' '), 'aria-hidden': 'true' });
}

export function button(label, { variant = 'quiet', iconName = '', onclick, disabled = false, className = '', ...rest } = {}) {
    const classes = variant === 'primary'
        ? ['menu_button', 'menu_button_primary', 'bk-button', className]
        : variant === 'menu'
            ? ['menu_button', 'bk-button', className]
            : ['bk-button', `bk-button-${variant}`, className];
    return h('button', {
        type: 'button',
        class: classes.filter(Boolean).join(' '),
        disabled,
        onclick,
        ...rest,
    }, [iconName ? icon(iconName) : null, h('span', { text: label })]);
}

export function heading(text, level = 2, className = 'bk-heading') {
    return h(`h${level === 1 ? 1 : 2}`, { class: className, text });
}

export function sectionTitle(text) {
    return h('div', { class: 'bk-section-title', role: 'heading', 'aria-level': '3', text });
}

// Table Studio (section 8.16.10). Writes the drawn look onto #bk-root as fixed
// words and returns the CSS custom properties for <style id="bk-ui-vars">.
// `values` are already checked and capped, so nothing here reads free text.
const STAGE_HEIGHTS = {
    desktop: { short: 'min(30vh, 300px)', standard: 'min(46vh, 420px)', tall: 'min(60vh, 560px)' },
    phone: { short: 'clamp(140px, 22dvh, 190px)', standard: 'clamp(180px, 28dvh, 240px)', tall: 'clamp(220px, 36dvh, 310px)' },
};
const LAYOUT_HEIGHTS = {
    'phantom-stage': { desktop: { tall: 'min(72vh, 660px)' }, phone: { tall: '100%' } },
    'cinema-dock': { desktop: { tall: 'min(56vh, 520px)' }, phone: { tall: '38dvh' } },
    'standing-stage': { desktop: { tall: 'min(74vh, 680px)' }, phone: { tall: '100%' } },
    'casebook-column': { desktop: { short: '100%', standard: '100%', tall: '100%' }, phone: { short: '24dvh', standard: '28dvh', tall: '28dvh' } },
    'pantheon-plaque': { desktop: { tall: 'min(74vh, 680px)' }, phone: { tall: '100%' } },
    'classic-adv': { desktop: { tall: 'min(68vh, 640px)' }, phone: { tall: '100%' } },
    'nvl-overlay': { desktop: { tall: 'min(74vh, 680px)' }, phone: { tall: '100%' } },
    'tactical-minimal': { desktop: { short: '4rem' }, phone: { short: '4rem' } },
};
const SERIF_STACK = '\'Literata\', \'Iowan Old Style\', \'Palatino Linotype\', Palatino, \'Book Antiqua\', Georgia, serif';
const SANS_STACK = '\'Figtree\', system-ui, -apple-system, \'Segoe UI\', sans-serif';
const MEASURES = { narrow: '52ch', wide: '74ch' };
const VOICE = { subtle: 0.6, theatrical: 1.4 };
const DENSITY = { comfortable: 1, cosy: 0.85, dense: 0.7 };
const FOCUS = { left: '30%', centre: '50%', right: '70%' };
const SHADOWS = {
    flat: '0 0 0 1px var(--bk-rule)',
    deep: '0 2px 4px color-mix(in oklch, var(--bk-dark) 22%, transparent), 0 18px 44px color-mix(in oklch, var(--bk-dark) 38%, transparent)',
};
const CORNERS = { crisp: ['6px', '6px'], shell: ['var(--neconyan-control-radius, 12px)', 'var(--neconyan-control-radius, 12px)'] };

function stageHeight(preset, device, height) {
    return LAYOUT_HEIGHTS[preset]?.[device]?.[height] ?? STAGE_HEIGHTS[device][height];
}

function declarations(entries) {
    return entries.filter(([, value]) => value !== null && value !== undefined).map(([name, value]) => `${name}: ${value};`).join(' ');
}

export function lookCss(values, preset, genreHue = null) {
    const { stage, type, surface } = values;
    const density = DENSITY[surface.density] ?? 1;
    const scrimStart = Math.round(60 - stage.scrim * 0.57);
    const scrimMix = Math.min(96, 2 + stage.scrim * 2);
    const tint = surface.tint === 'off' || !surface.tintStrength ? null : surface.tint;
    const shared = declarations([
        ['--bk-genre-hue', Number.isFinite(genreHue) ? genreHue : null],
        ['--bk-scrim', `linear-gradient(180deg, transparent ${scrimStart}%, color-mix(in oklch, var(--bk-dark) ${scrimMix}%, transparent))`],
        ['--bk-vignette', stage.vignette ? null : 'linear-gradient(transparent, transparent)'],
        ['--bk-sprite-scale', Math.round(86 * stage.spriteScale) / 10000],
        ['--bk-actor-scale', Math.round(stage.spriteScale) / 100],
        ['--bk-sprite-shift', `${stage.spriteBaseline * 2}px`],
        ['--bk-focus-x', FOCUS[stage.spriteBias]],
        ['--bk-font-narration', type.font === 'storybook-serif' ? SERIF_STACK : type.font === 'crisp-sans' ? SANS_STACK : null],
        ['--bk-narration-size', type.size === 'follow' ? null : `${type.size}px`],
        ['--bk-narration-leading', type.lineHeight === 1.65 ? null : type.lineHeight],
        ['--bk-measure', MEASURES[type.measure] ?? null],
        ['--bk-voice-strength', VOICE[type.voiceStyling] ?? null],
        ['--bk-density', density],
        ['--bk-space', density === 1 ? null : `${density}rem`],
        ['--bk-plaque-gap', density === 1 ? null : `${Math.round(8 * density)}px`],
        ['--bk-radius-page', CORNERS[surface.corners]?.[0] ?? null],
        ['--bk-radius-plaque', CORNERS[surface.corners]?.[1] ?? null],
        ['--bk-shadow', SHADOWS[surface.shadow] ?? null],
        ['--bk-tint-colour', tint === 'secondary' ? 'var(--neco-accent-secondary, var(--neco-ginger))' : tint ? 'var(--neco-ginger)' : null],
        ['--bk-tint-amount', tint ? `${surface.tintStrength}%` : null],
        ['--bk-grain', surface.grain ? 'repeating-radial-gradient(circle at 17% 32%, color-mix(in oklch, var(--bk-ink) 5%, transparent) 0 1px, transparent 1px 3px)' : null],
    ]);
    // The stylesheet already holds the standard Folio heights, Compact Mode included.
    if (preset === 'storybook-folio' && stage.height === 'standard') return `#bk-root#bk-root { ${shared} }`;
    const desktop = `--bk-stage-height: ${stageHeight(preset, 'desktop', stage.height)};`;
    const phone = `--bk-stage-height: ${stageHeight(preset, 'phone', stage.height)};`;
    return `#bk-root#bk-root { ${shared} ${desktop} } @media (max-width: 768px) { #bk-root#bk-root { ${phone} } }`;
}

export function applyLook(root, values, preset) {
    const { stage, type, plaques, widgets, surface } = values;
    const bubbleTheme = values.bubble?.theme ?? 'storybook';
    const bubbleAutoComic = values.bubble?.autoComic ?? 'auto';
    const comicCuesOn = bubbleAutoComic === 'on' || (bubbleAutoComic === 'auto' && bubbleTheme === 'comic-manga');
    const dialogue = values.dialogue ?? {};
    Object.assign(root.dataset, {
        bkLayout: preset,
        bkFont: type.font,
        bkDensity: surface.density,
        bkPlaques: plaques.layout,
        bkOdds: plaques.odds,
        bkOrnaments: stage.ornaments,
        bkStakes: plaques.stakes,
        bkSeal: plaques.seal,
        bkDice: plaques.diceTheatre,
        bkSpeech: plaques.speech,
        bkFreeAction: plaques.freeAction,
        bkFit: stage.fit,
        bkFrame: stage.portraitFrame,
        bkSpriteBias: stage.spriteBias,
        bkPersona: stage.persona ?? 'auto',
        bkProps: stage.props ?? 'show',
        bkVoice: type.voiceStyling,
        bkFlow: type.flow ?? 'pages',
        bkCorners: surface.corners,
        bkTint: surface.tint,
        bkAtmosphere: surface.genreAtmosphere ? 'on' : 'off',
        bkMotion: surface.motion ?? 'follow',
        bkBubble: bubbleTheme,
        bkComicCues: comicCuesOn ? 'on' : 'off',
        bkDialogueMode: dialogue.mode ?? 'off',
        bkDialogueHighlight: dialogue.highlight ? 'on' : 'off',
        bkDialogueNarrator: dialogue.narrator ? 'on' : 'off',
    });
    for (const [name, place] of Object.entries(widgets)) root.dataset[`bkW${name[0].toUpperCase()}${name.slice(1)}`] = place;
    for (const [name, value] of Object.entries(values.battle ?? {})) root.dataset[`bkB${name[0].toUpperCase()}${name.slice(1)}`] = value;
}
