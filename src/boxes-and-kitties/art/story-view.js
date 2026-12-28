import { ownLook } from '../genres.js';
import { isChapterInstalled, resolveArtAsset } from './packs.js';
import { uprightUrlFor } from './manifest.js';
import { currentStoryCg, endingStoryCg, seenStoryCgs, storyChapterId, storyIdOf } from './story-art.js';

/** The bundled story whose pictures this game may show now, or null. */
function drawnStory(campaign, state, dataRoot) {
    const storyId = storyIdOf(campaign);
    if (!storyId || !dataRoot || state?.table?.useArtPacks === false || ownLook(campaign?.frozen, state?.table)) return null;
    return isChapterInstalled(storyChapterId(storyId), dataRoot) ? storyId : null;
}

/** The story pictures a game has reached, or none while its pack is missing or switched off. */
export function storyMoments(campaign, state, dataRoot) {
    const storyId = drawnStory(campaign, state, dataRoot);
    return storyId ? seenStoryCgs(state, storyId, campaign.frozen.storyGenders) : [];
}

const pictureOf = (campaignId, cg) => {
    const url = `/api/boxes-and-kitties/campaigns/${campaignId}/story/${cg.id}`;
    return { id: cg.id, caption: cg.caption, alt: cg.alt, url, uprightUrl: uprightUrlFor(cg.assetId ?? cg.id) ? `${url}?variant=phone-portrait` : null };
};

/** What the Chronicle lists for one game, live or finished. */
export const storyPictureList = (id, campaign, state, dataRoot) => storyMoments(campaign, state, dataRoot).map(cg => pictureOf(id, cg));

/** The story picture for what is happening now, in the form of a special moment. */
export function storyMomentView(id, campaign, state, dataRoot) {
    const storyId = drawnStory(campaign, state, dataRoot);
    const cg = storyId ? currentStoryCg(state, storyId, campaign.frozen.storyGenders) : null;
    if (!cg) return null;
    const { id: key, ...picture } = pictureOf(id, cg);
    return { key, kind: 'story', turn: state.turn ?? 0, status: 'ready', ...picture, ...(state.mode === 'battle' ? { battle: true } : {}) };
}

/** The picture an ending is told with, in place of the shared plate. */
export function storyEndingArt(id, campaign, state, dataRoot) {
    const storyId = drawnStory(campaign, state, dataRoot);
    const cg = storyId ? endingStoryCg(state, storyId, campaign.frozen.storyGenders) : null;
    if (!cg) return null;
    const picture = pictureOf(id, cg);
    return { plateUrl: picture.url, plateUprightUrl: picture.uprightUrl, plateAlt: picture.alt };
}

/** The file of a story picture this save has reached. Unknown and unreached ones look the same: null. */
export function openStoryPicture(campaign, state, pictureId, { variant, dataRoot }) {
    const cg = seenStoryCgs(state, storyIdOf(campaign), campaign?.frozen?.storyGenders).find(entry => entry.id === pictureId);
    return cg ? resolveArtAsset(cg.assetId ?? cg.id, { variant, dataRoot, storyPicture: true }) : null;
}
