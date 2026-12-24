import crypto from 'node:crypto';
import path from 'node:path';

export const FEATURE_FOLDER = 'boxes-and-kitties';
export const ID_PATTERN = /^[a-z2-7]{20}$/;
export const BUNDLED_ID_PATTERN = /^[a-z0-9-]{3,48}$/;

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export class StoreError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message || code);
        this.name = 'StoreError';
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

export function newId() {
    const bytes = crypto.randomBytes(13);
    let bits = 0;
    let value = 0;
    let out = '';
    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5 && out.length < 20) {
            out += BASE32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
        value &= (1 << bits) - 1;
    }
    return out;
}

export function isCampaignId(id) {
    return typeof id === 'string' && ID_PATTERN.test(id);
}

// A Chatroom style of the player's own, as rooms, feeds and builds name it.
export const CUSTOM_STYLE_PREFIX = 'custom:';

export function isCustomStyleId(id) {
    return typeof id === 'string' && id.startsWith(CUSTOM_STYLE_PREFIX) && ID_PATTERN.test(id.slice(CUSTOM_STYLE_PREFIX.length));
}

export function isBundledId(id) {
    return typeof id === 'string' && BUNDLED_ID_PATTERN.test(id);
}

export function assertCampaignId(id) {
    if (!isCampaignId(id)) {
        throw new StoreError(400, 'bad_id', 'That id is not valid.');
    }
    return id;
}

export function assertBundledId(id) {
    if (!isBundledId(id)) {
        throw new StoreError(400, 'bad_id', 'That id is not valid.');
    }
    return id;
}

export function isInside(parent, child) {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return relative === '' || (!!relative && !relative.startsWith('..') && !path.isAbsolute(relative));
}

export function assertInside(parent, child) {
    if (!isInside(parent, child)) {
        throw new StoreError(400, 'bad_id', 'That path is outside the Boxes & Kitties folder.');
    }
    return child;
}

export function featureRoot(accountRoot) {
    if (typeof accountRoot !== 'string' || !accountRoot) {
        throw new StoreError(401, 'no_account', 'Sign in to play Boxes & Kitties.');
    }
    return path.join(path.resolve(accountRoot), FEATURE_FOLDER);
}

function inside(root, ...parts) {
    return assertInside(root, path.join(root, ...parts));
}

export function registerPath(root) {
    return inside(root, 'register.json');
}

export function settingsPath(root) {
    return inside(root, 'settings.json');
}

// The account's own Chatroom styles and changed platform prompts.
export function chatroomStylesPath(root) {
    return inside(root, 'chatroom-styles.json');
}

// Account-level sprite Library shared by every campaign (Workshop).
export function libraryDir(root) {
    return inside(root, 'library');
}

// Account audio Library: uploaded and AI-made sounds that campaigns refer to by id.
export function audioLibraryDir(root) {
    return inside(root, 'audio-library');
}

export function audioPreviewsDir(root) {
    return inside(root, 'runtime', 'audio-previews');
}

export function campaignsDir(root) {
    return inside(root, 'campaigns');
}

export function archiveRoot(root) {
    return inside(root, 'archive');
}

export function campaignDir(root, id) {
    return inside(root, 'campaigns', assertCampaignId(id));
}

export function archiveDir(root, id) {
    return inside(root, 'archive', assertCampaignId(id));
}

export function divergedDir(root, id, suffix) {
    assertCampaignId(id);
    if (!/^[a-z0-9-]{1,40}$/.test(String(suffix))) {
        throw new StoreError(400, 'bad_id', 'That id is not valid.');
    }
    return inside(root, 'archive', `${id}-diverged-${suffix}`);
}

export function draftDir(root, id) {
    return inside(root, 'drafts', assertCampaignId(id));
}

export function userScenariosDir(root) {
    return inside(root, 'scenarios');
}

export function userScenarioPath(root, id) {
    return inside(root, 'scenarios', `${assertCampaignId(id)}.json`);
}

// Campaign builds: builds/<id>/build.json, versions/<n>.json and a world.json cache.
export function buildsDir(root) {
    return inside(root, 'builds');
}

export function buildDir(root, id) {
    return inside(root, 'builds', assertCampaignId(id));
}

export function buildPath(root, id) {
    return inside(root, 'builds', assertCampaignId(id), 'build.json');
}

export function buildVersionsDir(root, id) {
    return inside(root, 'builds', assertCampaignId(id), 'versions');
}

export function buildVersionPath(root, id, n) {
    if (!Number.isInteger(n) || n < 1 || n > 999999) {
        throw new StoreError(400, 'bad_version', 'That version number is not valid.');
    }
    return inside(root, 'builds', assertCampaignId(id), 'versions', `${n}.json`);
}

export function buildWorldPath(root, id) {
    return inside(root, 'builds', assertCampaignId(id), 'world.json');
}

export function notesDir(root) {
    return inside(root, 'notes');
}

export function notePath(root, id) {
    return inside(root, 'notes', `${assertCampaignId(id)}.json`);
}

export function uiProfilesDir(root) {
    return inside(root, 'ui-profiles');
}

export function uiProfilePath(root, id) {
    return inside(root, 'ui-profiles', `${assertCampaignId(id)}.json`);
}

export function appearanceDir(root, familyId) {
    return inside(root, 'appearance', assertCampaignId(familyId));
}

export function campaignLookPath(root, familyId) {
    return inside(root, 'appearance', assertCampaignId(familyId), 'look.json');
}

export function campaignColoursPath(root, familyId) {
    return inside(root, 'appearance', assertCampaignId(familyId), 'colours.json');
}

export function campaignAudioPath(root, familyId) {
    return inside(root, 'appearance', assertCampaignId(familyId), 'audio.json');
}

export function campaignVoicesPath(root, familyId) {
    return inside(root, 'appearance', assertCampaignId(familyId), 'voices.json');
}

// Account voice choices: service, Voices mode and per-speaker voices.
export function voicesPath(root) {
    return inside(root, 'voices.json');
}

export function recentPersonaPath(root) {
    return inside(root, 'recent-persona.json');
}

export function runtimeDir(root) {
    return inside(root, 'runtime');
}

export function checkpointsDir(root) {
    return inside(root, 'runtime', 'checkpoints');
}

export function checkpointPath(root, id) {
    return inside(root, 'runtime', 'checkpoints', `${assertCampaignId(id)}.json`);
}

export function deletionsDir(root) {
    return inside(root, 'runtime', 'deletions');
}

export function deletionIntentPath(root, id) {
    return inside(root, 'runtime', 'deletions', `${assertCampaignId(id)}.json`);
}

export function deletionQuarantineDir(root, id) {
    return inside(root, 'runtime', 'deletions', `${assertCampaignId(id)}.quarantine`);
}

export function savesRoot(root) {
    return inside(root, 'saves');
}

export function familyDir(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId));
}

export function familyRecordPath(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'family.json');
}

export function familySlotDir(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'slot');
}

export function familySlotManifestPath(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'slot', 'manifest.json');
}

export function familyDrawsPath(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'draws.json');
}

export function saveIntentsDir(root) {
    return inside(root, 'runtime', 'saves');
}

export function saveIntentPath(root, familyId) {
    return inside(root, 'runtime', 'saves', `${assertCampaignId(familyId)}.json`);
}

export function loadIntentsDir(root) {
    return inside(root, 'runtime', 'loads');
}

export function loadIntentPath(root, familyId) {
    return inside(root, 'runtime', 'loads', `${assertCampaignId(familyId)}.json`);
}

export function restartReceiptsDir(root) {
    return inside(root, 'runtime', 'restarts');
}

// One receipt per restart request, named by a hash so any request id is a safe file name.
export function restartReceiptPath(root, requestId) {
    if (typeof requestId !== 'string' || !requestId) {
        throw new StoreError(400, 'bad_request_id', 'That request id is not valid.');
    }
    const name = crypto.createHash('sha256').update(requestId).digest('hex');
    return inside(root, 'runtime', 'restarts', `${name}.json`);
}

export function castSelectionsDir(root) {
    return inside(root, 'runtime', 'cast-selections');
}

export function castSelectionPath(root, id) {
    return inside(root, 'runtime', 'cast-selections', `${assertCampaignId(id)}.json`);
}

export function campaignAsset(dir, name) {
    if (!/^[a-z0-9-]{1,40}\.(webp|png|jpe?g)$/.test(String(name))) {
        throw new StoreError(400, 'bad_id', 'That picture name is not valid.');
    }
    return assertInside(dir, path.join(dir, 'assets', name));
}

export function campaignFile(dir, name) {
    if (!/^[a-z0-9-]{1,40}\.(json|jsonl)$/.test(name)) {
        throw new StoreError(400, 'bad_id', 'That file name is not valid.');
    }
    return assertInside(dir, path.join(dir, name));
}

export function sharedCacheDir(dataRoot = globalThis.DATA_ROOT) {
    if (typeof dataRoot !== 'string' || !dataRoot) {
        throw new StoreError(500, 'no_data_root', 'The data folder is not set.');
    }
    return path.join(path.resolve(dataRoot), '_cache', FEATURE_FOLDER);
}

/** The save slots of a kamige: an index and a folder for each save. */
export function kamigeSlotsDir(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'slots');
}

/** Runs set aside by a load, hidden from the Hall until what was read in them is kept. */
export function kamigeHeldDir(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'held');
}

/** The first run of a telling, kept after a load so that Play again can start from its beginning. */
export function kamigeBeginningDir(root, familyId) {
    return inside(root, 'saves', assertCampaignId(familyId), 'beginning');
}

export function kamigeLoadsDir(root) {
    return inside(root, 'runtime', 'kamige-loads');
}

/** One load under way: what was asked, and its own copy of the save. */
export function kamigeLoadDir(root, familyId) {
    return inside(root, 'runtime', 'kamige-loads', assertCampaignId(familyId));
}

/** What one account has read of one kamige, over all its tellings. */
export function readRecordPath(root, kamigeId) {
    return path.join(kamigeRecordDir(root, kamigeId), 'read.json');
}

/** What earlier tellings of a kamige left, outside its runs too. */
export function carryPath(root, kamigeId) {
    return path.join(kamigeRecordDir(root, kamigeId), 'carry.json');
}

/** The special moments kept for the Album. */
export function albumDir(root, kamigeId) {
    return path.join(kamigeRecordDir(root, kamigeId), 'album');
}

export function kamigeRecordsDir(root) {
    return inside(root, 'kamige');
}

function kamigeRecordDir(root, kamigeId) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(kamigeId)) || ['__proto__', 'constructor', 'prototype'].includes(kamigeId)) {
        throw new StoreError(400, 'bad_id', 'That kamige is not known.');
    }
    return inside(root, 'kamige', String(kamigeId));
}
