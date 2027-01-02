/**
 * Entry point. Wiring only. Every decision lives in src/.
 *
 * `deactivate` deliberately does not revert. Applied themes live in the user's agent JSON,
 * not in this extension, so silently un-theming on disable would be a destructive surprise.
 * Use "Revert all" in the drawer, or /rat-revert.
 */

import { mountSettings, registerCommands, removeSettings, unregisterCommands } from './src/ui.js';
import { getSettings, pruneApplied } from './src/settings.js';
import { loadThemeTools, themesInUse } from './src/theme-tools.js';
import { prepareRegexDisplayProofs, setGeneratedRegexDisplayLoader } from './src/display-projection.js';
import { getContext, loadHost, waitForAgents } from './src/host.js';
import { t } from '../../../i18n.js';

let booted = false;
let refresh = () => {};
let activation = 0;
let bootController = null;
let bootPass = Promise.resolve();
let themeNewAgentsTimer = 0;
/** Agents a pass has already looked at, by template version. */
const seenAgents = new Set();
const agentKey = agent => `${agent.id}@${agent.version}`;
const subscriptions = [];

function subscribe(eventType, handler) {
    if (!eventType) {
        return;
    }
    const context = getContext();
    if (!context?.eventSource) {
        return;
    }
    context.eventSource.on(eventType, handler);
    subscriptions.push({ eventType, handler });
}

/** With every tracker in its original style there is nothing to put back. */
async function reconcile(options) {
    if (!themesInUse(getSettings())) {
        return { ok: true, repaired: 0, reverted: 0, needsAttention: [], failed: [] };
    }
    return (await loadThemeTools()).reconcile(options);
}

/**
 * The boot pass runs once. In-Chat Agents loads its agents from settings asynchronously, so
 * this waits for the store rather than assuming it is populated.
 */
async function reconcileOnce(epoch, signal) {
    const host = await waitForAgents({ signal });
    if (!host.ok || !host.ready || signal.aborted || epoch !== activation) {
        return;
    }

    const agents = host.store.getAgents() ?? [];
    const keys = agents.map(agentKey);
    pruneApplied(agents.map(agent => agent.id));

    if (signal.aborted || epoch !== activation) {
        return;
    }
    const result = await reconcile({ signal });
    if (!result.ok || result.cancelled || signal.aborted || epoch !== activation) {
        return;
    }
    keys.forEach(key => seenAgents.add(key));

    if (result.repaired > 0) {
        globalThis.toastr?.info?.(
            `Regex Agent Themes: put your theme back on ${result.repaired} tracker(s) after a template update.`,
        );
    }
    if (result.reverted > 0) {
        globalThis.toastr?.info?.(
            `Regex Agent Themes: restored ${result.reverted} tracker(s) to their original style.`,
        );
    }
    if (result.needsAttention.length > 0) {
        const names = result.needsAttention.map(item => item.agentName).join(', ');
        globalThis.toastr?.warning?.(
            t`Regex Agent Themes: skipped ${result.needsAttention.length} tracker(s) that were edited outside the extension (${names}).`,
        )?.find?.('.toast-message').attr('data-i18n-ignore', '');
    }
    if (result.failed.length > 0) {
        const names = result.failed.map(item => item.agentName).join(', ');
        globalThis.toastr?.error?.(
            t`Regex Agent Themes: could not update ${result.failed.length} tracker(s) (${names}).`,
        )?.find?.('.toast-message').attr('data-i18n-ignore', '');
    }
    refresh();
}

/**
 * An agent added or updated from its template after the boot pass arrives with its bundled cards, so
 * it gets the chosen theme as soon as the library announces it. Other changes start no pass.
 */
async function themeNewAgents(epoch, signal) {
    await bootPass;
    const host = await loadHost();
    if (!host.ok || signal.aborted || epoch !== activation) {
        return;
    }
    const newAgents = (host.store.getAgents() ?? []).filter(agent => !seenAgents.has(agentKey(agent)));
    const added = newAgents.map(agentKey);
    if (added.length === 0) {
        return;
    }
    // An imported agent can already carry themed cards.
    await prepareRegexDisplayProofs(newAgents.flatMap(agent => agent.regexScripts ?? []));
    const result = await reconcile({ signal });
    if (!result.ok || result.cancelled || signal.aborted || epoch !== activation) {
        return;
    }
    added.forEach(key => seenAgents.add(key));
    refresh();
}

function onAgentsChanged() {
    clearTimeout(themeNewAgentsTimer);
    const epoch = activation;
    const signal = bootController?.signal;
    if (!signal) {
        return;
    }
    themeNewAgentsTimer = setTimeout(() => {
        void themeNewAgents(epoch, signal).catch((error) => {
            if (!signal.aborted && epoch === activation) {
                console.error('Regex Agent Themes could not theme a new agent', error);
            }
        });
    }, 300);
}

/** Resolves once saved themed cards can be recognised, so their first draw is complete. */
export async function init() {
    if (booted) {
        return;
    }
    booted = true;
    const epoch = ++activation;
    bootController = new AbortController();
    const { signal } = bootController;

    const settings = getSettings();
    refresh = mountSettings() ?? (() => {});
    registerCommands(() => refresh());

    const context = getContext();
    const events = context?.eventTypes;
    if (events) {
        watchAgents(events, epoch, signal);
    }

    const captions = setGeneratedRegexDisplayLoader(loadThemeTools);
    if (themesInUse(settings)) {
        await loadThemeTools().catch(error => console.error('Regex Agent Themes could not load its theme tools', error));
    }
    await captions;
}

function watchAgents(events, epoch, signal) {
    // APP_READY is sticky in Neconyan's emitter, so subscribing after it has already
    // fired still runs the handler.
    subscribe(events.APP_READY, () => {
        bootPass = reconcileOnce(epoch, signal).catch((error) => {
            if (!signal.aborted && epoch === activation) {
                console.error('Regex Agent Themes boot reconciliation failed', error);
            }
        });
    });
    document.addEventListener('neconyan:agents-changed', onAgentsChanged);
    subscribe(events.SETTINGS_UPDATED, () => refresh());
    subscribe(events.CHAT_CHANGED, () => refresh());
}

export function deactivate() {
    booted = false;
    activation++;
    bootController?.abort();
    bootController = null;
    clearTimeout(themeNewAgentsTimer);
    document.removeEventListener('neconyan:agents-changed', onAgentsChanged);
    seenAgents.clear();
    unregisterCommands();
    removeSettings();
    void setGeneratedRegexDisplayLoader(null);

    const context = getContext();
    while (subscriptions.length) {
        const { eventType, handler } = subscriptions.pop();
        context?.eventSource?.removeListener?.(eventType, handler);
    }

    refresh = () => {};
}
