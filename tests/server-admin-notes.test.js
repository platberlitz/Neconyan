import { expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { localizeString } from '../public/scripts/ui-localization.js';

const read = file => readFileSync(new URL(`../public/scripts/${file}`, import.meta.url), 'utf8');
const source = read('neconyan-tabs.js');
const cut = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)) + end.length);
const messages = cut(source.includes('function shownServerMessage(') ? 'function shownServerMessage(' : 'function setServerAdminMessage(', 'element.hidden =') + ' false;\n}';

const REFUSED = 'Cannot use ssl.enabled in the Android app. The launcher manages this setting.';
const keys = {
    'Cannot use ${0} in the Android app.': '«Kein ${0} in der Android-App.»', 'The launcher manages this setting.': '«Der Starter verwaltet das.»',
    'Already up to date on ${0} tracking ${1}.': '«Aktuell auf ${0}, folgt ${1}.»',
    'Local tracked and untracked changes were auto-stashed and restored.': '«Beiseitegelegt und wiederhergestellt.»',
    'Local changes are present, so auto-update is blocked to protect your work.': '«Lokale Änderungen vorhanden.»',
    'Update blocked while this checkout has local changes.': '«Update blockiert.»',
    'Live polling is paused.': '«Pausiert.»', 'Last updated ${0}.': '«Stand ${0}.»',
};
const localizeMessage = text => localizeString(text, keys);

/** A stand-in for a note. The page translates each text node on its own, so `shown` does the same. */
class HTMLElement {
    constructor() { this.nodes = []; this.dataset = {}; }
    set textContent(text) { this.nodes = [text]; }
    get textContent() { return this.nodes.join(''); }
    replaceChildren(...nodes) { this.nodes = nodes; }
    append(...nodes) { this.nodes.push(...nodes); }
    get shown() { return this.nodes.map(localizeMessage).join(''); }
}

function run(code, extra) {
    const toastr = { error: jest.fn(), info: jest.fn(), success: jest.fn() };
    const context = { HTMLElement, localizeMessage, toastr, console: { error() {} }, String, ...extra };
    context.globalThis = context;
    const result = runInNewContext(`${messages}\n${code}`, context);
    return { result, toastr };
}

test('an update with nothing new shows both of its sentences translated', async () => {
    const note = new HTMLElement();
    const result = { updated: false, message: 'Already up to date on staging tracking origin/staging.' };
    run(cut('setServerAdminMessage(refs.updateNote, [result?.message', ';'), {
        refs: { updateNote: note }, result, stashMessage: 'Local tracked and untracked changes were auto-stashed and restored.' });
    expect(note.shown).toBe('«Aktuell auf staging, folgt origin/staging.»\n«Beiseitegelegt und wiederhergestellt.»');
    expect(note.textContent).toBe('Already up to date on staging tracking origin/staging.\nLocal tracked and untracked changes were auto-stashed and restored.');
});

test('the status note shows both sentences about local changes translated', () => {
    const note = new HTMLElement();
    run(cut('const noteParts = [String((appRelease', 'setServerAdminMessage(refs.statusNote, noteParts').concat(source.split('setServerAdminMessage(refs.statusNote, noteParts')[2].split('\n')[0]), {
        refs: { statusNote: note }, appRelease: null, isGitInstall: true, isAndroidInstall: false, androidRelease: {}, release: {}, hasAndroidInstaller: false, pillTone: 'warn',
        repository: { message: 'Local changes are present, so auto-update is blocked to protect your work.', hasLocalChanges: true, autoStash: false } });
    expect(note.shown).toBe('«Lokale Änderungen vorhanden.»\n«Update blockiert.»');
});

test('the console log note translates each of its sentences and keeps them on one line', () => {
    const note = new HTMLElement();
    const call = `setServerAdminMessage(refs.statusNote, noteParts${source.split('setServerAdminMessage(refs.statusNote, noteParts')[1].split('\n')[0]}`;
    run(call, { refs: { statusNote: note }, state: { paused: true }, noteParts: ['Last updated 10:00.', 'Live polling is paused.'] });
    expect(note.shown).toBe('«Stand 10:00.» «Pausiert.»');
});

test('a refused setting is translated in the note and in the notice', async () => {
    const shown = '«Kein ssl.enabled in der Android-App.» «Der Starter verwaltet das.»';
    const configNote = new HTMLElement();
    const { result, toastr } = run(`${cut('async function handleServerAdminSaveConfig(', '\n}\n')}\nhandleServerAdminSaveConfig();`, {
        getServerAdminState: () => ({}), getServerAdminRefs: () => ({ configEditor: { value: '' }, configNote }), updateServerAdminInteractivity() {},
        requestServerAdmin: async () => { throw new Error(REFUSED); } });
    await result;
    expect(configNote.shown).toBe(shown);
    expect(toastr.error).toHaveBeenCalledWith(shown, 'Server config');
});

test('the verbose logging switch translates a refused setting in its status and in the notice', async () => {
    const shown = '«Kein ssl.enabled in der Android-App.» «Der Starter verwaltet das.»';
    const status = new HTMLElement();
    const { result, toastr } = run(`${cut('async function toggleConsoleLogsVerboseLogging(', '\n}\n')}\ntoggleConsoleLogsVerboseLogging();`, {
        getConsoleLogsState: () => ({ configLoaded: true }), getConsoleLogsRefs: () => ({ verboseLoggingStatus: status }), updateConsoleLogsInteractivity() {},
        requestServerAdmin: async () => { throw new Error(REFUSED); } });
    await result;
    expect(status.shown).toBe(shown);
    expect(toastr.error).toHaveBeenCalledWith(shown, 'Console logs');
});

test('a refused favourite shows the reason translated inside its sentence', async () => {
    const overlay = read('BulkEditOverlay.js');
    const line = overlay.match(/mergeResponse\.json\(\)\.then\(.*\);/)[0];
    const { result, toastr } = run(line, {
        mergeResponse: { json: async () => ({ message: 'The launcher manages this setting.', error: 'fav' }) },
        i18n: { localizeMessage, t: (strings, ...values) => String.raw({ raw: strings }, ...values) } });
    await result;
    expect(toastr.error).toHaveBeenCalledWith('Character not saved. Error: «Der Starter verwaltet das.». Field: fav');
});
