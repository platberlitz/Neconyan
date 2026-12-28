// What the opening and every later narration step read about a campaign: its
// terms, world and state, the persona and the invited cast, the Game Master's
// voice with the wardrobe on screen, and the lore and web evidence. A saved
// campaign is read from its folder; a campaign begun only in memory (the
// sample opening of a campaign build) carries its persona and cast with it
// and has no folder, so nothing here writes or needs one.

import { installedChaptersSet, buildWardrobeSnapshot, resolveGmAppearance } from './art/packs.js';
import { readAssetManifest } from './art/store.js';
import { bibleLore } from './builder/notes.js';
import { genreFor } from './content/genres.js';
import { lookKeyFor } from './genres.js';
import { loadLorebookEntries, normalizeLoreConfig, retrieveLoreForScene } from './lore.js';
import { readPersona } from './store/campaign-store.js';
import { readCampaignCast, withWholeCards } from './store/cast.js';
import { bundledStoryBook } from './story-lore.js';
import { gmVoiceFor } from './turn-job.js';
import { normalizeWebSearchMode, searchForScene } from './web-search.js';

/** The campaign's persona: from its folder, or carried by a campaign held in memory. */
export function campaignPersona(loaded) {
    return loaded.dir ? readPersona(loaded.dir) : (loaded.persona ?? null);
}

/** The campaign's frozen invited cast: from its folder, or carried by a campaign held in memory. */
export function campaignCast(loaded) {
    return loaded.dir ? readCampaignCast(loaded.dir) : (loaded.cast ?? null);
}

/**
 * The `loaded` a narration step reads.
 * @param {{dir?: string, campaign: object, state: object, persona?: object|null, cast?: object|null}} loaded
 * @param {object} world
 * @param {{accountSettings: object, directories: object|null|undefined}} account
 */
export async function narrationInputFor(loaded, world, { accountSettings, directories }) {
    const lore = { spokenLinesWakeLore: accountSettings.spokenLinesWakeLore !== false };
    return {
        campaign: loaded.campaign,
        world,
        state: loaded.state,
        persona: campaignPersona(loaded),
        cast: await withWholeCards(campaignCast(loaded), directories),
        accountSettings,
        lore,
    };
}

/** The Game Master's frozen voice with the outfit on screen; a campaign in memory has no art of its own yet. */
export function gmVoiceWithWardrobeFor(loaded, { dataRoot }) {
    const useArtPacks = loaded.state?.table?.useArtPacks !== false;
    const assetsManifest = loaded.dir ? readAssetManifest(loaded.dir) : null;
    const genreKey = lookKeyFor(loaded.campaign?.frozen, loaded.state?.table);
    const appearance = resolveGmAppearance({
        gm: loaded.campaign?.frozen?.gm,
        genreKey,
        table: loaded.state?.table,
        assets: loaded.state?.assets,
        assetsManifest,
        campaignId: loaded.campaign?.id ?? null,
        installedChapters: installedChaptersSet(dataRoot),
        useArtPacks,
    });
    return gmVoiceFor(loaded.campaign, null, { wardrobe: buildWardrobeSnapshot(appearance) });
}

/**
 * The lore and web evidence one narration step may carry, or null when the
 * campaign attached neither.
 * @param {{directories: object|null, webSearchMode?: string}} account
 */
export function evidenceResolverFor(loaded, world, { directories, webSearchMode: accountWebSearchMode } = {}) {
    // A campaign build's Bible joins lore retrieval as entries of its own (builder/notes.js).
    const bible = loaded.campaign.bible?.length ? loaded.campaign.bible : null;
    const scenario = loaded.campaign.frozen?.scenario;
    const storyBook = bundledStoryBook(scenario?.id) ?? bundledStoryBook(scenario?.basedOn);
    const loreConfig = normalizeLoreConfig(loaded.campaign.frozen?.lore) ?? (bible || storyBook ? { books: [], pathfinder: false } : null);
    const webSearchMode = normalizeWebSearchMode(accountWebSearchMode ?? loaded.campaign.frozen?.webSearch);
    if (!loreConfig && webSearchMode === 'off') return null;
    if (!directories && !bible && !storyBook) return null;
    const persona = campaignPersona(loaded);
    const genreLabel = genreFor(loaded.campaign.frozen?.genre)?.label ?? '';
    return async ({ step, state, ctx, scanText, limits, decision, signal }) => {
        const evidence = {};
        let loreHits = [];
        let webSources = [];

        if (loreConfig) {
            const load = books => loadLorebookEntries(directories, books, storyBook);
            const fullConfig = storyBook && !loreConfig.books.includes(storyBook.name)
                ? { ...loreConfig, books: [...loreConfig.books, storyBook.name] }
                : loreConfig;
            const withBible = bible ? await bibleLore(bible, fullConfig, () => load(loreConfig.books)) : null;
            const loreResult = await retrieveLoreForScene({
                directories,
                loreConfig: withBible?.loreConfig ?? fullConfig,
                preloaded: withBible?.preloaded ?? (storyBook ? await load(loreConfig.books) : null),
                scanText,
                personaDescription: [persona?.description || persona?.card?.text, persona?.campaignNotes, ...(persona?.notes ?? []).map(note => note?.description)].filter(Boolean).join('\n'),
                limits: limits ?? ctx?.limits ?? null,
                decision,
                signal,
            });
            if (loreResult.entries.length) evidence.lore = loreResult.entries;
            loreHits = loreResult.hits;
        }

        if (webSearchMode !== 'off' && directories) {
            const currentTurn = state?.turns?.at(-1) ?? null;
            const privateTexts = [
                persona?.card?.text,
                persona?.description,
                ...(persona?.notes ?? []).map(note => note?.description),
                ...(persona?.notes ?? []).map(note => note?.name),
                persona?.campaignNotes,
                ...(loaded.campaign.keepsakes ?? []).flatMap(item => [item?.name, item?.about]),
            ].filter(Boolean);
            const webResult = await searchForScene({
                mode: webSearchMode,
                step,
                directories,
                genre: genreLabel,
                sceneTitle: ctx?.scene?.title ?? state?.scene?.title ?? '',
                location: ctx?.scene?.location ?? state?.scene?.location ?? '',
                chosenLabel: ctx?.turn?.chosenLabel ?? currentTurn?.chosen?.label ?? '',
                spoken: ctx?.spoken?.text ?? currentTurn?.spoken?.text ?? '',
                world: world?.public ?? null,
                persona: persona ? { name: persona.name, title: persona.title, description: persona.description } : null,
                privateTexts,
                decision,
                signal,
            });
            if (webResult.entries.length) evidence.web = webResult.entries;
            webSources = webResult.sources;
        }

        return {
            evidence: Object.keys(evidence).length ? evidence : null,
            loreHits,
            webSources,
        };
    };
}
