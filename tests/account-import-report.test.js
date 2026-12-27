import fs from 'node:fs';
import vm from 'node:vm';
import { formatInterfaceCount, formatLocaleSlots } from '../public/scripts/localization-format.js';

const source = fs.readFileSync(new URL('../public/scripts/account-import.js', import.meta.url), 'utf8');
const start = source.indexOf('export function describeAccountImportSkips(');
const end = source.indexOf('/** The screen shows', start);
const context = {
    SKIPPED_SHOWN: 20, formatInterfaceCount,
    t: (strings, ...values) => formatLocaleSlots(strings.reduce((text, part, index) => `${text}\${${index - 1}}${part}`), ...values),
    translate: text => text, localizeMessage: text => String(text ?? ''), getCurrentLocale: () => 'en',
};
vm.createContext(context);
vm.runInContext(source.slice(start, end).replace('export function', 'function'), context);
const formatReport = context.describeAccountImportSkips;

test('intentional exclusions are named with reasons and are never described as damaged', () => {
    const text = formatReport({ excludedCount: 1, excluded: [{ file: 'entity-date-added.json', reason: 'Account bookkeeping is not needed.' }], personaSettingsOnly: true });
    expect(text).toContain('1 file was left out on purpose:');
    expect(text).toContain('entity-date-added.json: Account bookkeeping is not needed.');
    expect(text).toContain('Only persona names and descriptions were read from settings.json.');
    expect(text).not.toContain('damaged');
});

test('a mixed report distinguishes damage from deliberate omissions and does not claim everything imported', () => {
    const text = formatReport({ excludedCount: 1, excluded: [{ file: 'themes/Old.json', reason: 'Your current appearance is kept.' }],
        skippedCount: 1, skipped: [{ file: 'characters/Broken.png', reason: 'Cannot read \'characters/Broken.png\': Invalid PNG.' }] });
    expect(text).toContain('left out on purpose');
    expect(text).toContain('1 file could not be imported:');
    expect(text).toContain('characters/Broken.png');
    expect(text).toContain('Other selected files were imported.');
    expect(text).not.toContain('Everything else was imported.');
});

test('a settings conflict is not misreported as a damaged backup', () => {
    const text = formatReport({ skippedCount: 1, skipped: [{ file: 'settings.json', reason: 'The newer settings were kept.' }] });
    expect(text).toContain('The newer settings were kept.');
    expect(text).not.toContain('damaged');
});

test('long exclusion reports point to the full downloadable file list', () => {
    const excluded = Array.from({ length: 30 }, (_, index) => ({ file: `themes/Theme ${index}.json`, reason: 'Not imported.' }));
    const text = formatReport({ excludedCount: 30, excluded });
    expect(text).toContain('Theme 19.json'); expect(text).not.toContain('Theme 20.json');
    expect(text).toContain('10 more. Download the report for the full list.');
    expect(formatReport({ skippedCount: 0, excludedCount: 0 })).toBe('');
});

test('partly used settings are explained even without other excluded files', () => {
    expect(formatReport({ skippedCount: 0, excludedCount: 0, personaSettingsOnly: true, parts: ['personas'] })).toBe(
        'Selected libraries: Personas.\n\nOnly persona names and descriptions were read from settings.json. Other settings in that file were not imported.');
});

test('lorebooks are named in reports rather than producing an empty library label', () => {
    expect(formatReport({ parts: ['lorebooks'], skippedCount: 1, skipped: [{ reason: 'Cannot read \'worlds/Broken.json\': The file is not valid JSON.' }] }))
        .toContain('Selected libraries: Lorebooks.');
});

test('a damaged file keeps its name while the sentence and its reason are translated', () => {
    const german = {
        'Cannot read \'${0}\': ${1}': '„${0}“ ist nicht lesbar: ${1}', 'Cannot import \'${0}\': ${1}': '„${0}“ ist nicht importierbar: ${1}',
        'Invalid PNG.': 'Ungültiges PNG.', 'Cannot import \'${0}\': Settings changed after the persona import was interrupted. The newer settings were kept.': '„${0}“: Neuere Einstellungen behalten.',
    };
    const localized = { ...context, localizeMessage: text => german[text] ?? text,
        t: (strings, ...values) => { const key = strings.reduce((text, part, index) => `${text}\${${index - 1}}${part}`); return formatLocaleSlots(german[key] ?? key, ...values); } };
    vm.createContext(localized);
    vm.runInContext(source.slice(start, end).replace('export function', 'function'), localized);
    const line = item => localized.describeAccountImportSkips({ skippedCount: 1, skipped: [item] }).split('\n')[1];
    const file = 'chats/It\'s \'odd\': one.jsonl';
    expect(line({ file, reason: `Cannot read '${file}': Invalid PNG.` })).toBe(`• „${file}“ ist nicht lesbar: Ungültiges PNG.`);
    expect(line({ file, reason: `Cannot import '${file}': Invalid PNG.` })).toBe(`• „${file}“ ist nicht importierbar: Ungültiges PNG.`);
    expect(line({ file: 'settings.json', reason: 'Cannot import \'settings.json\': Settings changed after the persona import was interrupted. The newer settings were kept.' })).toBe('• „settings.json“: Neuere Einstellungen behalten.');
    expect(line({ file: 'other', reason: `Cannot read '${file}': Invalid PNG.` })).toBe(`• Cannot read '${file}': Invalid PNG.`);
});
