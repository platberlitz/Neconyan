import { getCurrentChatId, getRequestHeaders, pauseSettingsForAccountImport, refreshCsrfToken, saveChatConditional } from '../script.js';
import { getCurrentUserHandle } from './user.js';
import { getOperationClient, mountOperationRecovery } from './operations-client.js';
import { accountImportScope, createAccountImportClient } from './account-import-client.js';
import { fetchWithCsrfRetry } from './csrf-token-refresh.js';
import { getCurrentLocale, localizeMessage, t, translate } from './i18n.js';
import { labRecordCaption } from './labs-client.js';
import { formatInterfaceCount } from './localization-format.js';
import { shownError } from './shown-error.js';
import { uiText } from './ui-text.js';

const SKIPPED_SHOWN = 20;

/** Keep intentional exclusions separate from files that could not be imported. */
export function describeAccountImportSkips(result) {
    const count = Number(result?.skippedCount) || 0;
    const excluded = Number(result?.excludedCount) || 0;
    if (!count && !excluded && !result?.personaSettingsOnly) return '';
    const sections = [];
    if (excluded) {
        const listed = (Array.isArray(result.excluded) ? result.excluded : []).slice(0, SKIPPED_SHOWN).map(item => `• ${item.file}: ${localizeMessage(item.reason)}`);
        sections.push([formatInterfaceCount('import_left_out', excluded, { translate, getCurrentLocale }), ...listed,
            ...(excluded > listed.length ? [t`…and ${excluded - listed.length} more. Download the report for the full list.`] : []),
            t`Only the selected libraries were imported. Chats include group chats and attachments. Your other settings are kept.`].join('\n'));
    }
    if (count) {
        const listed = (Array.isArray(result.skipped) ? result.skipped : []).slice(0, SKIPPED_SHOWN).map(item => `• ${shownSkipReason(item)}`);
        sections.push([formatInterfaceCount('import_failed', count, { translate, getCurrentLocale }), ...listed,
            ...(count > listed.length ? [t`…and ${count - listed.length} more. Download the report for the full list.`] : []),
            t`Other selected files were imported. Check the reasons above before retrying.`].join('\n'));
    }
    if (result.personaSettingsOnly) sections.push(t`Only persona names and descriptions were read from settings.json. Other settings in that file were not imported.`);
    if (result.parts) sections.unshift(t`Selected libraries: ${result.parts.map(part => LIBRARY_NAMES[part]?.()).join(', ')}.`);
    return sections.join('\n\n');
}

const LIBRARY_NAMES = { chats: () => t`Chats`, personas: () => t`Personas`, characters: () => t`Character cards`, lorebooks: () => t`Lorebooks`, stories: () => t`Blank stories` };

/** The server names the file inside its sentence, so cut at the known name: a name may itself hold quotes and colons. */
function shownSkipReason({ file, reason }) {
    const text = String(reason ?? '');
    const named = `'${file}': `;
    const at = text.indexOf(named);
    const start = at < 0 ? '' : text.slice(0, at);
    const cause = text.slice(at + named.length);
    if (start === 'Cannot read ') return t`Cannot read '${file}': ${localizeMessage(cause)}`;
    if (start === 'Cannot import ') {
        return cause === 'Settings changed after the persona import was interrupted. The newer settings were kept.'
            ? t`Cannot import '${file}': Settings changed after the persona import was interrupted. The newer settings were kept.`
            : t`Cannot import '${file}': ${localizeMessage(cause)}`;
    }
    return /^Cannot (?:read|import) '/.test(text) ? text : localizeMessage(text);
}

/** The screen shows a short list; this download includes every excluded or skipped file. */
export function mountAccountImportReportDownload(container, result) {
    if (!(result?.excludedCount || result?.skippedCount || result?.personaSettingsOnly)) return null;
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'menu_button'; button.textContent = 'Download skipped-files report';
    button.style.whiteSpace = 'normal'; // Longer languages need a second line on a phone.
    button.addEventListener('click', () => {
        const lines = [`${result.imported} imported files saved.`, 'Files left out on purpose:',
            ...(result.excluded ?? []).map(item => `${item.file}: ${item.reason}`),
            ...(result.personaSettingsOnly ? ['settings.json: Only persona names and descriptions were imported; other settings were kept.'] : []),
            'Files that could not be imported:', ...(result.skipped ?? []).map(item => item.reason)];
        const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a'); link.href = url; link.download = 'Neconyan-import-report.txt';
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    });
    container.append(button);
    return button;
}

const NATIVE_TOKEN = /^[A-Fa-f0-9-]{36}$/;

/**
 * Opens the iPhone app's own file picker. The app moves the chosen ZIP into its private inbox,
 * so a big import never waits on a browser upload that stops when the app leaves the screen.
 * @returns {Promise<{name: string, size: number, lastModified: number, nativeToken: string}|null>} Null when cancelled
 */
export async function pickNativeArchive() {
    const value = await globalThis.webkit.messageHandlers.neconyanImport.postMessage({ action: 'pickArchive' });
    if (!value) return null;
    if (typeof value.token !== 'string' || !NATIVE_TOKEN.test(value.token) || typeof value.name !== 'string' || !(Number(value.size) > 0)) {
        throw new Error(uiText('The iPhone app returned an unreadable ZIP selection.'));
    }
    return Object.freeze({ name: value.name, size: Number(value.size), lastModified: Number(value.lastModified) || 0, nativeToken: value.token });
}

export const isNativeArchive = file => typeof file?.nativeToken === 'string' && NATIVE_TOKEN.test(file.nativeToken);

export async function importAccountData(input, options = {}) {
    const owner = getCurrentUserHandle();
    const client = await getOperationClient();
    const assertOwner = () => { if (owner !== getCurrentUserHandle()) throw new Error('account_changed'); };
    const send = (url, init) => fetchWithCsrfRetry(url, () => { assertOwner(); return init(); }, { refreshCsrfToken });
    let resumeSettings;
    let prepared = false;
    const prepare = async () => {
        if (prepared) return;
        assertOwner();
        if (getCurrentChatId()) await saveChatConditional({ throwOnError: true, throwOnPromptError: true });
        resumeSettings = await pauseSettingsForAccountImport();
        assertOwner();
        prepared = true;
    };
    const handOver = async (key, file, submission) => {
        // iOS pauses the page soon after the app leaves the screen, which drops this request while the
        // server keeps retaining the ZIP. Asking again picks up the retained copy instead of failing.
        for (let attempt = 1; ; attempt += 1) {
            try {
                return await send('/api/operations/import-input-local', () => ({ method: 'POST',
                    body: JSON.stringify({ key, token: file.nativeToken, submission }), headers: { ...getRequestHeaders(), 'X-Neconyan-Account': owner } }));
            } catch (error) {
                if (!(error instanceof TypeError) || attempt >= 40) throw error;
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
        }
    };
    const upload = async (key, file, submission) => {
        assertOwner();
        try {
            let response;
            if (isNativeArchive(file)) {
                // The server may start the import before this page can, so stop settings saves first.
                if (submission) await prepare();
                response = await handOver(key, file, submission);
            } else {
                const body = new FormData(); body.append('key', key); body.append('avatar', file, file.name);
                response = await send('/api/operations/import-input', () => ({ method: 'POST', body, headers: { ...getRequestHeaders({ omitContentType: true }), 'X-Neconyan-Account': owner } }));
            }
            const text = await response.text();
            assertOwner();
            let value;
            try { value = JSON.parse(text); } catch { throw new Error(uiText('The ZIP upload response was unreadable. Its request has been retained.')); }
            if (!response.ok) throw Object.assign(new Error(value.error || uiText('The ZIP upload failed.')), { status: response.status, code: value.code });
            return value;
        } catch (error) {
            // Only a definite refusal proves the server did not start the import itself.
            if (submission && prepared && error.status) { prepared = false; resumeSettings?.(); resumeSettings = undefined; }
            throw error;
        }
    };
    try {
        if (client.hasPending(accountImportScope(input))) resumeSettings = await pauseSettingsForAccountImport({ flush: false });
        const record = await createAccountImportClient({ client, owner, storage: localStorage, upload })(input, { ...options, prepareInput: async value => {
            await prepare();
            return value;
        } });
        // Extension-only imports do not replace settings. Account imports need a reload first.
        if (input.mode === 'extensions') resumeSettings?.();
        return record;
    } catch (error) {
        if (error.refused || error.notAccepted) resumeSettings?.();
        throw error;
    }
}

export async function mountSavedAccountImports(container, { onResult, onBusy, signal } = {}) {
    const owner = getCurrentUserHandle();
    const client = await getOperationClient();
    const wrapper = document.createElement('div'); wrapper.className = 'flex-container flexFlowColumn';
    const select = document.createElement('select'); select.className = 'text_pole'; select.setAttribute('aria-label', 'Saved account imports');
    const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'menu_button'; stop.textContent = 'Stop import'; stop.style.display = 'none';
    const reload = document.createElement('button'); reload.type = 'button'; reload.className = 'menu_button'; reload.textContent = 'Reload imported account'; reload.style.whiteSpace = 'normal'; reload.style.display = 'none';
    const status = document.createElement('div'); status.setAttribute('role', 'status'); status.style.whiteSpace = 'pre-line'; status.style.overflowWrap = 'anywhere';
    wrapper.append(select, stop, reload, status); container.append(wrapper);
    mountOperationRecovery(wrapper, { signal, onError: error => { status.textContent = shownError(error); } });
    let controller;
    let reportDownload;
    const refresh = async () => {
        if (controller || signal?.aborted) return;
        const records = await client.list('account-import');
        const current = select.value;
        select.replaceChildren(new Option('Choose a saved account import', ''), ...records.map(record => new Option(`${new Date(record.createdAt).toLocaleString()} · ${labRecordCaption(record, translate).state}`, record.key)));
        select.value = current;
    };
    signal?.addEventListener('abort', () => controller?.abort(), { once: true });
    select.addEventListener('focus', () => { void refresh().catch(error => { status.textContent = shownError(error); }); });
    stop.addEventListener('click', () => controller?.abort('user-stop'));
    reload.addEventListener('click', () => { if (owner === getCurrentUserHandle()) location.reload(); });
    select.addEventListener('change', async () => {
        if (controller || !select.value) return;
        controller = new AbortController(); select.disabled = true; stop.style.display = ''; reload.style.display = 'none'; onBusy?.(true);
        reportDownload?.remove();
        let resumeSettings;
        try {
            resumeSettings = await pauseSettingsForAccountImport({ flush: false });
            const record = await client.observe(await client.read(select.value), { signal: controller.signal,
                onProgress: progress => { status.textContent = progress?.stage ? localizeMessage(progress.stage) : t`Importing retained files`; } });
            const skips = describeAccountImportSkips(record.result);
            status.textContent = [formatInterfaceCount('import_saved', record.result.imported, { translate, getCurrentLocale }), skips].filter(Boolean).join('\n\n');
            reportDownload = mountAccountImportReportDownload(wrapper, record.result);
            reload.style.display = '';
            onResult?.(record.result);
        } catch (error) {
            if (error.refused || error.notAccepted) resumeSettings?.();
            status.textContent = error.cancelled ? t`Import stopped. Saved local changes remain available for recovery.` : shownError(error);
        } finally { controller = null; select.disabled = false; stop.style.display = 'none'; onBusy?.(false); }
    });
    await refresh();
}
