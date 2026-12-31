import { setImageSource } from '../../loaded-images.js';
import { canonicalNpcName } from '../shared/display-names.js';
import { button, h, heading, icon, inKamige, sectionTitle } from '../ui.js';
import { showPicture } from '../components/picture-view.js';
import { tray } from '../components/tray.js';
import { storytellerNotice } from '../components/storyteller.js';
import { paragraphs } from '../shared/narration-format.js';
import { endingClassLabel, formatDate, lengthLabel, tierDisplayLabel } from '../shared/labels.js';

const ENDING_ICONS = Object.freeze({
    triumph: 'fa-crown',
    victory: 'fa-flag-checkered',
    pyrrhic: 'fa-scale-balanced',
    defeat: 'fa-flag',
    broken: 'fa-heart-crack',
    death: 'fa-skull',
    forfeit: 'fa-door-open',
    continued: 'fa-rotate-left',
});

function sealCode(seal) {
    const hash = String(seal?.headHash || '');
    return hash ? hash.slice(0, 8).toUpperCase() : '';
}

export function namesFor(chronicle) {
    const names = {};
    for (const person of Object.values(chronicle?.register?.people || {})) {
        if (person?.id && person?.name) names[person.id] = canonicalNpcName(person.name, person.id);
    }
    for (const item of chronicle?.character?.inventory || []) names[item.key] = item.name;
    for (const npc of chronicle?.npcs || []) names[npc.id] = canonicalNpcName(npc.name, npc.id);
    for (const m of [...(chronicle?.party?.active || []), ...(chronicle?.party?.reserve || [])]) {
        if (m?.name) { names[m.id] = m.name; if (m.castId) names[m.castId] = m.name; }
    }
    if (chronicle?.avatar?.name) names[chronicle.avatar.id] = chronicle.avatar.name;
    return names;
}

function verificationBadge(result) {
    const verified = result?.verified === true || result?.verification === 'verified';
    return h('span', {
        class: 'bk-badge bk-verification',
        dataset: { bkVerified: verified ? 'true' : 'false' },
    }, [icon(verified ? 'fa-circle-check' : 'fa-triangle-exclamation'), h('span', { text: verified ? 'Verified' : 'Altered' })]);
}

function personaVoiceLabel(mode) {
    if (mode === 'on') return 'Game Master wrote short lines for your persona (choices and rules stayed locked)';
    if (mode === 'mixed') return 'Mixed: turned on for part of the story (choices and rules stayed locked)';
    return 'Off (only your own spoken lines)';
}

export function colophon(result, { kittyless = false } = {}) {
    const chronicle = result?.chronicle || {};
    const continuedFromSave = Boolean(chronicle.origin?.continuedFromSave || result?.continuedFromSave);
    const rows = [
        ['Title', chronicle.title || chronicle.world?.title],
        ['Game Master', chronicle.gm?.displayName || 'The House'],
        ['Scenario', chronicle.world?.title || chronicle.scenario?.id],
        ['Played on', tierDisplayLabel(chronicle.difficulty, { kittyless, continuedFromSave })],
        ['Length', chronicle.startingLength && chronicle.startingLength !== chronicle.length
            ? `${lengthLabel(chronicle.length)} (started ${lengthLabel(chronicle.startingLength)})`
            : lengthLabel(chronicle.length)],
        ['Persona voice', personaVoiceLabel(chronicle.rulesMeta?.personaVoice)],
        ['Started', formatDate(chronicle.startedAt)],
        ['Ended', formatDate(chronicle.endedAt)],
        ['Turns', chronicle.summary?.turns ?? chronicle.turns?.length],
        ['Seal', sealCode(chronicle.seal)],
    ].filter(([, value]) => value !== undefined && value !== null && value !== '');
    return h('section', { class: 'bk-colophon', 'aria-label': 'Colophon' }, [
        h('dl', { class: 'bk-colophon-list' }, rows.flatMap(([label, value]) => [
            h('dt', { text: label }),
            h('dd', { class: label === 'Seal' ? 'bk-seal-code' : '', text: String(value) }),
        ])),
        verificationBadge(result),
    ]);
}

/** Whose story a kamige turned out to be; nothing for a campaign. */
export const storyName = story => story.title || (story.name ? `${story.name}'s story` : 'Your own story');

export function storyLine(story) {
    return story ? h('p', { class: 'bk-quiet bk-ending-story', text: storyName(story) }) : null;
}

/** What a kamige's ending means for its Album and its next telling. */
function albumNote(album) {
    return album ? h('div', { class: 'bk-ending-album' }, [
        h('p', { class: 'bk-quiet', text: album.again ? 'You\'ve seen this ending before. It\'s in your Album.' : 'Added to your Album.' }),
        album.opens ? h('p', {}, [h('strong', { text: 'Opens in your next telling' })]) : null,
        album.opens ? h('p', { class: 'bk-quiet', text: 'Start this kamige from the beginning to see it. An older save keeps to what it knew when you began.' }) : null,
    ]) : null;
}

export function renderEnding({ result, kittyless = false, actions }) {
    const chronicle = result?.chronicle || {};
    const ending = chronicle.ending || {};
    const cls = ending.quiet ? 'quiet' : ending.class || 'defeat';
    const kind = ending.quiet ? '' : endingClassLabel(cls, inKamige());
    const turns = Array.isArray(chronicle.turns) ? chronicle.turns : [];
    const lastTurn = turns[turns.length - 1];
    const lastTray = lastTurn ? tray(lastTurn, namesFor(chronicle), { open: true }) : null;
    const epilogue = paragraphs(chronicle.epilogue?.text);
    const epitaph = chronicle.epitaph || chronicle.epilogue?.epitaph || '';
    const info = { id: chronicle.campaignId || result?.campaignId, title: chronicle.title || chronicle.world?.title || 'Untitled', save: result?.save };

    return h('section', {
        class: 'bk-ending',
        dataset: { bkEnding: cls },
        'aria-label': 'The ending',
    }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back to the Hall', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
        ]),
        h('div', { class: 'bk-folio bk-ending-folio' }, [
            lastTray ? h('div', { class: 'bk-ending-ruling' }, [lastTray]) : null,
            h('div', { class: 'bk-ending-plate', dataset: { bkHasArt: result?.art?.plateUrl ? 'true' : 'false' } }, [
                (() => {
                    if (!result?.art?.plateUrl) return null;
                    const img = h('img', { class: 'bk-ending-art', alt: result.art.plateAlt || '', decoding: 'async', draggable: 'false' });
                    setImageSource(img, result.art.plateUrl);
                    return img;
                })(),
                h('span', { class: 'bk-ending-mark' }, [icon(ENDING_ICONS[cls] || 'fa-book')]),
                kind ? h('span', { class: 'bk-ending-class', text: kind }) : null,
                heading(ending.title || chronicle.title || 'The end', 2, 'bk-heading bk-ending-title'),
                storyLine(ending.story),
                ending.cause ? h('p', { class: 'bk-quiet bk-ending-cause', text: ending.cause }) : null,
                result?.art?.plateUprightUrl ? button('See the whole picture', {
                    iconName: 'fa-expand',
                    className: 'bk-ending-whole',
                    onclick: () => showPicture({ url: result.art.plateUrl, uprightUrl: result.art.plateUprightUrl, caption: ending.title, alt: result.art.plateAlt }),
                }) : null,
            ]),
            epilogue.length
                ? h('div', { class: 'bk-narration bk-epilogue', dataset: { i18nIgnore: '' } }, epilogue.map(text => h('p', { text })))
                : null,
            epitaph ? h('p', { class: 'bk-epitaph', dataset: { i18nIgnore: '' }, text: epitaph }) : null,
            storytellerNotice(chronicle.epilogue?.notice),
            albumNote(result?.album),
            h('div', { class: 'bk-ceremony' }, [
                h('div', { class: 'bk-wax', role: 'img', 'aria-label': kind ? `${kind} seal` : ending.title }, [
                    icon(ENDING_ICONS[cls] || 'fa-book'),
                    kind ? h('span', { class: 'bk-wax-class', text: kind }) : null,
                    h('span', { class: 'bk-wax-meta', text: formatDate(chronicle.endedAt) }),
                    h('span', { class: 'bk-wax-meta', text: tierDisplayLabel(chronicle.difficulty, { kittyless, continuedFromSave: Boolean(chronicle.origin?.continuedFromSave || result?.continuedFromSave) }) }),
                ]),
                sectionTitle('Colophon'),
                colophon(result, { kittyless }),
            ]),
            h('p', { class: 'bk-quiet bk-finished', text: result?.save?.slots ? 'This story is finished. You can read it, load a save or start a new telling.' : 'This story is finished. You can read it, and you can start a new one.' }),
            result?.save?.damaged
                ? h('p', { class: 'bk-quiet bk-save-damaged', text: 'Save unavailable. Restore the original backup.' })
                : null,
            h('div', { class: 'bk-ending-actions' }, [
                button('Open the Chronicle', {
                    variant: 'primary',
                    iconName: 'fa-book-open',
                    className: 'bk-open-chronicle',
                    onclick: () => actions.openChronicle(),
                }),
                result?.save?.canLoad && actions.loadSave
                    ? button('Load save', {
                        variant: 'menu',
                        iconName: 'fa-rotate-left',
                        className: 'bk-load-save-btn',
                        onclick: event => actions.loadSave({ ...info, tier: chronicle.tier || chronicle.difficulty || '', isEnded: true }, event.currentTarget),
                    })
                    : null,
                result?.restart && actions.restart
                    ? button('Play again', {
                        variant: 'menu',
                        iconName: 'fa-clone',
                        className: 'bk-restart-btn',
                        onclick: event => actions.restart({ ...info, restart: result.restart }, event.currentTarget),
                    })
                    : null,
            ].filter(Boolean)),
        ]),
    ]);
}
