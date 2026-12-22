/**
 * Shareable custom-macro packs: a small JSON format for export/import. Pure
 * serialize/validate logic. file download/upload lives in the gallery UI.
 */
import { validateDef } from './store.js';
import { formatLocaleSlots } from '../../../../../localization-format.js';
import { uiText } from '../../../../../ui-text.js';

export const PACK_FORMAT = 'macro-enhanced-pack';
export const PACK_VERSION = 1;

/** Serializes definitions for sharing (ids and enabled state stay local). */
export function exportPack(defs, { exportedAt = null } = {}) {
    return {
        format: PACK_FORMAT,
        version: PACK_VERSION,
        ...(exportedAt ? { exportedAt } : {}),
        macros: defs.map(def => ({
            name: String(def.name ?? ''),
            description: String(def.description ?? ''),
            template: String(def.template ?? ''),
            args: (def.args ?? []).map(arg => ({
                name: String(arg.name ?? ''),
                ...(arg.optional ? { optional: true } : {}),
                ...(arg.defaultValue !== undefined && arg.defaultValue !== '' ? { defaultValue: String(arg.defaultValue) } : {}),
                ...(arg.description ? { description: String(arg.description) } : {}),
            })),
        })),
    };
}

function fileProblem(message) {
    return { label: '', messages: [message] };
}

/**
 * Parses and structurally validates a pack file. Invalid definitions are
 * reported in `problems` and skipped; the valid remainder is returned as
 * id-less partials ready for createDef(). A problem is English: the macro it is
 * about, or '' for the whole file, and one message per sentence group.
 *
 * @param {string} jsonText
 * @returns {{macros: object[], problems: {label: string, messages: string[]}[]}}
 */
export function parsePack(jsonText) {
    let data;
    try {
        data = JSON.parse(String(jsonText));
    } catch {
        return { macros: [], problems: [fileProblem('This is not a valid JSON file.')] };
    }
    if (!data || typeof data !== 'object' || data.format !== PACK_FORMAT) {
        return { macros: [], problems: [fileProblem('This is not a Macro Enhanced pack file.')] };
    }
    if (data.version !== PACK_VERSION) {
        return { macros: [], problems: [fileProblem(`Unsupported pack version ${data.version} (this build reads version ${PACK_VERSION}).`)] };
    }
    if (!Array.isArray(data.macros)) {
        return { macros: [], problems: [fileProblem('The pack has no macro list.')] };
    }

    const macros = [];
    const problems = [];
    const seenNames = new Set();
    data.macros.forEach((raw, index) => {
        const candidate = {
            id: `pack-${index}`,
            name: String(raw?.name ?? '').trim(),
            description: String(raw?.description ?? ''),
            template: String(raw?.template ?? ''),
            args: Array.isArray(raw?.args)
                ? raw.args.map(arg => ({
                    name: String(arg?.name ?? ''),
                    optional: !!arg?.optional,
                    ...(arg?.defaultValue !== undefined ? { defaultValue: String(arg.defaultValue) } : {}),
                    ...(arg?.description ? { description: String(arg.description) } : {}),
                }))
                : [],
            enabled: true,
        };
        const label = candidate.name
            ? formatLocaleSlots(uiText('Macro #${0} ("${1}")'), index + 1, candidate.name)
            : formatLocaleSlots(uiText('Macro #${0}'), index + 1);
        if (seenNames.has(candidate.name.toLowerCase())) {
            problems.push({ label, messages: [uiText('appears twice in the pack. The first copy wins.')] });
            return;
        }
        const errors = validateDef(candidate, {});
        if (errors.length) {
            problems.push({ label, messages: errors });
            return;
        }
        seenNames.add(candidate.name.toLowerCase());
        const partial = { ...candidate };
        delete partial.id;
        macros.push(partial);
    });
    return { macros, problems };
}
