/**
 * The Playground: sandboxed macro evaluation in the page itself. These are the
 * old Workbench's Playground, Trace and pending-change list, with the sandbox
 * opening no live state and the read-only host guard around every evaluation.
 */
import { formatInterfaceSlots, formatLocaleSlots } from '../../../../../localization-format.js';
import { escapeHtml } from '../../../../../scratchpad/escape-html.js';
import { uiText } from '../../../../../ui-text.js';
import { announce as defaultAnnounce, announceError, asWritten, button, copyToClipboard, el, fillParts, flashButtonText } from '../dom.js';
import { hostT, shownError, translate } from '../localize.js';
import { peekChatState } from '../chat-state.js';
import { describeChecked, findUnusedGlobals, removeGlobals } from '../unused-globals.js';
import { applySandboxEnvironment, createSandbox, findUnshadowedVariableMacros } from '../workbench/sandbox.js';
import { extractMacroInfos, runTrace } from '../workbench/trace.js';
import { isImportFixesActive } from '../import-fixes.js';
import { rewriteMacros } from '../import-fixes-impl.js';
import { areVariablesReadOnly, withReadOnlyVariables } from '../../../../../variable-read-only.js';
import { renderMacroText } from './macro-text.js';
import { uiState } from './ui-state.js';

const EVAL_DEBOUNCE_MS = 300;
const REMOVE_UNUSED_LABEL = 'Remove unused';
const PLACEHOLDER = uiText('Type text with macros, for example {{upper::{{char}}}} rolled {{roll::d20}}');

const SCOPE_TEXT = {
    'chat': () => translate('chat', 'scoped.macro_enhanced.scope_chat'),
    'global': () => translate('global', 'scoped.macro_enhanced.scope_global'),
    'chat variable': () => translate('chat variable', 'scoped.macro_enhanced.scope_chat_variable'),
    'counter': () => translate('counter', 'scoped.macro_enhanced.scope_counter'),
    'pronoun': () => translate('pronoun', 'scoped.macro_enhanced.scope_pronoun'),
    'state': () => translate('state', 'scoped.macro_enhanced.scope_state'),
};

function changeParts(before, after) {
    return [
        before === undefined && after !== undefined ? uiText('(new)') : asWritten(displayValue(before)),
        ' → ',
        after === undefined ? uiText('(removed)') : asWritten(displayValue(after)),
    ];
}

/** "Checked: Presets (3), Chats (1)." in the reader's language. */
function checkedText(checked) {
    const looked = describeChecked(checked).map(({ caption, count }) => `${translate(caption)} (${count})`);
    if (!looked.length) {
        return translate('Checked nothing.');
    }
    return hostT`Checked: ${looked.join(', ')}.`;
}

function changeRows(pending) {
    const rows = [];
    const add = (scope, name, change) => {
        rows.push({ scope, name, before: change.before, after: change.after });
    };
    for (const [name, change] of pending.local ?? new Map()) {
        add('chat', name, change);
    }
    for (const [name, change] of pending.global ?? new Map()) {
        add('global', name, change);
    }
    for (const [rawName, change] of pending.chat ?? new Map()) {
        const separator = rawName.indexOf(':');
        const kind = separator > 0 ? rawName.slice(0, separator) : 'state';
        const scope = kind === 'chatvar' ? 'chat variable' : kind === 'counter' ? 'counter' : kind === 'pronoun' ? 'pronoun' : 'state';
        add(scope, rawName, change);
    }
    return rows;
}

function displayValue(value) {
    return value === undefined ? '' : String(value);
}

/**
 * @param {object} [options]
 * @param {string} [options.initialText]
 * @param {(text: string) => void} [options.announce]
 * @param {() => void} [options.openReference]
 * @param {typeof uiState} [options.state]
 */
export function createPlaygroundPanel({ initialText = '', announce = defaultAnnounce, openReference, state = uiState } = {}) {
    if (initialText) {
        state.playgroundText = initialText;
    }

    const element = el('div', 'me-pg');
    const grid = el('div', 'me-pg-grid');
    const left = el('div', 'me-pg-main');
    const right = el('div', 'me-pg-side');
    grid.append(left, right);
    element.appendChild(grid);

    const editorCard = el('div', 'me-editor-card');
    const label = el('label', 'me-field-label', 'Macro text');
    label.htmlFor = 'me-pg-input';
    const input = document.createElement('textarea');
    input.id = 'me-pg-input';
    input.className = 'text_pole me-pg-input';
    input.rows = 6;
    input.placeholder = PLACEHOLDER;
    input.spellcheck = false;
    input.value = state.playgroundText;
    editorCard.append(label, input);
    left.appendChild(editorCard);

    const resultHead = el('div', 'me-result-head');
    resultHead.appendChild(el('span', 'me-field-label', 'Result'));
    const evalMeta = el('span', 'me-result-meta', '');
    resultHead.appendChild(evalMeta);
    resultHead.appendChild(el('span', 'me-pill me-pill-quiet', 'Sandboxed'));
    left.appendChild(resultHead);

    const output = el('pre', 'me-result-output', '');
    output.setAttribute('aria-live', 'off');
    left.appendChild(output);

    const actions = el('div', 'me-actions');
    const copyButton = button('menu_button', 'Copy result', async () => {
        const ok = await copyToClipboard(output.textContent ?? '');
        flashButtonText(copyButton, ok ? 'Copied' : 'Copy failed');
    });
    const resetButton = button('menu_button', 'Start fresh', () => {
        sandbox.reset();
        evaluateNow();
        announce('Playground started fresh. Nothing was saved.');
    });
    const traceButton = button('menu_button', 'Time each macro', () => runTiming());
    actions.append(copyButton, resetButton, traceButton);
    left.appendChild(actions);

    const traceResults = el('div', 'me-trace-results');
    left.appendChild(traceResults);

    const changesSection = el('section', 'me-section me-changes');
    changesSection.setAttribute('aria-labelledby', 'me-changes-title');
    const changesTitle = el('h3', 'me-section-title', 'Would change (not saved)');
    changesTitle.id = 'me-changes-title';
    const changesSummary = el('p', 'me-section-note', 'Nothing would change.');
    const changeRowsHost = el('div', 'me-changes-rows');
    changesSection.append(changesTitle, changesSummary, changeRowsHost);
    right.appendChild(changesSection);

    const variables = el('div', 'me-variables');
    right.appendChild(variables);

    const warningHost = el('div', 'me-pg-warning');
    right.appendChild(warningHost);

    const methodNote = el('p', 'me-footnote',
        'Sandboxed. Nothing here is saved. Registry variable macros and shorthand syntax share the same throwaway stores; stored values use a separate sandbox copy. Ctrl+Enter evaluates immediately.');
    element.appendChild(methodNote);

    function currentContext() {
        return SillyTavern.getContext();
    }

    function createPanelSandbox() {
        return createSandbox({
            getLocalStore: () => currentContext().chatMetadata?.variables ?? {},
            getGlobalStore: () => currentContext().extensionSettings?.variables?.global ?? {},
            getChatState: () => peekChatState(),
        });
    }

    let sandbox = createPanelSandbox();

    function evaluateSandboxed(text) {
        const ctx = currentContext();
        return sandbox.run((source, dynamicMacros) => {
            const env = ctx.macros.envBuilder.buildFromRawEnv({
                content: source,
                replaceCharacterCard: true,
                dynamicMacros,
                postProcessFn: x => x,
            });
            applySandboxEnvironment(env, sandbox);
            return ctx.macros.engine.evaluate(source, env);
        }, text);
    }

    function guardedEvaluate(text) {
        return withReadOnlyVariables(() => evaluateSandboxed(text));
    }

    function renderChanges() {
        const rows = changeRows(sandbox.pendingChanges());
        changeRowsHost.replaceChildren();
        if (!rows.length) {
            changesSummary.removeAttribute('data-i18n-ignore');
            changesSummary.textContent = 'Nothing would change.';
            return;
        }
        const i18n = currentContext();
        const { translate = text => text } = i18n;
        changesSummary.setAttribute('data-i18n-ignore', '');
        changesSummary.textContent = formatInterfaceSlots(translate('Values that would change: ${0}. Nothing is saved.', 'scoped.macro_enhanced.dry_run_values',
            { fallbackKey: rows.length === 1 ? 'Would change 1 value. Nothing is saved.' : 'Would change ${0} values. Nothing is saved.' }), i18n, rows.length);
        for (const row of rows) {
            const item = el('div', 'me-changes-row');
            item.appendChild(el('span', 'me-changes-scope', SCOPE_TEXT[row.scope]?.() ?? row.scope));
            const name = el('code', 'me-changes-name');
            name.appendChild(renderMacroText(row.name, { tag: 'span', className: 'me-mt me-mt-plain' }));
            item.appendChild(name);
            item.appendChild(fillParts(el('span', 'me-changes-change'), changeParts(row.before, row.after)));
            changeRowsHost.appendChild(item);
        }
    }

    function renderValueList(title, values, { open = false, actions } = {}) {
        const details = el('details', 'me-disclosure');
        details.open = open;
        const names = Object.keys(values ?? {}).sort();
        details.appendChild(fillParts(el('summary', 'me-disclosure-summary'), [title, ` (${names.length})`]));
        if (!names.length) {
            details.appendChild(el('p', 'me-section-note', 'None yet.'));
            return details;
        }
        if (actions) {
            details.appendChild(actions);
        }
        const list = el('dl', 'me-value-list');
        for (const name of names) {
            const term = el('dt', 'me-value-name', name);
            const value = el('dd', 'me-value-text', String(values[name]));
            for (const node of [term, value]) {
                node.setAttribute('data-i18n-ignore', '');
            }
            list.append(term, value);
        }
        details.appendChild(list);
        return details;
    }

    function confirmRemoval(ctx, text, detail) {
        const confirmFn = ctx.Popup?.show?.confirm;
        if (confirmFn) {
            return Promise.resolve(confirmFn(text, escapeHtml(detail))).then(Boolean);
        }
        return Promise.resolve(globalThis.confirm(`${text}\n\n${detail}`));
    }

    let checkingGlobals = false;
    let globalsStatus = [];

    /** @param {string[]} messages - One per sentence. */
    function reportGlobals(messages, { error = false } = {}) {
        globalsStatus = messages;
        const status = variables.querySelector('[data-me-globals-status]');
        if (status) {
            fillParts(status, messages, ' ');
        }
        const text = messages.join(' ');
        if (error) {
            announceError(text);
        } else {
            announce(text);
        }
    }

    async function removeUnusedGlobals(trigger) {
        if (checkingGlobals) {
            return;
        }
        const ctx = currentContext();
        if (areVariablesReadOnly()) {
            reportGlobals(['Variables are read-only right now, so nothing was removed.'], { error: true });
            return;
        }
        checkingGlobals = true;
        trigger.disabled = true;
        trigger.textContent = 'Checking…';
        try {
            const result = await findUnusedGlobals(ctx);
            const looked = checkedText(result.checked);
            if (!result.unused.length) {
                reportGlobals([translate('Every global variable is still used somewhere.'), looked]);
                return;
            }
            const count = result.unused.length;
            const details = [translate('No references found.'), looked];
            if (result.unreadable) {
                details.push(result.unreadable === 1
                    ? translate('1 file could not be read and was skipped.')
                    : formatLocaleSlots(translate('${0} files could not be read and were skipped.'), result.unreadable));
            }
            details.push(hostT`Removal cannot be undone: ${result.unused.join(', ')}`);
            const confirmed = await confirmRemoval(ctx,
                count === 1
                    ? hostT`Remove ${count} unused global variable?`
                    : hostT`Remove ${count} unused global variables?`,
                details.join(' '));
            if (!confirmed) {
                reportGlobals(['Nothing was removed.']);
                return;
            }
            const removed = removeGlobals(ctx, result.unused);
            globalsStatus = [];
            renderVariables();
            reportGlobals([removed.length === 1
                ? `Removed ${removed.length} unused global variable.`
                : `Removed ${removed.length} unused global variables.`]);
        } catch (error) {
            reportGlobals([hostT`Could not check global variables: ${shownError(error)}`], { error: true });
        } finally {
            checkingGlobals = false;
            if (trigger.isConnected) {
                trigger.disabled = false;
                trigger.textContent = REMOVE_UNUSED_LABEL;
            }
        }
    }

    function globalActions() {
        const actions = el('div', 'me-actions me-value-actions');
        const removeButton = button('menu_button', REMOVE_UNUSED_LABEL, () => removeUnusedGlobals(removeButton));
        removeButton.title = 'Finds global variables that no preset, character, lorebook, Quick Reply, Agent, chat or setting refers to, and asks before removing them';
        const status = fillParts(el('span', 'me-section-note me-value-status'), globalsStatus, ' ');
        status.dataset.meGlobalsStatus = '';
        actions.append(removeButton, status);
        return actions;
    }

    function renderVariables() {
        const ctx = currentContext();
        const globalsOpen = variables.querySelector('[data-me-globals]')?.open ?? false;
        variables.replaceChildren();
        variables.appendChild(renderValueList('Variables in this chat', ctx.chatMetadata?.variables ?? {}));
        const globals = renderValueList('Global variables', ctx.extensionSettings?.variables?.global ?? {}, { open: globalsOpen, actions: globalActions() });
        globals.dataset.meGlobals = '';
        variables.appendChild(globals);

        warningHost.replaceChildren();
        const unshadowed = findUnshadowedVariableMacros(ctx.macros?.registry);
        if (unshadowed.length) {
            warningHost.appendChild(el('div', 'me-warning',
                hostT`Not sandboxed: ${unshadowed.map(name => `{{${name}}}`).join(', ')}. A preview could change the real value.`));
        }
    }

    function evaluateNow() {
        const text = input.value;
        state.playgroundText = text;
        if (!text.trim()) {
            output.textContent = '';
            evalMeta.textContent = '';
            renderChanges();
            return;
        }
        const started = performance.now();
        try {
            output.textContent = guardedEvaluate(text);
            evalMeta.textContent = `${(performance.now() - started).toFixed(1)} ms`;
        } catch (error) {
            output.textContent = hostT`Evaluation failed: ${shownError(error)}`;
            evalMeta.textContent = '';
        }
        renderChanges();
    }

    function runTiming() {
        traceResults.replaceChildren();
        const ctx = currentContext();
        const text = isImportFixesActive() ? rewriteMacros(input.value) : input.value;
        if (!text.trim()) {
            traceResults.appendChild(el('p', 'me-section-note', 'Type something in the Playground first.'));
            return;
        }
        if (text !== input.value) {
            traceResults.appendChild(el('p', 'me-section-note', 'Tracing the repaired text, which is what the engine evaluates.'));
        }
        try {
            const rows = runTrace(text, {
                extract: slice => extractMacroInfos(slice, { parser: ctx.macros.parser, cstWalker: ctx.macros.cstWalker }),
                evaluate: slice => guardedEvaluate(slice),
            });
            if (!rows.length) {
                traceResults.appendChild(el('p', 'me-section-note', 'No macros found in the Playground text.'));
                renderChanges();
                return;
            }
            for (const row of rows) {
                const card = el('article', 'me-trace-row');
                const head = el('div', 'me-trace-head');
                head.appendChild(renderMacroText(row.text, { tag: 'code', className: 'me-mt me-trace-code' }));
                head.appendChild(el('span', 'me-trace-ms', `${row.ms.toFixed(1)} ms`));
                card.appendChild(head);
                card.appendChild(el('pre', row.error ? 'me-trace-error' : 'me-trace-output', row.error ? hostT`Error: ${shownError(row.error)}` : row.output));
                traceResults.appendChild(card);
            }
        } catch (error) {
            traceResults.appendChild(el('div', 'me-warning', hostT`Timing failed: ${shownError(error)}`));
        }
        renderChanges();
    }

    let debounceTimer = null;
    input.addEventListener('input', () => {
        state.playgroundText = input.value;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(evaluateNow, EVAL_DEBOUNCE_MS);
    });
    input.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            // The host binds Ctrl+Enter on document to Send/Regenerate. This
            // preview must win while the caret is in the Playground.
            event.preventDefault();
            event.stopPropagation();
            clearTimeout(debounceTimer);
            evaluateNow();
        }
    });

    if (openReference) {
        copyButton.title = 'Copies the result text';
    }

    renderChanges();
    renderVariables();
    if (state.playgroundText) {
        evaluateNow();
    }

    return {
        element,
        focusTextarea() {
            input.focus({ preventScroll: false });
            input.setSelectionRange(input.value.length, input.value.length);
        },
        setText(text) {
            state.playgroundText = String(text ?? '');
            input.value = state.playgroundText;
            clearTimeout(debounceTimer);
            evaluateNow();
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        },
        getText() {
            return input.value;
        },
        refresh(kind) {
            if (kind === 'values' || kind === 'chat' || kind === 'all') {
                renderChanges();
                renderVariables();
            }
        },
        handleChatChanged() {
            clearTimeout(debounceTimer);
            sandbox = createPanelSandbox();
            traceResults.replaceChildren();
            output.textContent = '';
            evalMeta.textContent = '';
            renderChanges();
            renderVariables();
            if (input.value.trim()) {
                evaluateNow();
            }
            announce('Chat changed, so the Playground started fresh.');
        },
        resetSandbox() {
            sandbox.reset();
            traceResults.replaceChildren();
            evaluateNow();
        },
        destroy() {
            clearTimeout(debounceTimer);
        },
    };
}
