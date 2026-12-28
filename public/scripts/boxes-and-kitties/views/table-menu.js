import { button } from '../ui.js';

/**
 * Fills the table's top-right menu the first time it opens. The menu is rare,
 * so its items stay out of the table's first download.
 */
export function fillTableMenu(menu, ctx) {
    const { actions, api, say, snd, menuButton, getView, onViewUpdate, onSaved, toggleMenu, openStoryLog, forfeit, doSafeLook, refetch } = ctx;
    const mi = (label, iconName, cls, onclick) => button(label, {
        iconName,
        className: cls ? `bk-menu-item ${cls}` : 'bk-menu-item',
        role: 'menuitem',
        onclick: event => { toggleMenu(false); onclick(event); },
    });
    const kamige = Boolean(getView().state?.kamige);
    const mp = fn => import('../components/models-profiles.js').then(fn);
    const saveOnceItem = mi(kamige ? 'Save' : 'Save once', 'fa-floppy-disk', 'bk-menu-save-once', async e => {
        const view = getView();
        if (!actions.saveCampaign || !view.save?.canSave) return;
        const out = await actions.saveCampaign(view, e.currentTarget);
        if (!out?.saved) return;
        // A kamige's own list has already said so.
        if (!kamige) say('Save recorded. You can load it any time, even after the adventure ends.');
        await refetch();
    });
    const loadSaveItem = mi('Load save', 'fa-rotate-left', 'bk-menu-load-save', e => {
        const view = getView();
        if (actions.loadSave && view.save?.canLoad) actions.loadSave({ id: view.id, title: view.world?.title || view.title || 'Untitled', tier: view.frozen?.tier, save: view.save, isEnded: false }, e.currentTarget);
    });
    // One-way upgrades; a refused one says why (8.9, 9.9).
    const upgrade = (label, iconName, cls, { title, text, ok = 'Turn on', send, done, failed, refusal, skip }) => mi(label, iconName, cls, async () => {
        const view = getView();
        if (skip?.(view) || !actions.confirm) return;
        const reason = refusal?.(view);
        if (reason) {
            await actions.confirm({ title: `${label}?`, text: reason, cancel: false });
            return;
        }
        if (!await actions.confirm({ title, text, ok })) return;
        try {
            await send(await import('../api-play.js'), view);
            say(done);
        } catch (error) {
            say(error?.message || failed);
            if (refusal && error?.message) await actions.confirm({ title: `${label}?`, text: error.message, cancel: false });
        }
        await refetch();
    });
    const adventureItem = upgrade('Turn on adventure rules', 'fa-box-open', 'bk-menu-adventure', {
        skip: view => view.state?.adventure,
        title: 'Turn on adventure rules?',
        text: 'Items can then be used any time, free of a turn, and some give an Edge on your next roll. This is one way: the campaign keeps these rules, and going back to an older version of the app afterwards is not supported.',
        send: (play, view) => play.adventureOn(api, view.id, { seq: getView().state.seq, requestId: play.requestId() }),
        done: 'Adventure rules are on. Your items are in the Items tab.',
        failed: 'The adventure rules could not be turned on. Try again.',
    });
    const tradeItem = upgrade('Turn on shops and trading', 'fa-scale-balanced', 'bk-menu-trade', {
        skip: view => !view.state?.adventure || view.state?.trade,
        title: 'Turn on shops and trading?',
        text: 'You get a small purse of coins, shops open as the story reaches them, and friends may share things with you. When your bag is full, new finds wait until you make room. This is one way, and going back to an older version of the app afterwards is not supported.',
        send: (play, view) => play.tradingOn(api, view.id, { seq: getView().state.seq, requestId: play.requestId() }),
        done: 'Shops and trading are on. Your purse is in the Items tab.',
        failed: 'Shops and trading could not be turned on. Try again.',
    });
    const optInItem = (kind, label, iconName, title, text, done) => upgrade(label, iconName, `bk-menu-opt-in-${kind}`, {
        title, text, ok: label.startsWith('Add') ? 'Add them' : 'Turn on', done, failed: 'That could not be done. Try again.',
        refusal: view => view.state?.optIns?.[kind],
        send: (play, view) => api.call('POST', `/campaigns/${view.id}/opt-in`, { seq: getView().state.seq, requestId: play.requestId(), kind }),
    });
    const sheetItem = optInItem('sheet', 'Add traits, perks and weaknesses', 'fa-id-card', 'Add traits, perks and weaknesses?',
        'You gain those of the archetype closest to you. They balance, so you are no stronger, and attributes and skills stay as they are. This is one way.',
        'Added to your sheet.');
    const levelsItem = optInItem('levels', 'Turn on levelling', 'fa-arrow-up', 'Turn on levelling?',
        'You start at level 1; nothing is awarded for what already happened. This is one way.',
        'Levelling is on.');
    // Global across active stories (both ways); updates account settings with revision check.
    const chatroomItem = on => mi(on ? 'Turn on the Chatroom' : 'Turn off the Chatroom', 'fa-comments', `bk-menu-chatroom-${on ? 'on' : 'off'}`, async () => {
        if (on && !await actions.confirm({
            title: 'Turn on the Chatroom?',
            text: 'The people of your stories react to each turn once it is told. This applies to all active Boxes & Kitties stories, adds one more model call a turn, and nothing they say changes the story. You can turn it off again at any time.',
            ok: 'Turn on',
        })) return;
        try {
            if (typeof api.settings === 'function' && typeof api.putSettings === 'function') {
                const [{ putSettingsPatch }, current] = await Promise.all([import('../components/settings-patch.js'), api.settings()]);
                await putSettingsPatch(api, current, { chatroomEnabled: on });
            } else {
                const path = `/campaigns/${getView().id}/chatroom`;
                const { revision } = await api.call('GET', path);
                await api.call('PUT', path, { revision, enabled: on });
            }
            say(on ? 'The Chatroom is on for your active stories. It starts with your next turn.' : 'The Chatroom is off for your active stories. What was said is kept.');
        } catch (error) {
            say(error?.message || 'The Chatroom could not be changed. Try again.');
        }
        await refetch();
    });
    const chatOnItem = chatroomItem(true);
    const chatOffItem = chatroomItem(false);
    const chatStyleItem = mi('Chatroom style', 'fa-palette', 'bk-menu-chatroom-style', () => ctx.roomStyle?.());
    // A running campaign is kept sealed, and only its beginning: never its progress or its save (plan 2.7).
    const keepItem = mi('Keep as a build', 'fa-cubes-stacked', 'bk-menu-keep-build', async () => {
        try {
            const kept = await api.call('POST', `/builds/from-campaign/${getView().id}`, {});
            say(['Kept its beginning as a sealed build. Find it in Mine.', ...(kept?.notices ?? [])].join(' '));
        } catch (error) {
            say(error?.message || 'This campaign could not be kept as a build. Try again.');
        }
    });
    menu.replaceChildren(...[
        actions.studio ? mi('Table Studio', 'fa-palette', 'bk-studio-open', actions.studio) : null,
        actions.assetStudio ? mi('Workshop', 'fa-wand-magic-sparkles', 'bk-asset-studio-open', actions.assetStudio) : null,
        actions.assetStudio ? mi('Persona sprite', 'fa-user-pen', 'bk-menu-persona-sprite', () => actions.assetStudio('pc:neutral')) : null,
        mi('Models & profiles', 'fa-sliders', 'bk-menu-models', () => mp(m => m.openModelsProfiles({ api, getView, onViewUpdate, onSaved, say, returnFocus: menuButton }))),
        mi('Create scene art', 'fa-image', '', () => mp(m => m.openSceneArtDialog({ api, campaignId: getView().id, say, returnFocus: menuButton }))),
        actions.artPacks ? mi('Art Packs', 'fa-images', 'bk-art-open', () => actions.artPacks(getView().art?.sceneBgChapter || '')) : null,
        actions.audio ? mi('Sound', 'fa-music', 'bk-sound-open', () => snd(a => a.openPanel(menuButton, { openPacks: () => actions.artPacks?.('credits') }))) : null,
        mi('Story log', 'fa-book', 'bk-relog-menu-open', () => openStoryLog(menuButton)),
        saveOnceItem,
        loadSaveItem,
        adventureItem,
        tradeItem,
        sheetItem,
        levelsItem,
        chatOnItem,
        chatOffItem,
        chatStyleItem,
        !kamige && api.call ? keepItem : null,
        actions.safeLook ? mi('Safe look / Reset CSS', 'fa-shield-halved', 'bk-menu-safe-look', doSafeLook) : null,
        mi(kamige ? 'Give up this kamige' : 'Forfeit this campaign', 'fa-flag', 'bk-forfeit', () => forfeit(kamige
            ? { title: 'Give up this kamige?', text: 'This telling ends here and goes to the Hall of Records. Your saves stay, so you can load one afterwards and carry on from there. What you\'ve learned comes with you into the next telling.', ok: 'Give up' }
            : { title: 'Forfeit this campaign?', text: 'The story ends here and goes to the Hall of Records. This cannot be rewound, and this ending is permanent. Play again only starts a separate copy.', ok: 'Forfeit' })),
    ].filter(Boolean));
    return { saveOnceItem, loadSaveItem, adventureItem, tradeItem, sheetItem, levelsItem, chatOnItem, chatOffItem, chatStyleItem };
}
