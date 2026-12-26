// A bundled kamige kept in an account folder and played card by card, with no model.
import { kamigeBeginEvents } from '../src/boxes-and-kitties/rules/kamige.js';
import { applyPreview } from '../src/boxes-and-kitties/rules/preview.js';
import { puzzleAuthorEvents } from '../src/boxes-and-kitties/rules/puzzles.js';
import * as tm from '../src/boxes-and-kitties/rules/turn-machine.js';
import { adventureTerms } from '../src/boxes-and-kitties/rules/version.js';
import { commitEvents, loadCampaign, readWorld } from '../src/boxes-and-kitties/store/campaign-store.js';
import { campaignSeed } from '../src/boxes-and-kitties/store/secret.js';
import { worldOf } from './boxes-and-kitties-kamige-reader.js';
import { AT, newCampaign } from './boxes-and-kitties-store-fixture.js';

/** A stored run, ready for `press`, `nextChapter` and `playKamige`. */
export function openRun({ root, shadowDir }, id) {
    const { dir, campaign, state } = loadCampaign(root, id);
    const world = readWorld(dir);
    const game = { campaignId: id, seed: campaignSeed(dir), tierId: state.tierId, lengthId: state.lengthId, signatureId: 'none', genreId: campaign.frozen.genre, world, at: AT };
    return { id, dir, campaign, world, game, state, step: (from, events) => commitEvents(root, id, from, events, { at: AT, campaign, shadowDir }) };
}

export function beginStored(account, story, { tierId = 'housecat', world = worldOf(story) } = {}) {
    const { id } = newCampaign(account.root, { world, tierId, lengthId: story === 'kneading-you' ? 'standard' : 'short', shadowDir: account.shadowDir, title: world.public.title });
    const run = openRun(account, id);
    const enabled = [{ type: 'adventure.enabled', turn: 0, data: { ...adventureTerms(), source: 'begin' } }];
    enabled.push(...kamigeBeginEvents(applyPreview(run.state, enabled, AT), run.game));
    enabled.push(...puzzleAuthorEvents(applyPreview(run.state, enabled, AT), run.game));
    run.state = run.step(run.state, enabled);
    run.state = run.step(run.state, tm.openingEvents(run.state, run.game));
    return run;
}
