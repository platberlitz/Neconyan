import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const localesRoot = new URL('../public/locales/', import.meta.url);
const neconyanLocalesRoot = new URL('../public/locales/neconyan/', import.meta.url);
const SOURCE_FILES = new Set(['en.json', 'en-aliases.json', 'lang.json']);

// Every token a translation must carry over verbatim. `${0}` slots are filled by
// i18n.js and ui-localization.js; the rest are literal syntax that macros, regex
// scripts, image workflows and prompt builders read back out of what people type.
const PLACEHOLDER_SYNTAXES = [
    ['i18n slot', /\$\{[^{}]*\}/g],
    ['macro', /\{\{[^{}]*\}\}/g],
    // A macro built around a slot, such as `{{${1}}}`, has to keep its braces too.
    ['macro around a slot', /\{\{(?:[^{}]|\$\{[^{}]*\})*\$\{[^{}]*\}(?:[^{}]|\$\{[^{}]*\})*\}\}/g],
    ['tracker markup', /\[\[[^[\]]*\]\]/g],
    ['workflow token', /%[A-Za-z_]\w*%/g],
    ['brace token', /(?<![${])\{[A-Za-z_][\w.]*\}(?!\})/g],
    ['capture group', /\$(?:\d+(?!\d|[.,]\d)|<[A-Za-z_]\w*>)/g],
    ['prompt marker', /<[A-Z][A-Z_]*>/g],
];

// Slots whose value is an English word fragment rather than data, so a translation
// may drop or repeat them to fit its own grammar. Every other slot must match.
const FRAGMENT_SLOTS = new Map([
    // ${0} is the English plural 's' from the old persona lock toast.
    ['Unlinked existing persona${0}: ${1}', new Set(['${0}'])],
    // ${1} is the English word 'card' or 'cards' from Regex Agent Themes.
    ['Refreshed ${0} matching tracker ${1}.', new Set(['${1}'])],
    ['Refreshed ${0} matching tracker ${1}; ${2} could not be refreshed.', new Set(['${1}'])],
]);

// Sample words inside markup that the reader replaces with their own text, so a
// translation may translate them. The brackets, and any `opt:` style directive
// before the colon, must still be there.
const STAND_IN_TOKENS = new Map([
    // `name` stands for the title of the note being embedded.
    ['Write **![[name]]** to show another note inside this one.', new Set(['[[name]]'])],
    // `calm|curious` are example choices in the Starter template placeholder.
    ['I feel [[opt:calm|curious]]. [[keep]]', new Set(['[[opt:calm|curious]]'])],
]);

// Upstream data-i18n keys such as `sd_auto_url` whose English text no longer exists
// in this repository, so there is nothing to compare a translation against.
const SYMBOLIC_KEY_RE = /^[\w.-]+$/;
const SYMBOLIC_KEY_MARK_RE = /[_\d]/;

function isWhitespace(char) {
    return char === ' ' || char === '\n' || char === '\r' || char === '\t';
}

function lineAt(raw, index) {
    let line = 1;
    for (let i = 0; i < index; i += 1) {
        if (raw[i] === '\n') line += 1;
    }
    return line;
}

function readStringLiteral(raw, start, label) {
    if (raw[start] !== '"') {
        throw new Error(`${label}:${lineAt(raw, start)}: expected a string`);
    }
    let end = start + 1;
    while (end < raw.length && raw[end] !== '"') {
        end += raw[end] === '\\' ? 2 : 1;
    }
    if (end >= raw.length) {
        throw new Error(`${label}:${lineAt(raw, start)}: unterminated string`);
    }
    return { text: JSON.parse(raw.slice(start, end + 1)), end: end + 1 };
}

/**
 * Reads a flat locale object entry by entry, keeping duplicate keys that
 * JSON.parse would silently collapse into the last one.
 */
export function readRawEntries(raw, label) {
    const entries = [];
    let index = raw.startsWith('\uFEFF') ? 1 : 0;
    let line = 1;
    let lineIndex = 0;
    const lineOf = position => {
        for (; lineIndex < position; lineIndex += 1) {
            if (raw[lineIndex] === '\n') line += 1;
        }
        return line;
    };
    const skip = () => {
        while (index < raw.length && isWhitespace(raw[index])) index += 1;
    };
    skip();
    if (raw[index] !== '{') throw new Error(`${label}: expected a flat object`);
    index += 1;
    skip();
    if (raw[index] === '}') return entries;
    while (index < raw.length) {
        skip();
        const entryLine = lineOf(index);
        const key = readStringLiteral(raw, index, label);
        index = key.end;
        skip();
        if (raw[index] !== ':') throw new Error(`${label}:${entryLine}: expected ':'`);
        index += 1;
        skip();
        let value = null;
        if (raw.startsWith('null', index)) {
            index += 4;
        } else {
            const literal = readStringLiteral(raw, index, label);
            value = literal.text;
            index = literal.end;
        }
        entries.push({ key: key.text, value, line: entryLine });
        skip();
        if (raw[index] === ',') {
            index += 1;
            continue;
        }
        if (raw[index] === '}') return entries;
        throw new Error(`${label}:${lineAt(raw, index)}: expected ',' or '}'`);
    }
    throw new Error(`${label}: unterminated object`);
}

export function placeholderTokens(text) {
    const tokens = [];
    for (const [, pattern] of PLACEHOLDER_SYNTAXES) {
        tokens.push(...(String(text ?? '').match(pattern) ?? []));
    }
    return tokens.sort();
}

function countTokens(tokens) {
    const counts = new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    return counts;
}

function syntaxOf(token) {
    return PLACEHOLDER_SYNTAXES.findIndex(([, pattern]) => token.match(pattern)?.[0] === token);
}

function directiveOf(token) {
    const colon = token.indexOf(':');
    return colon === -1 ? '' : token.slice(0, colon + 1);
}

function isTranslatedStandIn(sourceToken, translatedToken) {
    return syntaxOf(sourceToken) === syntaxOf(translatedToken)
        && directiveOf(sourceToken) === directiveOf(translatedToken);
}

/**
 * Compares two token lists as multisets. Fragment slots only have to appear in
 * the source, so a translation may drop or repeat them. A stand-in token may
 * come back translated, as long as it keeps its syntax and directive.
 */
export function placeholderDifference(sourceText, translatedText, { fragmentSlots = new Set(), standIns = new Set() } = {}) {
    const source = countTokens(placeholderTokens(sourceText));
    const translated = countTokens(placeholderTokens(translatedText));
    const missing = [];
    const extra = [];
    for (const token of [...new Set([...source.keys(), ...translated.keys()])].sort()) {
        if (fragmentSlots.has(token) && source.has(token)) continue;
        const delta = (source.get(token) ?? 0) - (translated.get(token) ?? 0);
        for (let i = 0; i < delta; i += 1) missing.push(token);
        for (let i = 0; i < -delta; i += 1) extra.push(token);
    }
    for (const token of [...missing]) {
        if (!standIns.has(token)) continue;
        const match = extra.findIndex(candidate => isTranslatedStandIn(token, candidate));
        if (match === -1) continue;
        extra.splice(match, 1);
        missing.splice(missing.indexOf(token), 1);
    }
    return { missing, extra };
}

/**
 * The English a translation can be checked against: Neconyan's current wording
 * for the key, plus the key itself when it is English text. A translation
 * written against either one keeps its placeholders.
 */
export function englishSources(key, catalogue, { keysAreEnglish = false } = {}) {
    const sources = [];
    for (const dictionary of catalogue) {
        if (Object.hasOwn(dictionary, key) && typeof dictionary[key] === 'string') {
            sources.push(dictionary[key]);
        }
    }
    // A symbolic key name is never the English itself: only fall back to it when
    // it is all the supplement has, or a translation could drop every slot.
    const symbolic = key.startsWith('scoped.') || (SYMBOLIC_KEY_RE.test(key) && SYMBOLIC_KEY_MARK_RE.test(key));
    if (!symbolic || (keysAreEnglish && !sources.length)) sources.push(key);
    return [...new Set(sources)];
}

export function checkLocaleEntries(entries, catalogue, label, options = {}) {
    const problems = [];
    let checked = 0;
    let skipped = 0;
    for (const { key, value, line } of entries) {
        if (typeof value !== 'string') continue;
        const sources = englishSources(key, catalogue, options);
        if (!sources.length) {
            skipped += 1;
            continue;
        }
        checked += 1;
        const leeway = { fragmentSlots: FRAGMENT_SLOTS.get(key), standIns: STAND_IN_TOKENS.get(key) };
        const differences = sources.map(source => placeholderDifference(source, value, leeway));
        if (differences.some(({ missing, extra }) => !missing.length && !extra.length)) continue;
        const { missing, extra } = differences[0];
        const parts = [];
        if (missing.length) parts.push(`missing ${missing.join(' ')}`);
        if (extra.length) parts.push(`extra ${extra.join(' ')}`);
        problems.push(`${label}:${line} ${JSON.stringify(key)}: ${parts.join('; ')} in ${JSON.stringify(value)}`);
    }
    return { problems, checked, skipped };
}

function loadCatalogue() {
    return ['en.json', 'en-aliases.json'].map(name => JSON.parse(readFileSync(new URL(name, neconyanLocalesRoot), 'utf8')));
}

function listTranslationFiles(dirUrl, prefix) {
    return readdirSync(dirUrl)
        .filter(name => name.endsWith('.json') && !SOURCE_FILES.has(name))
        .sort()
        .map(name => ({ url: new URL(name, dirUrl), label: `${prefix}/${name}` }));
}

function checkFiles(files, options) {
    const catalogue = loadCatalogue();
    const problems = [];
    let checked = 0;
    let skipped = 0;
    for (const file of files) {
        const raw = readFileSync(file.url, 'utf8');
        const entries = readRawEntries(raw, file.label);
        assert.deepEqual(
            Object.fromEntries(entries.map(({ key, value }) => [key, value])),
            JSON.parse(raw),
            `${file.label}: raw entry reader disagrees with JSON.parse`,
        );
        const result = checkLocaleEntries(entries, catalogue, file.label, options);
        problems.push(...result.problems);
        checked += result.checked;
        skipped += result.skipped;
    }
    return { problems, checked, skipped };
}

test('Neconyan locale supplements keep every placeholder from the English', () => {
    const files = listTranslationFiles(neconyanLocalesRoot, 'public/locales/neconyan');
    assert.ok(files.length >= 17, `expected at least 17 Neconyan supplements, found ${files.length}`);
    // Supplement keys are always the English text the builder collected.
    const { problems, checked } = checkFiles(files, { keysAreEnglish: true });
    assert.deepEqual(problems, []);
    assert.ok(checked > 100000, `expected to check over 100000 translations, checked ${checked}`);
});

test('upstream locale dictionaries keep every placeholder from the English', () => {
    const files = listTranslationFiles(localesRoot, 'public/locales');
    assert.ok(files.length >= 17, `expected at least 17 upstream dictionaries, found ${files.length}`);
    const { problems, checked } = checkFiles(files);
    assert.deepEqual(problems, []);
    assert.ok(checked > 10000, `expected to check over 10000 translations, checked ${checked}`);
});

test('placeholder checker catches dropped, renamed, repeated, stray and shadowed placeholders', () => {
    const catalogue = [{ greeting: 'Hello ${0}, meet {{char}}' }, {}];
    const check = raw => checkLocaleEntries(readRawEntries(raw, 'fixture.json'), catalogue, 'fixture.json').problems;

    assert.deepEqual(check('{"Hello ${0}": "Hola ${0}", "greeting": "Hola ${0}, {{char}}"}'), []);
    assert.deepEqual(check('{"Hello ${0}": "Hola"}'), ['fixture.json:1 "Hello ${0}": missing ${0} in "Hola"']);
    assert.deepEqual(check('{"Hello ${0}": "Hola ${1}"}'), ['fixture.json:1 "Hello ${0}": missing ${0}; extra ${1} in "Hola ${1}"']);
    assert.deepEqual(check('{"Hello ${0}": "Hola ${0} ${0}"}'), ['fixture.json:1 "Hello ${0}": extra ${0} in "Hola ${0} ${0}"']);
    assert.deepEqual(check('{"Hello": "Hola ${0}"}'), ['fixture.json:1 "Hello": extra ${0} in "Hola ${0}"']);
    assert.deepEqual(check('{"greeting": "Hola ${0}, {{personaje}}"}'), ['fixture.json:1 "greeting": missing {{char}}; extra {{personaje}} in "Hola ${0}, {{personaje}}"']);
    assert.deepEqual(
        check('{\n"Hello ${0}": "Hola",\n"Hello ${0}": "Hola ${0}"\n}'),
        ['fixture.json:2 "Hello ${0}": missing ${0} in "Hola"'],
        'a bad first copy of a duplicate key still fails',
    );

    assert.deepEqual(
        placeholderTokens('%seed% {query} $1 $<name> $0.02 <START> [[keep]] {{a::{{b}}}}'),
        ['$1', '$<name>', '%seed%', '<START>', '[[keep]]', '{query}', '{{b}}'].sort(),
    );
    const plural = { fragmentSlots: new Set(['${0}']) };
    assert.deepEqual(placeholderDifference('Unlinked existing persona${0}: ${1}', 'Personas${0} desvinculadas${0}: ${1}', plural), { missing: [], extra: [] });
    assert.deepEqual(placeholderDifference('Unlinked existing persona${0}: ${1}', 'Persona desvinculada', plural), { missing: ['${1}'], extra: [] });
    const sample = { standIns: new Set(['[[opt:calm|curious]]']) };
    assert.deepEqual(placeholderDifference('I feel [[opt:calm|curious]]. [[keep]]', 'Me siento [[opt:tranquilo|curioso]]. [[keep]]', sample), { missing: [], extra: [] });
    assert.deepEqual(
        placeholderDifference('I feel [[opt:calm|curious]]. [[keep]]', 'Me siento [[opción:tranquilo]]. [[keep]]', sample),
        { missing: ['[[opt:calm|curious]]'], extra: ['[[opción:tranquilo]]'] },
        'a stand-in keeps its directive',
    );
    assert.deepEqual(
        placeholderDifference('I feel [[opt:calm|curious]]. [[keep]]', 'Me siento [[opt:calm|curious]]. [[guardar]]', sample),
        { missing: ['[[keep]]'], extra: ['[[guardar]]'] },
        'only the listed stand-in may be translated',
    );
    assert.deepEqual(englishSources('sd_auto_url', [{}, {}]), [], 'symbolic keys without English are skipped');
    assert.deepEqual(englishSources('sd_auto_url', [{}, {}], { keysAreEnglish: true }), ['sd_auto_url']);
    assert.deepEqual(englishSources('Allow {{char}}', [{ 'Allow {{char}}': 'Keep the name' }, {}]), ['Keep the name', 'Allow {{char}}']);
    assert.deepEqual(englishSources('scoped.x', [{ 'scoped.x': 'Hi ${0}' }, {}], { keysAreEnglish: true }), ['Hi ${0}'], 'a symbolic key with English is not its own source');
    assert.deepEqual(englishSources('ext_hint', [{}, { ext_hint: 'Use {{match}} or $1' }]), ['Use {{match}} or $1']);

    const symbolicCatalogue = [{ 'scoped.media.saved': 'Saved ${0} of ${1}' }, { ext_hint: 'Use {{match}} or $1' }];
    const checkSymbolic = (raw, options) => checkLocaleEntries(readRawEntries(raw, 'fixture.json'), symbolicCatalogue, 'fixture.json', options).problems;
    assert.deepEqual(checkSymbolic('{"scoped.media.saved": "${0} von ${1} gespeichert"}', { keysAreEnglish: true }), []);
    assert.deepEqual(
        checkSymbolic('{"scoped.media.saved": "Gespeichert"}', { keysAreEnglish: true }),
        ['fixture.json:1 "scoped.media.saved": missing ${0} ${1} in "Gespeichert"'],
        'a symbolic key cannot pass by dropping every placeholder',
    );
    assert.deepEqual(
        checkSymbolic('{"ext_hint": "Nutze Treffer und Gruppen."}'),
        ['fixture.json:1 "ext_hint": missing $1 {{match}} in "Nutze Treffer und Gruppen."'],
    );

    assert.deepEqual(placeholderDifference('set by {{${1}}}.', 'gesetzt von {{${1}}}.'), { missing: [], extra: [] });
    assert.deepEqual(placeholderDifference('set by {{${1}}}.', 'gesetzt von ${1}.'), { missing: ['{{${1}}}'], extra: [] }, 'a macro around a slot keeps its braces');
    assert.deepEqual(placeholderDifference('use {{list${1}}}.', 'nutze {{Liste${1}}}.'), { missing: ['{{list${1}}}'], extra: ['{{Liste${1}}}'] });
});
