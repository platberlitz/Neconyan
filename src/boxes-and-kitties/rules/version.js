// The rules version a campaign freezes when it begins: the version label and
// a hash of every table it plays by.

import { canonicalJson, sha256Hex } from './canonical.js';
import { RULES_VERSION } from './constants.js';
import { RULES_TABLES } from './tables/v1.js';

export { RULES_VERSION };

export const RULES_HASH = sha256Hex(canonicalJson(RULES_TABLES));

export function rulesTerms() {
    return { rulesVersion: RULES_VERSION, rulesHash: RULES_HASH };
}
