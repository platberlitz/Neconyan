// Builds local UI dictionaries through a user-selected translation command.
// No chats, cards, settings or credentials are read by this build.
//   --list             print every collected key and exit; nothing is written or translated
//   --write-catalogue  rewrite public/locales/neconyan/en.json and exit; nothing is translated
//   NECONYAN_TRANSLATION_LANGS=pt-br,it-it   translate only these supplements (default: all)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { load } from 'cheerio';
import { parse } from 'acorn';

const root = path.resolve('public');
const serverRoot = path.resolve('src');
const output = path.join(root, 'locales/neconyan');
const source = {};
// Keep in step with SCOPED_PREFIX in public/scripts/locale-assembly.js. A scoped key is read only by an explicit lookup.
const scopedPrefix = 'scoped.';
// The HTML parser turns a template hole (NUL, below) inside an attribute into U+FFFD, so a key or value
// carrying the replacement character is a caption with a hole in it, not a caption.
const damaged = text => text.includes('\ufffd');
const add = (key, value = key) => {
    if (typeof key !== 'string' || typeof value !== 'string' || value.length > 3000) return;
    if (damaged(key) || damaged(value)) return;
    // A scoped frame may consist entirely of numbered slots and punctuation.
    // A placeholder name by itself supplies neither literal text nor a numbered slot.
    if (key.startsWith(scopedPrefix)) {
        if (!/\$\{\d+\}/.test(value) && !/[a-zA-Z]/.test(value.replace(/\$\{[^}]*\}/g, ''))) return;
    } else if (!/[a-zA-Z]/.test(value)) return;
    source[key] = value;
};
const metadata = JSON.parse(fs.readFileSync(path.join(root, 'locales/lang.json'), 'utf8'));
const locales = metadata.filter(item => item.lang !== 'en');
const isSymbolicBaseKey = key => /^[a-zA-Z0-9_]+$/.test(key) && key.includes('_');
// Every base dictionary feeds the catalogue, whichever languages are selected for translation below.
for (const locale of locales) {
    const data = JSON.parse(fs.readFileSync(path.join(root, `locales/${locale.lang}.json`), 'utf8'));
    for (const [key, value] of Object.entries(data)) if (typeof value === 'string' && !isSymbolicBaseKey(key)) add(key);
}
// NECONYAN_TRANSLATION_LANGS narrows which supplements are translated, never the catalogue.
const requested = process.env.NECONYAN_TRANSLATION_LANGS?.split(',')
    .map(code => code.trim())
    .filter(Boolean)
    .map(code => code === 'pt-pt' ? 'pt-br' : code);
if (requested?.length === 0) {
    console.error('NECONYAN_TRANSLATION_LANGS is set but names no language.');
    process.exit(1);
}
for (const code of requested || []) {
    if (!locales.some(locale => locale.lang === code)) {
        console.error(`Unknown language ${code}; see public/locales/lang.json.`);
        process.exit(1);
    }
}
const selected = requested ? locales.filter(locale => requested.includes(locale.lang)) : locales;

// Keep in step with public/scripts/ui-localization.js: every visible text node and caption attribute is looked up at runtime.
const hole = '\u0000';
const captionProperties = ['label', 'title', 'placeholder', 'description', 'textContent', 'innerText', 'okButton', 'cancelButton', 'text', 'ariaLabel', 'tooltip', 'subtitle', 'heading', 'hint', 'emptyText', 'speaker'];
const captionAttributes = ['title', 'placeholder', 'aria-label'];
const literalTextCache = new WeakMap();
function literalText(node) {
    if (!node || typeof node !== 'object') return null;
    if (literalTextCache.has(node)) return literalTextCache.get(node);
    let text = null;
    if (node.type === 'Literal' && typeof node.value === 'string') text = node.value;
    else if (node.type === 'TemplateLiteral' && !node.expressions.length) text = node.quasis[0].value.cooked;
    else if (node.type === 'BinaryExpression' && node.operator === '+') {
        const left = literalText(node.left), right = literalText(node.right);
        if (left !== null && right !== null) text = left + right;
    }
    literalTextCache.set(node, text);
    return text;
}
const addCaption = (value, { allowMacros = false } = {}) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    // URLs, paths, file names and model ids are shown verbatim in every language.
    if (/^https?:\/\/|^\S*[/_]\S*$|^[\w.-]+\.[a-z\d]{2,12}$/i.test(trimmed)) return;
    const checked = allowMacros ? trimmed.replace(/\{\{[^{}]+\}\}/g, '') : trimmed;
    if (trimmed && !trimmed.includes(hole) && !/[{}<>]/.test(checked) && /[a-zA-Z]{2,}/.test(trimmed)) add(trimmed);
};

function collectHtml($) {
    // The parser keeps <template> content in its own fragment, which 'body *' below never reaches.
    $('template').each((_index, element) => {
        const fragment = element.children[0];
        if (fragment?.children?.length) collectHtml(load($.html(fragment.children)));
    });
    $('[data-i18n]').each((_index, element) => {
        for (const spec of $(element).attr('data-i18n').split(';')) {
            const match = spec.match(/^\[([^\]]+)\](.+)$/s);
            const value = match ? $(element).attr(match[1]) : $(element).text().trim();
            if (!String(match ? match[2] : spec).includes(hole) && !String(value).includes(hole)) add(match ? match[2] : spec, value);
        }
    });
    $('body *').not('script,style,pre,code,textarea,[data-i18n],[data-i18n-ignore]').each((_index, element) => {
        if ($(element).closest('[data-i18n-ignore],pre,code').length) return;
        $(element).contents().filter((_i, node) => node.type === 'text').each((_i, node) => addCaption(node.data));
    });
    $('[title],[placeholder],[aria-label]').each((_index, element) => {
        // An attribute that data-i18n reaches through a scoped key is looked up by that key alone, never as an exact caption.
        const scopedAttributes = new Set(($(element).attr('data-i18n') || '').split(';').map(spec => spec.match(/^\[([^\]]+)\](.+)$/s)).filter(match => match?.[2].startsWith(scopedPrefix)).map(match => match[1]));
        for (const attribute of captionAttributes) if (!scopedAttributes.has(attribute)) addCaption($(element).attr(attribute));
    });
}

function collectHtmlString(value) {
    if (!/<[a-z][\s\S]*>/i.test(value)) return;
    collectHtml(load(value));
}

// Captions also reach the page through helper arguments, fallbacks, ternaries, arrays and short templates,
// so any sentence-cased string outside code-only positions is collected; the runtime only matches visible text.
const codeOnlyCalls = new Set(['querySelector', 'querySelectorAll', 'closest', 'matches', 'getElementById', 'getElementsByClassName', 'addEventListener',
    'removeEventListener', 'dispatchEvent', 'getItem', 'setItem', 'removeItem', 'getAttribute', 'hasAttribute', 'removeAttribute', 'toggleAttribute',
    'fetch', 'includes', 'startsWith', 'endsWith', 'indexOf', 'split', 'replace', 'replaceAll', 'match', 'test', 'require', 'import', 'postMessage', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'CustomEvent', 'Event', 'RegExp', 'Symbol', 'getContext']);
// These are code-only as string methods; a helper of the same name takes captions.
const methodOnlyCalls = new Set(['replace', 'match', 'test', 'split', 'matches']);
const codeOnlyKeys = new Set(['id', 'key', 'fallbackKey', 'type', 'name', 'value', 'class', 'className', 'icon', 'selector', 'event', 'role', 'mode', 'source', 'tag', 'url', 'path', 'method', 'kind', 'action', 'shellKey', 'tabId', 'prompt', 'content', 'template', 'system', 'instruction']);
// Reference text written for the model, not for the page.
const modelOnlyFiles = /neconyan-assistant-knowledge(?:[\\/]|\.js$)/;
// DOM KeyboardEvent.key names used in key-filter lists (Set or array) are code tokens, not UI captions.
const keyboardKeyNames = new Set([
    'Escape', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', ' ', 'Shift', 'Control', 'Alt', 'Meta',
    'CapsLock', 'NumLock', 'ScrollLock', 'Pause', 'PrintScreen', 'ContextMenu', 'Help', 'Clear',
    'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
]);
const unambiguousKeyboardKeys = new Set([
    'Escape', 'Backspace', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'CapsLock', 'NumLock', 'ScrollLock', 'PrintScreen', 'ContextMenu',
]);
const isKeyboardKeyList = node => node.type === 'ArrayExpression'
    && node.elements.length >= 2
    && node.elements.every(element => element?.type === 'Literal' && typeof element.value === 'string' && keyboardKeyNames.has(element.value))
    && node.elements.some(element => unambiguousKeyboardKeys.has(element.value));
// Single-token lowercase BEM (`--`) or multi-hyphen (>=2 hyphens) CSS class names, leaving two-word hyphenated words ('e-mail', 'read-only') alone.
const isCssClassToken = value => typeof value === 'string'
    && /^[a-z][a-z0-9]*(?:(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*|(?:-[a-z0-9]+){2,})$/.test(value.trim());
const calleeName = callee => callee?.property?.name || callee?.name || callee?.property?.value;
// Multi-line strings are prompt text and single CamelCase words are identifiers; neither is a caption.
const sentenceText = value => typeof value === 'string' && value.length <= 240 && /^[A-Z]/.test(value.trim()) && /[a-z]{2,}/.test(value)
    && !/[{}<>[\]#=|\\\n]/.test(value.trim()) && !/^[A-Z][a-z\d]+(?:[A-Z][a-z\d]*)+$/.test(value.trim());
const templateKey = node => node.quasis.map((q, index) => (q.value.cooked ?? '') + (index < node.expressions.length ? '${' + index + '}' : '')).join('');

// uiText('...') marks a whole message that people are shown (see public/scripts/ui-text.js). It is collected wherever
// the call sits, even in a throw or an Error, where the caption rules below stay quiet.
function collectUiText(node) {
    if (node.type !== 'CallExpression' || calleeName(node.callee) !== 'uiText') return;
    const text = literalText(node.arguments[0])?.trim();
    if (text) add(text);
}

// translate('English', 'scoped.key') names its English text through the scoped key alone. That text is not also an exact caption,
// because an exact key can reach the matching dictionary and would then change the same words anywhere on the page.
// An extension may reach the same lookup as hostTranslate(...) or context.translate(...); those are read only with a scoped key.
const isScopedTranslate = node => node.type === 'CallExpression'
    && (['translate', 'hostTranslate'].includes(node.callee.name) || node.callee.property?.name === 'translate') && node.arguments[0]?.type === 'Literal'
    && node.arguments[1]?.type === 'Literal' && typeof node.arguments[1].value === 'string' && node.arguments[1].value.startsWith(scopedPrefix);

// The help page and the autocomplete look up what a slash command returns and what its arguments and choices mean.
// Position of the description in the arguments of each constructor.
const commandHelpArguments = new Map([['SlashCommandArgument', 0], ['SlashCommandNamedArgument', 1], ['SlashCommandEnumValue', 1]]);
function collectCommandHelp(node) {
    const texts = [];
    if (node.type === 'NewExpression' && commandHelpArguments.has(calleeName(node.callee))) {
        texts.push(literalText(node.arguments[commandHelpArguments.get(calleeName(node.callee))]));
    }
    if (node.type === 'CallExpression' && node.callee.property?.name === 'fromProps' && calleeName(node.callee.object) === 'SlashCommand') {
        for (const property of node.arguments[0]?.properties ?? []) {
            if ((property.key?.name ?? property.key?.value) === 'returns') texts.push(literalText(property.value));
        }
    }
    for (const text of texts.map(value => value?.trim())) {
        // A bare word is a type or a value, and as an entry it would answer for the same word elsewhere.
        // Braces and angle brackets are part of the help here, so this does not go through addCaption.
        if (text?.includes(' ') && /[a-zA-Z]{2,}/.test(text) && text !== 'true | false') add(text);
    }
}

function sourceLabel(filename) {
    const relative = path.relative(root, filename).split(path.sep).join('/');
    if (relative.startsWith('scripts/extensions/third-party/Neconyan-Story-Mode/')) return 'story-mode';
    return regexThemeStyleSource(relative);
}

function regexThemeStyleSource(relative) {
    const prefix = 'scripts/extensions/third-party/Neconyan-Regex-Agent-Themes/src/';
    if (!relative.startsWith(prefix)) return null;
    const source = relative.slice(prefix.length);
    if (/^themes\/[^/]+\.js$/.test(source)) return 'theme';
    return source === 'render/chatroom.js' ? 'chatroom' : null;
}

function isRegexStyleValue(source, node, grand) {
    if (source === 'chatroom' && node.type === 'VariableDeclarator') return ['GEORGIA', 'IMPACT'].includes(node.id.name);
    if (!['theme', 'chatroom'].includes(source) || node.type !== 'Property') return false;
    const key = node.key.name ?? node.key.value;
    if (source === 'chatroom') return key === 'font-family';
    if (grand?.type !== 'Property') return false;
    const group = grand.key.name ?? grand.key.value;
    return (key === 'label' && group === 'ink') || (key === 'body' && ['ink', 'line', 'shadow', 'radius'].includes(group));
}

function walkAst(node, source, quiet = false, parent = null, grand = null) {
    if (!node || typeof node !== 'object') return;
    const styleValue = isRegexStyleValue(source, node, grand);
    // What a callback does is ordinary code, also when the call that takes it is code-only.
    if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') quiet = false;
    collectUiText(node);
    if (source !== 'story-mode') collectCommandHelp(node);
    if (!quiet && node.type === 'Literal' && sentenceText(node.value)) addCaption(node.value);
    if (!quiet && node.type === 'BinaryExpression' && sentenceText(literalText(node))) addCaption(literalText(node));
    if (!quiet && node.type === 'TemplateLiteral' && sentenceText(node.quasis[0].value.cooked) && !node.quasis.some(q => /[<>]/.test(q.value.cooked ?? ''))) {
        const key = templateKey(node).trim();
        if (/^[^$]*[a-z]{2,}/.test(key) && key.length <= 240) add(key);
    }
    if (node.type === 'TaggedTemplateExpression' && node.tag.name === 't') {
        add(node.quasi.quasis.map((q, index) => q.value.cooked + (index < node.quasi.expressions.length ? '${' + index + '}' : '')).join(''));
    } else if (node.type === 'TemplateLiteral') {
        collectHtmlString(node.quasis.map(q => q.value.cooked ?? '').join(hole));
    } else if (node.type === 'Literal' && typeof node.value === 'string') {
        collectHtmlString(node.value);
    }
    if (!styleValue && node.type === 'Property' && captionProperties.includes(node.key.name || node.key.value)) {
        const propertyName = node.key.name || node.key.value;
        const value = literalText(node.value);
        const isSortablePlaceholder = propertyName === 'placeholder'
            && parent?.type === 'ObjectExpression'
            && grand?.type === 'CallExpression'
            && calleeName(grand.callee) === 'sortable';
        if (!isSortablePlaceholder && !(propertyName === 'placeholder' && isCssClassToken(value))) addCaption(value);
    }
    if (!styleValue && node.type === 'Property' && /^(body|\w+Body)$/.test(node.key.name || node.key.value)) literalText(node.value)?.split('\n').forEach(line => addCaption(line, { allowMacros: true }));
    if (node.type === 'AssignmentExpression' && [...captionProperties, 'ariaLabel'].includes(node.left.property?.name)) addCaption(literalText(node.right));
    if (node.type === 'CallExpression' && ['translate'].includes(node.callee.name) && node.arguments[0]?.type === 'Literal') add(node.arguments[1]?.value || node.arguments[0].value, node.arguments[0].value);
    else if (isScopedTranslate(node)) add(node.arguments[1].value, node.arguments[0].value);
    if (node.type === 'CallExpression' && node.callee.object?.name === 'toastr' && ['success', 'info', 'warning', 'error'].includes(node.callee.property?.name)) {
        node.arguments.slice(0, 2).forEach(argument => addCaption(literalText(argument)));
    }
    if (node.type === 'CallExpression' && ['setAttribute', 'attr'].includes(node.callee.property?.name) && captionAttributes.includes(literalText(node.arguments[0]))) addCaption(literalText(node.arguments[1]));
    if (node.type === 'CallExpression' && ['text', 'setTooltip'].includes(node.callee.property?.name) && node.arguments.length === 1) addCaption(literalText(node.arguments[0]));
    // Header names are protocol values, not captions, so any call on an object named headers is code-only.
    const codeOnly = ((node.type === 'CallExpression' || node.type === 'NewExpression') && codeOnlyCalls.has(calleeName(node.callee))
            && !(node.callee.type === 'Identifier' && methodOnlyCalls.has(node.callee.name)))
        || (node.type === 'CallExpression' && /^headers$/i.test(node.callee.object?.property?.name ?? node.callee.object?.name ?? ''))
        || (node.type === 'CallExpression' && node.callee.object?.name === 'console')
        || (node.type === 'BinaryExpression' && ['===', '!==', '==', '!=', 'in', 'instanceof'].includes(node.operator))
        || ['ImportDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'ThrowStatement'].includes(node.type)
        || isKeyboardKeyList(node);
    for (const [field, value] of Object.entries(node)) {
        const childQuiet = quiet || codeOnly || styleValue
            || (node.type === 'ExportNamedDeclaration' && field !== 'declaration')
            || (node.type === 'SwitchCase' && field === 'test')
            || (node.type === 'Property' && (field === 'key' || codeOnlyKeys.has(node.key?.name || node.key?.value)))
            || (node.type === 'MemberExpression' && field === 'property');
        if (Array.isArray(value)) value.forEach((child, index) => walkAst(child, source, childQuiet || (field === 'arguments' && index === 0 && isScopedTranslate(node)), node, parent));
        else if (value && typeof value === 'object') walkAst(value, source, childQuiet, node, parent);
    }
}

function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (['locales', 'lib', 'webfonts', 'node_modules'].includes(entry.name)) continue;
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) { visit(filename); continue; }
        if (!/\.(html|js)$/.test(filename) || filename.endsWith('.min.js')) continue;
        if (modelOnlyFiles.test(filename)) continue;
        const text = fs.readFileSync(filename, 'utf8');
        if (filename.endsWith('.js')) {
            try { walkAst(parse(text, { ecmaVersion: 'latest', sourceType: 'module' }), sourceLabel(filename)); } catch { /* Vendor scripts may not be modules. */ }
            continue;
        }
        collectHtml(load(text));
    }
}
visit(root);
// The server's own code is not scanned for captions. Only a literal passed to uiText() is collected from src/.
function walkUiText(node, syncErrors = false) {
    if (!node || typeof node !== 'object') return;
    collectUiText(node);
    // Sync's fail() marks safe, whole messages returned to the page, just like uiText().
    if (syncErrors && node.type === 'CallExpression' && calleeName(node.callee) === 'fail') add(literalText(node.arguments[0]));
    for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(child => walkUiText(child, syncErrors));
        else if (value && typeof value === 'object') walkUiText(value, syncErrors);
    }
}
function visitServer(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === 'node_modules') continue;
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) { visitServer(filename); continue; }
        if (!filename.endsWith('.js')) continue;
        try { walkUiText(parse(fs.readFileSync(filename, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }), /[/\\]device-sync[/\\]|endpoints[/\\]device-sync\.js$/.test(filename)); } catch (error) {
            console.warn(`Skipped ${path.relative(process.cwd(), filename)}: ${error.message}`);
        }
    }
}
if (fs.existsSync(serverRoot)) visitServer(serverRoot);
// visit() skips every folder called lib. Quick Image Gen keeps its own code in one, so its uiText() messages are read here.
const imageGenLib = path.join(root, 'scripts/extensions/quick-image-gen/lib');
if (fs.existsSync(imageGenLib)) visitServer(imageGenLib);
// Bundled assistant roles and summaries are shown on Home as plain text.
const assistants = JSON.parse(fs.readFileSync(path.resolve('default/content/assistants/manifest.json'), 'utf8'));
for (const personality of assistants.personalities || []) [personality.role, personality.summary].forEach(addCaption);
// Bundled Home roleplay character taglines and summaries are shown on Home as plain text.
const homeCharactersManifestPath = path.resolve('default/content/home-characters/manifest.json');
if (fs.existsSync(homeCharactersManifestPath)) {
    const homeCharacters = JSON.parse(fs.readFileSync(homeCharactersManifestPath, 'utf8'));
    for (const character of homeCharacters.characters || []) [character.tagline, character.summary].forEach(addCaption);
}
// The shipped 404 page sits under default/content/errors/ rather than public/, so collect it explicitly.
const notFoundErrorPage = path.resolve('default/content/errors/url-not-found.html');
if (fs.existsSync(notFoundErrorPage)) collectHtml(load(fs.readFileSync(notFoundErrorPage, 'utf8')));
// Bundled In-Chat Agent template and starter kit names and descriptions are shown in the Agent library and Agents list.
const agentTemplatesDir = path.join(root, 'scripts/extensions/in-chat-agents/templates');
for (const filename of ['index.json', 'groups.json']) {
    const templateFile = path.join(agentTemplatesDir, filename);
    if (!fs.existsSync(templateFile)) continue;
    const entries = JSON.parse(fs.readFileSync(templateFile, 'utf8'));
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
        addCaption(entry?.name);
        addCaption(entry?.description, { allowMacros: true });
    }
}
const placeholders = value => (value.match(/\$\{[^}]+\}|\{\{[^}]+\}\}|%[sd]|\{\d+\}/g) || []).sort();
const command = process.env.NECONYAN_TRANSLATION_COMMAND;
// --list and --write-catalogue exit here, before the translation command is ever used.
if (process.argv.includes('--list')) {
    // Synchronous, so a large list is not cut short by exiting while a pipe drains.
    fs.writeSync(1, JSON.stringify(Object.keys(source).sort()) + '\n');
    process.exit(0);
}
function writeCatalogue() {
    fs.mkdirSync(output, { recursive: true });
    const filename = path.join(output, 'en.json');
    const temp = filename + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(source, null, 2) + '\n');
    fs.renameSync(temp, filename);

    // A non-English page only needs the English strings that differ from
    // their key. Keeping the alias file small avoids loading the full catalogue.
    const aliases = Object.fromEntries(Object.entries(source).filter(([key, value]) => key !== value && !key.startsWith('scoped.')));
    const aliasFile = path.join(output, 'en-aliases.json');
    const aliasTemp = aliasFile + '.tmp';
    fs.writeFileSync(aliasTemp, JSON.stringify(aliases, null, 2) + '\n');
    fs.renameSync(aliasTemp, aliasFile);
}
if (process.argv.includes('--write-catalogue')) {
    writeCatalogue();
    console.log(JSON.stringify({ strings: Object.keys(source).length, wrote: path.relative(process.cwd(), path.join(output, 'en.json')) }));
    process.exit(0);
}
if (!command) {
    console.log(JSON.stringify({ strings: Object.keys(source).length, locales: selected.map(item => item.lang) }));
    process.exit(0);
}
writeCatalogue();
async function translate(language, strings) {
    const entries = Object.entries(strings);
    const numbered = Object.fromEntries(entries.map(([, value], index) => [String(index), value]));
    return new Promise((resolve, reject) => {
        const child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        const timeout = setTimeout(() => { child.kill(); reject(new Error('Translation timed out')); }, 300000);
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('exit', code => {
            clearTimeout(timeout);
            if (code) return reject(new Error(stderr || `Translation exited ${code}`));
            try {
                const parsed = JSON.parse(stdout.replace(/^\s*```(?:json)?\s*/, '').replace(/\s*```\s*$/, ''));
                // A single bad entry drops only itself; the rest of the batch is kept and the key is retried next run.
                const accepted = {};
                for (const [index, [key, value]] of entries.entries()) {
                    const candidate = parsed[index];
                    if (typeof candidate === 'string' && candidate.trim() && JSON.stringify(placeholders(candidate)) === JSON.stringify(placeholders(value))) {
                        accepted[key] = candidate;
                    } else {
                        console.warn(`${language}: skipped ${key} (invalid translation or placeholders)`);
                    }
                }
                if (!Object.keys(accepted).length) throw new Error('Translation returned no usable entries');
                resolve(accepted);
            } catch (error) { reject(error); }
        });
        child.stdin.end(JSON.stringify({ language, strings: numbered }));
    });
}
async function buildLocale(locale) {
    const filename = path.join(output, locale.lang + '.json');
    const existing = JSON.parse(fs.readFileSync(path.join(root, `locales/${locale.lang}.json`), 'utf8'));
    const translated = fs.existsSync(filename) ? JSON.parse(fs.readFileSync(filename, 'utf8')) : {};
    const missing = Object.entries(source).filter(([key, value]) => !translated[key] && (!existing[key] || existing[key] === value));
    for (let index = 0; index < missing.length; index += 60) {
        const batch = Object.fromEntries(missing.slice(index, index + 60));
        let result = null;
        for (let attempt = 0; attempt < 3 && !result; attempt++) {
            try { result = await translate(locale.display, batch); } catch (error) {
                console.warn(`${locale.lang}: batch ${index / 60 + 1} attempt ${attempt + 1} failed: ${error.message}`);
                await new Promise(resolve => setTimeout(resolve, 2000 * (attempt + 1)));
            }
        }
        // A batch that failed three times is skipped; a later run picks its keys up again.
        if (!result) continue;
        Object.assign(translated, result);
        const temp = filename + '.tmp';
        fs.writeFileSync(temp, JSON.stringify(translated, null, 2) + '\n');
        fs.renameSync(temp, filename);
        console.log(`${locale.lang}: ${Math.min(index + 60, missing.length)}/${missing.length}`);
    }
}
// Independent dictionary files can be checkpointed concurrently; requests stay bounded.
const queue = [...selected];
await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) await buildLocale(queue.shift());
}));
