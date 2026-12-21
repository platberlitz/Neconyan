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
    const mp = fn => import('../components/models-profiles.js').then(fn);
    const saveOnceItem = mi('Save once', 'fa-floppy-disk', 'bk-menu-save-once', async e => {
        const view = getView();
        if (!actions.saveCampaign || !view.save?.canSave) return;
        const out = await actions.saveCampaign(view, e.currentTarget);
        if (out?.saved) { say('Save recorded. You can load it any time, even after the adventure ends.'); await refetch(); }
    });
    const loadSaveItem = mi('Load save', 'fa-rotate-left', 'bk-menu-load-save', e => {
        const view = getView();
        if (actions.loadSave && view.save?.canLoad) actions.loadSave({ id: view.id, title: view.world?.title || view.title || 'Untitled', tier: view.frozen?.tier, save: view.save, isEnded: false }, e.currentTarget);
    });
    const adventureItem = mi('Turn on adventure rules', 'fa-box-open', 'bk-menu-adventure', async () => {
        const view = getView();
        if (view.state?.adventure || !actions.confirm) return;
        const ok = await actions.confirm({
            title: 'Turn on adventure rules?',
            text: 'Items can then be used any time, free of a turn, and some give an Edge on your next roll. This is one way: the campaign keeps these rules, and going back to an older version of the app afterwards is not supported.',
            ok: 'Turn on',
        });
        if (!ok) return;
        try {
            const { adventureOn, requestId } = await import('../api-play.js');
            await adventureOn(api, view.id, { seq: getView().state.seq, requestId: requestId() });
            say('Adventure rules are on. Your items are in the Items tab.');
        } catch (error) {
            say(error?.message || 'The adventure rules could not be turned on. Try again.');
        }
        await refetch();
    });
    const tradeItem = mi('Turn on shops and trading', 'fa-scale-balanced', 'bk-menu-trade', async () => {
        const view = getView();
        if (!view.state?.adventure || view.state?.trade || !actions.confirm) return;
        const ok = await actions.confirm({
            title: 'Turn on shops and trading?',
            text: 'You get a small purse of coins, shops open as the story reaches them, and friends may share things with you. When your bag is full, new finds wait until you make room. This is one way, and going back to an older version of the app afterwards is not supported.',
            ok: 'Turn on',
        });
        if (!ok) return;
        try {
            const { tradingOn, requestId } = await import('../api-play.js');
            await tradingOn(api, view.id, { seq: getView().state.seq, requestId: requestId() });
            say('Shops and trading are on. Your purse is in the Items tab.');
        } catch (error) {
            say(error?.message || 'Shops and trading could not be turned on. Try again.');
        }
        await refetch();
    });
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
        api.call ? keepItem : null,
        actions.safeLook ? mi('Safe look / Reset CSS', 'fa-shield-halved', 'bk-menu-safe-look', doSafeLook) : null,
        mi('Forfeit this campaign', 'fa-flag', 'bk-forfeit', () => forfeit()),
    ].filter(Boolean));
    return { saveOnceItem, loadSaveItem, adventureItem, tradeItem };
}
