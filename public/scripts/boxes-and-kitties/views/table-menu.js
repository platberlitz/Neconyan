import { button } from '../ui.js';

/**
 * Fills the table's top-right menu the first time it opens. The menu is rare,
 * so its items stay out of the table's first download.
 */
export function fillTableMenu(menu, ctx) {
    const { actions, api, say, snd, menuButton, getView, getComposer, toggleMenu, openStoryLog, forfeit, doSafeLook, refetch } = ctx;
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
    menu.replaceChildren(...[
        actions.studio ? mi('Table Studio', 'fa-palette', 'bk-studio-open', actions.studio) : null,
        actions.assetStudio ? mi('Workshop', 'fa-wand-magic-sparkles', 'bk-asset-studio-open', actions.assetStudio) : null,
        actions.assetStudio ? mi('Persona sprite', 'fa-user-pen', 'bk-menu-persona-sprite', () => actions.assetStudio('pc:neutral')) : null,
        mi('Models & profiles', 'fa-sliders', 'bk-menu-models', () => mp(m => m.openModelsProfiles({ api, onSaved: () => getComposer()?.resetChecks(), say, returnFocus: menuButton }))),
        mi('Create scene art', 'fa-image', '', () => mp(m => m.openSceneArtDialog({ api, campaignId: getView().id, say, returnFocus: menuButton }))),
        actions.artPacks ? mi('Art Packs', 'fa-images', 'bk-art-open', () => actions.artPacks(getView().art?.sceneBgChapter || '')) : null,
        actions.audio ? mi('Sound', 'fa-music', 'bk-sound-open', () => snd(a => a.openPanel(menuButton, { openPacks: () => actions.artPacks?.('credits') }))) : null,
        mi('Story log', 'fa-book', 'bk-relog-menu-open', () => openStoryLog(menuButton)),
        saveOnceItem,
        loadSaveItem,
        actions.safeLook ? mi('Safe look / Reset CSS', 'fa-shield-halved', 'bk-menu-safe-look', doSafeLook) : null,
        mi('Forfeit this campaign', 'fa-flag', 'bk-forfeit', () => forfeit()),
    ].filter(Boolean));
    return { saveOnceItem, loadSaveItem };
}
