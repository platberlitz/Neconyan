import {
    PROP_DESIGN_FORMS,
    PROP_DESIGN_INTERACTIONS,
    PROP_DESIGN_LIMITS,
    PROP_DESIGN_MARKS,
    PROP_DESIGN_PALETTES,
    PROP_DESIGN_TYPES,
    validatePropDesign,
} from '../../public/scripts/boxes-and-kitties/shared/prop-design.js';

export const DESIGN_LINE_RE = /^\s*@design\b(.*)$/i;

export const PROP_DESIGN_INSTRUCTION = [
    'When you add an @prop line you may style it with one more line straight after it: @design {json}.',
    'Example: @design {"v":1,"form":"docket","palette":"parchment","type":"serif","marks":["ink-stain","seal"],"interaction":"flip","front":[0],"back":[1]}',
    `form: ${PROP_DESIGN_FORMS.join(', ')}. palette: ${PROP_DESIGN_PALETTES.join(', ')}. type: ${PROP_DESIGN_TYPES.join(', ')}.`,
    `marks: up to ${PROP_DESIGN_LIMITS.maxMarks} of ${PROP_DESIGN_MARKS.join(', ')}. interaction: ${PROP_DESIGN_INTERACTIONS.join(', ')}.`,
    'front and back list @prop line numbers counted from 0, each used once. Use only these keys, keep it on one line and put story facts only in the @prop line.',
].join('\n');

/** Parses one `@design {json}` line against a prop with `blockCount` blocks. */
export function parsePropDesignLine(line, blockCount) {
    if (typeof line !== 'string') return { ok: false, design: null, reason: 'bad_type' };
    const match = line.match(DESIGN_LINE_RE);
    if (!match) return { ok: false, design: null, reason: 'not_design' };
    const json = match[1].trim();
    if (Buffer.byteLength(json, 'utf8') > PROP_DESIGN_LIMITS.maxBytes) return { ok: false, design: null, reason: 'too_large' };
    let raw;
    try {
        raw = JSON.parse(json);
    } catch {
        return { ok: false, design: null, reason: 'bad_json' };
    }
    const design = validatePropDesign(raw, blockCount);
    return design ? { ok: true, design, reason: null } : { ok: false, design: null, reason: 'invalid' };
}
