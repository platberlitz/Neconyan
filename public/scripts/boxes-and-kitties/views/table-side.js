import { setImageSource } from '../../loaded-images.js';
import { button, clear, h, icon, sectionTitle } from '../ui.js';
import { gmName, personaSpriteOf } from '../shared/gm-face.js';
import { personaNameOf } from '../shared/beats.js';
import { resolveActorArt } from '../shared/actor-art.js';
import { shortLandscapeMedia } from './story-pages.js';
import { clockLine, clockUrgent, rerollLabel, statusLabel } from '../shared/labels.js';

function compactVitals({ now = 0, max = 0 } = {}, resolve = false) {
    return h('span', {
        class: 'bk-strip-vitals',
        text: resolve ? `Resolve ${now} of ${max}` : `Health ${now} of ${max}`,
        dataset: { bkWidget: 'vitals', bkSurface: max > 0 && now <= max * 0.25 ? 'true' : 'false' },
    });
}

function inBattle(state) {
    return state?.mode === 'battle' && Boolean(state.battle);
}

function hasPartyMembers(party) {
    if (!party) return false;
    if (Array.isArray(party)) return party.length > 0;
    if ((party.active?.length || 0) + (party.reserve?.length || 0) > 0) return true;
    const members = party.members;
    if (Array.isArray(members)) return members.length > 0;
    if (members && typeof members === 'object') return Object.keys(members).length > 0;
    return false;
}

function avatarPanel(avatar, gm) {
    const name = String(avatar.name || gmName(gm));
    const rows = avatar.alive
        ? [
            h('li', { text: `Health ${avatar.health.now} of ${avatar.health.max}` }),
            h('li', { text: avatar.assist.max ? `Help left: ${avatar.assist.left} of ${avatar.assist.max}` : 'Cannot help on this difficulty' }),
        ]
        : [h('li', { text: 'Fallen. They will not return.' })];
    return h('section', { class: 'bk-avatar', 'aria-label': 'Your Game Master in the story', dataset: { bkAlive: String(Boolean(avatar.alive)) } }, [
        sectionTitle('Beside you'),
        h('strong', { class: 'bk-avatar-name', text: name, 'data-i18n-ignore': 'true' }),
        h('ul', { class: 'bk-avatar-stats' }, rows),
    ]);
}

export function createTableSide({
    strip,
    sheetHolder,
    journal,
    logTabs,
    logBody,
    tabButtons,
    partyPips,
    noticeHost,
    noticeOverlay,
    parkedBanner,
    menuItems = {},
    tableElement,
    gm,
    kittyless,
    api,
    actions,
    getView,
    getTab,
    getBattleView,
    isDestroyed,
    canRetryOpening,
    isRetryBusy = () => false,
    onRetryOpening,
    onShowSheet,
    onSetTab,
    onRefetch,
    menu,
    menuButton,
    toggleMenu,
    choicesBox,
    storyPages,
    getFlow,
    stage,
    stagePlate,
    stageBg,
    stagePropDock,
    primaryActorSlot,
    secondaryActorSlot,
    bkRoot,
    getStageMeta,
    initialProgress,
    isOpeningWaiting,
    onRenderStory,
    onUseHouseTemplate,
    cue,
    say,
}) {
    // A word hidden for want of room shows on hover. Mute has its own.
    tableElement.addEventListener('pointerover', ({ target }) => {
        const node = target.closest('.bk-topbar :is(.bk-icon-btn:not(.bk-mute), .bk-bonds-switch-btn)');
        if (node) node.title = getComputedStyle(node.querySelector('span')).fontSize === '0px' ? node.ariaLabel || node.textContent : '';
    });
    let bag = null;
    let bagLoading = null;
    let leads = null;
    let leadsLoading = null;
    let shownProp = null;
    let wantLead = '';
    let partyMod = null;
    let partyLoading = null;
    let sheetMod = null;
    let sheetLoading = null;
    let trackersMod = null;
    let trackersLoading = null;
    let storytellerMod = null;
    let storytellerLoading = null;
    let stageMotion = null;
    let stageMotionLoading = null;
    let emotes = null;
    let emotesLoading = null;
    let stageFit = null;
    let stageFitLoading = null;
    // A notice that changes its shape is held against the faces again.
    const noticeShape = typeof MutationObserver === 'function' ? new MutationObserver(() => stageFit?.refit()) : null;
    noticeShape?.observe(noticeHost, { attributes: true, attributeFilter: ['data-bk-tight'] });
    let stagePropMod = null;
    let stagePropLoading = null;
    const dismissedPropIds = new Set();
    let workingModule = null;
    let workingLoading = null;
    let workingCard = null;
    let liveProgress = initialProgress || null;
    let tableMotionBaseline = true;
    let noticeKey = '';
    let noticeCard = null;
    let logPage = '';

    function ensurePartyPanel() {
        if (partyMod) return;
        partyLoading ??= import('../components/party.js').then(mod => {
            partyMod = mod;
            if (!isDestroyed()) renderSide();
        }).catch(() => {
            partyLoading = null;
        });
    }

    function ensureSheetPanel() {
        if (sheetMod) return;
        sheetLoading ??= import('../components/sheet.js').then(mod => {
            sheetMod = mod;
            if (!isDestroyed()) renderSide();
        }).catch(() => {
            sheetLoading = null;
        });
    }

    // The sheet's 'Upgrade a power' button opens the lazy pick (plan 9.5).
    sheetHolder.addEventListener('click', event => {
        if (!event.target.closest?.('[data-bk-power-upgrade]')) return;
        import('../components/power-upgrade.js').then(mod => isDestroyed() || mod.showPowerUpgrade(bkRoot, { api, getView, onRefetch, say }), () => {});
    });

    function ensureBag() {
        bagLoading ??= import('../components/item-bag.js').then(mod => {
            if (isDestroyed()) return;
            bag = mod.createItemBag({ api, getView, onRefetch, cue, say });
            renderSide();
        }).catch(() => {
            bagLoading = null;
        });
    }

    function showItem(npc, start) {
        if (bkRoot?.dataset.bkDevice === 'phone') onSetTab('items');
        ensureBag();
        return bagLoading?.then(() => bag?.showTo(npc, start));
    }

    function visitShop(shopId) {
        ensureBag();
        return (bagLoading || Promise.resolve()).then(() => bag?.visit(shopId));
    }

    function ensureLeads() {
        leadsLoading ??= import('../components/leads.js').then(mod => {
            if (isDestroyed()) return;
            leads = mod.createLeads({ api, onRefetch, say, onInspect: inspectClue });
            renderLog();
            if (wantLead) leads.open(wantLead);
            wantLead = '';
        }).catch(() => {
            leadsLoading = null;
        });
    }

    const clueLead = () => {
        const id = shownProp?.sourceId;
        return id && (getView().state.adventure?.leads || []).some(lead => lead.id === id) ? id : '';
    };

    // A clue on the stage that belongs to a lead opens that lead in the Journal, and back.
    function openLead(id) {
        logPage = 'leads';
        onSetTab('journal');
        renderLog();
        if (leads) leads.open(id);
        else wantLead = id;
    }

    function inspectClue() {
        if (!shownProp || !stagePropMod) return;
        onSetTab('story');
        stagePropMod.openStagePropDrawer({ root: bkRoot || document.getElementById('bk-root'), prop: shownProp, onLead: openLead });
    }

    function ensureTrackers() {
        if (trackersMod) return;
        trackersLoading ??= Promise.all([
            import('../components/trackers.js'),
            import('../components/world-status.js'),
        ]).then(([tMod, wsMod]) => {
            trackersMod = { ...tMod, logPages: wsMod.logPages };
            if (!isDestroyed()) renderLog();
        }).catch(() => {
            trackersLoading = null;
        });
    }

    function ensureStorytellerNotice() {
        if (storytellerMod) return;
        storytellerLoading ??= import('../components/storyteller.js').then(mod => {
            storytellerMod = mod;
            noticeKey = '';
            if (!isDestroyed()) renderNotice();
        }).catch(() => {
            storytellerLoading = null;
        });
    }

    /** The notices put away on this device: [story, notice], the newest last. */
    function putAway(id, identity) {
        let all = [];
        try { all = JSON.parse(localStorage.getItem('bk-notice-read')) ?? []; } catch { /* Kept for this visit only. */ }
        if (!identity) return all.find(([story]) => story === id)?.[1];
        try {
            localStorage.setItem('bk-notice-read', JSON.stringify([...all.filter(([story]) => story !== id), [id, identity]].slice(-20)));
        } catch { /* Kept for this visit only. */ }
    }

    let dismissedNotice = '';
    let offFaces = false;
    let overStage = false;

    function clearFaces(faces) {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const large = noticeOverlay.parentElement?.clientWidth <= 20 * rem;
        const covers = node => {
            const box = node.getBoundingClientRect();
            return box.height > 0 && faces.some(face => box.left < face.right && box.right > face.left
                && box.bottom > face.top && box.top < face.chin + (large ? 4 : (face.top - face.chin) * 0.12));
        };
        if (noticeCard?.parentElement === noticeOverlay && covers(noticeCard)) {
            offFaces = true;
            placeNotice();
        }
        // The figures may move beside the smaller notice, so look at them once more.
        if (storyPages.clearFaces(covers)) stageFit?.refit();
    }

    /** A notice that can be put away lies over the stage. Where it would also cover the story, it takes its own room. */
    function placeNotice() {
        if (!noticeCard) return;
        const left = noticeOverlay.parentElement;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const narrow = shortLandscapeMedia().matches || (bkRoot?.dataset.bkDevice === 'phone' && left?.clientWidth <= 18 * rem);
        const host = overStage && !((narrow || offFaces) && 'bkSmallPages' in tableElement.dataset) ? noticeOverlay : noticeHost;
        if (noticeCard.parentElement !== host) host.append(noticeCard);
    }

    function renderNotice() {
        const view = getView();
        const choicesRetry = Boolean(view.storyteller?.choicesRetry);
        const notice = view.storyteller?.notice ?? (choicesRetry ? { step: 'choices', reason: 'model_error', retry: true } : null);
        const allowRetry = canRetryOpening();
        const busyRetry = Boolean(isRetryBusy());
        const dismissible = storytellerMod?.completedFallback(notice) && !allowRetry && !busyRetry;
        const identity = notice ? JSON.stringify([notice.step, notice.reason, notice.detail, notice.seq]) : '';
        const key = JSON.stringify([identity, allowRetry, busyRetry, choicesRetry, Boolean(dismissible)]);
        if (key === noticeKey) return;
        noticeKey = key;
        noticeCard?.remove();
        noticeCard = null;
        offFaces = false;
        if (!notice || (dismissible && (dismissedNotice || putAway(view.id)) === identity)) return;
        if (!storytellerMod) {
            ensureStorytellerNotice();
            return;
        }
        const previous = document.activeElement;
        noticeCard = storytellerMod.storytellerNotice(notice, {
            onSettings: actions?.studio ? () => actions.studio('storyteller') : null,
            onRetry: (allowRetry || busyRetry) ? () => onRetryOpening() : null,
            onDismiss: dismissible ? () => {
                dismissedNotice = identity;
                putAway(view.id, identity);
                const inStory = noticeCard?.parentElement === noticeHost;
                noticeCard?.remove();
                noticeCard = null;
                // Lay out the reading page before the first paint without the notice.
                if (inStory) storyPages.refit(true);
                const focus = tableElement.contains(previous) && previous.getClientRects().length && !previous.closest('.bk-page[data-bk-active="false"]')
                    ? previous : tableElement.querySelector('.bk-pager-bar button:not(:disabled)') ?? menuButton;
                focus?.focus({ preventScroll: true });
            } : null,
            retryBusy: busyRetry,
            choicesRetry,
        });
        overStage = Boolean(dismissible);
        placeNotice();
    }

    // The announcer reads this out, so it is no live region.
    let refusal = null;
    const who = state => String(state.party?.active?.map(member => member.id));
    /** `told`: the table shows the words among the choices, so no card is added here. */
    function refused(error, said, was, told = false) {
        refusal?.remove();
        if (!error) return;
        const now = error.code === 'stale_seq' && error.body?.state;
        const text = !now ? said : now.advance && now.advance.act === was.advance?.act && who(now) !== who(was)
            ? 'Your party was changed on another device. Check it, then choose again.'
            : 'The story moved on before that press arrived. Choose again.';
        if (told) return text;
        refusal = h('div', { class: 'bk-storyteller-notice bk-press-failed' }, [
            icon('fa-triangle-exclamation', 'bk-storyteller-notice-mark'),
            h('p', { class: 'bk-storyteller-notice-text', text }),
        ]);
        // What was pressed stays in sight.
        const page = choicesBox.closest('.bk-page') ?? choicesBox;
        const room = page.clientHeight;
        noticeHost.append(refusal);
        page.scrollTop += room - page.clientHeight;
        refusal.scrollIntoView?.({ block: 'nearest' });
        return text;
    }

    function renderPartyPips() {
        const view = getView();
        const sheet = view.state?.sheet;
        const tiles = [];
        const pcNow = Number(sheet?.health?.now) || 0;
        const pcMax = Number(sheet?.health?.max) || 0;
        const pcRatio = pcMax > 0 ? Math.max(0, Math.min(100, Math.round((pcNow / pcMax) * 100))) : 100;
        const pcUrl = personaSpriteOf(view, 'neutral');
        const pcName = personaNameOf(view);
        tiles.push({ name: pcName, url: pcUrl, ratio: pcRatio, low: pcMax > 0 && pcNow <= pcMax * 0.25 });
        const rawParty = view.state?.party;
        const members = Array.isArray(rawParty)
            ? rawParty
            : [...(rawParty?.active ?? []), ...(rawParty?.reserve ?? [])];
        for (const member of members.slice(0, 2)) {
            const mNow = Number(member?.health?.now);
            const mMax = Number(member?.health?.max);
            const hasHp = Number.isFinite(mNow) && Number.isFinite(mMax) && mMax > 0;
            const ratio = hasHp ? Math.max(0, Math.min(100, Math.round((mNow / mMax) * 100))) : 100;
            const art = resolveActorArt(view, { ...member, kind: 'member', side: 'party' });
            tiles.push({
                name: String(member?.name || 'Ally'),
                url: art.url,
                monogram: art.monogram,
                ratio,
                low: hasHp && mNow <= mMax * 0.25,
            });
        }
        clear(partyPips);
        for (const tile of tiles) {
            const media = tile.url
                ? (() => {
                    const img = h('img', { class: 'bk-pip-portrait', alt: '', decoding: 'async', draggable: 'false' });
                    setImageSource(img, tile.url);
                    return img;
                })()
                : h('span', { class: 'bk-pip-mono', text: tile.name.slice(0, 2).toUpperCase() });
            const fill = h('span', { class: 'bk-pip-fill' });
            fill.style.width = `${tile.ratio}%`;
            partyPips.append(h('div', {
                class: 'bk-pip-tile',
                role: 'img',
                title: tile.name,
                'aria-label': tile.name,
                dataset: { bkLow: tile.low ? 'true' : 'false' },
            }, [
                media,
                h('span', { class: 'bk-pip-bar' }, [fill]),
            ]));
        }
        const overflow = members.slice(2);
        if (overflow.length > 0) {
            const extraNames = overflow.map(member => String(member?.name || 'Ally')).join(', ');
            partyPips.append(h('span', {
                class: 'bk-pip-more',
                text: `+${overflow.length}`,
                title: `Also travelling (${overflow.length}): ${extraNames}`,
                'aria-label': `${overflow.length} more travelling: ${extraNames}`,
                dataset: { bkPartyOverflow: String(overflow.length) },
            }));
        }
    }

    function showLogPage(id) {
        logPage = id;
        renderLog();
        logTabs.querySelector(`[data-bk-log-tab="${id}"]`)?.focus({ preventScroll: true });
    }

    function renderLog() {
        const view = getView();
        if (!trackersMod) {
            ensureTrackers();
            return;
        }
        const pages = trackersMod.logPages(view);
        if (!pages.some(page => page.id === logPage)) logPage = pages[0]?.id || '';
        journal.hidden = !pages.length;
        const journalTab = tabButtons.find(node => node.dataset.bkTab === 'journal');
        if (journalTab) journalTab.hidden = !pages.length;
        if (!pages.length && getTab() === 'journal') onSetTab('story');
        clear(logTabs);
        logTabs.hidden = pages.length < 2;
        logTabs.append(...pages.map(page => h('button', {
            type: 'button',
            class: 'bk-gm-tab bk-log-tab',
            role: 'tab',
            'aria-selected': String(page.id === logPage),
            'aria-controls': 'bk-log-body',
            dataset: { bkLogTab: page.id },
            onclick: () => showLogPage(page.id),
        }, [icon(page.icon), h('span', { text: page.label })])));
        if (!pages.length) {
            logBody.replaceChildren();
            return;
        }
        logBody.setAttribute('aria-label', pages.find(page => page.id === logPage)?.label || 'Journal');
        if (logPage === 'leads') {
            actions?.ensurePlayStyles?.();
            if (!leads) return ensureLeads();
            leads.update(view, clueLead());
            if (logBody.firstChild !== leads.node || logBody.childNodes.length > 1) logBody.replaceChildren(leads.node);
            return;
        }
        const draw = { notes: trackersMod.notesPanel, cast: trackersMod.castPanel, map: trackersMod.mapPanel }[logPage];
        const drawOpts = logPage === 'cast'
            ? { api, onPriorityChange: () => { void onRefetch(); } }
            : undefined;
        logBody.replaceChildren(...(draw ? [draw(view, drawOpts)] : []));
    }

    let webSearchSaving = false;
    async function changeWebSearch(mode) {
        if (webSearchSaving || typeof api.settings !== 'function' || typeof api.putSettings !== 'function') return;
        webSearchSaving = true;
        try {
            const [{ putSettingsPatch }, current] = await Promise.all([import('../components/settings-patch.js'), api.settings()]);
            await putSettingsPatch(api, current, { webSearch: mode });
            say(mode === 'off' ? 'Web Search turned off for all stories.' : `Web Search set to ${mode === 'always' ? 'Always' : 'Auto'} for all stories.`);
            await onRefetch?.();
        } catch (error) {
            say(error?.message || 'Web Search could not be changed. Try again.');
        } finally {
            webSearchSaving = false;
        }
    }

    function renderSide() {
        const view = getView();
        const previous = [...sheetHolder.childNodes];
        clear(sheetHolder);
        if (inBattle(view.state) && getBattleView()) {
            sheetHolder.append(button('Battle sheet', { iconName: 'fa-hand-fist', className: 'bk-sheet-switch', onclick: () => onShowSheet('battle') }));
        }
        const adventure = Boolean(view.state.adventure);
        const itemsTab = tabButtons.find(node => node.dataset.bkTab === 'items');
        if (itemsTab) itemsTab.hidden = !adventure;
        if (!adventure && getTab() === 'items') onSetTab('story');
        if (adventure && !bag) ensureBag();
        bag?.update(view);
        if (sheetMod) {
            const focused = bag?.node.contains(document.activeElement) ? document.activeElement : null;
            sheetHolder.append(sheetMod.sheetPanel(view, {
                kittyless,
                previous,
                people: true,
                bag: adventure ? bag?.node : null,
                onWebSearchChange: view.state?.status === 'active' ? changeWebSearch : null,
            }));
            if (focused && focused !== document.activeElement) focused.focus({ preventScroll: true });
        } else {
            ensureSheetPanel();
        }
        const avatar = view.state.avatar;
        if (avatar) sheetHolder.append(avatarPanel(avatar, gm));
        if (hasPartyMembers(view.state.party)) {
            if (partyMod) {
                const party = partyMod.partyPanel(view.state.party);
                if (party) sheetHolder.append(party);
            } else {
                ensurePartyPanel();
            }
        }
        renderLog();
    }

    function hasJournalPages() {
        if (!trackersMod) {
            ensureTrackers();
            return true;
        }
        return trackersMod.logPages(getView()).length > 0;
    }

    function syncParkedBanner() {
        if (!parkedBanner || !tableElement) return;
        const view = getView();
        const isParked = Boolean(view.state?.parked);
        parkedBanner.hidden = !isParked;
        tableElement.dataset.bkParked = isParked ? 'true' : 'false';
        clear(parkedBanner);
        if (!isParked) return;
        parkedBanner.append(
            h('span', { class: 'bk-parked-banner-text', text: 'This adventure is waiting while another takes its seat. You can read it here, or resume it to play.' }),
            actions.activateCampaign
                ? button('Resume', {
                    variant: 'primary',
                    iconName: 'fa-play',
                    className: 'bk-parked-resume',
                    onclick: event => actions.activateCampaign({
                        id: view.id,
                        title: view.world?.title || view.title || 'Untitled',
                        seq: view.state.seq,
                        revision: view.save?.revision || 0,
                    }, event.currentTarget),
                })
                : null,
        );
    }

    // The Chatroom's tab (plan 10.2), only while the campaign has it on: a phone's fifth tab, and on desktop,
    // where the sheet stands beside the story without tabs, a two-way switch over that column.
    let roomLoading = null;
    let roomPage = null;
    let roomTabs = null;
    let roomLast = '';
    const rank = last => last.split(':').reduce((turn, rows) => turn * 1000 + Number(rows), 0);
    // The switch beside the story keeps the reader's place in it.
    const swap = id => {
        const scroller = journal.closest('.bk-scroll');
        const top = scroller?.scrollTop;
        onSetTab(id);
        if (top) scroller.scrollTop = top;
    };
    const roomTab = (cls, id, label, name) => h('button', { type: 'button', class: cls, role: 'tab', dataset: { bkTab: id }, onclick: () => (cls === 'bk-tab' ? onSetTab : swap)(id) },
        [icon(name), h('span', { text: label }), id === 'chatroom' ? h('i', { class: 'bk-room-dot', 'aria-hidden': 'true' }) : null]);

    function syncRoom(event) {
        if (isDestroyed()) return;
        const view = getView();
        // Switched on another device: the next view brings the tab, or takes it away.
        if (event && event.enabled !== (view.chatroom?.enabled === true)) return void onRefetch();
        if (!view.chatroom?.enabled || view.state?.status !== 'active') {
            for (const node of roomTabs ?? []) node.remove();
            if (roomTabs) tabButtons.splice(tabButtons.indexOf(roomTabs[0]), 1);
            roomPage?.destroy();
            roomTabs = roomPage = roomLoading = null;
            if (getTab() === 'chatroom') onSetTab('story');
            return;
        }
        const right = journal.parentNode.parentNode;
        if (!roomTabs) {
            const [tab, sheet, room] = [['bk-tab', 'chatroom', 'Chatroom', 'fa-comments'], ['bk-room-tab', 'story', 'Sheet', 'fa-user'], ['bk-room-tab', 'chatroom', 'Chatroom', 'fa-comments']].map(item => roomTab(...item));
            const bar = h('div', { class: 'bk-room-tabs', role: 'tablist', 'aria-label': 'Beside the story' }, [sheet, room]);
            tabButtons[0].parentNode.append(tab);
            right.prepend(bar);
            roomTabs = [tab, sheet, room, bar];
            tabButtons.push(tab);
        }
        const open = getTab() === 'chatroom';
        for (const last of [event?.last, view.chatroom.last]) if (last && rank(last) > rank(roomLast)) roomLast = last;
        let seen = {};
        try {
            seen = JSON.parse(localStorage.getItem('bk-room-seen')) ?? {};
            if (open && roomLast && seen[view.id] !== roomLast) {
                seen[view.id] = roomLast;
                localStorage.setItem('bk-room-seen', JSON.stringify(Object.fromEntries(Object.entries(seen).slice(-40))));
            }
        } catch { /* Without storage the dot simply comes back after a reload. */ }
        const fresh = !open && roomLast !== '' && seen[view.id] !== roomLast;
        for (const node of [roomTabs[0], roomTabs[2]]) {
            node.dataset.bkUnread = fresh;
            node.setAttribute('aria-label', fresh ? 'Chatroom, new posts' : 'Chatroom');
            node.setAttribute('aria-selected', open);
        }
        roomTabs[1].setAttribute('aria-selected', !open);
        roomPage?.setOpen(open);
        if (open && event) void roomPage?.refresh();
        if (!open || roomLoading) return;
        roomLoading = import('./table-chatroom.js').then(async ({ createChatroomPage, loadRoomStyles }) => {
            await loadRoomStyles();
            if (isDestroyed() || !roomTabs) return;
            roomPage = createChatroomPage({ api, campaignId: view.id, getName: () => getView().state?.sheet?.name });
            right.append(roomPage.element);
            roomPage.setOpen(getTab() === 'chatroom');
        }).catch(() => { roomLoading = null; onSetTab('story'); say('The Chatroom could not load. Try again.'); });
    }

    function roomStyle() {
        onSetTab('chatroom');
        void roomLoading?.then(() => roomPage?.focusStyle());
    }

    function syncSaveMenuItems() {
        syncRoom();
        const { saveOnceItem, loadSaveItem, adventureItem, tradeItem, sheetItem, levelsItem, chatOnItem, chatOffItem, chatStyleItem } = menuItems;
        const view = getView();
        const save = view.save || null;
        if (adventureItem) adventureItem.hidden = Boolean(view.state?.adventure) || view.state?.status !== 'active' || !actions.confirm;
        // Shown until taken; a refusal says why when pressed.
        if (sheetItem) sheetItem.hidden = !view.state?.optIns || !('sheet' in view.state.optIns);
        if (levelsItem) levelsItem.hidden = !view.state?.optIns || !('levels' in view.state.optIns);
        const canChat = view.state?.status === 'active' && api.call && actions.confirm;
        if (chatOnItem) chatOnItem.hidden = !canChat || view.chatroom?.enabled === true;
        if (chatOffItem) chatOffItem.hidden = !canChat || !view.chatroom?.enabled;
        if (chatStyleItem) chatStyleItem.hidden = chatOffItem.hidden || document.documentElement.classList.contains('neconyan-simple-mode');
        if (tradeItem) tradeItem.hidden = !view.state?.adventure || Boolean(view.state?.trade) || view.state?.kamige?.trading === false || view.state?.status !== 'active' || !actions.confirm;
        if (saveOnceItem) {
            if (!actions.saveCampaign || !save) {
                saveOnceItem.hidden = true;
            } else {
                saveOnceItem.hidden = false;
                const labelEl = saveOnceItem.querySelector('span');
                if (save.damaged) {
                    if (labelEl) labelEl.textContent = 'Save unavailable';
                    saveOnceItem.disabled = true;
                    saveOnceItem.dataset.bkSaveState = 'damaged';
                } else if (save.used) {
                    if (labelEl) labelEl.textContent = 'Save used';
                    saveOnceItem.disabled = true;
                    saveOnceItem.dataset.bkSaveState = 'used';
                } else {
                    if (labelEl) labelEl.textContent = view.state?.kamige ? 'Save' : 'Save once';
                    saveOnceItem.disabled = !save.canSave || Boolean(view.state?.parked);
                    saveOnceItem.dataset.bkSaveState = save.canSave ? 'ready' : 'not-ready';
                }
            }
        }
        if (loadSaveItem) {
            if (!actions.loadSave || !save?.canLoad) {
                loadSaveItem.hidden = true;
                loadSaveItem.disabled = true;
            } else {
                loadSaveItem.hidden = false;
                loadSaveItem.disabled = false;
                const labelEl = loadSaveItem.querySelector('span');
                if (labelEl) labelEl.textContent = Number.isInteger(save.turn) ? `Load save (Turn ${save.turn})` : 'Load save';
            }
        }
    }

    async function confirmForfeit(intent, words) {
        const view = getView();
        const confirmed = await actions.confirm(words);
        if (!confirmed || isDestroyed()) return;
        await intent(() => api.forfeit(view.id, { seq: view.state.seq, confirm: 'forfeit' }));
    }

    function renderStrip() {
        if (!strip) return;
        const view = getView();
        const state = view.state;
        const limits = state.limits || view.frozen?.limits || {};
        const choosing = state.phase === 'awaiting-choice' || state.phase === 'rerolling';
        clear(strip);
        const winds = Number(state.sheet?.secondWinds);
        const statuses = Array.isArray(state.sheet?.statuses) ? state.sheet.statuses : [];
        const rawParty = state.party;
        const activeParty = Array.isArray(rawParty) ? rawParty : (rawParty?.active ?? []);
        const reserveParty = Array.isArray(rawParty) ? [] : (rawParty?.reserve ?? []);
        strip.append(...[
            compactVitals(state.sheet.health),
            state.kamige ? compactVitals(state.sheet.resolve, true) : null,
            reserveParty.length > 0 ? h('span', {
                class: 'bk-strip-party-more',
                text: `Party ${activeParty.length} +${reserveParty.length}`,
                title: `Fighting: ${activeParty.map(m => m?.name || 'Ally').join(', ')}. At camp: ${reserveParty.map(m => m?.name || 'Ally').join(', ')}.`,
                dataset: { bkWidget: 'party-more', bkPartyCamp: String(reserveParty.length), bkSurface: 'true' },
            }) : null,
            h('span', {
                class: 'bk-strip-clock',
                text: clockLine('Doom', state.clocks?.doom),
                dataset: { bkWidget: 'clocks', bkSurface: clockUrgent(state.clocks?.doom) ? 'true' : 'false' },
            }),
            state.pastTurnCap ? h('span', {
                class: 'bk-strip-turn-cap',
                text: `Past ${limits.turnCap}-turn cap · finale next`,
                dataset: { bkWidget: 'turn-cap', bkSurface: 'true' },
            }) : null,
            Number.isFinite(winds) ? h('span', { class: 'bk-strip-winds', text: `Second Winds ${winds}`, dataset: { bkWidget: 'second-winds' } }) : null,
            statuses.length ? h('span', { class: 'bk-strip-statuses', text: statuses.map(entry => entry?.label || statusLabel(entry?.id)).join(', '), dataset: { bkWidget: 'statuses' } }) : null,
            choosing ? h('span', { class: 'bk-strip-reroll', text: rerollLabel(state.choices, { tier: view.frozen?.tier, rerollsPerTurn: limits.rerollsPerTurn ?? 1 }), dataset: { bkWidget: 'reroll-counter' } }) : null,
        ].filter(Boolean));
    }

    function syncStageFit() {
        if (stageFit) {
            stageFit.refit();
            return;
        }
        stageFitLoading ??= import('../components/stage-fit.js').then(({ createStageFit }) => {
            if (isDestroyed()) return;
            stageFit = createStageFit({ stage, slots: [primaryActorSlot, secondaryActorSlot].filter(Boolean), getArt: () => getView()?.art, onFaces: clearFaces });
            stageFit.refit();
        }).catch(() => {
            stageFitLoading = null;
            for (const slot of [primaryActorSlot, secondaryActorSlot]) delete slot?.dataset.bkFit;
        });
    }

    function syncEmotes(snap) {
        if (emotes) {
            emotes.update(snap);
            return;
        }
        emotesLoading ??= import('../components/emote.js').then(({ createStageEmotes }) => {
            if (isDestroyed()) return;
            actions?.ensurePlayStyles?.();
            emotes = createStageEmotes(bkRoot || document.getElementById('bk-root'));
            emotes.update({ ...snap, isInitial: true });
        }).catch(() => { emotesLoading = null; });
    }

    function syncStageMotion(isHistory = false) {
        const meta = getStageMeta?.();
        if (!meta || !stage) return;
        syncStageFit();
        const view = getView();
        const activePage = meta.story?.querySelector('.bk-page[data-bk-active="true"]') || null;
        const activeCueEl = activePage?.querySelector('.bk-aside-box, .bk-bubble:not(.bk-bubble--context)') || null;
        const pageIndex = activePage?.dataset?.bkPageIndex || '';
        const snap = {
            campaignId: view.id,
            stagePlate,
            stageBg,
            backdropUrl: meta.shownStageBg || '',
            primarySlot: stage.querySelector('.bk-actor-primary'),
            secondarySlot: stage.querySelector('.bk-actor-secondary'),
            primaryActor: meta.lastResolvedActors?.primary || null,
            secondaryActor: meta.lastResolvedActors?.secondary || null,
            cueEl: activeCueEl,
            cueKey: activeCueEl ? `${view.id}:${view.state?.seq || 0}:${pageIndex}` : '',
            choicesEl: choicesBox || null,
            choicesState: view.state,
            isInitial: tableMotionBaseline,
            isHistory: Boolean(isHistory || meta.activePageKind === 'history' || view.state?.status === 'archived'),
            isReplay: Boolean(view.frozen?.origin?.continuedFromSave && tableMotionBaseline),
        };
        syncEmotes(snap);
        if (stageMotion) {
            stageMotion.update(snap);
            tableMotionBaseline = false;
            return;
        }
        stageMotionLoading ??= import('../components/stage-motion.js').then(({ createTableStageMotion }) => {
            if (isDestroyed()) return;
            stageMotion = createTableStageMotion(bkRoot || document.getElementById('bk-root'));
            stageMotion.update({ ...snap, isInitial: true });
            tableMotionBaseline = false;
        }).catch(() => { stageMotionLoading = null; });
    }

    function renderStageProp(prop) {
        shownProp = prop || null;
        if (!stagePropDock || !stage) return;
        if (!prop) {
            stagePropDock.hidden = true;
            clear(stagePropDock);
            delete stagePropDock.dataset.bkPropId;
            stage.dataset.bkHasProp = 'false';
            return;
        }
        stage.dataset.bkHasProp = 'true';
        const mount = (mod) => {
            if (isDestroyed()) return;
            mod.mountStagePropDock({
                root: bkRoot || document.getElementById('bk-root') || tableElement,
                dock: stagePropDock,
                stage,
                prop,
                plain: bkRoot?.dataset.bkProps === 'plain' || bkRoot?.dataset.bkPictureless === 'true',
                dismissedIds: dismissedPropIds,
                onLead: clueLead() ? openLead : null,
            });
        };
        if (stagePropMod) return mount(stagePropMod);
        stagePropLoading ??= import('../components/stage-prop.js').then((mod) => {
            stagePropMod = mod;
            mount(mod);
        }).catch(() => { stagePropLoading = null; });
    }

    function onKey(event) {
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Escape' && menu && !menu.hidden) {
            toggleMenu?.(false);
            menuButton?.focus();
            return;
        }
        if (event.key === 'Escape' && getTab() !== 'story') {
            onSetTab('story');
            return;
        }
        if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
        if (event.target instanceof Element && event.target.closest('[contenteditable="true"]')) return;
        if (document.querySelector('dialog.bk-relog[open]')) return;
        const inWidget = event.target instanceof Element && Boolean(event.target.closest('[role="tablist"], [role="menu"], [role="radiogroup"], dialog[open]'));
        const flow = getFlow?.() || 'pages';
        if (flow === 'pages' && getTab() === 'story' && !inWidget && storyPages) {
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                storyPages.next();
                return;
            }
            if (event.key === 'ArrowLeft') {
                event.preventDefault();
                storyPages.prev();
                return;
            }
            if (event.key === ' ' && !(event.target instanceof HTMLButtonElement) && !(event.target instanceof HTMLAnchorElement)) {
                event.preventDefault();
                storyPages.next();
                return;
            }
        }
        const plaques = choicesBox ? [...choicesBox.querySelectorAll('.bk-plaques .bk-plaque:not([disabled])')] : [];
        if (!plaques.length) return;
        const onChoices = flow !== 'pages' || storyPages?.isOnChoicesPage();
        if (onChoices && /^[1-5]$/.test(event.key) && window.matchMedia('(min-width: 769px)').matches) {
            const target = plaques[Number(event.key) - 1];
            if (target) {
                event.preventDefault();
                target.focus();
                target.click();
            }
            return;
        }
        const index = plaques.indexOf(document.activeElement);
        if (index < 0) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            plaques[(index + step + plaques.length) % plaques.length].focus();
        }
    }

    function workingLabelFor(state, openingPending) {
        if (liveProgress?.label) return liveProgress.label;
        const who = gmName(gm);
        // Written ahead: nobody is asked.
        if (state.kamige?.script === 'ahead' && (openingPending || state.phase === 'narrating' || state.status === 'ending')) return 'The next page is on its way';
        if (openingPending) return `${who} is setting the scene`;
        if (state.phase === 'rerolling') return `${who} is dealing new choices`;
        if (state.status === 'ending' || state.phase === 'ending') return `${who} is writing the epilogue`;
        return `${who} is writing what happens next`;
    }

    function syncWorkingCard() {
        const view = getView();
        const state = view.state;
        const openingPending = Boolean(isOpeningWaiting?.());
        const waiting = openingPending
            || state.phase === 'narrating'
            || state.phase === 'rerolling'
            || state.status === 'ending'
            || state.phase === 'ending';
        if (!waiting) {
            if (workingCard) {
                workingCard.destroy();
                workingCard = null;
            }
            liveProgress = null;
            return null;
        }
        if (!workingModule) {
            if (!workingLoading) {
                workingLoading = import('../components/working.js').then(mod => {
                    workingModule = mod;
                    workingLoading = null;
                    if (!isDestroyed()) onRenderStory?.();
                }).catch(error => {
                    workingLoading = null;
                    console.error('Boxes & Kitties working card:', error);
                });
            }
            const fallback = h('div', { class: 'bk-working', text: workingLabelFor(state, openingPending) });
            if (openingPending) fallback.dataset.bkOpeningPending = 'true';
            return fallback;
        }
        const faceGm = view.frozen?.gm || gm;
        if (!workingCard) {
            workingCard = workingModule.createWorkingCard({
                label: workingLabelFor(state, openingPending),
                gm: faceGm,
                kittyless,
                onTemplate: () => onUseHouseTemplate?.(),
            });
        } else workingCard.setFace(faceGm);
        if (openingPending) workingCard.element.dataset.bkOpeningPending = 'true';
        else delete workingCard.element.dataset.bkOpeningPending;
        if (liveProgress) workingCard.setProgress(liveProgress);
        else workingCard.setLabel(workingLabelFor(state, openingPending));
        return workingCard.element;
    }

    function setProgress(progress) {
        if (isDestroyed()) return;
        liveProgress = progress && typeof progress === 'object' ? progress : null;
        if (workingCard && liveProgress) workingCard.setProgress(liveProgress);
    }

    function setWorkingNotice(message) {
        if (!isDestroyed() && message) workingCard?.setLabel('', message);
    }

    function getLiveProgress() {
        return liveProgress;
    }

    function destroyStageMotion() {
        stageMotion?.destroy();
        emotes?.destroy();
        noticeShape?.disconnect();
        stageFit?.destroy();
        workingCard?.destroy();
        bag?.destroy();
        leads?.destroy();
        roomPage?.destroy();
        workingCard = null;
    }

    return Object.freeze({
        refused,
        renderSide,
        renderStrip,
        renderLog,
        renderPartyPips,
        renderNotice,
        placeNotice,
        syncParkedBanner,
        syncSaveMenuItems,
        syncRoom,
        roomStyle,
        confirmForfeit,
        ensureTrackers,
        hasJournalPages,
        syncStageMotion,
        renderStageProp,
        syncWorkingCard,
        setProgress,
        setWorkingNotice,
        getLiveProgress,
        onKey,
        destroyStageMotion,
        showItem,
        visitShop,
    });
}
