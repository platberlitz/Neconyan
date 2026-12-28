/**
 * Renderers for the five tracker archetypes (panel, profile, slots, statcard, chip), followed by
 * the cards with their own layout: Relationship, the multi-script tracker cards and Memory Shard.
 * Each archetype takes a spec plus resolved tokens and returns a single-line `replaceString`.
 */

import {
    DARK_CANVAS, DARK_INK, LIGHT_CANVAS, LIGHT_INK, colorToCss, composite, contrastRatio,
    flattenColor, mixColors, parseColor, readableColor, relativeLuminance,
} from '../color.js';
import { getStock } from '../stock.js';
import { accentAt, alpha } from '../tokens.js';
import {
    bodyPanel, borderValue, chip, collapsible, decl, decorative, frameDecoration, headerChip,
    layeredBackground, needsPositioning, ornament, pairSlot, part, pill, rootAttrs, row,
    safeValue, section, slot, statTile, surfaceBackground, surfaceFill, weldedRadius, withExtra,
} from './parts.js';
import {
    renderLiminalBanner, renderLiminalCensus, renderLiminalCertificate,
    renderLiminalChip, renderLiminalCommittee, renderLiminalRecordRow,
    renderLiminalLore, renderLiminalMeanwhile, renderLiminalPrewrap,
    renderLiminalWinds,
} from './ethereality.js';

/** Archetypes A and B: a header chip over one or two body rows. */
export function renderPanel(spec, tokens, options) {
    if (spec.variant === 'liminal-banner') return renderLiminalBanner(spec, tokens, options);
    if (spec.variant === 'liminal-lore') return renderLiminalLore(spec, tokens, options);
    if (spec.variant === 'liminal-record-row') return renderLiminalRecordRow(spec, tokens, options);
    if (spec.variant === 'liminal-certificate') return renderLiminalCertificate(spec, tokens, options);
    if (spec.variant === 'liminal-committee') return renderLiminalCommittee(spec, tokens, options);
    if (spec.variant === 'liminal-meanwhile') return renderLiminalMeanwhile(spec, tokens, options);
    if (spec.variant === 'liminal-prewrap') return renderLiminalPrewrap(spec, tokens, options);
    if (spec.variant === 'quest') return renderQuest(spec, tokens, options);

    const rows = spec.rows
        .map((rowSpec, index) => row(rowSpec, tokens, spec.accent, index))
        .join('');
    const open = resolveOpen(spec, options);
    return collapsible(spec, tokens, headerChip(spec, tokens) + bodyPanel(tokens, rows), { open });
}

const QUEST_STYLE = '<style>'
    + '.ratq-text:empty,.ratq-part:not(:has(.ratq-text:not(:empty))){display:none}'
    + '.ratq-done,.ratq-left{display:block;position:relative;padding-left:1.6em}'
    + '.ratq-done::before,.ratq-left::before{content:"";position:absolute;left:.15em;top:.32em;box-sizing:border-box;width:.9em;height:.9em;border:1.5px solid currentColor;border-radius:3px}'
    + '.ratq-done::after{content:"";position:absolute;left:.44em;top:.4em;box-sizing:border-box;width:.32em;height:.58em;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg)}'
    + '</style>';

/** Quest Log: goal, a checklist each for done and left, the outcome, then any other line of the block. */
function renderQuest(spec, tokens, options) {
    const rows = spec.rows.map((rowSpec, index) => {
        const groups = (rowSpec.spans ?? [[rowSpec.g, rowSpec.g]]).flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i));
        const mark = rowSpec.mark ? ` ratq-${rowSpec.mark}` : '';
        const values = groups.map(g => `<span class="ratq-text${mark}">$${g}</span>`).join('');
        const html = row(rowSpec, tokens, spec.accent, index).replace(`>$${rowSpec.g}</span>`, () => `>${values}</span>`);
        return `<div class="ratq-part">${html}</div>`;
    }).join('');
    const open = resolveOpen(spec, options);
    return collapsible(spec, tokens, headerChip(spec, tokens) + bodyPanel(tokens, QUEST_STYLE + rows), { open });
}

/** Archetype C: a header chip over a stack of labelled sections. */
export function renderProfile(spec, tokens, options) {
    if (spec.variant === 'liminal-census') return renderLiminalCensus(spec, tokens, options);

    const open = resolveOpen(spec, options);

    if (spec.tier === 'minor') {
        // The minor tier is degenerate in stock: one compact row with bullet-separated
        // fragments rather than a section per field.
        const bulletGlyph = decorative(tokens.glyph.bullet, tokens);
        const bullet = bulletGlyph ? `${bulletGlyph} ` : '';
        const inner = spec.sections
            .map((sectionSpec, index) => (index === 0
                ? `<span${part('section-value')}>$${sectionSpec.g}</span>`
                : `<br><span${part('section-value')}${decl({ color: tokens.on.muted })}>${bullet}$${sectionSpec.g}</span>`))
            .join('');
        const compact = `<div${part('row')}${decl({
            padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
            background: surfaceFill(tokens, tokens.surface.row),
            'border-radius': tokens.radius.row,
            'overflow-wrap': 'anywhere',
        })}>${inner}</div>`;
        return collapsible(spec, tokens, headerChip(spec, tokens) + bodyPanel(tokens, compact), { open });
    }

    const sections = spec.sections
        .map((sectionSpec, index) => section(sectionSpec, tokens, { tier: spec.tier, index }))
        .join('');
    return collapsible(spec, tokens, headerChip(spec, tokens) + bodyPanel(tokens, sections), { open });
}

/**
 * Archetype D: a header chip over a fixed number of slots. Unmatched groups interpolate
 * to an empty string, so unused slots must render as removable empty elements.
 */
export function renderSlots(spec, tokens, options) {
    if (spec.variant === 'liminal-winds') return renderLiminalWinds(spec, tokens, options);

    const open = resolveOpen(spec, options);
    const items = spec.slots.map((slotSpec, index) => {
        const accentIndex = spec.rainbow ? spec.accent + index : spec.accent;
        return spec.kv
            ? pairSlot(slotSpec, tokens, accentIndex, index)
            : slot(slotSpec, tokens, accentIndex, index);
    }).join('');
    const listTag = spec.slots.some(slotSpec => slotSpec.number) ? 'div' : 'ul';
    const slots = spec.kv
        ? `<dl role="list"${part('slots')}${decl({ margin: '0', padding: '0' })}>${items}</dl>`
        : `<${listTag} role="list"${part('slots')}${decl({ margin: '0', padding: '0', 'list-style': 'none' })}>${items}</${listTag}>`;

    return collapsible(spec, tokens, headerChip(spec, tokens) + bodyPanel(tokens, slots), { open });
}

/** Archetype E: a responsive stat grid, a condition pill, and a change row. */
export function renderStatcard(spec, tokens, options) {
    if (spec.key === 'relationship-bond') return renderRelationshipBond(spec, tokens, options);
    if (spec.key === 'relationship') return renderRelationshipTracker(spec, tokens, options);

    const open = resolveOpen(spec, options);

    const grid = `<dl${part('grid')}${decl({
        display: 'grid',
        'grid-template-columns': 'repeat(auto-fit,minmax(120px,1fr))',
        gap: tokens.space.gap,
        margin: `0 0 ${tokens.space.gap}`,
    })}>${spec.stats.map(statSpec => statTile(statSpec, tokens, options)).join('')}</dl>`;

    const accent = accentAt(tokens, spec.accent);
    const conditionGlyph = decorative(tokens.glyph.section, tokens);
    const conditionRow = spec.pill
        ? `<div${part('row')}${decl({
            padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
            background: surfaceFill(tokens, tokens.surface.row),
            'border-left': tokens.line.edgeSide === 'none' ? '' : `${tokens.line.edge} ${tokens.line.style} ${accent}`,
            'border-radius': tokens.radius.row,
            'margin-bottom': tokens.space.rowGap,
        })}>`
            + `<span${part('row-label')}${decl({ color: tokens.on.label, 'font-size': tokens.type.labelSize })}>`
            + `${conditionGlyph}${conditionGlyph ? ' ' : ''}${spec.pill.label}:</span> `
            + `<span${part('row-value')}>${pill(`$${spec.pill.g}`, tokens, accent)}</span>`
            + '</div>'
        : '';

    const rows = spec.rows.map(rowSpec => row(rowSpec, tokens, spec.accent, 0)).join('');

    return collapsible(
        spec,
        tokens,
        headerChip(spec, tokens) + bodyPanel(tokens, grid + conditionRow + rows),
        { open },
    );
}

/** Archetype F: an inline chip. Stock uses a span for references and a div for changes. */
export function renderChip(spec, tokens) {
    if (spec.variant === 'liminal-chip') return renderLiminalChip(spec, tokens);
    return chip(spec, tokens, { tag: spec.key === 'npc-rel' ? 'div' : 'span' });
}

/**
 * `openDefaults` lets a user override every panel's initial state; 'theme' keeps whatever
 * the spec inherited from stock.
 */
function resolveOpen(spec, options = {}) {
    switch (options.openDefaults) {
        case 'all-open': return true;
        case 'all-closed': return false;
        default: return Boolean(spec.open);
    }
}

export { resolveOpen };

/**
 * Faithful, theme-aware renderers for the Relationship Bond (`tpl-relationship-tracker`,
 * 21 capture groups) and classic Relationship Tracker (6 capture groups).
 *
 * Preserves the original Dating Sim visual hierarchy (full-bleed route banner, dual conic
 * ring portraits, 3-step route progress stepper, 2x2 Heart/Trust/Wants/Guard stat grid,
 * 2-column Likes/Dislikes cards, Tell quote bar, concealed Unsaid spoiler drawer, tilted
 * Keepsake Memory card, Would Say Yes To invitation card, and Turning Point / Next
 * Threshold footer grid) while binding every surface, border, typography and text token
 * to the active Regex Agent Theme and its contrast guarantees.
 */

function ringPortrait(initialGroup, nameGroup, tokens, { size = '30px', ringPadding = '2px', fontSize = '12px' } = {}) {
    const primary = accentAt(tokens, 6);
    const secondary = accentAt(tokens, 2);
    const tertiary = accentAt(tokens, 4);
    return `<span${part('portrait')}${decl({
        position: 'relative',
        display: 'inline-flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: size,
        height: size,
        'min-width': size,
        'border-radius': '50%',
        padding: ringPadding,
        background: `conic-gradient(from 180deg,${primary},${secondary},${tertiary},${primary})`,
        'box-shadow': `0 2px 8px ${alpha(primary, 0.28)}`,
        'vertical-align': 'middle',
        'flex-shrink': '0',
    })}><span${decl({
        position: 'relative',
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'center',
        width: '100%',
        height: '100%',
        'border-radius': '50%',
        overflow: 'hidden',
        background: surfaceFill(tokens, tokens.surface.row),
        color: tokens.on.strong,
        'font-weight': '700',
        'font-size': fontSize,
    })}>$${initialGroup}<span${decl({
        position: 'absolute',
        inset: '0',
        'border-radius': '50%',
        background: `url(&quot;/thumbnail/portrait?name=$${nameGroup}&amp;char={{char}}&quot;) center 18%/cover no-repeat`,
    })}></span></span></span>`;
}

function smallBadge(text, tokens, accentIndex, { icon = '' } = {}) {
    const accent = accentAt(tokens, accentIndex);
    const glyph = icon ? decorative(icon, tokens) : '';
    const prefix = glyph ? `${glyph} ` : '';
    return `<span${part('pill')}${decl({
        display: 'inline-flex',
        'align-items': 'center',
        gap: '3px',
        padding: '2px 8px',
        'border-radius': tokens.radius.pill,
        background: surfaceFill(tokens, alpha(accent, 0.14)),
        border: `1px solid ${alpha(accent, 0.28)}`,
        color: tokens.on.accents[accentIndex],
        'font-size': tokens.type.labelSize,
        'font-weight': tokens.type.labelWeight,
    })}>${prefix}${text}</span>`;
}

function microHeader(label, icon, tokens, accentIndex) {
    const glyph = icon ? decorative(icon, tokens) : '';
    const prefix = glyph ? `${glyph} ` : '';
    return `<div${part('row-label')}${decl({
        color: tokens.on.accents[accentIndex],
        'font-size': tokens.type.labelSize,
        'font-weight': tokens.type.labelWeight,
        'letter-spacing': '0.08em',
        'text-transform': 'uppercase',
        'margin-bottom': '4px',
    })}>${prefix}${label}</div>`;
}

/**
 * Full 21-group Dating Sim Relationship Bond card (`tpl-relationship-tracker`).
 */
export function renderRelationshipBond(spec, tokens, options = {}) {
    const open = resolveOpen(spec, options);
    const primary = accentAt(tokens, 6);
    const secondary = accentAt(tokens, 5);
    const warmAccent = accentAt(tokens, 2);
    const goldAccent = accentAt(tokens, 3);
    const posAccent = accentAt(tokens, 4);

    // 1. Summary bar: 30x30 ring portrait + name/stage stack + right status pill & chevron
    const summaryStyle = withExtra(decl({
        display: 'flex',
        'flex-wrap': 'wrap',
        'align-items': 'center',
        gap: '10px',
        padding: `${tokens.space.headPadY} ${tokens.space.headPadX}`,
        background: surfaceBackground(tokens, tokens.surface.headFrom, tokens.surface.headTo, '135deg'),
        'border-radius': weldedRadius(tokens.radius.head, 'top'),
        border: borderValue(tokens, tokens.line.head),
        'box-shadow': tokens.shadow.head,
        color: tokens.on.head,
        'font-family': tokens.type.family,
        'font-size': tokens.type.headSize,
        cursor: 'pointer',
        position: needsPositioning(tokens) ? 'relative' : '',
        'list-style': 'none',
    }), tokens, 'header');

    const heartIcon = decorative(spec.icon || '💞', tokens);
    const chevronGlyph = tokens.glyph.chevron
        ? ` <span aria-hidden="true"${part('chevron')}${decl({ opacity: '0.65', display: 'inline-block' })}>${tokens.glyph.chevron}</span>`
        : '';

    const summaryInner = ornament(tokens, 'headerBefore')
        + ringPortrait(1, 2, tokens, { size: '30px', ringPadding: '2px', fontSize: '12px' })
        // The name keeps at least 7em; on a narrow card the status pill moves to its own line
        + `<span${decl({ flex: '1 1 0', 'min-width': 'min(7em, 100%)', 'line-height': '1.25' })}>`
        + `<b${decl({ color: tokens.on.head, 'font-weight': tokens.type.headWeight })}>${heartIcon ? `${heartIcon} ` : ''}$2</b>`
        + `<span${decl({ display: 'block', color: tokens.on.muted, 'font-size': tokens.type.labelSize })}>$3 · $4</span>`
        + '</span>'
        + `<span${decl({
            color: tokens.on.accents[6],
            'font-size': tokens.type.labelSize,
            'font-weight': tokens.type.labelWeight,
            'margin-left': 'auto',
        })}>$5${chevronGlyph}</span>`
        + ornament(tokens, 'headerAfter');

    const header = `<summary${part('header')}${summaryStyle}>${summaryInner}</summary>`;

    // 2. Top full-bleed route banner
    const routeBanner = `<div${part('row')}${decl({
        margin: `-${tokens.space.bodyPad} -${tokens.space.bodyPad} ${tokens.space.gap}`,
        padding: `6px ${tokens.space.bodyPad}`,
        background: surfaceFill(tokens, alpha(primary, 0.14)),
        'border-bottom': `1px solid ${alpha(primary, 0.24)}`,
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'space-between',
        gap: '8px',
        'flex-wrap': 'wrap',
    })}>`
        + `<span${part('row-label')}${decl({
            'font-size': tokens.type.labelSize,
            'font-weight': tokens.type.labelWeight,
            'letter-spacing': '0.12em',
            'text-transform': 'uppercase',
            color: tokens.on.accents[6],
        })}>${decorative('✦', tokens)}${tokens.glyphMode === 'none' ? '' : ' '}Route</span>`
        + `<b${part('row-value')}${decl({
            color: tokens.on.strong,
            'font-size': tokens.type.bodySize,
            'font-weight': tokens.type.valueWeight,
        })}>$6</b>`
        + '</div>';

    // 3. Hero identity row (64x64 conic-ring portrait + display name + 3 stage/archetype/status pills)
    const heroIdentity = `<div${part('hero')}${decl({
        display: 'flex',
        'align-items': 'center',
        gap: '14px',
        'margin-bottom': tokens.space.gap,
        'flex-wrap': 'wrap',
    })}>`
        + ringPortrait(1, 2, tokens, { size: '64px', ringPadding: '3px', fontSize: '22px' })
        + `<div${decl({ flex: '1', 'min-width': '150px' })}>`
        + `<div${decl({
            'font-size': tokens.type.valueSize,
            'font-weight': '700',
            color: tokens.on.strong,
            'letter-spacing': '0.01em',
            'margin-bottom': '6px',
        })}>$2</div>`
        + `<div${decl({ display: 'flex', 'flex-wrap': 'wrap', gap: '5px' })}>`
        + smallBadge('$3', tokens, 6, { icon: '🪜' })
        + smallBadge('$4', tokens, 5)
        + smallBadge('$5', tokens, 2)
        + '</div></div></div>';

    // 4. Route progress 3-step horizontal stepper ($7 -> $8 -> $9)
    const routeStepper = `<div${part('row')}${decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: surfaceFill(tokens, tokens.surface.row),
        border: `1px solid ${alpha(primary, 0.2)}`,
        'border-radius': tokens.radius.row,
        'margin-bottom': tokens.space.gap,
    })}>`
        + microHeader('Route Progress', '💘', tokens, 6)
        + `<div${part('stepper')}${decl({
            display: 'flex',
            'align-items': 'center',
            gap: '6px',
            'flex-wrap': 'wrap',
            'font-size': tokens.type.labelSize,
        })}>`
        + `<span${part('step-past')}${decl({
            padding: '4px 9px',
            'border-radius': tokens.radius.pill,
            background: surfaceFill(tokens, alpha(primary, 0.08)),
            border: `1px solid ${alpha(primary, 0.2)}`,
            color: tokens.on.muted,
            'overflow-wrap': 'anywhere',
        })}>$7</span>`
        + `<span aria-hidden="true"${part('step-line')}${decl({
            flex: '1',
            'min-width': '10px',
            height: '2px',
            background: `linear-gradient(90deg,${alpha(primary, 0.25)},${primary})`,
        })}></span>`
        + `<span${part('step-current')}${decl({
            padding: '5px 11px',
            'border-radius': tokens.radius.pill,
            background: surfaceFill(tokens, alpha(primary, 0.2)),
            border: `1px solid ${alpha(primary, 0.55)}`,
            color: tokens.on.strong,
            'font-weight': '700',
            'box-shadow': `0 2px 10px ${alpha(primary, 0.22)}`,
            'overflow-wrap': 'anywhere',
        })}>${decorative('♥', tokens)}${tokens.glyphMode === 'none' ? '' : ' '}$8</span>`
        + `<span aria-hidden="true"${part('step-line')}${decl({
            flex: '1',
            'min-width': '10px',
            height: '0',
            'border-top': `2px dashed ${alpha(primary, 0.35)}`,
        })}></span>`
        + `<span${part('step-next')}${decl({
            padding: '4px 9px',
            'border-radius': tokens.radius.pill,
            background: surfaceFill(tokens, tokens.surface.rowAlt),
            border: `1px dashed ${alpha(secondary, 0.38)}`,
            color: tokens.on.body,
            'overflow-wrap': 'anywhere',
        })}>${decorative('🔒', tokens)}${tokens.glyphMode === 'none' ? '' : ' '}$9</span>`
        + '</div></div>';

    // 5. 2x2 stat grid (Heart $10, Trust $11, Wants $12, Guard $13)
    const statGrid = `<dl${part('grid')}${decl({
        display: 'grid',
        'grid-template-columns': 'repeat(auto-fit,minmax(135px,1fr))',
        gap: tokens.space.gap,
        margin: `0 0 ${tokens.space.gap}`,
    })}>${spec.stats.map(statSpec => statTile(statSpec, tokens, options)).join('')}</dl>`;

    // 6. 2-column Likes ($14) / Dislikes ($15) cards
    const affinityGrid = `<div${part('grid')}${decl({
        display: 'grid',
        'grid-template-columns': 'repeat(auto-fit,minmax(140px,1fr))',
        gap: tokens.space.gap,
        'margin-bottom': tokens.space.gap,
    })}>`
        + `<div${part('row')}${decl({
            padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
            background: surfaceFill(tokens, alpha(posAccent, 0.1)),
            border: `1px solid ${alpha(posAccent, 0.24)}`,
            'border-radius': tokens.radius.row,
            'overflow-wrap': 'anywhere',
        })}>${microHeader('Likes', '🎁', tokens, 4)}<span${part('row-value')}>$14</span></div>`
        + `<div${part('row')}${decl({
            padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
            background: surfaceFill(tokens, alpha(primary, 0.1)),
            border: `1px solid ${alpha(primary, 0.24)}`,
            'border-radius': tokens.radius.row,
            'overflow-wrap': 'anywhere',
        })}>${microHeader('Dislikes', '🚫', tokens, 6)}<span${part('row-value')}>$15</span></div>`
        + '</div>';

    // 7. Tell quote bar ($16)
    const tellBar = `<div${part('row')}${decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: surfaceFill(tokens, tokens.surface.row),
        'border-left': `3px solid ${primary}`,
        'border-radius': `4px ${tokens.radius.row} ${tokens.radius.row} 4px`,
        'margin-bottom': tokens.space.rowGap,
        'font-style': 'italic',
        color: tokens.on.body,
        'overflow-wrap': 'anywhere',
    })}>`
        + `<span${part('row-label')}${decl({
            color: tokens.on.accents[6],
            'font-style': 'normal',
            'font-size': tokens.type.labelSize,
            'font-weight': tokens.type.labelWeight,
        })}>${decorative('👁', tokens)}${tokens.glyphMode === 'none' ? '' : ' '}Tell:</span> `
        + `<span${part('row-value')}>$16</span>`
        + '</div>';

    // 8. Unsaid concealed spoiler drawer ($17) - preserves exact `<details data-rat-part="row"><summary>...Unsaid:...</summary><span data-rat-part="row-value">$17</span></details>` contract
    const unsaidStyle = withExtra(decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: surfaceFill(tokens, alpha(secondary, 0.1)),
        border: `1px dashed ${alpha(secondary, 0.35)}`,
        'border-radius': tokens.radius.row,
        'margin-bottom': tokens.space.gap,
        'overflow-wrap': 'anywhere',
    }), tokens, 'rowAlt');

    const unsaidLabel = `<span${part('row-label')}${decl({
        color: tokens.on.accents[5],
        'font-size': tokens.type.labelSize,
        'font-weight': tokens.type.labelWeight,
        'text-transform': tokens.type.labelCase === 'none' ? '' : tokens.type.labelCase,
    })}>${decorative('💭', tokens)}${tokens.glyphMode === 'none' ? '' : ' '}Unsaid:</span>`
        + `<span${decl({
            'margin-left': '6px',
            color: tokens.on.muted,
            'font-size': tokens.type.labelSize,
            'font-style': 'italic',
        })}>(tap to read)</span>`;

    const unsaidDrawer = `<details${part('row')}${unsaidStyle}><summary>${unsaidLabel}</summary>`
        + `<span${part('row-value')}>$17</span></details>`;

    // 9. Keepsake Memory polaroid/note card ($18)
    const keepsakeCard = `<div${part('row')}${decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: surfaceFill(tokens, alpha(goldAccent, 0.12)),
        border: `1px solid ${alpha(goldAccent, 0.28)}`,
        'border-radius': tokens.radius.row,
        'box-shadow': tokens.shadow.body === 'none' ? '' : `0 4px 12px ${alpha('#000000', 0.16)}`,
        transform: 'rotate(-0.45deg)',
        outline: '1px solid transparent',
        'backface-visibility': 'hidden',
        'margin-bottom': tokens.space.gap,
        'overflow-wrap': 'anywhere',
    })}>`
        + microHeader('Keepsake Memory', '📸', tokens, 3)
        + `<span${part('row-value')}${decl({
            display: 'block',
            'font-style': 'italic',
            color: tokens.on.strong,
        })}>$18</span>`
        + '</div>';

    // 10. Would Say Yes To date invitation card ($19)
    const dateCard = `<div${part('row')}${decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: layeredBackground(tokens, [
            `linear-gradient(135deg,${alpha(primary, 0.14)},${alpha(secondary, 0.12)})`,
        ]),
        border: `1px solid ${alpha(primary, 0.28)}`,
        'border-radius': tokens.radius.row,
        'margin-bottom': tokens.space.gap,
        'overflow-wrap': 'anywhere',
    })}>`
        + microHeader('Would Say Yes To', '💌', tokens, 6)
        + `<span${part('row-value')}${decl({ color: tokens.on.strong })}>$19</span>`
        + '</div>';

    // 11. Bottom 2-column grid: Turning Point ($20) and Next Threshold ($21)
    const footerGrid = `<div${part('grid')}${decl({
        display: 'grid',
        'grid-template-columns': 'repeat(auto-fit,minmax(140px,1fr))',
        gap: tokens.space.gap,
    })}>`
        + `<div${part('row')}${decl({
            padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
            background: surfaceFill(tokens, alpha(warmAccent, 0.11)),
            border: `1px solid ${alpha(warmAccent, 0.26)}`,
            'border-radius': tokens.radius.row,
            'overflow-wrap': 'anywhere',
        })}>${microHeader('Turning Point', '⟲', tokens, 2)}<span${part('row-value')}>$20</span></div>`
        + `<div${part('row')}${decl({
            padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
            background: surfaceFill(tokens, tokens.surface.rowAlt),
            border: `1px dashed ${alpha(primary, 0.36)}`,
            'border-radius': tokens.radius.row,
            'overflow-wrap': 'anywhere',
        })}>${microHeader('Next Threshold', '🚪', tokens, 6)}<span${part('row-value')}>$21</span></div>`
        + '</div>';

    const bodyStyle = withExtra(decl({
        padding: tokens.space.bodyPad,
        background: surfaceBackground(tokens, tokens.surface.bodyFrom, tokens.surface.bodyTo),
        'border-radius': weldedRadius(tokens.radius.body, 'bottom'),
        border: borderValue(tokens, tokens.line.body),
        'border-top': 'none',
        'box-shadow': tokens.shadow.body === 'none' ? '' : tokens.shadow.body,
        color: tokens.on.body,
        'font-family': tokens.type.bodyFamily,
        'font-size': tokens.type.bodySize,
        'line-height': tokens.type.lineHeight,
        position: needsPositioning(tokens) ? 'relative' : '',
        overflow: 'hidden',
    }), tokens, 'body');

    const body = `<div${part('body')}${bodyStyle}>`
        + ornament(tokens, 'bodyBefore')
        + routeBanner
        + heroIdentity
        + routeStepper
        + statGrid
        + affinityGrid
        + tellBar
        + unsaidDrawer
        + keepsakeCard
        + dateCard
        + footerGrid
        + ornament(tokens, 'bodyAfter')
        + '</div>';

    return collapsible(spec, tokens, header + body, { open });
}

/**
 * Classic 6-group Relationship Tracker card (`2ed3a072-ebe8-48aa-a36b-62b7c284ae8a`).
 */
export function renderRelationshipTracker(spec, tokens, options = {}) {
    const open = resolveOpen(spec, options);
    const accent = accentAt(tokens, spec.accent);

    const summaryStyle = withExtra(decl({
        display: 'flex',
        'align-items': 'center',
        'justify-content': 'space-between',
        gap: '8px',
        padding: `${tokens.space.headPadY} ${tokens.space.headPadX}`,
        background: surfaceBackground(tokens, tokens.surface.headFrom, tokens.surface.headTo, '135deg'),
        'border-radius': weldedRadius(tokens.radius.head, 'top'),
        border: borderValue(tokens, tokens.line.head),
        'box-shadow': tokens.shadow.head,
        color: tokens.on.head,
        'font-family': tokens.type.family,
        'font-size': tokens.type.headSize,
        'font-weight': tokens.type.headWeight,
        cursor: 'pointer',
        'list-style': 'none',
    }), tokens, 'header');

    const icon = decorative(spec.icon || '💞', tokens);
    const chevronGlyph = tokens.glyph.chevron
        ? `<span aria-hidden="true"${part('chevron')}${decl({ opacity: '0.65', 'margin-left': '6px' })}>${tokens.glyph.chevron}</span>`
        : '';

    const header = `<summary${part('header')}${summaryStyle}>`
        + ornament(tokens, 'headerBefore')
        + `<span>${icon ? `${icon} ` : ''}$1 · <span${decl({ color: tokens.on.accents[spec.accent] })}>$4</span></span>`
        + chevronGlyph
        + ornament(tokens, 'headerAfter')
        + '</summary>';

    const grid = `<dl${part('grid')}${decl({
        display: 'grid',
        'grid-template-columns': 'repeat(auto-fit,minmax(120px,1fr))',
        gap: tokens.space.gap,
        margin: `0 0 ${tokens.space.gap}`,
    })}>${spec.stats.map(statSpec => statTile(statSpec, tokens, options)).join('')}</dl>`;

    const conditionGlyph = decorative(tokens.glyph.section, tokens);
    const conditionRow = `<div${part('row')}${decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: surfaceFill(tokens, tokens.surface.row),
        'border-left': tokens.line.edgeSide === 'none' ? '' : `${tokens.line.edge} ${tokens.line.style} ${accent}`,
        'border-radius': tokens.radius.row,
        'margin-bottom': tokens.space.rowGap,
    })}>`
        + `<span${part('row-label')}${decl({ color: tokens.on.label, 'font-size': tokens.type.labelSize })}>`
        + `${conditionGlyph}${conditionGlyph ? ' ' : ''}Condition:</span> `
        + `<span${part('row-value')}>${pill('$5', tokens, accent)}</span>`
        + '</div>';

    const changeRow = `<div${part('row')}${decl({
        padding: `${tokens.space.rowPadY} ${tokens.space.rowPadX}`,
        background: surfaceFill(tokens, tokens.surface.rowAlt),
        'border-left': `3px solid ${accent}`,
        'border-radius': tokens.radius.row,
        'white-space': 'pre-line',
        'overflow-wrap': 'anywhere',
    })}>`
        + `<span${part('row-label')}${decl({ color: tokens.on.label, 'font-size': tokens.type.labelSize })}>`
        + `${conditionGlyph}${conditionGlyph ? ' ' : ''}Change:</span> `
        + `<span${part('row-value')}>$6</span>`
        + '</div>';

    const bodyStyle = withExtra(decl({
        padding: tokens.space.bodyPad,
        background: surfaceBackground(tokens, tokens.surface.bodyFrom, tokens.surface.bodyTo),
        'border-radius': weldedRadius(tokens.radius.body, 'bottom'),
        border: borderValue(tokens, tokens.line.body),
        'border-top': 'none',
        'box-shadow': tokens.shadow.body === 'none' ? '' : tokens.shadow.body,
        color: tokens.on.body,
        'font-family': tokens.type.bodyFamily,
        'font-size': tokens.type.bodySize,
        'line-height': tokens.type.lineHeight,
    }), tokens, 'body');

    const body = `<div${part('body')}${bodyStyle}>`
        + ornament(tokens, 'bodyBefore')
        + grid + conditionRow + changeRow
        + ornament(tokens, 'bodyAfter')
        + '</div>';

    return collapsible(spec, tokens, header + body, { open });
}

/** Repaint the bundled multi-script cards without changing their display protocol. */

// The labels and icons still carry the meaning when a theme uses a monochrome palette.
const SEMANTIC_ACCENTS = Object.freeze({
    'oklch(74% .15 152)': 4,
    'oklch(80% .14 78)': 3,
    'oklch(72% .12 245)': 5,
    'oklch(64% .2 25)': 6,
    'oklch(76% .15 62)': 3,
    'oklch(80% .14 100)': 2,
});

/** Use an opaque version of the body surface for map elements that mix colours. */
function mapPaper(tokens) {
    const canvas = parseColor(tokens.a11y.canvas);
    let paper = flattenColor(tokens.surface.bodyFrom, [canvas])[0] ?? canvas;
    const scrim = parseColor(tokens.a11y.scrim);
    if (scrim) paper = composite(scrim, paper);
    return colorToCss(paper);
}

function repaint(stock, tokens) {
    let markup = stock;
    // Stock derives text from a mixture of accent and host ink. Use resolved readable ink
    // instead, including for badges and numbers on the theme's body surface.
    markup = markup.replace(/color:color-mix\(in oklch,[^;"<>]+/g, `color:${tokens.on.body}`);
    markup = markup.replace(/color:oklch\([^)]*\)/g, `color:${tokens.on.body}`);
    for (const [colour, index] of Object.entries(SEMANTIC_ACCENTS)) {
        markup = markup.replaceAll(colour, accentAt(tokens, index));
    }
    return markup
        .replaceAll('var(--SmartThemeQuoteColor)', tokens.on.label)
        .replaceAll('var(--SmartThemeBodyColor)', tokens.on.body)
        .replaceAll('var(--SmartThemeBlurTintColor)', tokens.surface.bodyFrom)
        .replaceAll('var(--SmartThemeShadowColor)', '#000000')
        .replaceAll('var(--mainFontFamily, system-ui, sans-serif)', safeValue(tokens.type.bodyFamily))
        .replaceAll('var(--mainFontFamily,system-ui,sans-serif)', safeValue(tokens.type.bodyFamily));
}

// The host chat styles colour <small> and <i> directly, overriding the card's ink.
// Keep explicit stock colours, but let the remaining elements inherit their card's.
function protectInheritedInk(markup, spec, tokens) {
    return markup.replace(/<(small|i)\b[^>]*>/g, tag => {
        const colour = spec.scriptId === 'visual-map-trail-open' && tag.startsWith('<i ')
            ? safeValue(tokens.on.label)
            : 'inherit';
        if (/\sstyle="[^"]*"/.test(tag)) {
            return tag.replace(/\sstyle="([^"]*)"/, (attribute, style) => {
                if (/(?:^|;)\s*color\s*:/.test(style)) return attribute;
                return ` style="color:${colour};${style}"`;
            });
        }
        return tag.replace(/>$/, ` style="color:${colour}">`);
    });
}

function decorateInlineRoot(markup, spec, tokens) {
    return markup.replace(/^<div style="([^"]*)"/, (_, original) => {
        const style = original
            .replace(/background:[^;]+/, `background:${safeValue(surfaceBackground(tokens, tokens.surface.bodyFrom, tokens.surface.bodyTo))}`)
            .replace(/border-radius:[^;]+/, `border-radius:${safeValue(tokens.radius.body)}`)
            .replace(/font-family:[^;]+/, `font-family:${safeValue(tokens.type.bodyFamily)}`);
        return `<div${rootAttrs(spec, tokens)}${part('root')} style="${style}"`;
    });
}

function repaintMap(markup, spec, tokens) {
    const namespace = `ratvm-${tokens.slug}`;
    const paper = mapPaper(tokens);
    // A chat can contain maps from different themes. Scope both the classes and the
    // direction/type selectors so one card's embedded stylesheet cannot recolour another.
    markup = markup
        .replaceAll(/\.vm(?=[\w-]|[\s,{:.>#])/g, `.${namespace}`)
        .replaceAll(/\[data-vm-([dk])=/g, `.${namespace}-place[data-vm-$1=`)
        .replaceAll(/class="([^"]*)"/g, (_, classes) => `class="${classes.replace(/\bvm(?=-|\b)/g, namespace)}"`)
        .replace(`<div class="${namespace}">`, `<div${rootAttrs(spec, tokens, [namespace])}${part('root')}>`)
        .replace(/--vm-paper:[^;]+/, `--vm-paper:${paper}`)
        .replace(/--vm-card:[^;]+/, `--vm-card:${paper}`)
        .replace(/--vm-serif:[^;]+/, `--vm-serif:${safeValue(tokens.type.family)}`);

    // The type-specific tints are decorative, not status colours. Give each location
    // kind a place in the theme palette while preserving its icon and position.
    let index = 0;
    return markup.replace(/--vm-tint:oklch\([^)]*\)/g, () => `--vm-tint:${accentAt(tokens, index++ % tokens.accents.length)}`);
}

function opaqueOver(value, baseCss) {
    const base = parseColor(baseCss);
    const flat = base ? flattenColor(value, [base])[0] : null;
    return flat ? colorToCss(flat) : baseCss;
}

function repaintPlotCompass(markup, spec, tokens) {
    const namespace = `ratpc-${tokens.slug}`;
    const paper = mapPaper(tokens);
    const raised = opaqueOver(tokens.surface.row, paper);
    const accent = accentAt(tokens, 0);
    const accentColor = parseColor(accent);
    const onAccent = accentColor
        ? readableColor(tokens.mode === 'light' ? '#ffffff' : '#111318', [accentColor], 4.5)
        : 'var(--neco-on-accent,#ffffff)';
    const headInk = safeValue(tokens.on.head);
    return markup
        .replaceAll(/\.pc(?=[\w-]|[\s,{:.>#\[])/g, `.${namespace}`)
        .replaceAll(/class="([^"]*)"/g, (_, classes) => `class="${classes.replace(/\bpc(?=-|\b)/g, namespace)}"`)
        .replace(`<div class="${namespace}" data-pc-card="1">`, `<div${rootAttrs(spec, tokens, [namespace])}${part('root')} data-pc-card="1">`)
        .replace(/--pc-accent:[^;]+/, `--pc-accent:${accent}`)
        .replace(/--pc-on-accent:[^;]+/, `--pc-on-accent:${onAccent}`)
        .replace(/--pc-ink:[^;]+/, `--pc-ink:${tokens.on.body}`)
        .replace(/--pc-muted:[^;]+/, `--pc-muted:${tokens.on.muted}`)
        .replace(/--pc-paper:[^;]+/, `--pc-paper:${paper}`)
        .replace(/--pc-raised:[^;]+/, `--pc-raised:${raised}`)
        .replace(/--pc-line:[^;]+/, `--pc-line:${tokens.line.body}`)
        .replace(/--pc-label:[^;]+/, `--pc-label:${tokens.on.label}`)
        .replace(/--pc-accent-line:[^;]+/, `--pc-accent-line:${accent}`)
        .replace(/--pc-head-from:[^;]+/, `--pc-head-from:${tokens.surface.headFrom}`)
        .replace(/--pc-head-to:[^;]+/, `--pc-head-to:${tokens.surface.headTo}`)
        .replace(/--pc-head-ink:[^;]+/, `--pc-head-ink:${headInk}`)
        .replace(/--pc-head-sub:[^;]+/, `--pc-head-sub:${headInk}`)
        .replace(/--pc-head-pill-bg:[^;]+/, `--pc-head-pill-bg:color-mix(in oklch,${headInk} 14%,transparent)`)
        .replace(/--pc-head-pill-ink:[^;]+/, `--pc-head-pill-ink:${headInk}`)
        .replace(/--pc-head-pill-line:[^;]+/, `--pc-head-pill-line:color-mix(in oklch,${headInk} 30%,transparent)`)
        .replace(/--pc-radius:[^;]+/, `--pc-radius:${safeValue(tokens.radius.body)}`)
        .replace(/--pc-head-font:[^;]+/, `--pc-head-font:${safeValue(tokens.type.family)}`)
        .replace(/--pc-head-weight:[^;]+/, '--pc-head-weight:700')
        .replace(/--pc-body-font:[^;]+/, `--pc-body-font:${safeValue(tokens.type.bodyFamily)}`);
}

export function renderTrackerCompanion(spec, tokens) {
    const stock = getStock(spec.templateId, spec.scriptId);
    if (!stock) throw new Error(`Missing stock script for ${spec.templateId}/${spec.scriptId}`);
    if (spec.key === 'plot-compass') {
        return repaintPlotCompass(protectInheritedInk(stock.replaceString, spec, tokens), spec, tokens);
    }
    let markup = protectInheritedInk(repaint(stock.replaceString, tokens), spec, tokens);
    if (spec.key === 'visual-map') return repaintMap(markup, spec, tokens);
    if (['position-tracker-map-open', 'clothing-open', 'vitals-open', 'vitals-none'].includes(spec.scriptId)) {
        markup = decorateInlineRoot(markup, spec, tokens);
    }
    return markup;
}

/**
 * Theme renderer for the Memory Shard companion (`tpl-memory-shard-companion`).
 *
 * Stock Memory Shard uses 31 regex scripts: one fence stripper (passthrough),
 * 29 structural HTML emitters (`.ms-*`), and a single `<style>` injector
 * (`memory-shard-styles`) that styles the emitted markup plus the adjacent
 * markdown `<ul>`, `<ol>`, and `<p>` siblings produced after regexes run.
 *
 * To keep themed shards completely isolated from stock rules and from shards
 * rendered under another theme in the same chat or preview:
 *   - Every emitted element class and CSS custom property is namespaced with
 *     `ratms-<slug>-*`.
 *   - Tag spans keep `ms-tag` first inside `class="ms-tag ratms-<slug>-tag ..."`
 *     with no extra attributes, because stock script 28 (`memory-shard-thread-row`)
 *     matches `(<span class="ms-tag [^"]+">[^<]+<\/span>)` in its `findRegex`.
 *   - `memory-shard-styles` targets only `.ratms-<slug>-*` (and `span.ratms-<slug>-tag`
 *     for higher specificity than stock `.ms-tag`), uses `surfaceBackground` /
 *     `layeredBackground` so every top-level surface stays legible regardless of
 *     host light/dark polarity, and overrides Echo/Whisper/Hush/Ripple/Tide
 *     paragraph custom properties so welded subcards never split apart.
 *   - Only hero banners carry `rootAttrs` + `data-rat-part="root"` (enabling
 *     animated themes and ownership recognition); secondary scripts including
 *     `memory-shard-styles` rely on the applied record so manual user CSS edits classify
 *     as `FOREIGN` and are preserved.
 */

const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
const BLACK = parseColor('#000000');
const WHITE = parseColor('#ffffff');
const DARK_INK_COLOR = parseColor(DARK_INK);
const LIGHT_INK_COLOR = parseColor(LIGHT_INK);

function roundColor(color) {
    return {
        r: Math.round(color.r),
        g: Math.round(color.g),
        b: Math.round(color.b),
        a: color.a,
    };
}

const SECTION_DEFS = Object.freeze([
    { suffix: 'sec-snapshot', kind: 'snapshot', icon: 'fa-compass', hue: 215, slot: 0 },
    { suffix: 'sec-tone',     kind: 'tone',     icon: 'fa-feather-pointed', hue: 270, slot: 3 },
    { suffix: 'sec-chars',    kind: 'chars',    icon: 'fa-users', hue: 195, slot: 1 },
    { suffix: 'sec-rels',     kind: 'rels',     icon: 'fa-heart-pulse', hue: 345, slot: 2 },
    { suffix: 'sec-world',    kind: 'world',    icon: 'fa-globe', hue: 155, slot: 4 },
    { suffix: 'sec-events',   kind: 'events',   icon: 'fa-clock-rotate-left', hue: 35, slot: 0 },
    { suffix: 'sec-scenes',   kind: 'scenes',   icon: 'fa-clapperboard', hue: 300, slot: 5 },
    { suffix: 'sec-quotes',   kind: 'quotes',   icon: 'fa-quote-left', hue: 48, slot: 6 },
    { suffix: 'sec-sensory',  kind: 'sensory',  icon: 'fa-eye', hue: 175, slot: 3 },
    { suffix: 'sec-threads',  kind: 'threads',  icon: 'fa-link', hue: 15, slot: 2 },
    { suffix: 'sec-intimate', kind: 'intimate', icon: 'fa-fire', hue: 350, slot: 5 },
    { suffix: 'sec-key',      kind: 'key',      icon: 'fa-key', hue: 235, slot: 1 },
    { suffix: 'sec-custom',   kind: 'custom',   icon: 'fa-bookmark', hue: null, slot: 0 },
]);

const SECTION_BY_SUFFIX = new Map(SECTION_DEFS.map(def => [def.suffix, def]));

const TAG_DEFS = Object.freeze([
    { suffix: 'tag-critical', kind: 'critical', label: 'Critical', hue: 4,    slot: 2 },
    { suffix: 'tag-major',    kind: 'major',    label: 'Major',    hue: 36,   slot: 0 },
    { suffix: 'tag-moderate', kind: 'moderate', label: 'Moderate', hue: 205,  slot: 1 },
    { suffix: 'tag-minor',    kind: 'minor',    label: '$1',       hue: null, slot: null },
    { suffix: 'tag-open',     kind: 'open',     label: '$1',       hue: 152,  slot: 3 },
    { suffix: 'tag-planted',  kind: 'planted',  label: '$1',       hue: 272,  slot: 4 },
    { suffix: 'tag-resolved', kind: 'resolved', label: '$1',       hue: null, slot: null },
]);

const TAG_BY_SUFFIX = new Map(TAG_DEFS.map(def => [def.suffix, def]));

/** Class prefix that isolates one theme's Memory Shard markup and CSS. */
export function memoryShardPrefix(tokens) {
    return `ratms-${tokens.slug}`;
}

function hueOf(color) {
    const r = color.r / 255;
    const g = color.g / 255;
    const b = color.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const chroma = max - min;
    if (chroma === 0) return { hue: 0, chroma };
    let hue;
    if (max === r) hue = ((g - b) / chroma) % 6;
    else if (max === g) hue = (b - r) / chroma + 2;
    else hue = (r - g) / chroma + 4;
    return { hue: (hue * 60 + 360) % 360, chroma };
}

function applyScrim(colors, scrim) {
    return scrim ? colors.map(color => composite(scrim, color)) : colors;
}

function applyScan(colors, scan) {
    if (!scan?.color || !colors.length) return colors;
    const parsed = parseColor(scan.color);
    if (!parsed || parsed.a <= 0) return colors;
    return [...colors, ...colors.map(color => composite(parsed, color))];
}

function flattenSurfaces(values, canvas, scrim, scan = null) {
    const out = [];
    for (const value of values) {
        const flattened = flattenColor(value, [canvas]);
        if (!flattened.length) return [];
        out.push(...applyScrim(applyScan(flattened, scan), scrim));
    }
    return out;
}

function isLightGrounds(grounds) {
    if (!grounds.length) return false;
    return grounds.reduce((sum, color) => sum + relativeLuminance(color), 0) / grounds.length > 0.35;
}

function buildPalette(tokens) {
    const canvas = parseColor(tokens.a11y?.canvas ?? (tokens.mode === 'light' ? LIGHT_CANVAS : DARK_CANVAS));
    const scrim = tokens.a11y?.scrim ? parseColor(tokens.a11y.scrim) : null;

    const headGrounds = canvas
        ? flattenSurfaces([tokens.surface.headFrom, tokens.surface.headTo], canvas, scrim, tokens.scan)
        : [];
    const bodyBase = canvas
        ? flattenSurfaces([tokens.surface.bodyFrom, tokens.surface.bodyTo], canvas, scrim, tokens.scan)
        : [];
    const bodyGrounds = bodyBase.length
        ? [
            ...bodyBase,
            ...applyScrim(flattenColor(tokens.surface.row, bodyBase), scrim),
            ...applyScrim(flattenColor(tokens.surface.rowAlt, bodyBase), scrim),
            ...applyScrim(flattenColor(tokens.surface.inset, bodyBase), scrim),
        ]
        : [];

    const headLight = isLightGrounds(headGrounds);
    const bodyLight = isLightGrounds(bodyGrounds);

    const parsedAccents = tokens.accents.map((value, index) => {
        const color = parseColor(value);
        return color && color.a >= 0.999 ? { index, color, ...hueOf(color) } : { index, color: null };
    });

    function pickAccent(targetHue, fallbackSlot) {
        if (targetHue === null) return accentAt(tokens, fallbackSlot);
        let best = null;
        for (const item of parsedAccents) {
            if (!item.color || item.chroma < 0.12) continue;
            const gap = Math.abs(item.hue - targetHue);
            const distance = Math.min(gap, 360 - gap);
            if (distance <= 55 && (!best || distance < best.distance)) {
                best = { index: item.index, distance };
            }
        }
        return accentAt(tokens, best ? best.index : fallbackSlot);
    }

    function legible(preferred, fallback, grounds, minimum = 4.65) {
        if (!grounds.length) return fallback;
        const color = parseColor(preferred);
        if (!color || color.a < 0.999) return readableColor(fallback, grounds, minimum);
        const passes = candidate => {
            const rounded = roundColor(candidate);
            return grounds.every(ground => contrastRatio(rounded, ground) >= minimum);
        };
        if (passes(color)) return colorToCss(color);
        const towards = isLightGrounds(grounds) ? BLACK : WHITE;
        for (let step = 1; step <= 16; step++) {
            const nudged = mixColors(color, towards, (step * 0.95) / 16);
            if (passes(nudged)) return colorToCss(nudged);
        }
        return readableColor(fallback, grounds, minimum);
    }

    function tintedChip(accentCss, grounds, fallbackInk, light) {
        const color = parseColor(accentCss);
        if (grounds.length && color && color.a >= 0.999) {
            const weight = light ? 0.14 : 0.22;
            const overlay = { r: color.r, g: color.g, b: color.b, a: weight };
            const actualGrounds = grounds.map(ground => composite(overlay, ground));
            const ink = legible(accentCss, fallbackInk, actualGrounds, 4.65);
            const inkColor = parseColor(ink);
            if (!inkColor || actualGrounds.every(ground => contrastRatio(inkColor, ground) >= 4.5)) {
                return {
                    bg: alpha(accentCss, weight),
                    ink,
                    border: alpha(accentCss, light ? 0.36 : 0.44),
                };
            }
            const uniformGrounds = canvas ? applyScrim([composite(overlay, canvas)], scrim) : [composite(overlay, LIGHT_INK_COLOR)];
            const uniformInk = legible(accentCss, fallbackInk, uniformGrounds, 4.65);
            return {
                bg: layeredBackground(tokens, [alpha(accentCss, weight)], { canvas: true }),
                ink: uniformInk,
                border: alpha(accentCss, light ? 0.36 : 0.44),
            };
        }
        const bg = layeredBackground(tokens, [alpha(accentCss, 0.24)], { canvas: true });
        return {
            bg,
            ink: fallbackInk,
            border: alpha(accentCss, 0.48),
        };
    }

    function neutralChip(grounds, fallbackInk) {
        if (grounds.length) {
            const actualGrounds = applyScrim(flattenColor(tokens.surface.chip, grounds), scrim);
            const checkGrounds = actualGrounds.length ? actualGrounds : grounds;
            const ink = readableColor(fallbackInk, checkGrounds, 4.65);
            return {
                bg: surfaceFill(tokens, tokens.surface.chip),
                ink,
                border: tokens.line.body === 'transparent' ? alpha(ink, 0.24) : tokens.line.body,
                grounds: checkGrounds,
            };
        }
        const bg = layeredBackground(tokens, [tokens.surface.chip], { canvas: true });
        return {
            bg,
            ink: fallbackInk,
            border: tokens.line.body === 'transparent' ? alpha(fallbackInk, 0.28) : tokens.line.body,
            grounds: [],
        };
    }

    function solidBadge(accentCss, fallbackInk) {
        const color = parseColor(accentCss);
        if (color && color.a >= 0.999) {
            let bgColor = roundColor(color);
            const darkRatio = contrastRatio(DARK_INK_COLOR, bgColor);
            const lightRatio = contrastRatio(LIGHT_INK_COLOR, bgColor);
            if (Math.max(darkRatio, lightRatio) < 4.65) {
                const useLightInk = lightRatio >= darkRatio;
                const targetInk = useLightInk ? LIGHT_INK_COLOR : DARK_INK_COLOR;
                const towards = useLightInk ? BLACK : WHITE;
                for (let step = 1; step <= 20; step++) {
                    const candidate = roundColor(mixColors(color, towards, (step * 0.55) / 20));
                    if (contrastRatio(targetInk, candidate) >= 4.65) {
                        bgColor = candidate;
                        break;
                    }
                }
            }
            const bgCss = colorToCss(bgColor);
            return {
                bg: bgCss,
                ink: readableColor(fallbackInk, [bgColor], 4.65),
                border: alpha(bgCss, 0.48),
            };
        }
        return {
            bg: layeredBackground(tokens, [alpha(accentCss, 0.3)], { canvas: true }),
            ink: fallbackInk,
            border: alpha(accentCss, 0.55),
        };
    }

    return {
        headGrounds,
        bodyGrounds,
        headLight,
        bodyLight,
        pickAccent,
        legible,
        tintedChip,
        neutralChip,
        solidBadge,
    };
}

function renderHero(spec, tokens, { master = false, custom = false }) {
    const p = memoryShardPrefix(tokens);
    const accent = accentAt(tokens, master ? 2 : 0);
    const frame = frameDecoration(tokens, accent);
    const glyph = decorative(tokens.glyph.section, tokens, { 'margin-right': '5px', opacity: '0.85' });
    const classes = master ? [`${p}-hero`, `${p}-hero-master`] : [`${p}-hero`];
    const icon = master ? 'fa-layer-group' : 'fa-book-open';
    const eyebrow = master ? 'Consolidated Chronicle' : (custom ? 'Memory Shard' : 'Story Chronicle');
    const title = master ? 'Master Memory Shard' : (custom ? '$1' : 'Memory Shard');
    const code = custom ? '' : `<span class="${p}-hero-code">$1</span>`;
    return `<div${rootAttrs(spec, tokens, classes)}${part('root')}>${frame}<div class="${p}-hero-row"><span class="${p}-hero-ico"><i class="fa-solid ${icon}" style="color:inherit"></i></span><div class="${p}-hero-copy"><span class="${p}-hero-eyebrow">${glyph}${eyebrow}</span><span class="${p}-hero-title">${title}</span></div>${code}</div></div>`;
}

function renderSection(def, tokens) {
    const p = memoryShardPrefix(tokens);
    return `<div class="${p}-sec ${p}-sec-${def.kind}"><span class="${p}-ico"><i class="fa-solid ${def.icon}" style="color:inherit"></i></span><span class="${p}-sec-title">$1</span><span class="${p}-sec-rule"></span></div>`;
}

function renderTag(def, tokens) {
    const p = memoryShardPrefix(tokens);
    // Keep `ms-tag` first inside `class="..."` with no extra attributes so
    // `memory-shard-thread-row`'s stock `findRegex` continues to match.
    return `<span class="ms-tag ${p}-tag ${p}-tag-${def.kind}">${def.label}</span>`;
}

function buildStyles(tokens) {
    const p = memoryShardPrefix(tokens);
    const pal = buildPalette(tokens);

    const headFamily = safeValue(tokens.type.family);
    const bodyFamily = safeValue(tokens.type.bodyFamily);
    const headBg = surfaceBackground(tokens, tokens.surface.headFrom, tokens.surface.headTo, '135deg');
    const secBg = surfaceBackground(tokens, tokens.surface.headFrom, tokens.surface.headTo, '90deg');
    const bodyBg = surfaceBackground(tokens, tokens.surface.bodyFrom, tokens.surface.bodyTo, '180deg');
    const tileBg = layeredBackground(
        tokens,
        [tokens.surface.row, `linear-gradient(180deg,${tokens.surface.bodyFrom},${tokens.surface.bodyTo})`],
        { canvas: true },
    );
    const insetBg = layeredBackground(
        tokens,
        [tokens.surface.inset, `linear-gradient(180deg,${tokens.surface.bodyFrom},${tokens.surface.bodyTo})`],
        { canvas: true },
    );

    const primaryAccent = accentAt(tokens, 0);
    const masterAccent = accentAt(tokens, 2);
    const quoteAccent = pal.pickAccent(48, 6);
    const borderWidth = tokens.line.width;
    const borderStyle = tokens.line.style;
    const bodyLine = tokens.line.body === 'transparent' ? alpha(tokens.on.body, 0.16) : tokens.line.body;
    const headLine = tokens.line.head === 'transparent' ? alpha(tokens.on.head, 0.22) : tokens.line.head;
    const cardRadius = tokens.radius.body;
    const headRadius = tokens.radius.head;
    const tileRadius = tokens.radius.row;
    const chipRadius = tokens.radius.chip;
    const pillRadius = tokens.radius.pill;
    const accentStripe = tokens.line.edge === '0' ? '3px' : tokens.line.edge;
    const pairSep = tokens.glyphMode === 'none' ? ':' : safeValue(tokens.glyph.pairSep || ':');

    const heroIco = pal.tintedChip(primaryAccent, pal.headGrounds, tokens.on.head, pal.headLight);
    const masterIco = pal.tintedChip(masterAccent, pal.headGrounds, tokens.on.head, pal.headLight);
    const heroEyebrowInk = pal.legible(primaryAccent, tokens.on.head, pal.headGrounds);
    const masterEyebrowInk = pal.legible(masterAccent, tokens.on.head, pal.headGrounds);
    const heroCode = pal.neutralChip(pal.headGrounds, tokens.on.head);
    const evLoc = pal.neutralChip(pal.headGrounds, tokens.on.head);
    const evNum = pal.solidBadge(primaryAccent, tokens.on.head);

    const bodyEmInk = pal.legible(tokens.ink.muted, tokens.on.muted, pal.bodyGrounds);
    const bodyCode = pal.neutralChip(pal.bodyGrounds, tokens.on.chip.strong);
    const relPair = pal.neutralChip(pal.bodyGrounds, tokens.on.strong);
    const relArrInk = pal.legible(primaryAccent, relPair.ink, relPair.grounds);
    const relNote = pal.neutralChip(pal.bodyGrounds, tokens.on.muted);
    const kvKeyInk = pal.legible(tokens.on.label, tokens.on.strong, pal.bodyGrounds);
    const linkInk = pal.legible(primaryAccent, tokens.on.strong, pal.bodyGrounds);

    const sectionRules = SECTION_DEFS.map(def => {
        const accent = pal.pickAccent(def.hue, def.slot);
        const ico = pal.tintedChip(accent, pal.headGrounds, tokens.on.head, pal.headLight);
        return `.${p}-sec-${def.kind}{--${p}-sa:${accent};--${p}-sib:${ico.bg};--${p}-sii:${ico.ink};--${p}-sid:${ico.border};}`;
    }).join('');

    const tagRules = TAG_DEFS.map(def => {
        if (def.slot === null) {
            const chip = pal.neutralChip(pal.bodyGrounds, tokens.on.muted);
            if (def.kind === 'resolved') {
                const resolvedInk = pal.legible(tokens.on.muted, tokens.on.body, pal.bodyGrounds);
                return `span.${p}-tag-${def.kind}{background:${insetBg};color:${resolvedInk};border-color:${chip.border};border-style:dashed;}`;
            }
            return `span.${p}-tag-${def.kind}{background:${chip.bg};color:${chip.ink};border-color:${chip.border};}`;
        }
        const accent = pal.pickAccent(def.hue, def.slot);
        const chip = pal.tintedChip(accent, pal.bodyGrounds, tokens.on.strong, pal.bodyLight);
        return `span.${p}-tag-${def.kind}{background:${chip.bg};color:${chip.ink};border-color:${chip.border};}`;
    }).join('');

    const css = [
        /* Hero banner */
        `.${p}-hero{position:relative;overflow:hidden;box-sizing:border-box;max-width:100%;margin:4px 0 14px;padding:${tokens.space.headPadY} ${tokens.space.headPadX};border-radius:${headRadius};border:${borderWidth} ${borderStyle} ${headLine};background:${headBg};color:${tokens.on.head};box-shadow:${tokens.shadow.head};font-family:${bodyFamily};}`,
        `.${p}-hero::before{content:'';position:absolute;left:0;top:0;bottom:0;width:${accentStripe};background:${primaryAccent};pointer-events:none;}`,
        `.${p}-hero-master{border-color:${masterIco.border};}`,
        `.${p}-hero-master::before{background:${masterAccent};}`,
        `.${p}-hero-row{display:flex;align-items:center;gap:${tokens.space.gap};flex-wrap:wrap;min-width:0;}`,
        `.${p}-hero-ico{flex:0 0 34px;width:34px;height:34px;border-radius:${chipRadius};display:inline-flex;align-items:center;justify-content:center;background:${heroIco.bg};border:1px solid ${heroIco.border};color:${heroIco.ink};font-size:0.9rem;}`,
        `.${p}-hero-master .${p}-hero-ico{background:${masterIco.bg};border-color:${masterIco.border};color:${masterIco.ink};}`,
        `.${p}-hero-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto;}`,
        `.${p}-hero-eyebrow{font-family:${bodyFamily};font-size:${tokens.type.labelSize};font-weight:${tokens.type.labelWeight};text-transform:${tokens.type.labelCase};letter-spacing:0.1em;color:${heroEyebrowInk};line-height:1.25;}`,
        `.${p}-hero-master .${p}-hero-eyebrow{color:${masterEyebrowInk};}`,
        `.${p}-hero-title{font-family:${headFamily};font-size:1.05em;font-weight:${tokens.type.headWeight};text-transform:${tokens.type.headCase};letter-spacing:${tokens.type.headTracking};color:${tokens.on.head};line-height:1.25;overflow-wrap:anywhere;}`,
        `.${p}-hero-code{display:inline-flex;align-items:center;max-width:100%;font-family:${MONO};font-size:${tokens.type.chipSize};font-weight:700;padding:${tokens.space.pillPad};border-radius:${pillRadius};background:${heroCode.bg};border:1px solid ${heroCode.border};color:${heroCode.ink};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:${tokens.shadow.chip};}`,

        /* Section headers (opaque themed strip so headers remain legible on opposing hosts) */
        `.${p}-sec{--${p}-sa:${primaryAccent};--${p}-sib:${heroIco.bg};--${p}-sii:${heroIco.ink};--${p}-sid:${heroIco.border};display:flex;align-items:center;gap:${tokens.space.gap};box-sizing:border-box;max-width:100%;margin:16px 0 8px;padding:6px ${tokens.space.rowPadX};border-radius:${tileRadius};border:${borderWidth} ${borderStyle} ${headLine};border-left:${accentStripe} solid var(--${p}-sa);background:${secBg};color:${tokens.on.head};}`,
        sectionRules,
        `.${p}-ico{flex:0 0 24px;width:24px;height:24px;border-radius:${chipRadius};display:inline-flex;align-items:center;justify-content:center;font-size:0.74rem;background:var(--${p}-sib);color:var(--${p}-sii);border:1px solid var(--${p}-sid);}`,
        `.${p}-sec-title{font-family:${headFamily};font-size:${tokens.type.headSize};font-weight:${tokens.type.headWeight};text-transform:${tokens.type.headCase};letter-spacing:${tokens.type.headTracking};color:${tokens.on.head};line-height:1.25;min-width:0;overflow-wrap:anywhere;}`,
        `.${p}-sec-rule{flex:1 1 16px;height:1px;min-width:12px;background:linear-gradient(90deg,var(--${p}-sa),transparent);opacity:0.55;}`,

        /* Snapshot grid */
        `.${p}-sec-snapshot + ul{list-style:none !important;margin:0 0 12px !important;padding:0 !important;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:${tokens.space.gap};font-family:${bodyFamily};font-size:${tokens.type.bodySize};line-height:${tokens.type.lineHeight};}`,
        `.${p}-sec-snapshot + ul > li{box-sizing:border-box;min-width:0;margin:0;padding:${tokens.space.rowPadY} ${tokens.space.rowPadX};border-radius:${tileRadius};background:${tileBg};border:${borderWidth} ${borderStyle} ${bodyLine};color:${tokens.on.body};box-shadow:${tokens.shadow.body};display:flex;flex-direction:column;gap:3px;transition:border-color 0.15s ease;}`,
        `.${p}-sec-snapshot + ul > li:hover{border-color:${primaryAccent};}`,
        `.${p}-sec-snapshot + ul > li .${p}-kv-k{font-size:${tokens.type.labelSize};font-weight:${tokens.type.labelWeight};text-transform:${tokens.type.labelCase};letter-spacing:0.06em;color:${kvKeyInk};margin-right:0;}`,
        `.${p}-sec-snapshot + ul > li .${p}-kv-k::after{content:none;}`,
        `.${p}-sec-snapshot + ul > li .${p}-kv-v{font-size:${tokens.type.valueSize};font-weight:500;color:${tokens.on.strong};line-height:1.45;overflow-wrap:anywhere;}`,

        /* General section lists & prose */
        `.${p}-sec:not(.${p}-sec-snapshot) + ul,.${p}-sec + ol{list-style:none !important;box-sizing:border-box;max-width:100%;margin:0 0 12px !important;padding:${tokens.space.rowPadY} ${tokens.space.rowPadX} !important;border-radius:${cardRadius};background:${bodyBg};border:${borderWidth} ${borderStyle} ${bodyLine};color:${tokens.on.body};box-shadow:${tokens.shadow.body};font-family:${bodyFamily};font-size:${tokens.type.bodySize};line-height:${tokens.type.lineHeight};}`,
        `.${p}-sec:not(.${p}-sec-snapshot) + ul > li,.${p}-sec + ol > li{padding:5px 0;margin:0;border-bottom:1px solid ${bodyLine};color:${tokens.on.body};overflow-wrap:anywhere;}`,
        `.${p}-sec:not(.${p}-sec-snapshot) + ul > li:last-child,.${p}-sec + ol > li:last-child{border-bottom:none;padding-bottom:1px;}`,
        `.${p}-sec:not(.${p}-sec-snapshot) + ul > li:first-child,.${p}-sec + ol > li:first-child{padding-top:1px;}`,

        /* Quote list callouts */
        `.${p}-sec.${p}-sec-quotes + ul{padding:0 !important;background:transparent !important;border:none !important;box-shadow:none !important;display:flex;flex-direction:column;gap:${tokens.space.rowGap};}`,
        `.${p}-sec.${p}-sec-quotes + ul > li{padding:${tokens.space.rowPadY} ${tokens.space.rowPadX};border-radius:${tileRadius};border:${borderWidth} ${borderStyle} ${bodyLine};border-left:${accentStripe} solid ${quoteAccent};background:${tileBg};color:${tokens.on.body};font-style:italic;line-height:${tokens.type.lineHeight};box-shadow:${tokens.shadow.body};}`,
        `.${p}-sec.${p}-sec-quotes + ul > li:first-child,.${p}-sec.${p}-sec-quotes + ul > li:last-child{padding:${tokens.space.rowPadY} ${tokens.space.rowPadX};border-bottom:${borderWidth} ${borderStyle} ${bodyLine};}`,

        /* Section prose paragraphs (also pin Echo/Whisper/Hush/Ripple/Tide vars) */
        `.${p}-sec + p{box-sizing:border-box;max-width:100%;margin:0 0 12px !important;padding:${tokens.space.rowPadY} ${tokens.space.rowPadX} !important;border-radius:${cardRadius};background:${bodyBg};border:${borderWidth} ${borderStyle} ${bodyLine};color:${tokens.on.body};box-shadow:${tokens.shadow.body};font-family:${bodyFamily};font-size:${tokens.type.bodySize};line-height:${tokens.type.lineHeight};overflow-wrap:anywhere;--messageTextFontSize:${tokens.type.bodySize};--messageLineHeight:${tokens.type.lineHeight};--messageTextLetterSpacing:0em;--mesParagraphSpacingTop:0px;--mesParagraphSpacingBottom:12px;}`,

        /* Subcards (Characters, Events, Key Scenes, Intimate) */
        `.${p}-sub{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;box-sizing:border-box;max-width:100%;margin:10px 0 0;padding:${tokens.space.rowPadY} ${tokens.space.rowPadX};border-radius:${cardRadius} ${cardRadius} 0 0;background:${secBg};border:${borderWidth} ${borderStyle} ${headLine};border-bottom:1px solid ${bodyLine};color:${tokens.on.head};}`,
        `.${p}-sub-dot{flex:0 0 7px;width:7px;height:7px;border-radius:50%;background:${primaryAccent};}`,
        `.${p}-sub-title{font-family:${headFamily};font-size:0.94em;font-weight:${tokens.type.headWeight};letter-spacing:0.02em;color:${tokens.on.head};min-width:0;overflow-wrap:anywhere;}`,
        `.${p}-ev-num{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 6px;border-radius:${chipRadius};background:${evNum.bg};border:1px solid ${evNum.border};color:${evNum.ink};font-family:${MONO};font-size:${tokens.type.chipSize};font-weight:700;line-height:1;}`,
        `.${p}-ev-title{font-family:${headFamily};font-size:0.94em;font-weight:${tokens.type.headWeight};color:${tokens.on.head};min-width:0;overflow-wrap:anywhere;}`,
        `.${p}-ev-loc{margin-left:auto;display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:2px 8px;border-radius:${pillRadius};background:${evLoc.bg};border:1px solid ${evLoc.border};color:${evLoc.ink};font-family:${bodyFamily};font-size:${tokens.type.chipSize};font-weight:500;overflow-wrap:anywhere;}`,
        `.${p}-ico-sm{font-size:0.85em;color:inherit;flex:0 0 auto;}`,

        /* Welded subcard bodies (ul, ol, p, consecutive p) */
        `.${p}-sub + ul,.${p}-sub + ol{list-style:none !important;box-sizing:border-box;max-width:100%;margin:0 0 10px !important;padding:${tokens.space.rowPadY} ${tokens.space.rowPadX} !important;border-radius:0 0 ${cardRadius} ${cardRadius};background:${bodyBg};border:${borderWidth} ${borderStyle} ${bodyLine};border-top:none;color:${tokens.on.body};box-shadow:${tokens.shadow.body};font-family:${bodyFamily};font-size:${tokens.type.bodySize};line-height:${tokens.type.lineHeight};}`,
        `.${p}-sub + ul > li,.${p}-sub + ol > li{padding:4px 0;margin:0;border-bottom:1px solid ${bodyLine};color:${tokens.on.body};overflow-wrap:anywhere;}`,
        `.${p}-sub + ul > li:last-child,.${p}-sub + ol > li:last-child{border-bottom:none;padding-bottom:1px;}`,
        `.${p}-sub + ul > li:first-child,.${p}-sub + ol > li:first-child{padding-top:1px;}`,
        `.${p}-sub + p{box-sizing:border-box;max-width:100%;margin:0 0 10px !important;padding:${tokens.space.rowPadY} ${tokens.space.rowPadX} !important;border-radius:0 0 ${cardRadius} ${cardRadius};background:${bodyBg};border:${borderWidth} ${borderStyle} ${bodyLine};border-top:none;color:${tokens.on.body};box-shadow:${tokens.shadow.body};font-family:${bodyFamily};font-size:${tokens.type.bodySize};line-height:${tokens.type.lineHeight};overflow-wrap:anywhere;--messageTextFontSize:${tokens.type.bodySize};--messageLineHeight:${tokens.type.lineHeight};--messageTextLetterSpacing:0em;--mesParagraphSpacingTop:0px;--mesParagraphSpacingBottom:10px;}`,
        `.${p}-sub + p:has(+ p),.${p}-sub + p + p:has(+ p){margin-bottom:0 !important;border-bottom:none;border-radius:0;padding-bottom:5px !important;box-shadow:none;--mesParagraphSpacingBottom:0px;}`,
        `.${p}-sub + p + p,.${p}-sub + p + p + p{box-sizing:border-box;max-width:100%;margin:0 0 10px !important;padding:4px ${tokens.space.rowPadX} ${tokens.space.rowPadY} !important;border-radius:0 0 ${cardRadius} ${cardRadius};background:${bodyBg};border:${borderWidth} ${borderStyle} ${bodyLine};border-top:none;color:${tokens.on.body};box-shadow:${tokens.shadow.body};font-family:${bodyFamily};font-size:${tokens.type.bodySize};line-height:${tokens.type.lineHeight};overflow-wrap:anywhere;--messageTextFontSize:${tokens.type.bodySize};--messageLineHeight:${tokens.type.lineHeight};--messageTextLetterSpacing:0em;--mesParagraphSpacingTop:0px;--mesParagraphSpacingBottom:10px;}`,

        /* Inline markdown protection (prevent host em/i/strong/code/a bleed on opposing themes) */
        `.${p}-sec + ul strong,.${p}-sec + ul b,.${p}-sec + ol strong,.${p}-sec + ol b,.${p}-sec + p strong,.${p}-sec + p b,.${p}-sub + ul strong,.${p}-sub + ul b,.${p}-sub + ol strong,.${p}-sub + ol b,.${p}-sub + p strong,.${p}-sub + p b,.${p}-sub + p + p strong,.${p}-sub + p + p b{color:${tokens.on.strong};}`,
        `.${p}-sec + ul em,.${p}-sec + ul i,.${p}-sec + ol em,.${p}-sec + ol i,.${p}-sec + p em,.${p}-sec + p i,.${p}-sub + ul em,.${p}-sub + ul i,.${p}-sub + ol em,.${p}-sub + ol i,.${p}-sub + p em,.${p}-sub + p i,.${p}-sub + p + p em,.${p}-sub + p + p i{color:${bodyEmInk};}`,
        `.${p}-sec + ul code,.${p}-sec + ol code,.${p}-sec + p code,.${p}-sub + ul code,.${p}-sub + ol code,.${p}-sub + p code{background:${bodyCode.bg};color:${bodyCode.ink};border:1px solid ${bodyCode.border};padding:1px 5px;border-radius:4px;font-family:${MONO};font-size:0.9em;}`,
        `.${p}-sec + ul a,.${p}-sec + p a,.${p}-sub + ul a,.${p}-sub + p a{color:${linkInk};}`,

        /* KV rows */
        `.${p}-kv-k{font-weight:${tokens.type.labelWeight};color:${kvKeyInk};margin-right:4px;}`,
        `.${p}-kv-k::after{content:'${pairSep}';}`,
        `.${p}-kv-v{color:${tokens.on.body};}`,

        /* Relationship rows */
        `.${p}-rel-pair{display:inline-flex;align-items:center;flex-wrap:wrap;gap:5px;max-width:100%;padding:2px 8px;margin-right:6px;border-radius:${chipRadius};background:${relPair.bg};border:1px solid ${relPair.border};color:${relPair.ink};vertical-align:baseline;}`,
        `.${p}-rel-a,.${p}-rel-b{font-weight:700;color:${relPair.ink};}`,
        `.${p}-rel-arr{color:${relArrInk};font-size:0.78em;}`,
        `.${p}-rel-note{display:inline-flex;align-items:center;padding:1px 8px;border-radius:${pillRadius};background:${relNote.bg};border:1px solid ${relNote.border};color:${relNote.ink};font-style:italic;font-size:${tokens.type.chipSize};font-weight:500;margin-right:6px;vertical-align:baseline;}`,
        `.${p}-rel-note:empty{display:none;}`,
        `.${p}-rel-body{display:block;margin-top:4px;color:${tokens.on.body};overflow-wrap:anywhere;}`,

        /* Tagged thread rows */
        `.${p}-thread-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:3px;}`,
        `.${p}-thread-title{font-weight:700;color:${tokens.on.strong};overflow-wrap:anywhere;}`,
        `.${p}-thread-body{display:block;color:${tokens.on.body};overflow-wrap:anywhere;}`,

        /* Semantic priority & status tags (span.ratms-* beats stock .ms-tag) */
        `span.${p}-tag{display:inline-flex;align-items:center;vertical-align:baseline;margin-right:5px;padding:1px 7px;border-radius:${pillRadius};font-family:${bodyFamily};font-size:${tokens.type.chipSize};font-weight:700;letter-spacing:0.06em;text-transform:uppercase;line-height:1.45;white-space:nowrap;border:1px solid ${bodyLine};box-shadow:${tokens.shadow.chip};}`,
        tagRules,

        /* Responsive phone & narrow containers */
        `@media (max-width: 768px){.${p}-sec-snapshot + ul{grid-template-columns:1fr;}.${p}-hero{padding:${tokens.space.rowPadY} ${tokens.space.rowPadX};}.${p}-ev-loc{margin-left:0;}}`,
        `@media (prefers-reduced-motion: reduce){.${p}-sec-snapshot + ul > li{transition:none;}}`,
    ].join('');

    return `<style>${css}</style>`;
}

/**
 * Renders one Memory Shard regex script's `replaceString` for the given theme tokens.
 */
export function renderMemoryShard(spec, tokens) {
    const suffix = spec.scriptId.replace(/^memory-shard-/, '');

    if (suffix === 'master-hero') return renderHero(spec, tokens, { master: true });
    if (suffix === 'hero') return renderHero(spec, tokens, {});
    if (suffix === 'custom-hero') return renderHero(spec, tokens, { custom: true });

    const section = SECTION_BY_SUFFIX.get(suffix);
    if (section) return renderSection(section, tokens);

    const tag = TAG_BY_SUFFIX.get(suffix);
    if (tag) return renderTag(tag, tokens);

    const p = memoryShardPrefix(tokens);
    if (suffix === 'event-loc') {
        return `<div class="${p}-sub ${p}-ev"><span class="${p}-ev-num">$1</span><span class="${p}-ev-title">$2</span><span class="${p}-ev-loc"><span class="${p}-ico-sm"><i class="fa-solid fa-location-dot" style="color:inherit"></i></span>$3</span></div>`;
    }
    if (suffix === 'event') {
        return `<div class="${p}-sub ${p}-ev"><span class="${p}-ev-num">$1</span><span class="${p}-ev-title">$2</span></div>`;
    }
    if (suffix === 'subheading') {
        return `<div class="${p}-sub"><span class="${p}-sub-dot"></span><span class="${p}-sub-title">$1</span></div>`;
    }
    if (suffix === 'rel-row') {
        return `$1<span class="${p}-rel-pair"><span class="${p}-rel-a">$2</span><span class="${p}-rel-arr"><i class="fa-solid fa-arrow-right" style="color:inherit"></i></span><span class="${p}-rel-b">$3</span></span><span class="${p}-rel-note">$4</span><span class="${p}-rel-body">$5</span>`;
    }
    if (suffix === 'thread-row') {
        return `$1<span class="${p}-thread-head">$2<span class="${p}-thread-title">$3</span></span><span class="${p}-thread-body">$4</span>`;
    }
    if (suffix === 'kv-row') {
        return `$1<span class="${p}-kv-k">$2</span> <span class="${p}-kv-v">$3</span>`;
    }
    if (suffix === 'styles') {
        return buildStyles(tokens);
    }

    return null;
}
