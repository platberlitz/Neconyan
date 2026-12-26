const TIER_LABELS = Object.freeze({
    housecat: 'Housecat',
    'alley-cat': 'Alley Cat',
    feral: 'Feral',
    ironcat: 'Ironcat',
});

const KITTYLESS_TIER_LABELS = Object.freeze({
    housecat: 'Story',
    'alley-cat': 'Standard',
    feral: 'Hard',
    ironcat: 'Ironman',
});

const LENGTH_LABELS = Object.freeze({
    short: 'Short',
    standard: 'Standard',
    long: 'Long',
    epic: 'Epic',
});

const ENDING_CLASS_LABELS = Object.freeze({
    triumph: 'Triumph',
    victory: 'Victory',
    pyrrhic: 'Pyrrhic victory',
    defeat: 'Defeat',
    broken: 'Broken',
    death: 'Death',
    forfeit: 'Forfeit',
    continued: 'Continued from save',
});

export function titleCase(value) {
    return String(value || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

export function tierLabel(tier, { kittyless = false } = {}) {
    const table = kittyless ? KITTYLESS_TIER_LABELS : TIER_LABELS;
    return table[tier] ?? titleCase(tier);
}

export function tierDisplayLabel(tier, { kittyless = false, continuedFromSave = false } = {}) {
    const base = tierLabel(tier, { kittyless });
    if (tier === 'ironcat' && continuedFromSave) return `${base} · Continued from save`;
    return base;
}

export function lengthLabel(length) {
    return LENGTH_LABELS[length] ?? titleCase(length);
}

export function endingClassLabel(cls, kamige = false) {
    if (kamige && cls === 'pyrrhic') return 'Victory at a price';
    return ENDING_CLASS_LABELS[cls] ?? titleCase(cls);
}

export function formatDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
