export const VARIATION_LIMIT = 24;
export const VARIATION_CONFIRM_ABOVE = 4;

const GROUP_PATTERN = /\[([^[\]]*\|[^[\]]*)\]/;
const NUMERIC_AXES = Object.freeze({
    steps: { min: 1, max: 150, integer: true },
    cfgScale: { min: 0, max: 30, integer: false },
    seed: { min: 0, max: 4294967295, integer: true },
});

// Expands every [a|b] group in a prompt. Brackets without a bar are left alone. Stops one past the
// limit, so a prompt with many groups cannot build a huge list.
export function parsePromptAxis(prompt, limit = VARIATION_LIMIT) {
    const results = [];
    const visit = (text, choices) => {
        if (results.length > limit) return;
        const match = GROUP_PATTERN.exec(text);
        if (!match) {
            results.push({ prompt: text, choices });
            return;
        }
        for (const option of match[1].split("|")) {
            const value = option.trim();
            visit(text.slice(0, match.index) + value + text.slice(match.index + match[0].length), [...choices, value]);
        }
    };
    visit(String(prompt ?? ""), []);
    return results;
}

function countPromptAxis(prompt) {
    let total = 1;
    let text = String(prompt ?? "");
    for (let match = GROUP_PATTERN.exec(text); match; match = GROUP_PATTERN.exec(text)) {
        total *= match[1].split("|").length;
        text = text.slice(0, match.index) + text.slice(match.index + match[0].length);
    }
    return total;
}

const splitLines = value => String(value ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const splitItems = value => String(value ?? "").split(/[\s,;]+/).filter(Boolean);

function parseAxis(axis, configurations) {
    const invalid = [];
    const cells = [];
    if (axis.kind === "configuration") {
        for (const id of splitLines(axis.values)) {
            const configuration = configurations.find(item => item.id === id);
            if (configuration) cells.push({ label: configuration.name, configurationId: id, overrides: {} });
        }
    } else if (axis.kind === "sampler") {
        for (const value of splitLines(axis.values)) cells.push({ label: value, overrides: { sampler: value } });
    } else if (axis.kind === "size") {
        for (const value of splitItems(axis.values)) {
            const match = /^(\d{2,5})[x×*](\d{2,5})$/i.exec(value);
            const width = Number(match?.[1]);
            const height = Number(match?.[2]);
            if (!match || Math.min(width, height) < 256 || Math.max(width, height) > 2048) invalid.push(value);
            else cells.push({ label: `${width} × ${height}`, overrides: { width, height } });
        }
    } else if (Object.hasOwn(NUMERIC_AXES, axis.kind)) {
        const { min, max, integer } = NUMERIC_AXES[axis.kind];
        for (const value of splitItems(axis.values)) {
            const parsed = Number(value);
            if (!Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) invalid.push(value);
            else cells.push({ label: String(parsed), kind: axis.kind, overrides: { [axis.kind]: parsed } });
        }
    }
    return { cells, invalid };
}

function activeAxes(axes) {
    const seen = new Set(["prompt", "none"]);
    return axes.filter(axis => axis && !seen.has(axis.kind) && seen.add(axis.kind));
}

function promptLines(prompt, axes) {
    const lines = axes.filter(axis => axis?.kind === "prompt").flatMap(axis => splitLines(axis.values));
    return lines.length ? lines : [String(prompt ?? "")];
}

// Counts without building the prompts, and reports values that cannot be used.
export function countVariationPlan({ prompt, axes = [], configurations = [] }) {
    const lines = promptLines(prompt, axes);
    const factors = [lines.reduce((total, line) => total + countPromptAxis(line), 0)];
    const invalid = [];
    for (const axis of activeAxes(axes)) {
        const parsed = parseAxis(axis, configurations);
        invalid.push(...parsed.invalid);
        if (parsed.cells.length) factors.push(parsed.cells.length);
    }
    return { total: factors.reduce((total, factor) => total * factor, 1), factors: factors.filter(factor => factor > 1), invalid };
}

// Every combination of the prompts and both axes, one picture each. Returns no cells when the plan
// is over the limit.
export function expandVariationPlan({ prompt, axes = [], configurations = [], limit = VARIATION_LIMIT }) {
    const count = countVariationPlan({ prompt, axes, configurations });
    if (count.total > limit) return { ...count, cells: [] };
    const lines = promptLines(prompt, axes);
    let cells = lines.flatMap(line => parsePromptAxis(line, limit).map(item => ({
        prompt: item.prompt,
        labels: [
            lines.length > 1 && !item.choices.length ? item.prompt : "",
            item.choices.filter(Boolean).join(", "),
        ].filter(Boolean),
        overrides: {},
        configurationId: null,
    })));
    for (const axis of activeAxes(axes)) {
        const { cells: values } = parseAxis(axis, configurations);
        if (!values.length) continue;
        cells = cells.flatMap(cell => values.map(value => ({
            prompt: cell.prompt,
            labels: [...cell.labels, value.label],
            overrides: { ...cell.overrides, ...value.overrides },
            configurationId: value.configurationId ?? cell.configurationId,
        })));
    }
    return { ...count, cells: cells.map(({ labels, ...cell }) => ({ ...cell, label: labels.join(" · ") })) };
}
