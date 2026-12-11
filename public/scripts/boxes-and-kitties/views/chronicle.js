import { setImageSource } from '../../loaded-images.js';
import { button, h, heading, icon, sectionTitle } from '../ui.js';
import { tray } from '../components/tray.js';
import { paragraphs } from '../shared/narration-format.js';
import { bandLabel, battleResultLabel, chosenChoice, endingClassLabel, frameLabel, roleLabel, tierLabel } from '../shared/labels.js';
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

const POWER_SOURCES = Object.freeze({
    player: 'Written by you',
    stock: 'Starter',
    earned: 'Earned',
});

function page(title, className, children) {
    return h('section', { class: `bk-chronicle-page ${className}`, 'aria-label': title }, [
        h('h2', { class: 'bk-heading bk-chapter-title', text: title }),
        ...children,
    ]);
}

// Section 14.17: Powers, Battles and The Fallen (Parted Ways beneath), read-only.
function battlePages(chronicle) {
    const powers = Array.isArray(chronicle.powers) ? chronicle.powers : [];
    const battles = Array.isArray(chronicle.battles) ? chronicle.battles : [];
    const party = chronicle.party || {};
    const fallen = Array.isArray(party.fallen) ? party.fallen : [];
    const parted = Array.isArray(party.parted) ? party.parted : [];
    const hadParty = fallen.length || parted.length || (Array.isArray(party.members) && party.members.length);
    const out = [];
    if (powers.length) {
        out.push(page('Powers', 'bk-chronicle-powers', [h('ul', { class: 'bk-journal-list' }, powers.map(power => h('li', {
            text: [power.name, bandLabel(power.band), POWER_SOURCES[power.source]].filter(Boolean).join(' · '),
        })))]));
    }
    if (battles.length) {
        out.push(page('Battles', 'bk-chronicle-battles', [h('ul', { class: 'bk-journal-list' }, battles.map(battle => h('li', {
            dataset: { bkResult: battle.result || '' },
            text: [
                `${frameLabel(battle.frame)}: ${battle.name || 'Unnamed'}`,
                battleResultLabel(battle.result),
                Number(battle.rounds) === 1 ? '1 round' : `${Number(battle.rounds) || 0} rounds`,
                Number.isInteger(battle.turn) ? `turn ${battle.turn}` : '',
            ].filter(Boolean).join(' · '),
        })))]));
    }
    if (hadParty) {
        out.push(page('The Fallen', 'bk-chronicle-fallen', [
            fallen.length
                ? h('ul', { class: 'bk-journal-list' }, fallen.map(member => h('li', {
                    text: [`${member.name}, ${roleLabel(member.role)}`, member.cause, Number.isInteger(member.turn) ? `turn ${member.turn}` : ''].filter(Boolean).join(' · '),
                })))
                : h('p', { class: 'bk-quiet', text: 'Nobody fell.' }),
            parted.length ? h('h3', { class: 'bk-section-title', text: 'Parted Ways' }) : null,
            parted.length
                ? h('ul', { class: 'bk-journal-list' }, parted.map(member => h('li', {
                    text: [`${member.name}, ${roleLabel(member.role)}`, member.reason, Number.isInteger(member.turn) ? `turn ${member.turn}` : ''].filter(Boolean).join(' · '),
                })))
                : null,
        ]));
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
    const frozenAssets = chronicle.assets && typeof chronicle.assets === 'object' ? chronicle.assets : {};
    const frozenScene = frozenAssets.scene?.url ? frozenAssets.scene : null;
    const frozenSceneImg = frozenScene
        ? h('img', { class: 'bk-chronicle-art-bg', alt: frozenScene.label || 'Frozen campaign scene', decoding: 'async', draggable: 'false' })
        : null;
    if (frozenSceneImg && frozenScene?.url) {
        setImageSource(frozenSceneImg, frozenScene.url);
        if (frozenScene.focal) {
            frozenSceneImg.style.objectPosition = `${Math.round(Number(frozenScene.focal.x) || 50)}% ${Math.round(Number(frozenScene.focal.y) || 50)}%`;
        }
    }
    const frozenGalleryEntries = Object.entries(frozenAssets)
        .filter(([slot, item]) => slot !== 'scene' && item?.url);
    const frozenGallery = frozenGalleryEntries.length ? page('Campaign artwork', 'bk-chronicle-artwork', [
        h('div', { class: 'bk-chronicle-art-grid' }, frozenGalleryEntries.map(([slot, item]) => {
            const img = h('img', { class: 'bk-chronicle-art-thumb', alt: item.label || slot, decoding: 'async', draggable: 'false' });
            setImageSource(img, item.url);
            return h('figure', { class: 'bk-chronicle-art-card', dataset: { bkSlot: slot } }, [
                img,
                h('figcaption', { class: 'bk-quiet', text: item.label || slot }),
            ]);
        })),
    ]) : null;

    return h('section', { class: 'bk-chronicle', 'aria-label': 'Chronicle' }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back to the Hall', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            h('div', { class: 'bk-chronicle-actions' }, [copy, exportLink]),
        ]),
        h('div', { class: 'bk-folio bk-chronicle-folio' }, [
            h('div', { class: 'bk-title-page' }, [
                frozenSceneImg ? h('div', { class: 'bk-chronicle-banner' }, [frozenSceneImg]) : null,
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
                ...battlePages(chronicle),
                frozenGallery,
            ]),
            sectionTitle('Colophon'),
            colophon(result, { kittyless }),
            status,
        ]),
    ]);
}
