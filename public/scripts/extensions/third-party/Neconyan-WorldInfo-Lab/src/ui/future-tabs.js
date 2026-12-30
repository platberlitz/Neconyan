import { formatInterfaceCount, formatLocaleSlots } from '../../../../../localization-format.js';
import { uiText } from '../../../../../ui-text.js';
import { getContext, hostMessage, hostT } from '../host.js';
import { LOGIC_LABEL, POSITION_LABEL } from '../constants.js';
import { getSettings, updateSettings } from '../settings.js';
import { snapshotLorebooks } from '../sources.js';
import { mountSavedWorldInfoResults, restoredSnapshot } from '../native.js';
import {
    asWritten,
    element,
    entryTitle,
    errorMessage,
    field,
    formatValue,
    hasOwnTitle,
    joined,
    replace,
    shownError,
    statusRegion,
    translate,
} from './dom.js';

// What changed since a test was saved. The server names the parts in English.
const DIFFERENCE_LABEL = Object.freeze({
    fingerprint: () => translate('fingerprint', 'scoped.world_info_lab.changed_fingerprint'),
    'activated entries': () => translate('activated entries', 'scoped.world_info_lab.changed_entries'),
    placements: () => translate('placements', 'scoped.world_info_lab.changed_placements'),
    'token budget': () => translate('token budget', 'scoped.world_info_lab.changed_budget'),
});

// This message is built with hostT below. The list of captions misses a text that begins with a value, so it stands here too.
uiText('"${0}" could not be loaded. Try again. Technical details: ${1}');

/** A failed apply can leave a record to finish. The recovery row above the panel looks for one when focus comes in, so tell it now. */
const offerRecovery = container => container.dispatchEvent(new Event('focusin'));

function exported(module, names) {
    for (const name of names) {
        if (typeof module?.[name] === 'function') {
            return module[name];
        }
    }
    return null;
}

function recordsFrom(value, keys = []) {
    if (Array.isArray(value)) {
        return value;
    }
    for (const key of keys) {
        if (Array.isArray(value?.[key])) {
            return value[key];
        }
    }
    return [];
}

function tabIntroduction(title, text, kicker) {
    const header = element('header', { className: 'sbwil-panel-heading' });
    header.append(
        element('p', { className: 'sbwil-kicker', text: kicker }),
        element('h3', { text: title }),
        element('p', { className: 'sbwil-muted', text }),
    );
    return header;
}

function unavailable(title, detail) {
    const notice = element('section', {
        className: 'sbwil-unavailable',
        attributes: {
            'aria-label': title,
        },
    });
    notice.append(
        element('h4', { text: title }),
        element('p', { text: detail }),
    );
    return notice;
}

async function lorebookNames(context = getContext()) {
    if (typeof context?.getWorldInfoNames !== 'function') {
        return null;
    }
    try {
        const value = await context.getWorldInfoNames();
        return Array.isArray(value)
            ? [...new Set(value.map(String).filter(Boolean))]
            : [];
    } catch {
        return null;
    }
}

function caseKey(item, index) {
    return JSON.stringify([
        String(item?.bookName ?? ''),
        String(item?.id ?? item?.key ?? item?.name ?? index),
    ]);
}

function hasOwnName(item) {
    return (item?.name ?? item?.label ?? item?.id) != null;
}

function caseName(item, index) {
    return String(item?.name ?? item?.label ?? item?.id ?? hostT`Test ${index + 1}`);
}

function formatDate(value) {
    if (!value) {
        return '';
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? String(value)
        : new Intl.DateTimeFormat(undefined, {
            dateStyle: 'medium',
            timeStyle: 'short',
        }).format(date);
}

export function createTestsTab({
    panel,
    getLatestResult,
    isLatestResultStale = () => false,
    acceptResult,
    beginResultRun,
    isCurrentResultRun,
}) {
    const controller = new AbortController();
    let activated = false;
    let disposed = false;
    let refreshCases = async () => {};
    let refreshHistoryView = async () => {};
    let invalidateCaseRun = () => {};
    let refreshSaveState = () => {};
    let syncSavedBookOptions = () => {};

    async function activate() {
        if (activated || disposed) {
            return;
        }
        activated = true;

        const status = statusRegion('Loading saved tests and recent scans...');
        replace(
            panel,
            tabIntroduction(
                'Saved scan tests',
                'Save a scan result, run it again later, and see whether activation, token use, or insertion changed.',
                translate('SAVED CHECKS', 'scoped.world_info_lab.saved_checks'),
            ),
            status,
        );

        const [caseLoad, historyLoad] = await Promise.allSettled([
            import('../test-cases.js'),
            import('../history.js'),
        ]);
        if (disposed) {
            return;
        }

        if (caseLoad.status === 'rejected') {
            status.textContent = 'Saved tests could not load. Update or reinstall World Info Lab, then try again.';
            panel.append(unavailable(
                'Saved tests unavailable',
                `Technical details: could not load src/test-cases.js. ${errorMessage(caseLoad.reason)}`,
            ));
        } else {
            renderCaseControls(caseLoad.value, status);
        }

        const historySection = element('section', {
            className: 'sbwil-future-section',
            attributes: {
                'aria-labelledby': 'sbwil-history-title',
            },
        });
        historySection.append(element('h4', {
            id: 'sbwil-history-title',
            text: 'Recent scans',
        }));
        panel.append(historySection);

        if (historyLoad.status === 'rejected') {
            historySection.append(unavailable(
                'Recent scans unavailable',
                `Technical details: could not load src/history.js. ${errorMessage(historyLoad.reason)}`,
            ));
        } else {
            await renderHistory(historyLoad.value, historySection);
        }
    }

    function renderCaseControls(module, status) {
        const listCases = exported(module, ['listTestCases', 'getTestCases', 'loadTestCases']);
        const saveCase = exported(module, ['saveTestCase', 'createTestCase', 'upsertTestCase']);
        const runCase = exported(module, ['runTestCase', 'executeTestCase']);
        const removeCase = exported(module, ['deleteTestCase', 'removeTestCase']);
        const applyCase = exported(module, ['applyTestCase']);

        if (!listCases) {
            status.textContent = 'Saved tests could not load. Update or reinstall World Info Lab, then try again.';
            panel.append(unavailable(
                'Saved tests unavailable',
                'Technical details: expected listTestCases(), getTestCases(), or loadTestCases() from src/test-cases.js.',
            ));
            return;
        }

        const section = element('section', {
            className: 'sbwil-future-section',
            attributes: {
                'aria-labelledby': 'sbwil-cases-title',
            },
        });
        const title = element('h4', { id: 'sbwil-cases-title', text: 'Saved tests' });
        const saveForm = element('form', { className: 'sbwil-saved-test-form' });
        const nameInput = element('input', {
            className: 'text_pole sbwil-input',
            attributes: {
                type: 'text',
                required: 'required',
                maxlength: '120',
                autocomplete: 'off',
                placeholder: 'For example, Dragon activation',
            },
        });
        const bookSelect = element('select', {
            className: 'text_pole sbwil-select',
            attributes: {
                required: 'required',
                'aria-label': 'Lorebook for saved test',
            },
        });
        const saveButton = element('button', {
            className: 'menu_button sbwil-button',
            text: 'Preview saving displayed scan as test',
            attributes: { type: 'submit' },
        });
        const consentInput = element('input', {
            attributes: {
                type: 'checkbox',
                required: 'required',
            },
        });
        const consent = element('label', { className: 'sbwil-approval sbwil-test-consent' });
        const consentText = element('span');
        consent.append(
            consentInput,
            consentText,
        );
        const privacyDetails = element('details', { className: 'sbwil-privacy-details' });
        const privacyList = element('ul');
        [
            'Chat messages or pasted text',
            'Scan-enabled extension prompts',
            'Character, persona, scenario, creator-note, filename, and tag data',
            'Expanded macro values, lorebook names, scan settings, and random seed',
            'Timed or forced entry IDs',
            'Expected activated IDs, token use, insertion locations, and rendered activated content',
        ].forEach(text => privacyList.append(element('li', { text })));
        privacyDetails.append(
            element('summary', { text: 'What this test stores' }),
            privacyList,
            element('p', {
                text: 'Delete the test here before sharing the lorebook. Cleaning World Info Lab does not delete saved tests.',
            }),
        );
        const saveAvailability = element('p', { className: 'sbwil-field-hint sbwil-save-availability' });
        const saveActions = element('div', { className: 'sbwil-form-actions' });
        saveActions.append(saveButton);
        saveButton.disabled = !saveCase;
        saveForm.append(
            field('Test name', nameInput, { className: 'sbwil-field sbwil-test-name' }),
            field('Store inside lorebook', bookSelect, {
                className: 'sbwil-field sbwil-test-book',
                hint: 'Saved tests travel with this lorebook and remain until you delete them here.',
            }),
            privacyDetails,
            consent,
            saveAvailability,
            saveActions,
        );

        const selectionRow = element('div', { className: 'sbwil-action-row sbwil-case-actions' });
        const select = element('select', {
            className: 'text_pole sbwil-select',
            attributes: { 'aria-label': 'Saved test' },
        });
        const runButton = element('button', {
            className: 'menu_button sbwil-button sbwil-button-primary',
            text: 'Run selected test',
            attributes: { type: 'button' },
        });
        const deleteButton = element('button', {
            className: 'menu_button sbwil-button sbwil-button-danger',
            text: 'Delete selected test',
            attributes: { type: 'button' },
        });
        const reloadButton = element('button', {
            className: 'menu_button sbwil-button',
            text: 'Reload saved tests',
            attributes: { type: 'button' },
        });
        runButton.disabled = !runCase;
        deleteButton.disabled = !removeCase;
        selectionRow.append(
            field('Saved test', select, { className: 'sbwil-field sbwil-case-select' }),
            runButton,
            deleteButton,
            reloadButton,
        );

        const capabilityNotes = [];
        if (!saveCase) {
            capabilityNotes.push('saveTestCase');
        }
        if (!runCase) {
            capabilityNotes.push('runTestCase');
        }
        if (!removeCase) {
            capabilityNotes.push('deleteTestCase');
        }
        const capability = capabilityNotes.length
            ? element('p', {
                className: 'sbwil-field-hint',
                text: `Some saved-test actions are unavailable because this installation is incomplete. Technical details: missing ${capabilityNotes.join(', ')}.`,
            })
            : null;
        const caseList = element('ol', { className: 'sbwil-compact-list' });
        const loadWarning = element('p', {
            className: 'sbwil-field-hint sbwil-warning',
            attributes: { role: 'status' },
        });
        loadWarning.hidden = true;
        section.append(title, saveForm, selectionRow);
        if (capability) {
            section.append(capability);
        }
        const reviewText = element('p', { className: 'sbwil-field-hint' });
        const reviewButton = element('button', { className: 'menu_button sbwil-button', text: 'Apply reviewed test change', attributes: { type: 'button' } });
        reviewButton.hidden = true;
        section.append(loadWarning, caseList, reviewText, reviewButton);
        panel.insertBefore(section, panel.lastElementChild?.nextSibling ?? null);

        let cases = [];
        let knownBooks = [];
        let operationBusy = false;
        let refreshBusy = false;
        let refreshSequence = 0;
        let activeCaseController = null;
        let caseRunSequence = 0;
        let reviewedCase = null;
        function showCasePreview(preview) {
            reviewedCase = preview;
            const { name } = preview.item;
            const book = preview.target.name;
            const expected = preview.item.expected?.activated?.length ?? 0;
            reviewText.replaceChildren(...joined([
                preview.operation === 'delete' ? hostT`Delete test '${name}' in '${book}'.` : hostT`Save test '${name}' in '${book}'.`,
                expected === 1 ? uiText('1 expected activation.') : formatLocaleSlots(uiText('${0} expected activations.'), expected),
                'Review this change before applying it.',
            ], ' '));
            reviewButton.hidden = false;
        }
        /** The result of one saved test, as nodes; an old result only has the server's summary. */
        function testResult(test) {
            const item = cases.find(candidate => candidate.id === test.caseId && candidate.bookName === test.bookName);
            if (!item || !Array.isArray(test.differences)) {
                return [String(test.summary ?? '')];
            }
            const differences = test.differences.map(difference => DIFFERENCE_LABEL[difference]?.() ?? difference).join(', ');
            const outcome = test.passed
                ? translate('saved scan matched', 'scoped.world_info_lab.test_matched')
                : formatLocaleSlots(translate('changed ${0}', 'scoped.world_info_lab.test_changed'), differences);
            return [asWritten(caseName(item)), ': ', `${outcome}.`];
        }
        void mountSavedWorldInfoResults(section, { kinds: ['world-info.case', 'world-info.tests'], signal: controller.signal,
            onError: error => { status.textContent = errorMessage(error); }, onResult: result => {
                if (result.operation) showCasePreview(result);
                else if (result.tests?.length) {
                    const test = result.tests[0];
                    const scan = { ...test.result, labRecord: { ...result.labRecord, caseId: test.caseId } };
                    acceptResult(scan, beginResultRun(), restoredSnapshot(scan));
                    status.replaceChildren(...joined(result.tests.map(testResult), ' ').flat());
                }
            } }).catch(error => { status.textContent = errorMessage(error); });
        reviewButton.addEventListener('click', async () => {
            if (!reviewedCase || operationBusy || !applyCase) return;
            operationBusy = true;
            reviewButton.disabled = true;
            updateDisabled();
            try {
                const saved = await applyCase(reviewedCase, { signal: controller.signal });
                reviewedCase = null;
                reviewButton.hidden = true;
                reviewText.textContent = saved.refreshWarning || 'Reviewed test change saved.';
                await refreshCases('Reviewed test change saved.');
            } catch (error) {
                status.textContent = hostT`The changes could not be completed. ${hostMessage(errorMessage(error))}`;
                offerRecovery(section);
            }
            finally { operationBusy = false; reviewButton.disabled = false; updateDisabled(); }
        }, { signal: controller.signal });

        function updateConsentText() {
            const name = bookSelect.value || translate('the selected lorebook');
            consentText.textContent = hostT`I understand that this test will be stored inside "${name}" and shared with that lorebook.`;
        }

        function resultNeedsNewScan(result) {
            return isLatestResultStale() && !(result?.labRecord?.key && result.labRecord.resultHash);
        }

        function updateDisabled() {
            const busy = operationBusy || refreshBusy;
            const hasSelection = Boolean(select.value) && cases.length > 0;
            const hasResult = Boolean(getLatestResult());
            const resultStale = hasResult && resultNeedsNewScan(getLatestResult());
            saveButton.disabled = busy || !saveCase || !hasResult || resultStale;
            bookSelect.disabled = busy || !bookSelect.options.length;
            consentInput.disabled = busy;
            runButton.disabled = busy || !runCase || !hasSelection;
            deleteButton.disabled = busy || !removeCase || !hasSelection;
            reloadButton.disabled = busy;
            select.disabled = busy || !cases.length;
            saveAvailability.textContent = resultStale
                ? 'This scan is out of date. Run it again before saving a test.'
                : hasResult
                    ? 'The displayed scan is ready to save as a test.'
                    : 'Run a scan before saving it as a test.';
        }
        refreshSaveState = updateDisabled;

        function cancelCaseRun(message = '') {
            if (!activeCaseController) {
                return;
            }
            caseRunSequence++;
            activeCaseController.abort();
            activeCaseController = null;
            operationBusy = false;
            updateDisabled();
            if (message) {
                status.textContent = message;
            }
        }

        invalidateCaseRun = (message = 'The chat or lorebooks changed. Observation closed; the accepted test keeps running on its saved inputs.') => {
            cancelCaseRun(message);
        };

        function renderCases() {
            const selected = select.value;
            select.replaceChildren();
            caseList.replaceChildren();
            if (!cases.length) {
                select.append(element('option', { text: 'No saved tests', attributes: { value: '' } }));
                caseList.append(element('li', {
                    className: 'sbwil-empty-line',
                    text: 'No saved tests yet. Run a scan, name it above, and save it to a lorebook.',
                }));
                updateDisabled();
                return;
            }
            cases.forEach((item, index) => {
                const key = caseKey(item, index);
                select.append(element('option', {
                    text: `${caseName(item, index)} · ${item.bookName ?? translate('lorebook unknown', 'scoped.world_info_lab.lorebook_unknown')}`,
                    attributes: { value: key, 'data-i18n-ignore': '' },
                }));
                const listItem = element('li');
                listItem.append(
                    hasOwnName(item)
                        ? asWritten(caseName(item, index), 'strong')
                        : element('strong', { text: caseName(item, index) }),
                    element('span', {
                        className: 'sbwil-list-meta',
                        attributes: { 'data-i18n-ignore': '' },
                        text: [item?.bookName, formatDate(item?.updatedAt ?? item?.createdAt), item?.fingerprint]
                            .filter(Boolean)
                            .join(' · '),
                    }),
                );
                caseList.append(listItem);
            });
            if ([...select.options].some(option => option.value === selected)) {
                select.value = selected;
            }
            updateDisabled();
        }

        function syncBookOptions() {
            const selected = bookSelect.value || getSettings().selectedBook;
            const sourceBooks = getLatestResult()?.replay?.sourcePlan?.all ?? [];
            const validAttached = knownBooks.length
                ? getSettings().attachedBooks.filter(name => knownBooks.includes(name))
                : [];
            const names = [...new Set([
                ...sourceBooks,
                ...validAttached,
                ...knownBooks,
                ...cases.map(item => item?.bookName).filter(Boolean),
                ...(selected ? [selected] : []),
            ])];
            bookSelect.replaceChildren();
            names.forEach((name) => {
                bookSelect.append(element('option', {
                    text: name,
                    attributes: { value: name, 'data-i18n-ignore': '' },
                }));
            });
            if (names.includes(selected)) {
                bookSelect.value = selected;
            }
            updateConsentText();
            updateDisabled();
        }
        syncSavedBookOptions = syncBookOptions;

        refreshCases = async (message = 'Saved tests loaded.') => {
            const sequence = ++refreshSequence;
            refreshBusy = true;
            updateDisabled();
            if (!operationBusy) {
                status.textContent = 'Loading saved tests...';
            }
            try {
                const [value, names] = await Promise.all([
                    listCases(),
                    lorebookNames(),
                ]);
                if (disposed || sequence !== refreshSequence) {
                    return;
                }
                cases = recordsFrom(value, ['cases', 'items']);
                const failures = recordsFrom(value, ['failures']);
                knownBooks = names ?? [];
                loadWarning.hidden = failures.length === 0;
                loadWarning.replaceChildren(...(failures.length ? [
                    'Saved-test results are incomplete.',
                    ' ',
                    ...joined(failures.map(failure => [asWritten(failure.bookName), ': ', shownError(failure.message)]), '; ').flat(),
                ] : []));
                renderCases();
                syncBookOptions();
                if (!operationBusy) {
                    status.textContent = message;
                }
                return loadWarning.textContent;
            } catch (error) {
                const warning = `Saved tests could not be reloaded. Technical details: ${errorMessage(error)}`;
                if (!disposed && sequence === refreshSequence && !operationBusy) {
                    status.replaceChildren(warning, ' ', 'Try again.');
                }
                return warning;
            } finally {
                if (sequence === refreshSequence) {
                    refreshBusy = false;
                    updateDisabled();
                }
            }
        };

        saveForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const result = getLatestResult();
            if (!result) {
                status.textContent = 'Run a scan before saving it as a test.';
                return;
            }
            if (resultNeedsNewScan(result)) {
                status.textContent = 'This scan is out of date. Run it again before saving a test.';
                return;
            }
            syncBookOptions();
            if (!saveCase || !saveForm.reportValidity()) {
                return;
            }
            if (!bookSelect.value) {
                status.textContent = 'Choose a lorebook in which to store this test.';
                return;
            }
            const testName = nameInput.value.trim();
            const bookName = bookSelect.value;
            operationBusy = true;
            updateDisabled();
            status.textContent = hostT`Preparing test '${testName}' for review...`;
            try {
                const saved = await saveCase({
                    name: testName,
                    bookName,
                    result: structuredClone(result),
                    createdAt: new Date().toISOString(),
                    confirmReplayStorage: consentInput.checked,
                });
                showCasePreview(saved);
                status.textContent = 'Test preview saved. Review it, then apply the change.';
            } catch (error) {
                status.textContent = hostT`The test preview could not finish: ${hostMessage(errorMessage(error))}`;
            } finally {
                operationBusy = false;
                updateDisabled();
            }
        }, { signal: controller.signal });

        runButton.addEventListener('click', async () => {
            const index = select.selectedIndex;
            const selected = cases[index];
            if (!runCase || !selected) {
                return;
            }
            cancelCaseRun();
            const sequence = ++caseRunSequence;
            const resultSequence = beginResultRun();
            const runController = new AbortController();
            activeCaseController = runController;
            operationBusy = true;
            updateDisabled();
            status.textContent = hostT`Running saved test "${caseName(selected, index)}"...`;
            try {
                const response = await runCase(selected, { signal: runController.signal });
                if (disposed || runController.signal.aborted || sequence !== caseRunSequence) {
                    return;
                }
                const result = response?.result ?? response;
                if (result?.kind === 'simulated') {
                    if (!acceptResult(result, resultSequence, restoredSnapshot(result))) {
                        status.textContent = 'A newer scan or saved test was started; this result was not shown.';
                        return;
                    }
                }
                if (response?.summary != null) {
                    status.replaceChildren(...testResult(response));
                } else {
                    status.textContent = String(
                        response?.message
                        ?? (response?.passed === false
                            ? 'The saved test did not match. Open Scan and Trace to inspect the new result.'
                            : 'Saved test complete.'),
                    );
                }
            } catch (error) {
                if (disposed || runController.signal.aborted || sequence !== caseRunSequence) {
                    return;
                }
                if (!isCurrentResultRun(resultSequence)) {
                    status.textContent = 'A newer scan or saved test was started; this result was not shown.';
                    return;
                }
                status.textContent = hostT`The saved test could not run. Technical details: ${hostMessage(errorMessage(error))}`;
            } finally {
                if (sequence === caseRunSequence) {
                    activeCaseController = null;
                    operationBusy = false;
                    updateDisabled();
                }
            }
        }, { signal: controller.signal });

        deleteButton.addEventListener('click', async () => {
            const index = select.selectedIndex;
            const selected = cases[index];
            if (!removeCase || !selected) {
                return;
            }
            const name = caseName(selected, index);
            // A saved test without a lorebook name gets its own whole sentence, so no English words sit inside a translation.
            const question = selected.bookName == null
                ? hostT`Prepare the deletion of '${name}' from 'its lorebook' for review?`
                : hostT`Prepare the deletion of '${name}' from '${selected.bookName}' for review?`;
            if (typeof globalThis.confirm === 'function'
                && !globalThis.confirm(question)) {
                return;
            }
            operationBusy = true;
            updateDisabled();
            status.textContent = hostT`Deleting saved test "${name}"...`;
            try {
                const removed = await removeCase(selected.id ?? selected.key ?? selected.name, {
                    bookName: selected.bookName,
                });
                if (removed === false || removed?.deleted === false) {
                    status.textContent = 'The test was not found. It may already have been deleted; reload saved tests.';
                    return;
                }
                showCasePreview(removed);
                status.textContent = 'Deletion preview saved. Review it, then apply the change.';
            } catch (error) {
                status.textContent = hostT`The saved test could not be deleted. Technical details: ${hostMessage(errorMessage(error))}`;
            } finally {
                operationBusy = false;
                updateDisabled();
            }
        }, { signal: controller.signal });

        reloadButton.addEventListener('click', () => {
            void refreshCases();
        }, { signal: controller.signal });
        bookSelect.addEventListener('change', updateConsentText, { signal: controller.signal });

        void refreshCases();
    }

    async function renderHistory(module, section) {
        const listHistory = exported(module, ['listHistory', 'getHistory', 'loadHistory']);
        if (!listHistory) {
            section.append(unavailable(
                'Recent scans unavailable',
                'Technical details: expected listHistory(), getHistory(), or loadHistory() from src/history.js.',
            ));
            return;
        }

        const list = element('ol', { className: 'sbwil-compact-list' });
        section.append(
            element('p', {
                className: 'sbwil-field-hint',
                text: 'Recent scans are summary-only. They do not contain chat text, lorebook names, entry content, Trace details, or inserted content.',
            }),
            list,
        );
        refreshHistoryView = async () => {
            list.replaceChildren();
            try {
                const value = await listHistory();
                if (disposed) {
                    return;
                }
                const history = recordsFrom(value, ['history', 'runs', 'entries']).slice(0, getSettings().historyLimit);
                if (!history.length) {
                    list.append(element('li', {
                        className: 'sbwil-empty-line',
                        text: 'No recent scans yet. Completed scans will appear here.',
                    }));
                    return;
                }
                history.forEach((item, index) => {
                    const row = element('li');
                    const timestamp = item?.createdAt ?? item?.timestamp;
                    const ownName = item?.name ?? item?.label;
                    const activatedCount = item?.activated ?? 0;
                    const tokenCount = item?.tokens ?? 0;
                    const meta = element('span', { className: 'sbwil-list-meta' });
                    meta.append(...joined([
                        activatedCount === 1 ? uiText('1 entry activated') : formatLocaleSlots(uiText('${0} entries activated'), activatedCount),
                        tokenCount === 1 ? uiText('1 lorebook token') : formatLocaleSlots(uiText('${0} lorebook tokens'), tokenCount),
                        item?.fingerprint ? `Result ID ${item.fingerprint}` : '',
                    ].filter(Boolean), ' · '));
                    row.append(
                        ownName != null
                            ? asWritten(ownName, 'strong')
                            : element('strong', { text: timestamp ? `Scan on ${formatDate(timestamp)}` : `Scan ${index + 1}` }),
                        meta,
                    );
                    list.append(row);
                });
            } catch (error) {
                list.append(element('li', {
                    className: 'sbwil-empty-line',
                    text: `Recent scans could not be loaded. Try again. Technical details: ${errorMessage(error)}`,
                }));
            }
        };
        await refreshHistoryView();
    }

    return {
        activate,
        async refresh() {
            if (!activated || disposed) {
                return;
            }
            await Promise.allSettled([
                refreshCases('Saved tests refreshed.'),
                refreshHistoryView(),
            ]);
        },
        invalidate(message) {
            invalidateCaseRun(message);
        },
        syncResultState() {
            syncSavedBookOptions();
            refreshSaveState();
        },
        refreshHistory() {
            return refreshHistoryView();
        },
        dispose() {
            invalidateCaseRun();
            disposed = true;
            controller.abort();
        },
    };
}

function previewChanges(value) {
    return recordsFrom(value, ['changes', 'entries', 'preview']);
}

/** The entry a change belongs to, as an element. */
function changeTitle(change, index) {
    const label = change?.label ?? change?.comment ?? change?.id ?? change?.uid;
    return label != null
        ? entryTitle({ label: String(label), uid: change.uid })
        : element('span', { text: `Change ${index + 1}` });
}

const BATCH_FIELD_LABEL = Object.freeze({
    order: 'Order',
    probability: 'Probability',
    useProbability: 'Probability check',
    depth: 'Insertion depth',
    scanDepth: 'Scan depth',
    position: 'Insertion position',
    selectiveLogic: 'Secondary-key rule',
    groupWeight: 'Group weight',
    disable: 'Entry state',
    matchWholeWords: 'Whole-word matching',
    characterFilter: 'Character filter',
});

function humanFieldName(fieldName) {
    return BATCH_FIELD_LABEL[fieldName] ?? '';
}

function renderBatchPreview(container, preview) {
    const changes = previewChanges(preview);
    const reportedCount = Number(preview?.count ?? preview?.changed ?? changes.length);
    const count = Number.isFinite(reportedCount) ? reportedCount : changes.length;
    container.replaceChildren();
    container.append(element('p', {
        className: 'sbwil-preview-count',
        text: count === 1 ? uiText('1 entry would change.') : formatLocaleSlots(uiText('${0} entries would change.'), count),
    }));

    if (!changes.length) {
        if (preview && typeof preview === 'object') {
            const output = element('pre', { className: 'sbwil-log' });
            output.textContent = formatValue(preview);
            container.append(output);
        }
        return count;
    }

    changes.forEach((change, index) => {
        const details = element('details', { className: 'sbwil-change' });
        const setting = change?.field === 'content' ? 'Content' : humanFieldName(change?.field);
        const summary = element('summary');
        summary.append(changeTitle(change, index));
        if (setting) {
            summary.append(': ', setting);
        }
        details.append(summary);
        const before = change?.before ?? change?.oldValue ?? change?.previous;
        const after = change?.after ?? change?.newValue ?? change?.next;
        if (before !== undefined) {
            details.append(
                element('span', { className: 'sbwil-field-label', text: 'Before' }),
                element('pre', { className: 'sbwil-log', text: formatValue(before) }),
            );
        }
        if (after !== undefined) {
            details.append(
                element('span', { className: 'sbwil-field-label', text: 'After' }),
                element('pre', { className: 'sbwil-log', text: formatValue(after) }),
            );
        }
        if (before === undefined && after === undefined) {
            details.append(element('pre', { className: 'sbwil-log', text: formatValue(change) }));
        }
        container.append(details);
    });
    return count;
}

export function createBatchTab({ panel }) {
    const controller = new AbortController();
    let activated = false;
    let disposed = false;
    let refreshBooks = async () => {};

    async function activate() {
        if (activated || disposed) {
            return;
        }
        activated = true;

        const status = statusRegion('Loading batch editing...');
        replace(
            panel,
            tabIntroduction(
                'Edit many lorebook entries',
                'Change content or settings in one lorebook, review every proposed change, then save only the reviewed preview.',
                translate('LOREBOOK MAINTENANCE', 'scoped.world_info_lab.lorebook_maintenance'),
            ),
            status,
        );

        let module;
        try {
            module = await import('../batch.js');
        } catch (error) {
            if (!disposed) {
                status.textContent = 'Batch editing could not load. Update or reinstall World Info Lab, then try again.';
                panel.append(unavailable(
                    'Batch editing unavailable',
                    `Technical details: could not load src/batch.js. ${errorMessage(error)}`,
                ));
            }
            return;
        }
        if (disposed) {
            return;
        }

        const previewBatch = exported(module, ['previewBatch', 'buildBatchPreview', 'previewChanges']);
        const applyBatch = exported(module, ['applyBatch', 'commitBatch', 'applyChanges']);
        if (!previewBatch || !applyBatch) {
            status.textContent = 'Batch editing could not load. Update or reinstall World Info Lab, then try again.';
            panel.append(unavailable(
                'Batch editing unavailable',
                'Technical details: expected previewBatch() and applyBatch() from src/batch.js.',
            ));
            return;
        }

        const form = element('form', { className: 'sbwil-batch-form' });
        const bookSelect = element('select', {
            className: 'text_pole sbwil-select',
            attributes: {
                required: 'required',
                'aria-label': 'Lorebook',
            },
        });
        const operationSelect = element('select', {
            className: 'text_pole sbwil-select',
            attributes: { 'aria-label': 'Edit type' },
        });
        operationSelect.append(
            element('option', {
                text: 'Find and replace in entry content',
                attributes: { value: 'replace-content' },
            }),
            element('option', {
                text: 'Change an entry setting',
                attributes: { value: 'set-field' },
            }),
        );
        const filterInput = element('input', {
            className: 'text_pole sbwil-input',
            attributes: {
                type: 'search',
                autocomplete: 'off',
                'aria-label': 'Entries to include',
                placeholder: 'Search keys, entry ID, comment, or content',
            },
        });
        const findInput = element('input', {
            className: 'text_pole sbwil-input',
            attributes: {
                type: 'text',
                required: 'required',
                autocomplete: 'off',
                'aria-label': 'Exact text to find',
                placeholder: 'Exact text to find',
            },
        });
        const replacementInput = element('textarea', {
            className: 'text_pole sbwil-textarea sbwil-textarea-compact',
            attributes: {
                rows: '3',
                'aria-label': 'Replacement content',
                placeholder: 'Leave blank to delete each match',
            },
        });
        const fieldSelect = element('select', {
            className: 'text_pole sbwil-select',
            attributes: { 'aria-label': 'Entry setting' },
        });
        Object.entries(BATCH_FIELD_LABEL).forEach(([value, label]) => {
            fieldSelect.append(element('option', {
                text: label,
                attributes: { value },
            }));
        });
        const numberValueInput = element('input', {
            className: 'text_pole sbwil-input',
            attributes: {
                type: 'number',
                required: 'required',
                inputmode: 'decimal',
                'aria-label': 'New setting value',
            },
        });
        const choiceValueSelect = element('select', {
            className: 'text_pole sbwil-select',
            attributes: {
                required: 'required',
                'aria-label': 'New setting value',
            },
        });
        const jsonValueInput = element('textarea', {
            className: 'text_pole sbwil-textarea sbwil-textarea-compact',
            attributes: {
                rows: '4',
                required: 'required',
                'aria-label': 'New setting value',
                placeholder: '{"names":[],"tags":[],"isExclude":false}',
            },
        });
        const valueField = element('label', { className: 'sbwil-field' });
        const valueFieldLabel = element('span', {
            className: 'sbwil-field-label',
            text: 'New setting value',
        });
        const valueFieldHint = element('span', { className: 'sbwil-field-hint' });
        let activeValueControl = numberValueInput;
        const valueControls = [numberValueInput, choiceValueSelect, jsonValueInput];
        const replaceFields = element('div', { className: 'sbwil-batch-fields' });
        replaceFields.append(
            field('Find exact text', findInput, {
                hint: 'Replaces every exact, case-sensitive occurrence. Special characters are treated as text, not patterns.',
            }),
            field('Replace with', replacementInput, {
                hint: 'Leave blank to delete each matching piece of text.',
            }),
        );
        const setFields = element('div', { className: 'sbwil-batch-fields' });
        setFields.append(
            field('Entry setting', fieldSelect),
            valueField,
        );
        const previewButton = element('button', {
            className: 'menu_button sbwil-button sbwil-button-primary',
            text: 'Preview changes',
            attributes: { type: 'submit' },
        });
        const reloadBooksButton = element('button', {
            className: 'menu_button sbwil-button',
            text: 'Reload lorebooks',
            attributes: { type: 'button' },
        });
        const batchActions = element('div', { className: 'sbwil-action-row' });
        batchActions.append(previewButton, reloadBooksButton);
        form.append(
            field('Lorebook', bookSelect),
            field('What do you want to change?', operationSelect),
            field('Which entries?', filterInput, {
                hint: 'Only matching entries are checked. Leave blank to check every entry in this lorebook.',
            }),
            replaceFields,
            setFields,
            batchActions,
        );

        const previewRegion = element('section', {
            className: 'sbwil-preview',
            attributes: {
                'aria-label': 'Batch preview',
                'aria-live': 'polite',
            },
        });
        previewRegion.append(element('p', {
            className: 'sbwil-empty-line',
            text: 'Choose an edit above, then select Preview changes. The preview is saved for review; your lorebook changes only when you apply it.',
        }));

        const approval = element('label', { className: 'sbwil-approval' });
        const approvalInput = element('input', { attributes: { type: 'checkbox' } });
        const approvalText = element('span', {
            text: 'I reviewed every proposed change and want to save it to this lorebook.',
        });
        approval.append(
            approvalInput,
            approvalText,
        );
        const applyButton = element('button', {
            className: 'menu_button sbwil-button sbwil-button-danger',
            text: 'Save these changes to the lorebook',
            attributes: { type: 'button' },
        });
        applyButton.disabled = true;
        panel.append(form, previewRegion, approval, applyButton);

        let snapshot = null;
        let preview = null;
        let previewPayload = null;
        let busy = false;
        let bookRefresh = 0;

        function updateApprovalText() {
            approvalText.textContent = bookSelect.value
                ? hostT`I reviewed every proposed change and want to save it to "${bookSelect.value}".`
                : 'I reviewed every proposed change and want to save it to this lorebook.';
        }

        function setChoiceOptions(options) {
            choiceValueSelect.replaceChildren();
            options.forEach(([value, label]) => {
                choiceValueSelect.append(element('option', {
                    text: label,
                    attributes: { value },
                }));
            });
        }

        function configureValueControl(announce = true) {
            const fieldName = fieldSelect.value;
            let hint = '';
            if (fieldName === 'position') {
                activeValueControl = choiceValueSelect;
                setChoiceOptions(Object.entries(POSITION_LABEL));
                hint = 'Choose where the activated entry content should be inserted.';
            } else if (fieldName === 'selectiveLogic') {
                activeValueControl = choiceValueSelect;
                setChoiceOptions([
                    ['0', formatLocaleSlots(uiText('${0}: at least one secondary key must match'), LOGIC_LABEL[0])],
                    ['1', formatLocaleSlots(uiText('${0}: not every secondary key may match'), LOGIC_LABEL[1])],
                    ['2', formatLocaleSlots(uiText('${0}: no secondary key may match'), LOGIC_LABEL[2])],
                    ['3', formatLocaleSlots(uiText('${0}: every secondary key must match'), LOGIC_LABEL[3])],
                ]);
                hint = 'This rule is checked after a primary key matches.';
            } else if (['disable', 'matchWholeWords', 'useProbability'].includes(fieldName)) {
                activeValueControl = choiceValueSelect;
                const labels = {
                    disable: [
                        ['false', 'Entry enabled'],
                        ['true', 'Entry disabled'],
                    ],
                    matchWholeWords: [
                        ['false', 'Off: allow partial-word matches'],
                        ['true', 'On: require whole-word matches'],
                    ],
                    useProbability: [
                        ['true', 'On: use the entry probability'],
                        ['false', 'Off: skip the probability check'],
                    ],
                };
                setChoiceOptions(labels[fieldName]);
                hint = 'Choose the state to apply to every matching entry.';
            } else if (fieldName === 'characterFilter') {
                activeValueControl = jsonValueInput;
                jsonValueInput.value = '';
                hint = 'Advanced: enter a JSON object with names, tags, and isExclude.';
            } else {
                activeValueControl = numberValueInput;
                numberValueInput.value = '';
                const config = {
                    order: { min: '-1000000', max: '1000000', step: 'any', placeholder: 'For example, 100', hint: 'Higher values are checked earlier.' },
                    probability: { min: '0', max: '100', step: 'any', placeholder: '0 to 100', hint: 'Chance to activate after all other checks pass.' },
                    depth: { min: '0', max: '10000', step: '1', placeholder: '0 to 10000', hint: 'Chat depth used when the insertion position is At chat depth.' },
                    scanDepth: { min: '0', max: '1000', step: '1', placeholder: 'Leave blank to use the global scan depth', hint: 'Number of recent messages this entry checks. Leave blank to use the lorebook setting.' },
                    groupWeight: { min: '1', max: '999999', step: 'any', placeholder: '1 or more', hint: 'Relative chance of being chosen from an inclusion group.' },
                }[fieldName];
                numberValueInput.min = config.min;
                numberValueInput.max = config.max;
                numberValueInput.step = config.step;
                numberValueInput.placeholder = config.placeholder;
                numberValueInput.required = fieldName !== 'scanDepth';
                hint = config.hint;
            }
            valueFieldHint.textContent = hint;
            valueField.replaceChildren(valueFieldLabel, activeValueControl, valueFieldHint);
            if (announce && preview) {
                invalidatePreview('Edit settings changed. Select Preview changes again before saving.');
            }
            updateDisabled();
        }

        function invalidatePreview(message = '') {
            preview = null;
            previewPayload = null;
            approvalInput.checked = false;
            applyButton.disabled = true;
            if (message) {
                previewRegion.replaceChildren(element('p', {
                    className: 'sbwil-empty-line',
                    text: message,
                }));
            }
        }

        function updateDisabled() {
            const replacing = operationSelect.value === 'replace-content';
            bookSelect.disabled = busy || !bookSelect.options.length;
            operationSelect.disabled = busy;
            filterInput.disabled = busy;
            findInput.disabled = busy || !replacing;
            replacementInput.disabled = busy || !replacing;
            fieldSelect.disabled = busy || replacing;
            valueControls.forEach((control) => {
                control.disabled = busy || replacing || control !== activeValueControl;
            });
            previewButton.disabled = busy || !bookSelect.value || !snapshot;
            reloadBooksButton.disabled = busy;
            approvalInput.disabled = busy || !preview;
            applyButton.disabled = busy || !preview || !approvalInput.checked;
        }

        function syncOperation(announce = true) {
            const replaceContent = operationSelect.value === 'replace-content';
            replaceFields.hidden = !replaceContent;
            setFields.hidden = replaceContent;
            findInput.required = replaceContent;
            if (announce && preview) {
                invalidatePreview('Edit type changed. Select Preview changes again before saving.');
            }
            updateDisabled();
        }

        async function loadBookSnapshot(name, sequence, preloaded = null) {
            snapshot = null;
            updateDisabled();
            if (!name) {
                status.textContent = 'No lorebooks were found. Create or import a lorebook, then reload this tab.';
                return;
            }
            status.textContent = hostT`Loading "${name}"...`;
            const nextSnapshot = preloaded?.books?.has(name)
                ? preloaded
                : await snapshotLorebooks({ context: getContext(), bookNames: [name] });
            if (disposed || sequence !== bookRefresh) {
                return;
            }
            const book = nextSnapshot.books.get(name);
            if (!book || !book.entries || typeof book.entries !== 'object' || Array.isArray(book.entries)) {
                const warning = formatLocaleSlots(translate('"${0}" could not be loaded as a valid lorebook. Reload it in Neconyan and try again.'), name);
                status.textContent = warning;
                return warning;
            }
            snapshot = nextSnapshot;
            const count = Object.keys(book.entries).length;
            status.textContent = count === 1
                ? hostT`Loaded "${name}": 1 entry ready to review.`
                : hostT`Loaded "${name}": ${count} entries ready to review.`;
            return '';
        }

        refreshBooks = async (announce = false) => {
            const sequence = ++bookRefresh;
            if (announce) {
                invalidatePreview('Lorebooks changed. Select Preview changes again before saving.');
            }
            busy = true;
            snapshot = null;
            updateDisabled();
            status.textContent = 'Loading lorebooks...';
            try {
                const context = getContext();
                const known = await lorebookNames(context);
                let activeSnapshot = null;
                let names = known;
                if (names === null) {
                    activeSnapshot = await snapshotLorebooks({ context });
                    names = activeSnapshot.plan.all;
                }
                if (disposed || sequence !== bookRefresh) {
                    return;
                }
                const saved = getSettings().selectedBook;
                if (known === null && saved) {
                    names = [...new Set([...names, saved])];
                }
                const attachedFallback = getSettings().attachedBooks.find(name => names.includes(name)) ?? '';
                bookSelect.replaceChildren();
                if (!names.length) {
                    bookSelect.append(element('option', {
                        text: 'No lorebooks found',
                        attributes: { value: '' },
                    }));
                } else {
                    names.forEach((name) => {
                        bookSelect.append(element('option', {
                            text: name,
                            attributes: { value: name, 'data-i18n-ignore': '' },
                        }));
                    });
                    bookSelect.value = names.includes(saved) ? saved : (attachedFallback || names[0]);
                }
                const preloaded = activeSnapshot?.books?.has(bookSelect.value) ? activeSnapshot : null;
                updateApprovalText();
                return await loadBookSnapshot(bookSelect.value, sequence, preloaded);
            } catch (error) {
                if (disposed || sequence !== bookRefresh) {
                    return;
                }
                snapshot = null;
                bookSelect.replaceChildren(element('option', {
                    text: 'Could not load lorebooks',
                    attributes: { value: '' },
                }));
                const detail = hostMessage(errorMessage(error));
                status.textContent = hostT`Lorebooks could not be reloaded. Technical details: ${detail} Try again.`;
                return hostT`Lorebooks could not be reloaded. Technical details: ${detail}`;
            } finally {
                if (sequence === bookRefresh) {
                    busy = false;
                    updateDisabled();
                }
            }
        };

        bookSelect.addEventListener('change', () => {
            const sequence = ++bookRefresh;
            updateSettings({ selectedBook: bookSelect.value });
            updateApprovalText();
            invalidatePreview('The selected lorebook changed. Select Preview changes again before saving.');
            busy = true;
            snapshot = null;
            updateDisabled();
            void loadBookSnapshot(bookSelect.value, sequence).catch((error) => {
                if (!disposed && sequence === bookRefresh) {
                    status.textContent = hostT`"${bookSelect.value}" could not be loaded. Try again. Technical details: ${hostMessage(errorMessage(error))}`;
                }
            }).finally(() => {
                if (sequence === bookRefresh) {
                    busy = false;
                    updateDisabled();
                }
            });
        }, { signal: controller.signal });

        operationSelect.addEventListener('change', syncOperation, { signal: controller.signal });
        fieldSelect.addEventListener('change', configureValueControl, { signal: controller.signal });
        [filterInput, findInput, replacementInput, numberValueInput, jsonValueInput].forEach((control) => {
            control.addEventListener('input', () => {
                if (preview) {
                    invalidatePreview('Edit settings changed. Select Preview changes again before saving.');
                    updateDisabled();
                }
            }, { signal: controller.signal });
        });
        choiceValueSelect.addEventListener('change', () => {
            if (preview) {
                invalidatePreview('Edit settings changed. Select Preview changes again before saving.');
                updateDisabled();
            }
        }, { signal: controller.signal });

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (!snapshot || !form.reportValidity()) {
                return;
            }
            busy = true;
            invalidatePreview();
            updateDisabled();
            status.textContent = 'Checking entries and building a preview...';
            const payload = {
                operation: operationSelect.value,
                bookName: bookSelect.value,
                find: findInput.value,
                replacement: replacementInput.value,
                filter: filterInput.value,
                field: fieldSelect.value,
                value: activeValueControl.value,
                snapshot,
            };
            try {
                const result = await previewBatch(payload, { signal: controller.signal });
                if (disposed) {
                    return;
                }
                const count = renderBatchPreview(previewRegion, result);
                preview = count > 0 ? result : null;
                previewPayload = count > 0 ? payload : null;
                status.textContent = count > 0
                    ? 'Preview ready. Review every proposed change before saving.'
                    : 'No entries would change. No entries matched, or matching entries already had the requested value.';
            } catch (error) {
                status.textContent = hostT`The preview could not be built. Your lorebook was not changed. Technical details: ${hostMessage(errorMessage(error))}`;
                previewRegion.replaceChildren(element('p', {
                    className: 'sbwil-empty-line',
                    text: 'Preview failed. Your lorebook was not changed.',
                }));
            } finally {
                busy = false;
                updateDisabled();
            }
        }, { signal: controller.signal });

        approvalInput.addEventListener('change', updateDisabled, { signal: controller.signal });
        reloadBooksButton.addEventListener('click', () => {
            void refreshBooks(true);
        }, { signal: controller.signal });

        applyButton.addEventListener('click', async () => {
            if (!preview || !previewPayload || !approvalInput.checked) {
                return;
            }
            busy = true;
            updateDisabled();
            const bookName = previewPayload.bookName;
            const changeCount = previewChanges(preview).length;
            status.textContent = changeCount === 1
                ? hostT`Saving 1 reviewed change to "${bookName}"...`
                : hostT`Saving ${changeCount} reviewed changes to "${bookName}"...`;
            try {
                const response = await applyBatch(preview, {
                    payload: previewPayload,
                    signal: controller.signal,
                });
                const localWarning = await refreshBooks(false);
                invalidatePreview(hostT`Changes saved to "${bookName}". Select Preview changes to make another edit.`);
                const warnings = [response?.refreshWarning, localWarning].filter(Boolean);
                status.replaceChildren(...(warnings.length ? joined(warnings, ' ') : [hostT`Changes saved to "${bookName}".`]));
            } catch (error) {
                if (error?.name === 'BatchConflictError' || Array.isArray(error?.conflicts)) {
                    const count = error?.conflicts?.length ?? 1;
                    const message = count === 1
                        ? 'Nothing was saved because 1 reviewed entry changed after this preview was created. Build and review a new preview.'
                        : `Nothing was saved because ${count} reviewed entries changed after this preview was created. Build and review a new preview.`;
                    status.textContent = message;
                    invalidatePreview(message);
                } else {
                    status.textContent = hostT`The changes could not be completed. ${hostMessage(errorMessage(error))}`;
                    offerRecovery(panel);
                }
            } finally {
                busy = false;
                updateDisabled();
            }
        }, { signal: controller.signal });

        configureValueControl(false);
        syncOperation(false);
        await refreshBooks(false);
        await mountSavedWorldInfoResults(panel, { kinds: ['world-info.batch'], signal: controller.signal,
            onError: error => { status.textContent = errorMessage(error); }, onResult: result => {
                const count = renderBatchPreview(previewRegion, result);
                preview = count ? result : null;
                previewPayload = count ? { bookName: result.target.name } : null;
                approvalInput.checked = false;
                approvalText.textContent = hostT`I reviewed every proposed change and want to save it to '${result.target.name}'.`;
                status.textContent = 'Saved preview loaded. Review every change before applying.';
                updateDisabled();
            } });
    }

    return {
        activate,
        refresh() {
            if (activated && !disposed) {
                void refreshBooks(true);
            }
        },
        dispose() {
            disposed = true;
            controller.abort();
        },
    };
}

/** `describe` gives the nodes of one line. */
function healthSection(title, items, describe) {
    if (!items.length) {
        return null;
    }
    const section = element('section', { className: 'sbwil-health-section' });
    const heading = element('h4');
    heading.append(title, ` (${items.length})`);
    section.append(heading);
    const list = element('ul', { className: 'sbwil-health-list' });
    items.forEach((item) => {
        const line = element('li');
        line.append(...describe(item));
        list.append(line);
    });
    section.append(list);
    return section;
}

function renderHealthReport(output, report) {
    const metrics = element('div', { className: 'sbwil-metrics' });
    const enabledLabel = report.enabledCount === report.entryCount
        ? String(report.entryCount)
        : formatLocaleSlots(translate('${0} of ${1}'), report.enabledCount, report.entryCount);
    metrics.append(
        healthMetric('Entries in use', enabledLabel),
        healthMetric('Tokens if every entry fired', String(report.tokens.enabledTotal)),
        healthMetric('Tokens always included', String(report.tokens.alwaysTotal)),
        healthMetric('Lorebook token budget', String(report.tokens.budget)),
    );

    const sections = [
        healthSection('May cover more than one concept', report.multiConcept, item => [
            entryTitle(item), ': ', ...joined(item.reasons, '; '), '. ', 'One concept per entry keeps activation predictable.',
        ]),
        healthSection('Very short keys', report.shortKeys, item => [
            entryTitle(item), ': ', asWritten(listQuoted(item.keys)), '. ', 'Keys under 3 characters match inside almost any word.',
        ]),
        healthSection('Entries that activate together', report.overlaps, item => [
            formatLocaleSlots(
                translate('"${0}" and "${1}": key "${2}" also matches wherever key "${3}" appears.'),
                titleText(item.a), titleText(item.b), item.aKey, item.bKey,
            ),
        ]),
        healthSection('Can never activate', report.neverActivates, item => [
            entryTitle(item),
            ': ',
            item.reason === 'dont-activate'
                ? uiText('blocked by an @@dont_activate directive.')
                : uiText('has no usable activation keys and is not set to always-on.'),
        ]),
        report.chatMessageCount > 0
            ? healthSection(`Never matched in this chat (${report.chatMessageCount} messages checked)`, report.neverMatched, item => [
                entryTitle(item),
                ': ',
                uiText('no key matches anything said so far.'),
                ' ',
                'The keys may be misspelled, or the topic just has not come up.',
            ])
            : null,
        healthSection('Disabled entries', report.disabled, item => [entryTitle(item)]),
        healthSection('Costliest entries', report.tokens.perEntry.slice(0, 15), item => [
            entryTitle(item),
            ': ',
            formatInterfaceCount('tokens', item.tokens, getContext()),
            ...(item.constant ? [' ', uiText('(always included)')] : []),
            ...(item.disabled ? [' ', uiText('(disabled)')] : []),
            ...(report.tokens.outliers.has(item.id) ? ['. ', 'Much larger than this lorebook’s other entries'] : []),
        ]),
    ].filter(Boolean);
    if (report.tokens.perEntry.length > 15) {
        const rest = report.tokens.perEntry.slice(15);
        const restTotal = rest.reduce((sum, item) => sum + item.tokens, 0);
        sections.push(element('p', {
            className: 'sbwil-muted',
            text: `The remaining ${rest.length} entries total ${restTotal} tokens.`,
        }));
    }

    const problemCount = report.multiConcept.length + report.shortKeys.length
        + report.overlaps.length + report.neverActivates.length + report.neverMatched.length;
    replace(
        output,
        metrics,
        problemCount === 0
            ? element('p', { className: 'sbwil-empty-line', text: 'No problems found in this lorebook.' })
            : null,
        ...sections,
    );
    return problemCount;
}

function healthMetric(label, value) {
    const node = element('div', { className: 'sbwil-metric' });
    node.append(
        element('span', { className: 'sbwil-metric-value', text: value }),
        element('span', { className: 'sbwil-metric-label', text: label }),
    );
    return node;
}

/** An entry's title inside a finished sentence. */
function titleText(entry) {
    return hasOwnTitle(entry) ? entry.label : hostT`Entry ${entry.uid}`;
}

function listQuoted(values) {
    return values.map(value => `"${value}"`).join(', ');
}

export function createHealthTab({ panel }) {
    const controller = new AbortController();
    let activated = false;
    let disposed = false;
    let hasResults = false;
    let reloadBooks = async () => {};
    let invalidateResults = () => {};

    async function activate() {
        if (activated || disposed) {
            return;
        }
        activated = true;

        const status = statusRegion('Loading the health check...');
        replace(
            panel,
            tabIntroduction(
                'Check a lorebook for problems',
                'Find entries that mix concepts, keys that overlap other entries, entries that never activate, and what each entry costs in tokens. The report is saved; your lorebook stays unchanged.',
                translate('LOREBOOK HEALTH', 'scoped.world_info_lab.lorebook_health'),
            ),
            status,
        );

        let module;
        try {
            module = await import('../health.js');
        } catch (error) {
            if (!disposed) {
                status.textContent = 'The health check could not load. Update or reinstall World Info Lab, then try again.';
                panel.append(unavailable(
                    'Health check unavailable',
                    `Technical details: could not load src/health.js. ${errorMessage(error)}`,
                ));
            }
            return;
        }
        if (disposed) {
            return;
        }
        const auditLorebook = exported(module, ['auditLorebook']);
        if (!auditLorebook) {
            status.textContent = 'The health check could not load. Update or reinstall World Info Lab, then try again.';
            panel.append(unavailable(
                'Health check unavailable',
                'Technical details: expected auditLorebook() from src/health.js.',
            ));
            return;
        }

        const form = element('form', { className: 'sbwil-health-form' });
        const bookSelect = element('select', {
            className: 'text_pole sbwil-select',
            attributes: {
                required: 'required',
                'aria-label': 'Lorebook to check',
            },
        });
        const runButton = element('button', {
            className: 'menu_button sbwil-button sbwil-button-primary',
            text: 'Run health check',
            attributes: { type: 'submit' },
        });
        const reloadButton = element('button', {
            className: 'menu_button sbwil-button',
            text: 'Reload lorebooks',
            attributes: { type: 'button' },
        });
        const actionRow = element('div', { className: 'sbwil-action-row' });
        actionRow.append(runButton, reloadButton);
        form.append(field('Lorebook', bookSelect), actionRow);
        const output = element('section', {
            className: 'sbwil-health-output',
            attributes: {
                'aria-label': 'Health check results',
                'aria-live': 'polite',
            },
        });
        const emptyLine = () => element('p', {
            className: 'sbwil-empty-line',
            text: 'Choose a lorebook, then run the health check.',
        });
        output.append(emptyLine());
        panel.append(form, output);

        let busy = false;
        reloadBooks = async () => {
            const names = await lorebookNames();
            if (disposed) {
                return;
            }
            const selected = bookSelect.value;
            const attachedFallback = (names ?? []).length
                ? (getSettings().attachedBooks.find(name => names.includes(name)) ?? '')
                : '';
            bookSelect.replaceChildren();
            (names ?? []).forEach(name => bookSelect.append(element('option', {
                text: name,
                attributes: { value: name, 'data-i18n-ignore': '' },
            })));
            if (names === null) {
                status.textContent = 'The lorebook list could not be loaded. Reload Neconyan and try again.';
            } else if (!names.length) {
                status.textContent = 'No lorebooks were found. Create one, then reload the list.';
            } else if (names.includes(selected)) {
                bookSelect.value = selected;
            } else if (attachedFallback) {
                bookSelect.value = attachedFallback;
            }
            runButton.disabled = !bookSelect.value;
        };
        invalidateResults = () => {
            if (hasResults) {
                hasResults = false;
                replace(output, emptyLine());
                status.textContent = 'A lorebook changed. Run the health check again.';
            }
        };

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (busy || !bookSelect.value) {
                return;
            }
            busy = true;
            runButton.disabled = true;
            const bookName = bookSelect.value;
            status.textContent = hostT`Checking "${bookName}"...`;
            try {
                const report = await auditLorebook({ bookName, signal: controller.signal });
                if (!disposed) {
                    const problemCount = renderHealthReport(output, report);
                    hasResults = true;
                    if (problemCount === 0) {
                        status.textContent = hostT`Health check finished: no problems found in "${bookName}".`;
                    } else {
                        status.textContent = problemCount === 1
                            ? hostT`Health check finished: 1 finding in "${bookName}" to review.`
                            : hostT`Health check finished: ${problemCount} findings in "${bookName}" to review.`;
                    }
                }
            } catch (error) {
                if (!disposed) {
                    status.textContent = hostT`The health check could not finish. Technical details: ${hostMessage(errorMessage(error))}`;
                }
            } finally {
                busy = false;
                runButton.disabled = !bookSelect.value;
            }
        }, { signal: controller.signal });
        reloadButton.addEventListener('click', () => {
            void reloadBooks();
        }, { signal: controller.signal });

        await reloadBooks();
        await mountSavedWorldInfoResults(panel, { kinds: ['world-info.health'], signal: controller.signal,
            onError: error => { status.textContent = errorMessage(error); }, onResult: result => {
                renderHealthReport(output, { ...result, tokens: { ...result.tokens, outliers: new Set(result.tokens.outliers) } });
                hasResults = true;
                status.textContent = hostT`Saved health check for '${result.bookName}' loaded.`;
            } });
        if (!disposed && bookSelect.value) {
            status.textContent = 'Ready. Choose a lorebook, then run the health check.';
        }
    }

    return {
        activate,
        refresh() {
            if (activated && !disposed) {
                void reloadBooks();
                invalidateResults();
            }
        },
        dispose() {
            disposed = true;
            controller.abort();
        },
    };
}
