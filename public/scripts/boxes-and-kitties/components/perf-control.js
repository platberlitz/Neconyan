import { h } from '../ui.js';
import {
    PERF_LABELS,
    PERF_MODES,
    describePerf,
    perfSummaryText,
    setPerfChoice,
    subscribePerfChanges,
} from '../perf.js';

export function createPerfControl({ onChange, signal } = {}) {
    const note = h('p', { class: 'bk-quiet bk-studio-note', dataset: { bkPerfNote: 'true' } });
    const buttons = PERF_MODES.map(mode => h('button', {
        type: 'button',
        class: 'bk-studio-segment',
        dataset: { bkPerfChoice: mode },
        'aria-pressed': 'false',
        text: PERF_LABELS[mode],
        onclick: () => {
            const state = setPerfChoice(mode);
            sync(state);
            onChange?.(state);
        },
    }));

    const element = h('div', { class: 'bk-studio-field', dataset: { bkField: 'device.performance' } }, [
        h('span', { class: 'bk-studio-label', text: 'Device performance' }),
        h('div', { class: 'bk-studio-segments', role: 'group', 'aria-label': 'Device performance' }, buttons),
        note,
    ]);

    function sync(state = describePerf()) {
        for (const btn of buttons) {
            btn.setAttribute('aria-pressed', btn.dataset.bkPerfChoice === state.choice ? 'true' : 'false');
        }
        note.textContent = perfSummaryText(state);
        element.dataset.bkPerfResolved = state.resolved;
    }

    const unsubscribe = subscribePerfChanges(state => {
        sync(state);
        onChange?.(state);
    }, { signal });

    sync();

    return Object.freeze({
        element,
        sync,
        destroy: unsubscribe,
    });
}
