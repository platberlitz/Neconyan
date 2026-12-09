import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { tray } from '../components/tray.js';
import { paragraphs } from '../shared/narration-format.js';
import { chosenChoice, endingClassLabel, tierLabel } from '../shared/labels.js';
import { colophon, namesFor } from './ending.js';

function tally(summary = {}) {
    const rows = [
        ['Turns', summary.turns],
        ['Critical successes', summary.criticalSuccesses],
        ['Critical failures', summary.criticalFailures],
        ['Rerolls used', summary.rerollsUsed],
        ['Second Winds used', summary.secondWindsUsed],
        ['Scars', Array.isArray(summary.scars) ? summary.scars.length : summary.scars],
    ].filter(([, value]) => Number.isFinite(Number(value)) && value !== null && value !== undefined);
    return h('dl', { class: 'bk-tally' }, rows.map(([label, value]) => h('div', {}, [
        h('dt', { text: label }),
        h('dd', { text: String(value) }),
    ])));
}

function entry(turn, names) {
    const choice = chosenChoice(turn);
    const said = turn.spoken ? `\u2018${turn.spoken}\u2019` : '';
    return h('article', { class: 'bk-entry bk-chronicle-entry', dataset: { turn: String(turn.n) } }, [
        h('div', { class: 'bk-entry-head' }, [
            h('span', { class: 'bk-entry-turn', text: `Turn ${turn.n}` }),
            turn.sceneTitle ? h('span', { class: 'bk-entry-scene', text: turn.sceneTitle }) : null,
        ]),
        choice ? h('p', { class: 'bk-entry-choice', text: [choice.text, said].filter(Boolean).join(' ') }) : null,
        tray(turn, names),
        h('div', { class: 'bk-narration' }, paragraphs(turn.narration).map(text => h('p', { text }))),
    ]);
}

function chapters(turns, names) {
    const out = [];
    let act = null;
    for (const turn of turns) {
        if (turn.act !== act) {
            act = turn.act;
            out.push(h('h2', { class: 'bk-heading bk-chapter-title', text: `Act ${act}` }));
        }
        out.push(entry(turn, names));
    }
    return out;
}

export function renderChronicle({ result, campaignId, api, kittyless = false, signal, actions }) {
    const chronicle = result?.chronicle || {};
    const turns = Array.isArray(chronicle.turns) ? chronicle.turns : [];
    const names = namesFor(chronicle);
    const ending = chronicle.ending || {};
    const opening = paragraphs(chronicle.opening?.text);
    const epilogue = paragraphs(chronicle.epilogue?.text);
    const epitaph = chronicle.epitaph || chronicle.epilogue?.epitaph || '';
    const status = h('p', { class: 'bk-announce', role: 'status', 'aria-live': 'polite' });

    const copy = button('Copy as text', {
        variant: 'menu',
        iconName: 'fa-copy',
        className: 'bk-copy',
        onclick: async () => {
            try {
                const response = await fetch(api.exportUrl(campaignId, 'text'), { credentials: 'same-origin', signal });
                if (!response.ok) throw new Error(String(response.status));
                await navigator.clipboard.writeText(await response.text());
                status.textContent = 'Copied the Chronicle as text.';
            } catch (error) {
                if (error?.name === 'AbortError') return;
                status.textContent = 'Could not copy the Chronicle. Try Export instead.';
            }
        },
    });
    const exportLink = h('a', {
        class: 'menu_button bk-button bk-export',
        href: api.exportUrl(campaignId, 'json'),
        download: '',
    }, [icon('fa-file-export'), h('span', { text: 'Export' })]);

    const character = chronicle.character || {};
    const byline = [character.name, tierLabel(chronicle.difficulty, { kittyless })].filter(Boolean).join(' · ');

    return h('section', { class: 'bk-chronicle', 'aria-label': 'Chronicle' }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back to the Hall', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            h('div', { class: 'bk-chronicle-actions' }, [copy, exportLink]),
        ]),
        h('div', { class: 'bk-folio bk-chronicle-folio' }, [
            h('div', { class: 'bk-title-page' }, [
                h('span', { class: 'bk-section-title', text: 'Chronicle' }),
                heading(chronicle.title || chronicle.world?.title || 'Untitled', 1, 'bk-heading bk-chronicle-title'),
                chronicle.world?.pitch ? h('p', { class: 'bk-quiet', text: chronicle.world.pitch }) : null,
                byline ? h('p', { class: 'bk-byline', text: byline }) : null,
                tally(chronicle.summary),
            ]),
            h('div', { class: 'bk-chronicle-body', dataset: { i18nIgnore: '' } }, [
                opening.length ? h('div', { class: 'bk-narration bk-opening' }, opening.map(text => h('p', { text }))) : null,
                ...chapters(turns, names),
                h('div', { class: 'bk-chronicle-ending', dataset: { bkEnding: ending.class || 'none' } }, [
                    h('h2', { class: 'bk-heading bk-chapter-title', text: ending.title || endingClassLabel(ending.class) }),
                    ending.class ? h('span', { class: 'bk-ending-class', text: endingClassLabel(ending.class) }) : null,
                    epilogue.length ? h('div', { class: 'bk-narration bk-epilogue' }, epilogue.map(text => h('p', { text }))) : null,
                    epitaph ? h('p', { class: 'bk-epitaph', text: epitaph }) : null,
                ]),
            ]),
            sectionTitle('Colophon'),
            colophon(result, { kittyless }),
            status,
        ]),
    ]);
}
