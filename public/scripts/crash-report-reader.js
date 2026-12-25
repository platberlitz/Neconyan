/** Retained reports are readable without application startup, Debugger or a server. */
import { formatInterfaceCount, formatLocaleNumber, formatLocaleSlots, formatLocalizedList } from './localization-format.js';

const redact = text => globalThis.NeconyanCrashDiagnostics?.redact?.(text, 60000) ?? text.slice(0, 60000);
// Theme tokens are black until the saved theme loads. A reader opened from the
// pre-boot safe start needs its own readable palette; after boot the saved theme wins.
const PRE_BOOT_PALETTE = Object.freeze({
    '--SmartThemeBodyColor': '#f6edda', '--SmartThemeEmColor': '#ddd0bf', '--SmartThemeChatTintColor': '#242420',
    '--SmartThemeBlurTintColor': '#161716', '--SmartThemeBorderColor': '#61534d', '--SmartThemeQuoteColor': '#d69270',
    '--SmartThemeUnderlineColor': '#f0b39d', '--neco-canvas': '#161716', '--neco-surface': '#242420',
    '--neco-ink': '#f6edda', '--neco-muted': '#ddd0bf', '--neco-border': '#61534d',
    '--neco-ginger': '#d69270', '--neco-on-accent': '#141514',
});
function applyPreBootPalette(dialog) {
    try {
        if (hasReadableTheme()) return;
    } catch { /* Treat an unreadable theme as unthemed. */ }
    for (const [name, value] of Object.entries(PRE_BOOT_PALETTE)) dialog.style.setProperty(name, value);
    dialog.style.colorScheme = 'dark';
}
function parseColor(value) {
    const text = String(value || '').trim();
    const hex = text.match(/^#([0-9a-f]{3,8})$/i)?.[1];
    if (hex) {
        const expanded = hex.length === 3 || hex.length === 4 ? [...hex].map(character => character + character).join('') : hex;
        return [0, 2, 4].map(offset => parseInt(expanded.slice(offset, offset + 2), 16));
    }
    const rgb = text.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    return rgb ? rgb.slice(1, 4).map(Number) : null;
}
function colorLuminance(value) {
    const channels = value.map(channel => {
        const unit = channel / 255;
        return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function hasReadableTheme() {
    const style = getComputedStyle(document.documentElement);
    const text = parseColor(style.getPropertyValue('--SmartThemeBodyColor'));
    const canvas = parseColor(style.getPropertyValue('--SmartThemeBlurTintColor'));
    if (!text || !canvas) return false;
    const first = colorLuminance(text), second = colorLuminance(canvas);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05) >= 3;
}
function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}
function action(text, handler, primary = false) {
    const node = element('button', text, `menu_button${primary ? ' menu_button_primary' : ''}`);
    node.type = 'button'; node.dataset.i18n = text; node.addEventListener('click', handler); return node;
}
export function showRetainedReportPopup(content) {
    const previousFocus = document.activeElement;
    const template = document.getElementById('popup_template');
    const dialog = template?.content?.querySelector('dialog.popup')?.cloneNode(true) ?? element('dialog', '', 'popup');
    dialog.classList.add('neconyan-crash-popup');
    dialog.setAttribute('aria-label', 'Saved crash reports');
    applyPreBootPalette(dialog);
    for (const node of dialog.querySelectorAll('.popup-crop-wrap, .popup-input, .popup-inputs, .popup-button-close')) node.remove();
    const host = dialog.querySelector('.popup-content') ?? dialog;
    host.replaceChildren(content);
    const controls = dialog.querySelector('.popup-controls') ?? element('div', '', 'popup-controls');
    controls.replaceChildren(action('Close', () => dialog.close()));
    if (!controls.isConnected && !dialog.contains(controls)) dialog.append(controls);
    dialog.addEventListener('close', () => { dialog.remove(); if (previousFocus?.isConnected) previousFocus.focus(); }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
}
async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* A local HTTP page may not have clipboard permission. */ }
    const textarea = element('textarea'); textarea.value = text; document.body.append(textarea); textarea.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Selectable text remains in the reader. */ }
    textarea.remove(); return copied;
}
function download(text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = element('a'); link.href = url; link.download = 'Neconyan-crash-report.txt';
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// The bridge module holds the Android caller secret; load it on demand so the reader still opens before startup.
async function openAndroidCrashReports() {
    const { showAndroidCrashReports } = await import('./android-native-bridge.js');
    if (showAndroidCrashReports() !== true) globalThis.toastr?.warning?.('Android controls are not ready. Reload this page and try again.');
}
// A server report has no page activity. It may carry Node's own account of an out-of-memory stop and the server's last readings.
function serverMemoryLine(report, translate, locale) {
    const megabytes = value => Number.isFinite(value) && value >= 0 ? `${Math.round(value / 1048576)} MB` : translate('unknown');
    const fatal = report?.child?.fatal ?? report?.fatal;
    const samples = report?.child?.memory?.samples;
    const parts = [];
    if (fatal?.outOfMemory) parts.push(formatLocaleSlots(translate('Node reported an out-of-memory stop with the JavaScript heap at ${0} of a ${1} limit.'),
        megabytes(fatal.heap?.used), megabytes(fatal.heap?.limit)));
    if (Array.isArray(samples) && samples.length) {
        const last = samples.at(-1);
        const when = Number.isFinite(Date.parse(last?.at)) ? new Date(last.at).toLocaleString(locale) : translate('Time unavailable');
        const frame = translate('Server memory readings: ${0}. Latest reading (${1}): heap ${2} of ${3}, device memory available: ${4}.', 'scoped.crash_report.server_memory_readings');
        parts.push(formatLocaleSlots(frame, formatLocaleNumber(samples.length, locale), when, megabytes(last?.heapUsed), megabytes(last?.heapLimit), megabytes(last?.deviceAvailable)));
    }
    return parts.join(' ');
}
export function openCrashReportReader({ browserReports = globalThis.NeconyanCrashDiagnostics?.getReports?.() ?? { reports: [] }, selectedReportId,
    popup = showRetainedReportPopup, loadServerReports, nativeReader = typeof globalThis.NeconyanExport?.showCrashReports === 'function' ? openAndroidCrashReports : undefined,
    localizeMessage = text => text, translate = (text, key) => key ? text : localizeMessage(text) } = {}) {
    const stylesheet = document.querySelector('link[href*="css/neconyan-crash-reports.css"]');
    if (stylesheet) stylesheet.rel = 'stylesheet';
    const content = element('div', '', 'neconyan-crash-report sbdbg-report');
    content.append(element('h3', 'Saved crash reports'), element('p', 'Reports stay on this device or your server. Error messages and system traces may contain private text. Review before sharing.'));
    if (browserReports.storageError) content.append(element('p', browserReports.storageError));
    const reports = [...(browserReports.reports ?? []).slice(-5).reverse(), ...(browserReports.recoveries ?? []).slice(-8).reverse(), ...(browserReports.reloads ?? []).slice(-8).reverse(), ...(browserReports.retainedActivities ?? []).slice(0, 8)];
    const select = element('select', '', 'text_pole'); select.setAttribute('aria-label', 'Select a crash report');
    const summary = element('p'); summary.setAttribute('role', 'status');
    const activity = element('p');
    const locale = document.documentElement.lang || 'en';
    const conjunction = () => {
        const word = translate('and');
        return word !== 'and' || /^en(?:-|$)/i.test(locale) ? word : '';
    };
    activity.setAttribute('data-i18n-ignore', '');
    const textarea = element('textarea', '', 'text_pole sbdbg-report-text');
    textarea.readOnly = true; textarea.setAttribute('aria-label', 'Saved crash reports');
    textarea.wrap = 'soft'; textarea.rows = 12;
    const actions = element('div', '', 'sbdbg-actions');
    let selected = null;
    let selectionTouched = false;
    // The report stores the mode as a plain word. Other languages show its caption; English keeps the word as it is.
    const modeCaptions = { roleplay: 'Roleplay', conversation: 'Conversation', meower: 'Meower', story: 'Story Mode', unknown: 'unknown' };
    const modeName = mode => /^en(?:-|$)/i.test(locale) ? mode : translate(modeCaptions[mode] ?? mode);
    const render = () => {
        selected = reports[Number(select.value)] ?? null;
        textarea.value = selected ? redact(JSON.stringify(selected, null, 2)) : 'No saved browser crash reports.';
        const parts = selected ? [selected.summary, selected.error?.message].filter(Boolean).map(part => localizeMessage(part)) : [];
        const combined = parts.reduce((text, part) => !text ? part : text + (/[.!?]$/.test(text) ? ' ' : '. ') + part, '');
        summary.textContent = selected ? redact(combined || localizeMessage('Saved crash report')).slice(0, 400) : 'No saved browser crash reports.';
        const sample = selected?.lastKnownActivity?.snapshot;
        const safe = sample && globalThis.NeconyanCrashDiagnostics?.validateActivity?.(sample);
        activity.textContent = safe ? [
            safe.chat.messageCount !== null
                ? formatLocaleSlots(translate('Last known activity: ${0}. Message count: ${1}.', 'scoped.crash_report.activity_count', {
                    fallbackKey: 'Last known activity: ${0}, ${1} messages.',
                }), modeName(safe.mode), formatLocaleNumber(safe.chat.messageCount, locale))
                : formatLocaleSlots(translate('Last known activity: ${0}.'), modeName(safe.mode)),
            safe.agents.running.length
                ? formatLocaleSlots(translate('Running ${0}.'), formatLocalizedList(safe.agents.running.map(agent => agent.label), locale, 'conjunction', conjunction)) : '',
            safe.chat.agentHistoryEntries !== null
                ? formatLocaleSlots(translate('Agent history: ${0} entries.'), safe.chat.agentHistoryEntries) : '',
            safe.at ? formatLocaleSlots(translate('Last activity recorded at ${0}.'), new Date(safe.at).toLocaleString()) : '',
        ].filter(Boolean).join(' ') : redact(serverMemoryLine(selected, translate, locale)) || translate('No earlier activity sample was available.');
    };
    const populate = () => {
        const previous = selected;
        select.replaceChildren();
        reports.forEach((report, index) => {
            const frame = report.runtime === 'server'
                ? translate('Server: ${0} - ${1}', 'scoped.crash_report.server_option')
                : translate('Browser: ${0} - ${1}', 'scoped.crash_report.browser_option');
            const option = element('option', formatLocaleSlots(frame, report.at || localizeMessage('Time unavailable'), report.kind || localizeMessage('Error')));
            option.setAttribute('data-i18n-ignore', '');
            option.value = String(index); select.append(option);
            if (selectionTouched ? report === previous : selectedReportId !== undefined && report.id === selectedReportId) select.value = String(index);
        });
        render();
    };
    select.addEventListener('change', () => { selectionTouched = true; render(); });
    const copyButton = action('Copy report', async () => { copyButton.textContent = await copy(textarea.value) ? 'Copied' : 'Copy failed. Select the text below'; }, true);
    actions.append(copyButton, action('Download report', () => download(textarea.value)));
    if (nativeReader) actions.append(action('Android crash reports', () => { try { Promise.resolve(nativeReader()).catch(() => {}); } catch { /* Keep the browser reader available. */ } }));
    content.append(select, summary, activity, actions, textarea);
    const serverStatus = element('p', 'Server reports have not been loaded'); serverStatus.setAttribute('role', 'status'); content.append(serverStatus);
    let loading = false;
    const load = async () => {
        if (!loadServerReports || loading) return;
        loading = true;
        serverStatus.textContent = 'Loading server reports';
        try {
            const result = await loadServerReports();
            if (result?.unavailable) serverStatus.textContent = result.unavailable;
            else {
                const unique = new Map();
                for (const report of (result?.reports ?? []).slice(0, 10)) unique.set(report.id || `server:${report.at}:${report.kind}`, report);
                const oldId = selected?.id;
                for (let index = reports.length - 1; index >= 0; index--) if (reports[index].runtime === 'server') reports.splice(index, 1);
                reports.push(...unique.values());
                if (selectionTouched && oldId) selected = reports.find(report => report.id === oldId) || selected;
                serverStatus.textContent = formatInterfaceCount('crash_server_reports', unique.size, { translate, getCurrentLocale: () => locale });
                populate();
            }
        } catch { serverStatus.textContent = 'The server could not be reached. Saved browser reports are still available.'; } finally { loading = false; }
    };
    if (loadServerReports) actions.append(action('Load server reports', () => void load()));
    populate();
    popup(content);
    if (loadServerReports) void load();
    return content;
}
