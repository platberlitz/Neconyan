import { expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/scripts/data-maid.js', import.meta.url), 'utf8');
const methods = ['view', 'getTextViewElement'].map(name => source.match(new RegExp(`\\n    async ${name}\\([\\s\\S]*?\\n    }`))[0]).join('\n');
const CHANGED = 'This file changed after the report. Start a new scan to view it.';

function open(response) {
    const toastr = { error: jest.fn() };
    const popup = jest.fn();
    const Dialog = runInNewContext(`(class { ${methods} })`, {
        Error, toastr, callGenericPopup: popup, POPUP_TYPE: {}, console: { error: jest.fn() }, fetch: async () => response,
        t: strings => `[${strings[0]}]`, shownError: error => error.message === CHANGED ? 'Datei geändert.' : error.message,
        document: { createElement: () => ({ classList: { add() {} } }) },
    });
    const dialog = Object.assign(new Dialog(), { getViewUrl: () => '/file', controller: new AbortController() });
    return { toastr, popup, done: dialog.view('files', 'hash', 'note.txt') };
}

test('a refused file shows the translated reason instead of the raw answer', async () => {
    const { toastr, popup, done } = open(new Response(JSON.stringify({ error: CHANGED, code: 'X' }), { status: 409 }));
    await done;
    expect(popup).not.toHaveBeenCalled();
    expect(toastr.error).toHaveBeenCalledWith('Datei geändert.');
});

test('a refusal without a readable reason shows a plain sentence', async () => {
    const { toastr, popup, done } = open(new Response('<html>502</html>', { status: 502 }));
    await done;
    expect(popup).not.toHaveBeenCalled();
    expect(toastr.error).toHaveBeenCalledWith('[The file could not be read.]');
});

test('a readable file still opens in the box', async () => {
    const { toastr, popup, done } = open(new Response('hello'));
    await done;
    expect(toastr.error).not.toHaveBeenCalled();
    expect(popup.mock.calls[0][0].textContent).toBe('hello');
});

const openSource = source.match(/\n {4}async open\([\s\S]*?\n {4}}/)[0];

test.each([['cannot be set up', 'setup'], ['cannot be shown', 'popup']])('a dialog that %s reports it and lets go of its work', async (_name, failing) => {
    const fail = step => async () => { if (step === failing) throw new Error(step); };
    const Dialog = runInNewContext(`(class { ${openSource} })`, { callGenericPopup: fail('popup'), POPUP_TYPE: {} });
    const finalize = jest.fn(async () => {});
    const dialog = Object.assign(new Dialog(), { setupDialogUI: fail('setup'), finalize });
    await expect(dialog.open()).rejects.toThrow(failing);
    expect(finalize).toHaveBeenCalledTimes(1);
});

test('startup does not load the clean-up dialog', () => {
    const script = readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
    expect(script).not.toMatch(/^import .*data-maid\.js/m);
    expect(script).toContain('await import(\'./scripts/data-maid.js\')');
});
