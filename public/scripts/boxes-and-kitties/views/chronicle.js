import { setImageSource } from '../../loaded-images.js';
import { button, h, heading, icon, inKamige, sectionTitle } from '../ui.js';
import { pictureButton } from '../components/picture-view.js';
import { tray } from '../components/tray.js';
import { createPager } from '../components/pager.js';
import { renderAside, renderBubble } from '../components/bubble.js';
import { beatsForLines } from '../shared/beats.js';
import { paragraphs } from '../shared/narration-format.js';
import { bandLabel, battleResultLabel, chosenChoice, endingClassLabel, frameLabel, roleLabel, tierDisplayLabel } from '../shared/labels.js';
import { colophon, namesFor, storyLine } from './ending.js';

function tally(summary = {}, turns = []) {
    const callouts = Number.isFinite(Number(summary.calloutsTotal))
        ? Number(summary.calloutsTotal)
        : (Array.isArray(turns) ? turns.filter(turn => Boolean(turn?.callout)).length : 0);
    const rows = [
        ['Turns', summary.turns],
        ['Critical successes', summary.criticalSuccesses],
        ['Critical failures', summary.criticalFailures],
        ['Rerolls used', summary.rerollsUsed],
        ['Second Winds used', summary.secondWindsUsed],
        ['Scars', Array.isArray(summary.scars) ? summary.scars.length : summary.scars],
        callouts > 0 ? ['GM call-outs', callouts] : null,
    ].filter(Boolean).filter(([, value]) => Number.isFinite(Number(value)) && value !== null && value !== undefined);
    return h('dl', { class: 'bk-tally' }, rows.map(([label, value]) => h('div', {}, [
        h('dt', { text: label }),
        h('dd', { text: String(value) }),
    ])));
}

function chronicleViewShape(chronicle) {
    const actorSprites = {};
    const frozenAssets = chronicle?.assets && typeof chronicle.assets === 'object' ? chronicle.assets : null;
    if (frozenAssets) {
        for (const [slot, entry] of Object.entries(frozenAssets)) {
            const url = typeof entry === 'string' ? entry : (entry?.url || entry?.path || '');
            if (!url) continue;
            if (slot.startsWith('pc:')) {
                const expr = slot.slice(3);
                if (!actorSprites.pc || typeof actorSprites.pc !== 'object') actorSprites.pc = {};
                actorSprites.pc[expr] = url;
                actorSprites[slot] = url;
            } else if (slot.startsWith('party:') || slot.startsWith('cast:') || slot.startsWith('enemy:')) {
                actorSprites[slot] = url;
            }
        }
    }
    return {
        frozen: { gm: chronicle.gm || {} },
        persona: chronicle.persona || null,
        art: Object.keys(actorSprites).length ? { actorSprites } : undefined,
        state: {
            sheet: chronicle.character || {},
            npcs: Array.isArray(chronicle.npcs) ? chronicle.npcs : [],
            cast: Array.isArray(chronicle.cast) ? chronicle.cast : [],
            avatar: chronicle.avatar || null,
        },
    };
}

function renderLinesOrProse(lines, fallbackText, viewShape, kittyless) {
    if (Array.isArray(lines) && lines.length) {
        const hasSpeakers = lines.some(line => line?.tag === 'say' || line?.tag === 'player' || (line?.tag === 'aside' && line?.speaker));
        if (hasSpeakers) {
            const beats = beatsForLines(lines, fallbackText, viewShape);
            return h('div', { class: 'bk-chronicle-bubbles' }, beats.map(beat => (beat.tag === 'aside' ? renderAside(beat, null, { kittyless, compact: true })[1] : renderBubble(beat, { kittyless, compact: true }))));
        }
    }
    const parts = paragraphs(fallbackText);
    return parts.length ? h('div', { class: 'bk-narration' }, parts.map(text => h('p', { text }))) : null;
}

function chroniclePropSlot(prop) {
    if (!prop || typeof prop !== 'object' || !prop.title) return null;
    const holder = h('div', { class: 'bk-chronicle-prop-slot' });
    import('../components/stage-prop.js').then(({ renderChronicleProp, openStagePropDrawer }) => {
        const root = typeof document !== 'undefined' && typeof document.getElementById === 'function'
            ? document.getElementById('bk-root')
            : null;
        const plain = root?.dataset.bkProps === 'plain' || root?.dataset.bkPictureless === 'true';
        const card = renderChronicleProp(prop, { plain });
        if (!card) return;
        const inspect = prop.design && root ? h('button', {
            type: 'button',
            class: 'bk-btn bk-btn-ghost bk-prop-inspect-btn',
            text: 'Inspect',
            onclick: () => openStagePropDrawer({ root, prop, plain, triggerButton: inspect }),
        }) : null;
        holder.replaceChildren(...[card, inspect].filter(Boolean));
    }).catch(() => {
        holder.replaceChildren(h('p', { class: 'bk-quiet', text: prop.title }));
    });
    return holder;
}

function entry(turn, names, viewShape, kittyless, actHeading = null) {
    const choice = chosenChoice(turn);
    const said = turn.spoken ? `\u2018${turn.spoken}\u2019` : '';
    const callout = turn.callout && typeof turn.callout === 'object' ? turn.callout : null;
    return h('article', {
        class: 'bk-entry bk-chronicle-entry',
        dataset: {
            turn: String(turn.n),
            ...(callout ? { bkCallout: 'true', bkCalloutLevel: String(callout.level || 1) } : {}),
        },
    }, [
        actHeading ? h('h2', { class: 'bk-heading bk-chapter-title', text: actHeading }) : null,
        h('div', { class: 'bk-entry-head' }, [
            h('span', { class: 'bk-entry-turn', text: `Turn ${turn.n}` }),
            turn.sceneTitle ? h('span', { class: 'bk-entry-scene', text: turn.sceneTitle }) : null,
            turn.freeAction ? h('span', { class: 'bk-badge bk-entry-free-action', text: 'Your own move' }) : null,
            callout ? h('span', { class: 'bk-badge bk-entry-callout', text: 'GM Call-out' }) : null,
        ].filter(Boolean)),
        choice ? h('p', { class: 'bk-entry-choice', text: [choice.text, said].filter(Boolean).join(' ') }) : null,
        callout?.reason ? h('p', { class: 'bk-entry-callout-summary', 'data-i18n-ignore': 'true', text: callout.reason }) : null,
        tray(turn, names, { open: true }),
        renderLinesOrProse(turn.lines, turn.narration, viewShape, kittyless),
        chroniclePropSlot(turn.prop),
    ].filter(Boolean));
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
            parted.length ? sectionTitle('Parted Ways') : null,
            parted.length
                ? h('ul', { class: 'bk-journal-list' }, parted.map(member => h('li', {
                    text: [`${member.name}, ${roleLabel(member.role)}`, member.reason, Number.isInteger(member.turn) ? `turn ${member.turn}` : ''].filter(Boolean).join(' · '),
                })))
                : null,
        ]));
    }
    return out;
}

export function renderChronicle({ result, campaignId, api, kittyless = false, chapters = false, signal, actions }) {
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
    const continuedFromSave = Boolean(chronicle.origin?.continuedFromSave || result?.continuedFromSave);
    const byline = [character.name, tierDisplayLabel(chronicle.difficulty, { kittyless, continuedFromSave })].filter(Boolean).join(' · ');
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
    const pictures = Object.entries(frozenAssets)
        .filter(([slot, item]) => slot !== 'scene' && item?.url)
        .map(([slot, item]) => ({ ...item, label: item.label || slot }))
        .concat(result?.storyPictures ?? []);
    const frozenGallery = pictures.length ? page('Campaign artwork', 'bk-chronicle-artwork', [
        h('div', { class: 'bk-chronicle-art-grid' }, pictures.map(picture => h('figure', { class: 'bk-chronicle-art-card' }, [
            pictureButton(picture, `bk-chronicle-art-thumb${picture.uprightUrl ? ' bk-chronicle-art-wide' : ''}`),
            h('figcaption', { class: 'bk-quiet', text: picture.caption || picture.label }),
        ]))),
    ]) : null;

    const viewShape = chronicleViewShape(chronicle);
    const bookPages = [];
    const jumpTargets = [];

    bookPages.push({
        key: 'cover',
        kind: 'cover',
        label: 'Cover',
        render: () => h('div', { class: 'bk-title-page' }, [
            frozenSceneImg ? h('div', { class: 'bk-chronicle-banner' }, [frozenSceneImg]) : null,
            h('span', { class: 'bk-section-title', text: 'Chronicle' }),
            heading(chronicle.title || chronicle.world?.title || 'Untitled', 1, 'bk-heading bk-chronicle-title'),
            chronicle.world?.pitch ? h('p', { class: 'bk-quiet', text: chronicle.world.pitch }) : null,
            byline ? h('p', { class: 'bk-byline', text: byline }) : null,
            tally(chronicle.summary, turns),
        ]),
    });
    jumpTargets.push({ index: 0, label: 'Cover' });

    if (opening.length || (Array.isArray(chronicle.opening?.lines) && chronicle.opening.lines.length)) {
        const openingIndex = bookPages.length;
        bookPages.push({
            key: 'opening',
            kind: 'opening',
            label: 'Opening',
            render: () => h('div', { class: 'bk-chronicle-body', dataset: { i18nIgnore: '' } }, [
                h('h2', { class: 'bk-heading bk-chapter-title', text: 'Opening' }),
                renderLinesOrProse(chronicle.opening?.lines, chronicle.opening?.text, viewShape, kittyless)
                    || h('div', { class: 'bk-narration bk-opening' }, opening.map(text => h('p', { text }))),
                chroniclePropSlot(chronicle.opening?.prop),
            ].filter(Boolean)),
        });
        jumpTargets.push({ index: openingIndex, label: 'Opening' });
    }

    let currentAct = null;
    for (const turn of turns) {
        const actChanged = turn.act !== currentAct;
        if (actChanged) {
            currentAct = turn.act;
            jumpTargets.push({ index: bookPages.length, label: chapters ? `Chapter ${currentAct}` : `Act ${currentAct}` });
        }
        const actHeading = actChanged ? (chapters ? `Chapter ${currentAct}` : `Act ${currentAct}`) : null;
        bookPages.push({
            key: `turn:${turn.n}`,
            kind: 'turn',
            label: `Turn ${turn.n}`,
            render: () => h('div', { class: 'bk-chronicle-body', dataset: { i18nIgnore: '' } }, [
                entry(turn, names, viewShape, kittyless, actHeading),
            ]),
        });
    }

    const endingIndex = bookPages.length;
    bookPages.push({
        key: 'ending',
        kind: 'ending',
        label: 'Ending',
        render: () => h('div', { class: 'bk-chronicle-body' }, [
            h('div', { class: 'bk-chronicle-ending', dataset: { bkEnding: ending.quiet ? 'quiet' : ending.class || 'none', i18nIgnore: '' } }, [
                h('h2', { class: 'bk-heading bk-chapter-title', text: ending.title || endingClassLabel(ending.class, inKamige()) }),
                !ending.quiet && ending.class ? h('span', { class: 'bk-ending-class', text: endingClassLabel(ending.class, inKamige()) }) : null,
                storyLine(ending.story),
                (epilogue.length || (Array.isArray(chronicle.epilogue?.lines) && chronicle.epilogue.lines.length))
                    ? (renderLinesOrProse(chronicle.epilogue?.lines, chronicle.epilogue?.text, viewShape, kittyless)
                        || h('div', { class: 'bk-narration bk-epilogue' }, epilogue.map(text => h('p', { text }))))
                    : null,
                epitaph ? h('p', { class: 'bk-epitaph', text: epitaph }) : null,
            ]),
            sectionTitle('Colophon'),
            colophon(result, { kittyless }),
        ]),
    });
    jumpTargets.push({ index: endingIndex, label: 'Ending & Colophon' });

    for (const appendix of [...battlePages(chronicle), frozenGallery].filter(Boolean)) {
        const title = appendix.getAttribute('aria-label') || 'Appendix';
        const appendixIndex = bookPages.length;
        bookPages.push({
            key: `appendix:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            kind: 'appendix',
            label: title,
            render: () => appendix,
        });
        jumpTargets.push({ index: appendixIndex, label: title });
    }

    const jumpSelect = h('select', {
        class: 'bk-book-jump',
        'aria-label': 'Jump to section',
        onchange: event => {
            const targetIndex = Number(event.target.value);
            if (Number.isInteger(targetIndex)) bookPager.go(targetIndex);
        },
    }, jumpTargets.map(target => h('option', { value: String(target.index), text: target.label })));

    const bookPager = createPager({
        label: 'Chronicle book',
        className: 'bk-chronicle-pager',
        lazy: bookPages.length > 12,
        showDots: false,
        prevLabel: 'Previous',
        nextLabel: 'Next',
        extraControls: [jumpSelect],
        items: bookPages,
        onChange: index => {
            let best = jumpTargets[0]?.index ?? 0;
            for (const target of jumpTargets) {
                if (target.index <= index) best = target.index;
            }
            jumpSelect.value = String(best);
        },
    });

    const info = { id: campaignId, title: chronicle.title || chronicle.world?.title || 'Untitled', save: result?.save };
    const loadSaveBtn = (result?.save?.canLoad && actions.loadSave)
        ? button('Load save', {
            variant: 'primary',
            iconName: 'fa-rotate-left',
            className: 'bk-chronicle-load-save',
            onclick: event => actions.loadSave({ ...info, tier: chronicle.tier || chronicle.difficulty || '', isEnded: true }, event.currentTarget),
        })
        : null;

    const restartBtn = (result?.restart && actions.restart)
        ? button('Play again', {
            iconName: 'fa-clone',
            className: 'bk-chronicle-restart',
            onclick: event => actions.restart({ ...info, restart: result.restart }, event.currentTarget),
        })
        : null;

    // 'Keep as a build': the scenario, world and opening become an open campaign build in Mine.
    const keepBtn = !result?.save?.slots && api.call ? button('Keep as a build', {
        iconName: 'fa-cubes-stacked',
        className: 'bk-chronicle-keep',
        onclick: async event => {
            const trigger = event.currentTarget;
            trigger.disabled = true;
            try {
                const kept = await api.call('POST', `/builds/from-campaign/${campaignId}`, {});
                trigger.querySelector('span').textContent = 'Kept';
                status.textContent = ['Kept as a build. Find it in Mine.', ...(kept?.notices ?? [])].join(' ');
            } catch (error) {
                status.textContent = error?.message || 'This campaign could not be kept as a build. Try again.';
                trigger.disabled = false;
            }
        },
    }) : null;

    // The room beside a finished story, when it had one; the Chronicle itself never holds it.
    const roomBtn = result?.chatroom?.last && api.call ? button('Read the Chatroom', {
        iconName: 'fa-comments',
        className: 'bk-chronicle-room',
        onclick: async event => {
            const trigger = event.currentTarget;
            try {
                const room = await import('./table-chatroom.js');
                await room.loadRoomStyles();
                room.openChatroomDialog({ api, campaignId, trigger });
            } catch {
                status.textContent = 'The Chatroom could not load. Try again.';
            }
        },
    }) : null;

    const removeBtn = actions.remove
        ? button('Delete campaign', {
            iconName: 'fa-trash-can',
            className: 'bk-chronicle-delete',
            onclick: event => actions.remove({ ...info, status: 'archived', continuedFromSave }, event.currentTarget),
        })
        : null;

    return h('section', { class: 'bk-chronicle', 'aria-label': 'Chronicle' }, [
        h('header', { class: 'bk-page-head' }, [
            button('Back to the Hall', { iconName: 'fa-arrow-left', className: 'bk-back', onclick: () => actions.back() }),
            h('div', { class: 'bk-chronicle-actions' }, [loadSaveBtn, restartBtn, roomBtn, keepBtn, copy, exportLink, removeBtn].filter(Boolean)),
        ]),
        h('div', { class: 'bk-folio bk-chronicle-folio bk-custom-look-scope', dataset: { bkLookScope: 'history' } }, [
            bookPager.element,
            status,
        ]),
    ]);
}
