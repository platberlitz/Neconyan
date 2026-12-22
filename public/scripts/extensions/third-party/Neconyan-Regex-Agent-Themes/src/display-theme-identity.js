import { setGeneratedRegexDisplayVerifier } from './display-projection.js';
import { withCurrentStock } from './former-stock.js';
import { DEFAULT_OPTIONS, buildMeterScript, buildReplaceString } from './render/index.js';
import { ARCHETYPES, SPECS } from './specs.js';
import { getStock } from './stock.js';
import { getTheme } from './themes/index.js';

const specsById = new Map();
for (const spec of SPECS) {
    if ([ARCHETYPES.CLEANUP, ARCHETYPES.PASSTHROUGH].includes(spec.archetype)) continue;
    const specs = specsById.get(spec.scriptId) ?? [];
    specs.push(spec);
    specsById.set(spec.scriptId, specs);
}
const themeMarker = /\bdata-rat="([a-z0-9-]+)@\d+"|\bratms-([a-z0-9-]+?)-(?:kv-k|hero|sec|tag)\b/;
const meterPrefix = 'rat:meter:';
const generatedByTheme = new WeakMap();

function matchesTheme(script, spec, theme, options) {
    let generated = generatedByTheme.get(theme);
    if (!generated) {
        generated = new Map();
        generatedByTheme.set(theme, generated);
    }
    const renderOptions = JSON.stringify({ ...DEFAULT_OPTIONS, ...options });
    const key = JSON.stringify([spec.templateId, spec.scriptId, renderOptions]);
    if (!generated.has(key)) {
        if (generated.size >= 256) generated.delete(generated.keys().next().value);
        generated.set(key, buildReplaceString(spec, theme, options));
    }
    return generated.get(key) === script.replaceString;
}

setGeneratedRegexDisplayVerifier((script, preview, settings) => {
    if (script.id?.startsWith(meterPrefix)) {
        if (!preview?.theme) return false;
        const meter = buildMeterScript(script.id.slice(meterPrefix.length), preview.theme, preview.options);
        return script.findRegex === meter.findRegex && script.replaceString === meter.replaceString;
    }
    const specs = specsById.get(script.id);
    if (!specs) return false;
    const marker = script.replaceString.match(themeMarker);
    const current = preview?.options ?? settings?.options ?? DEFAULT_OPTIONS;
    return specs.some(spec => {
        const stock = getStock(spec.templateId, script.id);
        const currentScript = withCurrentStock(spec.templateId, script);
        if (stock?.findRegex !== currentScript.findRegex) return false;
        if (currentScript.replaceString === stock.replaceString) return true;
        const slug = marker?.[1] ?? marker?.[2] ?? settings?.overrides?.[spec.templateId] ?? settings?.theme;
        const theme = preview?.theme ?? getTheme(slug, settings?.customThemes ?? {});
        return theme && (matchesTheme(script, spec, theme, current) || matchesTheme(script, spec, theme, DEFAULT_OPTIONS));
    });
});
