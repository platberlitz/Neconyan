/**
 * Pure display formatting shared by the browser and detail views.
 * Machine values stay unchanged; only their user-facing labels live here.
 */

import { formatInterfaceCount, formatLocaleSlots } from '../../../../localization-format.js';
import { uiText } from '../../../../ui-text.js';

const NUMBER_FORMAT = new Intl.NumberFormat();

/** The host's t`` when Neconyan provides one (version values stay as written); otherwise the English text, as before. */
export function hostT(strings, ...values) {
    const translate = globalThis.SillyTavern?.getContext?.()?.t;
    if (typeof translate === 'function') return translate(strings, ...values);
    return strings.reduce((text, part, index) => text + part + (index < values.length ? values[index] : ''), '');
}

/** The host's translate() when Neconyan provides one; otherwise the English text. Takes captions hostT cannot: those that start with a slot, or have a scoped key. */
export function translate(text, key) {
    const hostTranslate = globalThis.SillyTavern?.getContext?.()?.translate;
    return typeof hostTranslate === 'function' ? hostTranslate(text, key) : text;
}

/** A card's own name, or the app's word for a card without one. */
export function cardName(card) {
    return card?.name || translate('Untitled');
}

export const SORT_LABELS = Object.freeze({
    latest: 'Latest',
    curated: 'Curated',
    downloads: 'Most downloaded',
    favorites: 'Most favorited',
    views: 'Most viewed',
    random: 'Random',
    default: 'Source default',
    download_count: 'Most downloaded',
    star_count: 'Most starred',
    n_favorites: 'Most favorited',
    rating: 'Highest rated',
    trending: 'Trending',
    trending_downloads: 'Trending downloads',
    created_at: 'Newest',
    last_activity_at: 'Recently active',
    newcomer: 'Newcomers',
    n_tokens: 'Most tokens',
    name: 'Name',
    approved_at: 'Recently approved',
    stars: 'Most starred',
    chatCount: 'Most chats',
    createdAt: 'Newest',
    updatedAt: 'Recently updated',
    token_count: 'Most tokens',
    display_name: 'Name',
    recommended: 'Recommended',
    download: 'Most downloaded',
    newest: 'Newest',
    relevant: 'Most relevant',
    oldest: 'Oldest',
    tokens_desc: 'Most tokens',
    tokens_asc: 'Fewest tokens',
    trending_day: 'Trending 24h',
    trending_week: 'Trending 7d',
    popular: 'Popular',
});

const STAT_CAPTIONS = Object.freeze({
    token: uiText('Tokens: ${0}'),
    download: uiText('Downloads: ${0}'),
    view: uiText('Views: ${0}'),
    fork: uiText('Forks: ${0}'),
    chat: uiText('Chats: ${0}'),
    star: uiText('Stars: ${0}'),
    favorite: uiText('Favorites: ${0}'),
    like: uiText('Likes: ${0}'),
    message: uiText('Messages: ${0}'),
});

const STAT_FIELDS = Object.freeze({
    botbooru: Object.freeze([
        ['tokens', 'token'],
        ['downloads', 'download'],
        ['views', 'view'],
        ['favorites', 'fork'],
    ]),
    chub: Object.freeze([
        ['tokens', 'token'],
        ['views', 'chat'],
        ['downloads', 'star'],
        ['favorites', 'favorite'],
    ]),
    pygmalion: Object.freeze([
        ['tokens', 'token'],
        ['views', 'view'],
        ['downloads', 'star'],
        ['favorites', 'chat'],
    ]),
    wyvern: Object.freeze([
        ['tokens', 'token'],
        ['favorites', 'like'],
    ]),
    charactertavern: Object.freeze([
        ['tokens', 'token'],
        ['views', 'message'],
        ['downloads', 'download'],
        ['favorites', 'like'],
    ]),
    jannyai: Object.freeze([
        ['tokens', 'token'],
    ]),
    janitorai: Object.freeze([
        ['tokens', 'token'],
        ['views', 'chat'],
    ]),
});

function finiteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function formatNumber(value) {
    const number = finiteNumber(value);
    return number === null ? '' : NUMBER_FORMAT.format(number);
}

/** "Downloads: 1,234", in the page's language; empty when the source reports no number. */
function statCount(stat, value) {
    const number = formatNumber(value);
    return number && formatLocaleSlots(translate(STAT_CAPTIONS[stat]), number);
}

export function formatResultCount(shown, total) {
    const shownCount = finiteNumber(shown) ?? 0;
    const totalCount = finiteNumber(total);
    if (totalCount !== null) {
        return hostT`Results shown: ${formatNumber(shownCount)} of ${formatNumber(totalCount)}`;
    }
    return hostT`Results shown: ${formatNumber(shownCount)}`;
}

/** "1,234 tokens", or "1 token" for a single one, in the page's language. */
export function tokenCount(value) {
    return formatInterfaceCount('tokens', value, globalThis.SillyTavern?.getContext?.());
}

export function sortLabel(sort) {
    if (Object.prototype.hasOwnProperty.call(SORT_LABELS, sort)) {
        return SORT_LABELS[sort];
    }

    const text = String(sort ?? '')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .trim()
        .toLowerCase();
    return text === '' ? 'Sort option' : text.charAt(0).toUpperCase() + text.slice(1);
}

export function sourceStatLine(sourceId, stats, omit = []) {
    if (!stats || typeof stats !== 'object') {
        return '';
    }

    const fields = STAT_FIELDS[sourceId] ?? [];
    return fields
        .filter(([key]) => !omit.includes(key))
        .map(([key, stat]) => statCount(stat, stats[key]))
        .filter(Boolean)
        .join(' · ');
}

/**
 * External URL count, from either contents shape.
 *
 * A source-reported summary never carries one; a byte-derived report carries
 * `{ count, hosts }`. Reading both here keeps every caller from caring which
 * kind of summary it was handed.
 */
export function externalUrlCount(inside) {
    const value = inside?.externalUrls;
    return typeof value?.count === 'number' ? value.count : 0;
}

export function insideRows(inside) {
    if (!inside || typeof inside !== 'object') {
        return [];
    }

    const rows = [];
    const add = (label, value) => rows.push({ label, value });

    if (inside.lorebookEntries === null) {
        add('Lorebook', 'Not reported');
    } else if (inside.lorebookEntries > 0) {
        add('Lorebook entries', formatNumber(inside.lorebookEntries));
    }
    if (inside.alternateGreetings === null) {
        add('Alternate greetings', 'Not reported');
    } else if (inside.alternateGreetings > 0) {
        add('Alternate greetings', formatNumber(inside.alternateGreetings));
    }
    if (inside.hasSystemPrompt === null) {
        add('System prompt', 'Not reported');
    } else if (inside.hasSystemPrompt) {
        add('System prompt', 'Included');
    }
    if (inside.hasPostHistoryInstructions === null) {
        add('Post-history instructions', 'Not reported');
    } else if (inside.hasPostHistoryInstructions) {
        add('Post-history instructions', 'Included');
    }
    if (inside.hasDepthPrompt === null) {
        add('Depth prompt', 'Not reported');
    } else if (inside.hasDepthPrompt) {
        add('Depth prompt', 'Included');
    }
    if (inside.regexScripts === null) {
        add('Regex scripts', 'Not reported');
    } else if (inside.regexScripts > 0) {
        add('Regex scripts', formatNumber(inside.regexScripts));
    }
    if (inside.embeddedAssets === null) {
        add('Embedded assets', 'Not reported');
    } else if (inside.embeddedAssets > 0) {
        add('Embedded assets', formatNumber(inside.embeddedAssets));
    }
    if (externalUrlCount(inside) > 0) {
        add('External URL references', formatNumber(externalUrlCount(inside)));
    }
    if (inside.originSite) {
        add('Reported origin', inside.originSite);
    }
    if (inside.specVersion) {
        add('Card format', inside.specVersion);
    }

    return rows;
}

/**
 * What an empty grid means, which depends on what was actually asked for.
 *
 * "Try a broader search" is unhelpful advice when the query is empty and it is
 * the filters doing the narrowing, so the sentence names whichever one applies.
 *
 * @param {string} sourceLabel
 * @param {string} query
 * @param {number} activeFilters
 */
export function emptyResultMessage(sourceLabel, query, activeFilters = 0) {
    if (query && activeFilters > 0) {
        return hostT`No results for "${query}" on ${sourceLabel} with these filters. Try removing a filter or broadening the search.`;
    }
    if (activeFilters > 0) {
        return `No cards on ${sourceLabel} match these filters. Try removing one.`;
    }
    if (query) {
        return hostT`No results for "${query}" on ${sourceLabel}. Try a broader search.`;
    }
    return `No cards are currently listed on ${sourceLabel}.`;
}

/**
 * Shown under a list-only source's cards when text is typed, so the unchanged
 * list does not look like the answer to that text.
 *
 * @param {string} sourceLabel
 * @returns {string}
 */
export function listOnlyQueryNote(sourceLabel) {
    return formatLocaleSlots(translate('${0} shows its own lists and cannot search by text. Pick a list from the sort menu, or choose another source to search.'), sourceLabel);
}

/**
 * Why a source could not be reached, in the words that fit what happened.
 *
 * "Not responding" is wrong for a refusal: the site answered, and it said no.
 * The two lead to different next actions, so they get different sentences.
 *
 * @param {string} sourceLabel
 * @param {string | null | undefined} reason a `classify()` kind from the server
 */
export function unreachableReason(sourceLabel, reason) {
    switch (reason) {
        case 'forbidden':
            return formatLocaleSlots(translate('${0} refused the request from your Neconyan server.'), sourceLabel);
        case 'dns':
            return formatLocaleSlots(translate('${0} could not be found from your Neconyan server.'), sourceLabel);
        case 'not_found':
            return formatLocaleSlots(translate('${0} no longer offers the address BotSearcher uses to fetch cards.'), sourceLabel);
        default:
            return formatLocaleSlots(translate('${0} is not responding.'), sourceLabel);
    }
}

/**
 * Shown when requests for a source move from the server to this browser. States
 * the consequence rather than only the mechanism, because the consequence is the
 * part the user is being asked to accept.
 */
export function directRoutingNotice(sourceLabel, reason) {
    return formatLocaleSlots(
        translate('${0} BotSearcher is now requesting ${1} from this browser instead, so ${2} sees your browser\'s address rather than the server\'s. You can turn this off in Extensions > BotSearcher.'),
        unreachableReason(sourceLabel, reason), sourceLabel, sourceLabel);
}

// ---- URL import via the search box ----

/**
 * Shown while a recognized card URL sits in the search box.
 * @param {string} sourceLabel
 * @param {boolean} [direct] the review screen is switched off in settings
 */
export function urlImportReadyMessage(sourceLabel, direct = false) {
    return direct
        ? `Press Enter to import this ${sourceLabel} card.`
        : `Press Enter to review this ${sourceLabel} card before importing.`;
}

/**
 * Summary of the security check hint for a source behind the server's
 * JannyAI browser window (JannyAI or JanitorAI).
 *
 * @param {string} sourceId
 */
export function jannyCloudflareHintTitle(sourceId) {
    if (sourceId === 'janitorai') {
        return 'JanitorAI needs a security check first';
    }
    return 'JannyAI imports need a security check first';
}

/**
 * Body of the security check hint: what to do before the first list or import.
 *
 * @param {string} sourceId
 */
export function jannyCloudflareHint(sourceId) {
    if (sourceId === 'janitorai') {
        return uiText('JanitorAI uses a Cloudflare check (a security check that stops automated visitors) which blocks the Neconyan server until someone passes it. Its lists and card imports both go through a browser window on the Neconyan server. Press "Open JannyAI login window" below, finish the check and sign in to JanitorAI if asked, then press Refresh results.');
    }
    return uiText('JannyAI uses a Cloudflare check (a security check that stops automated visitors) which blocks the Neconyan server until someone passes it. Searching works without it. Before importing, press "Open JannyAI login window" below and finish the check in that window on the Neconyan server, then import the card. You can also download the card from JannyAI and open it with "Inspect a card file".');
}

/** The pasted URL belongs to a source the user has switched off. */
export function urlImportDisabledMessage(sourceLabel) {
    return hostT`Turn on ${sourceLabel} under Sources and logins to import cards from this address.`;
}

/** The pasted URL belongs to no source at all. */
export function urlImportUnsupportedMessage() {
    return 'No supported source imports cards from this address.';
}

/**
 * What the dialog can still do when no searchable source is enabled.
 *
 * @param {string[]} urlSourceLabels labels of enabled URL-import sources
 */
export function searchUnavailableMessage(urlSourceLabels) {
    if (urlSourceLabels.length === 0) {
        return 'No sources are turned on. Press Choose sources to turn one on.';
    }
    return hostT`No searchable source is enabled. Paste a card URL to review and import it. Sources: ${urlSourceLabels.join(', ')}.`;
}

/**
 * Why the JanitorAI lists cannot load, for codes from the server's browser window.
 *
 * @param {string} code
 * @returns {string}
 */
export function janitorListErrorMessage(code) {
    switch (code) {
        case 'janny_login_required':
            return 'JanitorAI\'s lists are not available right now: the server\'s JanitorAI browser window is signed out or waiting for a security check. A Neconyan administrator can open it with "Open JannyAI login window" in the security check section above.';
        case 'janny_browser_unavailable':
            return 'JanitorAI\'s lists need a browser running on the Neconyan server, and this server does not have one set up. The server owner needs to install Playwright and Chromium (tools that let the server run a web browser).';
        case 'janny_browser_request_failed':
            return 'JanitorAI did not answer the server\'s browser window in time. Try again in a minute.';
        default:
            return '';
    }
}

export function searchErrorMessage(error, sourceLabel, { merged = false } = {}) {
    if (merged && error?.code !== 'rate_limited' && error?.code !== 'account_profile_required') {
        return translate('None of the card sites could be reached.');
    }
    if (sourceLabel === 'JanitorAI') {
        const message = janitorListErrorMessage(error?.code);
        if (message) return message;
    }
    switch (error?.code) {
        case 'botbooru_login_required':
            return 'Log in to BotBooru under Sources and logins to search non-SFW results.';
        case 'botbooru_session_expired':
            return 'Your BotBooru login expired. Log in again under Sources and logins.';
        case 'botbooru_nsfw_disabled':
            return 'Enable NSFW for the BotBooru account under Sources and logins, or search SFW only.';
        case 'botbooru_auth_unavailable':
            return 'BotBooru account access is unavailable. Try again shortly.';
        case 'account_profile_required':
            return 'Select a Neconyan profile before using source accounts.';
        case 'botbooru_account_changed':
            return 'The BotBooru account changed during this request. Try again.';
        case 'saucepan_login_required':
        case 'saucepan_session_expired':
        case 'saucepan_account_changed':
        case 'saucepan_auth_unavailable':
        case 'janny_admin_required':
        case 'janny_browser_unavailable':
        case 'janny_login_required':
        case 'janny_browser_request_failed':
        case 'janny_restore_failed':
            return accountErrorMessage(error, sourceLabel);
        case 'timeout':
            return formatLocaleSlots(translate('${0} did not respond in time. Try again.'), sourceLabel);
        case 'rate_limited':
            return 'Too many searches. Wait a moment and try again.';
        case 'source_busy':
            return formatLocaleSlots(translate('${0} is busy. Try again shortly.'), sourceLabel);
        case 'source_down':
            return formatLocaleSlots(translate('${0} is not responding.'), sourceLabel);
        case 'direct_blocked':
            return formatLocaleSlots(translate('${0} refused the request from your Neconyan server and from this browser.'), sourceLabel);
        case 'bad_direct_url':
            return `BotSearcher will not request ${sourceLabel} from an unexpected address.`;
        case 'direct_unsupported':
            return formatLocaleSlots(translate('${0} cannot be requested from this browser.'), sourceLabel);
        case 'http_error':
            return formatLocaleSlots(translate('${0} returned an error. Try again later.'), sourceLabel);
        case 'too_large':
            return formatLocaleSlots(translate('${0} sent more data than BotSearcher accepts.'), sourceLabel);
        case 'bad_cursor':
            return `The ${sourceLabel} result page expired. Start a new search to continue.`;
        case 'bad_json':
        case 'unsafe_json':
            return formatLocaleSlots(translate('${0} sent data BotSearcher could not read. Try again later.'), sourceLabel);
        default:
            return `Could not connect to ${sourceLabel}.`;
    }
}

export function detailErrorMessage(error, sourceLabel) {
    switch (error?.code) {
        case 'botbooru_login_required':
            return 'Log in to BotBooru under Sources and logins to load this card.';
        case 'botbooru_session_expired':
            return 'Your BotBooru login expired. Log in again under Sources and logins.';
        case 'botbooru_auth_unavailable':
            return 'BotBooru account access is unavailable. Try again shortly.';
        case 'botbooru_nsfw_disabled':
            return 'NSFW is disabled for this BotBooru account. Search again in SFW mode.';
        case 'botbooru_account_changed':
            return 'The BotBooru account changed after this result loaded. Search again.';
        case 'account_profile_required':
        case 'saucepan_login_required':
        case 'saucepan_session_expired':
        case 'saucepan_account_changed':
        case 'saucepan_auth_unavailable':
        case 'janny_admin_required':
        case 'janny_browser_unavailable':
        case 'janny_login_required':
        case 'janny_browser_request_failed':
        case 'janny_restore_failed':
            return accountErrorMessage(error, sourceLabel);
        case 'timeout':
            return formatLocaleSlots(translate('${0} did not respond in time.'), sourceLabel);
        case 'rate_limited':
            return 'Too many requests. Wait a moment and try again.';
        case 'source_busy':
            return formatLocaleSlots(translate('${0} is busy. Try again shortly.'), sourceLabel);
        default:
            return `Could not load this card from ${sourceLabel}.`;
    }
}

export function accountErrorMessage(error, sourceLabel = '') {
    switch (error?.code ?? error?.message) {
        case 'botbooru_invalid_credentials':
            return 'BotBooru did not accept that username and password.';
        case 'botbooru_login_required':
            return 'Log in to BotBooru first.';
        case 'botbooru_session_expired':
            return 'Your BotBooru login expired. Log in again.';
        case 'botbooru_nsfw_disabled':
            return 'NSFW is disabled for this BotBooru account.';
        case 'botbooru_auth_unavailable':
            return 'BotBooru account access is unavailable. Try again shortly.';
        case 'account_profile_required':
            return 'Select a Neconyan profile before using source accounts.';
        case 'botbooru_account_changed':
            return 'The BotBooru account changed during this request. Try again.';
        case 'bad_account_request':
            return 'Enter a valid BotBooru username and password.';
        case 'saucepan_invalid_credentials':
            return 'Saucepan.ai did not accept that handle and password.';
        case 'saucepan_login_required':
            return 'Log in to Saucepan.ai first.';
        case 'saucepan_session_expired':
            return 'Your Saucepan.ai login expired. Log in again.';
        case 'saucepan_account_changed':
            return 'The Saucepan.ai login changed during this request. Try again.';
        case 'saucepan_auth_unavailable':
            return 'Saucepan.ai account access is unavailable. Try again shortly.';
        case 'bad_saucepan_request':
            return 'Enter a valid Saucepan.ai username and password, or paste the login token from the site.';
        case 'janny_browser_unavailable':
            return 'JannyAI login support is not set up on this server. The server owner needs to install Playwright and Chromium (tools that let the server run a web browser).';
        case 'janny_login_required':
            return 'Finish the JannyAI login and security check in the browser window first.';
        case 'janny_admin_required':
            return 'Only a Neconyan administrator can use the JannyAI browser session. Sign in as an administrator or ask the server owner to import the card.';
        case 'janny_browser_request_failed':
            return 'The JannyAI request failed. A login or security check may be waiting in the browser window on the Neconyan server. Finish it there, then refresh status and try again.';
        case 'janny_restore_failed':
            return 'Your JannyAI account settings could not be put back after the import attempt. Check the connection and generation settings in the browser window on the Neconyan server before importing again.';
        case 'timeout':
            return sourceLabel === 'JannyAI'
                ? 'The JannyAI browser request timed out. Check the browser window on the Neconyan server, then refresh status before trying again.'
                : 'The account request did not finish in time. Try again shortly.';
        case 'rate_limited':
            return 'Too many login attempts. Wait before trying again.';
        default:
            return sourceLabel === 'JannyAI'
                ? 'Could not update the JannyAI browser session. Refresh status before trying again.'
                : sourceLabel
                    ? hostT`Could not update the ${sourceLabel} account. Try again.`
                    : 'Could not update the account. Try again.';
    }
}

export function importErrorMessage(error) {
    if (error?.name === 'TimeoutError') {
        return 'The request took too long. Try again.';
    }
    switch (error?.code ?? error?.message) {
        case 'generation_active':
            return 'Stop the current reply before importing or replacing a character.';
        case 'collection_unavailable':
            return 'Your collection could not be checked. Try again before importing.';
        case 'duplicate_detected':
            return 'A copy with this name appeared while preparing the import. Review it before adding another.';
        case 'character_changed':
            return 'The installed copy changed after this review. Reopen the review before replacing it.';
        case 'character_missing':
            return 'The selected installed copy no longer exists. Reopen the review.';
        case 'character_unverified':
            return 'The installed copy could not be verified. Nothing was replaced.';
        case 'clean_incomplete':
            return 'Clean import stopped because not all contents could be checked. Nothing was imported.';
        case 'import_url_rejected':
            return 'BotSearcher rejected the download link.';
        case 'import_unsupported':
            return 'This source does not support imports.';
        case 'import_failed':
            return 'The card could not be imported. It may have been removed.';
        case 'card_invalid':
            return 'The download is not a supported character card.';
        case 'png_malformed':
        case 'not_a_png':
            return 'The downloaded card is damaged or incomplete.';
        case 'too_large':
            return 'The card is larger than BotSearcher allows.';
        case 'use_native_import':
            return 'This card must be imported with Neconyan\'s built-in importer. Import the downloaded file from the character list instead.';
        case 'rate_limited':
            return 'Too many downloads. Wait a moment and try again.';
        default:
            return 'The card could not be imported.';
    }
}

/** Removing a character that an import just added. */
export function undoErrorMessage(error) {
    switch (error?.code ?? error?.message) {
        case 'character_missing':
            return translate('The character is no longer in your collection.');
        case 'character_changed':
            return translate('This character changed after import. Undo will not delete your modified copy.');
        case 'character_unverified':
            return translate('The imported file could not be verified. Undo will not delete an unverified copy.');
        case 'generation_active':
            return translate('Stop the current reply before undoing an import.');
        case 'chat_close_failed':
            return translate('The active chat could not be closed safely. Save or stop the chat, then try Undo again.');
        default:
            return translate('The character could not be removed. Delete it from the character list.');
    }
}

/**
 * The closing line of a bulk import: what was added, what was skipped because
 * it was already installed, and what failed. Zero counts are left out.
 */
export function bulkImportSummary({ imported, installed, failed, unknown = 0, review = 0, pending = 0, uncertain = 0, replaced = 0, stopped = false }) {
    const parts = [];
    if (installed > 0) {
        parts.push(hostT`Already in your collection: ${installed}`);
    }
    if (failed > 0) {
        parts.push(hostT`Failed: ${failed}`);
    }
    if (unknown > 0) {
        parts.push(hostT`Collection checks unavailable: ${unknown}`);
    }
    if (review > 0) {
        parts.push(hostT`Cards needing inspection review: ${review}`);
    }
    if (uncertain > 0) {
        parts.push(hostT`Unconfirmed imports: ${uncertain}`);
    }
    if (replaced > 0) {
        parts.push(hostT`Replaced: ${replaced}`);
    }
    if (pending > 0) {
        parts.push(hostT`Not started: ${pending}`);
    }
    const head = stopped
        ? hostT`Stopped. Imported: ${formatNumber(imported)}`
        : formatLocaleSlots(translate('Imported: ${0}', 'scoped.botsearcher.imported'), formatNumber(imported));
    return [head, ...parts].join(' · ');
}

export function additionalImportContents(actual, reported) {
    if (!actual || typeof actual !== 'object') {
        return '';
    }

    const notes = [];
    const reportedCount = (key) => {
        const value = reported && typeof reported === 'object' ? reported[key] : null;
        return finiteNumber(value) ?? 0;
    };
    const reportedFlag = (key) => reported && typeof reported === 'object' && reported[key] === true;

    if (actual.lorebookEntries > reportedCount('lorebookEntries')) {
        notes.push(formatLocaleSlots(translate('Lorebook entries (${0})', 'scoped.botsearcher.lorebook_entries'), formatNumber(actual.lorebookEntries)));
    }
    if (actual.alternateGreetings > reportedCount('alternateGreetings')) {
        notes.push(hostT`Alternate greetings (${formatNumber(actual.alternateGreetings)})`);
    }
    if (actual.hasSystemPrompt && !reportedFlag('hasSystemPrompt')) {
        notes.push(translate('System prompt'));
    }
    if (actual.hasPostHistoryInstructions && !reportedFlag('hasPostHistoryInstructions')) {
        notes.push(translate('Post-history instructions'));
    }
    if (actual.hasDepthPrompt && !reportedFlag('hasDepthPrompt')) {
        notes.push(translate('Depth prompt'));
    }
    if (actual.regexScripts > reportedCount('regexScripts')) {
        notes.push(formatLocaleSlots(translate('Regex scripts (${0})', 'scoped.botsearcher.regex_scripts'), formatNumber(actual.regexScripts)));
    }
    if (actual.embeddedAssets > reportedCount('embeddedAssets')) {
        notes.push(formatLocaleSlots(translate('Embedded assets (${0})', 'scoped.botsearcher.embedded_assets'), formatNumber(actual.embeddedAssets)));
    }
    if (externalUrlCount(actual) > 0) {
        notes.push(hostT`External URL references (${formatNumber(externalUrlCount(actual))})`);
    }

    return notes.length === 0 ? '' : hostT`The imported card also contains: ${notes.join(' · ')}.`;
}

/** Compares stable X.Y.Z releases, or returns null for an unknown format. */
export function compareReleaseVersions(left, right) {
    const parse = (value) => {
        const match = String(value ?? '').match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
        return match ? match.slice(1).map((part) => Number.parseInt(part, 10)) : null;
    };
    const a = parse(left);
    const b = parse(right);
    if (!a || !b) {
        return null;
    }
    for (let index = 0; index < a.length; index++) {
        if (a[index] !== b[index]) {
            return a[index] < b[index] ? -1 : 1;
        }
    }
    return 0;
}

export function availabilityCopy(status, health, frontendProtocol, frontendVersion, _capabilityStatus = '') {
    if (status === 'missing') {
        return {
            title: 'BotSearcher helper unavailable',
            lead: 'Neconyan includes a helper service that BotSearcher needs, but it is not available right now.',
            guidance: 'Restart Neconyan and choose Recheck. If it still is not available, ask whoever runs the server to check its logs.',
            showInstall: false,
            showManualUpdate: false,
            showUpdate: false,
        };
    }

    if (status === 'protocol-mismatch') {
        // Every sentence of the guidance is built whole with the host's t, so each one is translated on its own: the
        // paragraph is one text node, where no key could match the joined text.
        const protocols = health?.protocol == null
            ? hostT`Page connection version: ${frontendProtocol}. Helper connection version: not reported.`
            : hostT`Page connection version: ${frontendProtocol}. Helper connection version: ${health.protocol}.`;
        const versions = ' ' + (health?.version
            ? hostT`Frontend version: ${frontendVersion}. Server version: ${health.version}.`
            : hostT`Frontend version: ${frontendVersion}.`);
        const comparison = compareReleaseVersions(health?.version, frontendVersion);
        let recovery = ' ' + hostT`Update Neconyan and restart it, then check again.`;
        if (comparison === -1) {
            recovery = ' ' + hostT`Update Neconyan to include the native service, then restart it.`;
        } else if (comparison === 1) {
            recovery = ' ' + hostT`The server is newer; update the frontend extension to v${health.version}. A server downgrade is not offered.`;
        } else if (comparison === null) {
            recovery = ' ' + hostT`The server version cannot be ordered safely. Verify both deployments manually; no server replacement is offered.`;
        }
        return {
            title: 'BotSearcher page and helper do not match',
            lead: 'The BotSearcher page and its helper service are different versions, so they cannot work together.',
            guidance: `${protocols}${versions} ${recovery} ${hostT`Update Neconyan and restart it to apply the matching native service.`}`,
            showInstall: false,
            showManualUpdate: false,
            showUpdate: false,
        };
    }

    return {
        title: 'BotSearcher helper unavailable',
        lead: 'BotSearcher could not reach the helper service that ships with Neconyan.',
        guidance: 'Restart Neconyan. If the problem continues, ask whoever runs the server to check its logs for BotSearcher problems.',
        showInstall: false,
        showManualUpdate: false,
        showUpdate: false,
    };
}


// ---- card intake ----

/**
 * The intake report, grouped so the parts that act on their own are not buried
 * among the parts that are simply the character.
 *
 * Counts and flags only. Lorebook text, script bodies and macro arguments are
 * the card's own content and are not reproduced here.
 */
export function intakeSections(inside) {
    if (!inside || typeof inside !== 'object') {
        return [];
    }

    const sections = [];
    const section = (title, rows) => {
        if (rows.length > 0) {
            sections.push({ title, rows });
        }
    };
    const row = (label, value, tone) => ({ label, value, tone });

    if (inside.scan?.complete !== true) {
        section('Inspection', [row(
            'Contents check',
            'Not fully inspected. Counts and findings may be incomplete. Token counts are measured separately.',
            'warn',
        )]);
    }

    // Things that change model input or message processing on their own.
    const automation = [];
    if (inside.regexScripts > 0) {
        automation.push(row('Regex scripts', formatNumber(inside.regexScripts), 'warn'));
    }
    if (inside.hasSystemPrompt) {
        automation.push(row('System prompt', 'Included'));
    }
    if (inside.hasPostHistoryInstructions) {
        automation.push(row('Post-history instructions', 'Included'));
    }
    if (inside.hasDepthPrompt) {
        automation.push(row('Depth prompt', 'Included'));
    }
    if (inside.macros?.count > 0) {
        automation.push(row('Macro uses', macroSummary(inside.macros)));
    }
    if (inside.html?.hasScriptOrIframe) {
        automation.push(row('Embedded script or iframe', 'Present', 'warn'));
    } else if (inside.html?.count > 0) {
        automation.push(row('HTML markup', htmlSummary(inside.html)));
    }
    if (inside.extensions?.unknown?.length > 0) {
        automation.push(row(
            'Unrecognised extension data',
            inside.extensions.unknown.join(', '),
            'warn',
        ));
    }
    section('Behaviour', automation);

    // Things that are simply the character.
    const content = [];
    if (inside.lorebookEntries === null) {
        content.push(row('Lorebook', 'Not reported'));
    } else if (inside.lorebookEntries > 0) {
        content.push(row('Lorebook entries', formatNumber(inside.lorebookEntries)));
    }
    if (inside.alternateGreetings > 0) {
        content.push(row('Alternate greetings', formatNumber(inside.alternateGreetings)));
    }
    if (inside.embeddedAssets > 0) {
        content.push(row('Embedded assets', formatNumber(inside.embeddedAssets)));
    }
    if (inside.tagCount > 0) {
        content.push(row('Tags', formatNumber(inside.tagCount)));
    }
    if (externalUrlCount(inside) > 0) {
        content.push(row('External URLs', externalUrlSummary(inside.externalUrls)));
    }
    section('Contents', content);

    // Things worth a second look before starting a chat.
    const findings = [];
    for (const hit of inside.privateInfo ?? []) {
        findings.push(row(privateInfoLabel(hit.kind), `${hit.redacted} · ${fieldLabel(hit.field)}`, 'warn'));
    }
    for (const problem of inside.malformed ?? []) {
        findings.push(row(fieldLabel(problem.field), PROBLEM_CAPTIONS.includes(problem.problem) ? translate(problem.problem) : problem.problem, 'note'));
    }
    section('Worth checking', findings);

    return sections;
}

function macroSummary(macros) {
    const identifiers = (Array.isArray(macros.names) ? macros.names : [])
        .filter((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name));
    const names = identifiers.slice(0, 6).map((name) => `{{${name}}}`);
    const count = formatNumber(macros.count);
    return names.length === 0 ? count : `${count} · ${names.join(', ')}${identifiers.length > names.length ? '...' : ''}`;
}

function htmlSummary(html) {
    const fields = (html.fields ?? []).slice(0, 4).map(fieldLabel);
    return fields.length === 0 ? 'Present' : fields.join(', ');
}

function externalUrlSummary(externalUrls) {
    const hosts = (externalUrls.hosts ?? []).slice(0, 4);
    const count = formatNumber(externalUrls.count);
    return hosts.length === 0 ? count : `${count} · ${hosts.join(', ')}${externalUrls.hosts.length > hosts.length ? '...' : ''}`;
}

/** What the server's inspection says about a misshapen field (findMalformed in server/cardbytes.js). */
const PROBLEM_CAPTIONS = Object.freeze([
    uiText('should be text'),
    uiText('should be an array'),
    uiText('should be an object'),
    uiText('does not match the declared spec'),
    uiText('is not a field in this card format'),
]);

const PRIVATE_INFO_LABELS = Object.freeze({
    email: 'Email address',
    apiKey: 'API key',
    bearer: 'Access token',
    homePath: 'File path with a user name',
    discordInvite: 'Discord invite',
});

function privateInfoLabel(kind) {
    return Object.prototype.hasOwnProperty.call(PRIVATE_INFO_LABELS, kind)
        ? PRIVATE_INFO_LABELS[kind]
        : 'Personal detail';
}

const FIELD_LABELS = Object.freeze({
    description: 'Description',
    personality: 'Personality',
    scenario: 'Scenario',
    first_mes: 'First message',
    mes_example: 'Example messages',
    system_prompt: 'System prompt',
    post_history_instructions: 'Post-history instructions',
    creator_notes: "Creator's notes",
    alternate_greetings: 'Alternate greetings',
    character_book: 'Lorebook',
    tags: 'Tags',
    creator: 'Creator',
    character_version: 'Character version',
    group_only_greetings: 'Group-only greetings',
    assets: 'Embedded assets',
    extensions: 'Extension data',
    spec_version: 'Card format version',
    card: 'Card',
});

function fieldLabel(field) {
    return Object.prototype.hasOwnProperty.call(FIELD_LABELS, field)
        ? translate(FIELD_LABELS[field])
        : String(field ?? '').replace(/_/g, ' ');
}

/** The line under the card name: format, size and hash. */
export function intakeIdentity(inside) {
    const parts = [];
    if (inside?.specVersion) {
        parts.push(Object.prototype.hasOwnProperty.call(SPEC_LABELS, inside.specVersion)
            ? translate(SPEC_LABELS[inside.specVersion])
            : inside.specVersion);
    }
    if (finiteNumber(inside?.byteSize) !== null) {
        parts.push(formatBytes(inside.byteSize));
    }
    if (typeof inside?.sha256 === 'string') {
        parts.push(`SHA-256 ${inside.sha256.slice(0, 12)}`);
    }
    return parts.join(' · ');
}

const SPEC_LABELS = Object.freeze({
    chara_card_v1: 'Card format v1',
    chara_card_v2: 'Card format v2',
    chara_card_v3: 'Card format v3',
});

export function formatBytes(value) {
    const bytes = finiteNumber(value);
    if (bytes === null) {
        return '';
    }
    if (bytes < 1024) {
        return formatLocaleSlots(translate('${0} bytes'), bytes);
    }
    if (bytes < 1024 * 1024) {
        return `${Math.round(bytes / 1024)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How the installed copy compares, or that there is not one. */
export function duplicateMessage(match) {
    if (!match) {
        return translate('This card is not in your collection.');
    }
    // Not knowing is its own answer. Reporting it as "not installed" would be a
    // false all-clear, and duplicates are one of the things this screen is for.
    if (match.unknown === true) {
        return translate('BotSearcher could not read your collection, so it cannot say whether this card is already in it.');
    }
    if (Array.isArray(match.matches)) {
        return match.matches.length === 1
            ? duplicateMessage(match.matches[0])
            : hostT`Installed copies with this name: ${formatNumber(match.matches.length)}. Choose a copy below to compare or replace.`;
    }
    if (!Array.isArray(match.differences)) {
        return hostT`Already in your collection as "${match.name}". Its contents could not be compared.`;
    }
    if (match.differences.length === 0) {
        return hostT`Already in your collection as "${match.name}". The compared fields and counts match.`;
    }
    return hostT`Already in your collection as "${match.name}". Differs in: ${match.differences.map((label) => translate(label)).join(', ')}.`;
}

/** What clean import will do to THIS card, itemised. */
export function cleanPlan(inside) {
    if (!inside || typeof inside !== 'object') {
        return [];
    }
    if (inside.scan?.complete !== true) {
        return [translate('Regex scripts, unrecognised extension blocks, fields outside the card format and matching personal details where present')];
    }

    const items = [];
    if (inside.regexScripts > 0) {
        items.push(formatLocaleSlots(translate('Regex scripts (${0})', 'scoped.botsearcher.regex_scripts'), formatNumber(inside.regexScripts)));
    }
    const unknown = inside.extensions?.unknown ?? [];
    if (unknown.length > 0) {
        items.push(hostT`Unrecognised extension blocks (${formatNumber(unknown.length)}: ${unknown.slice(0, 3).join(', ') + (unknown.length > 3 ? '...' : '')})`);
    }
    const unrecognized = (inside.malformed ?? []).filter((problem) => problem.problem === 'is not a field in this card format');
    if (unrecognized.length > 0) {
        items.push(hostT`Fields outside the card format (${formatNumber(unrecognized.length)})`);
    }
    if ((inside.privateInfo ?? []).length > 0) {
        items.push(formatLocaleSlots(translate('Personal details (${0})', 'scoped.botsearcher.personal_details'), formatNumber(inside.privateInfo.length)));
    }
    return items;
}

/** What clean import deliberately leaves alone, so the button cannot overpromise. */
export function cleanKeeps(inside) {
    const keeps = [];
    if (inside?.lorebookEntries > 0) {
        keeps.push(formatLocaleSlots(translate('Lorebook entries (${0})', 'scoped.botsearcher.lorebook_entries'), formatNumber(inside.lorebookEntries)));
    }
    if (inside?.alternateGreetings > 0) {
        keeps.push(formatLocaleSlots(translate('Greetings (${0})', 'scoped.botsearcher.greetings'), formatNumber(inside.alternateGreetings)));
    }
    if (inside?.hasSystemPrompt) {
        keeps.push(translate('System prompt'));
    }
    if (inside?.hasPostHistoryInstructions) {
        keeps.push(translate('Post-history instructions'));
    }
    if (inside?.hasDepthPrompt) {
        keeps.push(translate('Depth prompt'));
    }
    if (inside?.macros?.count > 0) {
        keeps.push(translate('Macros in retained fields'));
    }
    if (inside?.html?.hasScriptOrIframe) {
        keeps.push(translate('Embedded scripts or iframes in retained fields'));
    } else if (inside?.html?.count > 0) {
        keeps.push(translate('HTML formatting in retained fields'));
    }
    return keeps;
}

/**
 * What the card costs, split by when each part is actually in context.
 *
 * A single number would be wrong in both directions. The example messages are
 * dropped once the chat fills the context, and a lorebook's keyword entries only
 * arrive when something triggers them — so the headline counts what is there
 * before the user has typed anything, and the rows say what the rest can add.
 *
 * @param {object|null} counts from countTokens(): per-bucket totals, each a
 *   number or null when it could not be measured.
 * @returns {{headline: string, rows: {label: string, value: string}[]}}
 */
export function tokenFootprint(counts) {
    if (!counts || counts.measured !== true) {
        return { headline: 'Token cost could not be measured for this card.', rows: [] };
    }

    const rows = [];
    const row = (label, value) => {
        if (typeof value === 'number') {
            rows.push({ label, value: tokenCount(value) });
        }
    };

    row('Always in context', counts.always);
    row('Opening message', counts.greeting);
    row('Example messages', counts.examples);

    if (counts.lorebook === null) {
        rows.push({ label: 'Lorebook', value: translate('None in this card') });
    } else if (counts.lorebook?.measured !== true) {
        rows.push({ label: 'Lorebook', value: translate('Too large to measure') });
    } else {
        if (counts.lorebook.alwaysEntries > 0 && typeof counts.lorebook.always === 'number') {
            rows.push({
                label: 'Lorebook, always on',
                value: formatLocaleSlots(
                    translate('${0} tokens · Entries: ${1}'),
                    formatNumber(counts.lorebook.always),
                    formatNumber(counts.lorebook.alwaysEntries),
                ),
            });
        }
        if (counts.lorebook.conditionalEntries > 0) {
            rows.push({
                label: 'Lorebook, only when triggered',
                value: formatLocaleSlots(
                    translate('Up to ${0} tokens · Entries: ${1}'),
                    formatNumber(counts.lorebook.conditional),
                    formatNumber(counts.lorebook.conditionalEntries),
                ),
            });
        }
    }

    const permanent = [counts.always, counts.greeting, counts.examples, counts.lorebook?.always]
        .filter(value => typeof value === 'number')
        .reduce((sum, value) => sum + value, 0);

    return {
        headline: `About ${formatNumber(permanent)} tokens are in context before you send anything.`,
        rows,
    };
}

/**
 * Browser bridge errors that explain the card itself. They outrank the native
 * download failure, which for JannyAI can only guess at Cloudflare.
 */
export const JANNY_CARD_ERRORS = Object.freeze([
    'janny_private_card_unsupported',
    'janny_private_capture_failed',
    'janny_proxy_disabled',
    'janny_card_unavailable',
]);

/** JanitorAI cards go through the same server browser as JannyAI, but name their own site. */
function janitorIntakeErrorMessage(code) {
    switch (code) {
        case 'native_download_failed':
            return 'Neconyan could not download this JanitorAI card. JanitorAI\'s Cloudflare security check is probably blocking the server.';
        case 'janny_login_required':
            return 'JanitorAI\'s Cloudflare security check has not been passed yet. Press "Open JannyAI login window" below, finish the check (and log in if asked), then press Try again.';
        case 'janny_card_unavailable':
            return 'JanitorAI could not return this card. Check that the link opens a public character on JanitorAI, or download the card and import the file.';
        default:
            return '';
    }
}

export function intakeErrorMessage(error, sourceId) {
    if (error?.name === 'TimeoutError') {
        return 'The card request took too long. Try again.';
    }
    if (sourceId === 'janitorai') {
        const message = janitorIntakeErrorMessage(error?.code ?? error?.message);
        if (message) return message;
    }
    switch (error?.code ?? error?.message) {
        case 'botbooru_login_required':
            return 'Log in to BotBooru below, then retry this card.';
        case 'botbooru_session_expired':
            return 'Your BotBooru login expired. Log in below, then retry this card.';
        case 'botbooru_nsfw_disabled':
            return 'Enable NSFW for the BotBooru account below, then retry this card.';
        case 'janny_admin_required':
            return 'Importing from JannyAI needs a Neconyan administrator. Ask an administrator, or import a downloaded card file instead.';
        case 'janny_browser_request_failed':
            return 'The JannyAI request failed. Check the login in the browser window on the Neconyan server, then try this card again.';
        case 'janny_restore_failed':
            return 'JannyAI account settings could not be put back after the card was captured. Check those settings before trying again.';
        case 'clean_incomplete':
            return 'The card was not fully inspected, so clean import is unavailable.';
        case 'native_download_failed':
            if (sourceId === 'jannyai') {
                return 'Neconyan could not download this JannyAI card. JannyAI\'s Cloudflare security check is probably blocking the server.';
            }
            return 'Neconyan could not download this card from the source.';
        case 'bad_import_url':
            if (sourceId === 'wyvern') {
                return 'That URL is not a supported Wyvern character address.';
            }
            return 'That URL is not a supported Saucepan.ai or JannyAI character address.';
        case 'saucepan_login_required':
            return 'This Saucepan.ai card requires a login.';
        case 'saucepan_session_expired':
            return 'Your Saucepan.ai login expired. Log in again.';
        case 'janny_login_required':
            return 'JannyAI\'s Cloudflare security check has not been passed yet. Press "Open JannyAI login window" below, finish the check (and log in if asked), then press Try again.';
        case 'janny_browser_unavailable':
            return 'JannyAI login support is not set up on this server. The server owner needs to install Playwright and Chromium (tools that let the server run a web browser).';
        case 'janny_private_card_unsupported':
            return 'This JannyAI card hides its definition, so it cannot be imported from the link. Download the card PNG from JannyAI and import the file instead.';
        case 'janny_private_capture_failed':
            return 'This JannyAI card hides its definition and the server browser could not read it through a chat. Try again, or download the card PNG from JannyAI and import the file.';
        case 'janny_proxy_disabled':
            return 'This JannyAI card hides its definition and its creator turned proxies off, so Neconyan cannot read it from the link. If JannyAI offers a download for this card, import that file instead.';
        case 'janny_card_unavailable':
            return 'JannyAI could not return this card. Check that the link opens a public character on JannyAI, or download the card PNG and import the file.';
        case 'not_a_character':
            return 'That link is not a character card.';
        case 'import_url_rejected':
            return 'BotSearcher rejected the import address for this card.';
        case 'too_large':
            return 'That file is larger than BotSearcher will inspect.';
        case 'card_invalid':
            return 'That file is not a character card BotSearcher recognizes.';
        case 'not_a_png':
            return 'That file is not a PNG card or a JSON card.';
        case 'png_malformed':
            return 'That card file is damaged and was not inspected.';
        case 'rate_limited':
            return 'Too many inspections. Wait a moment and try again.';
        case 'unsupported_media_type':
        case 'payload_too_large':
            return 'BotSearcher refused the file before reading it.';
        default:
            return 'The card could not be inspected.';
    }
}

/** Intake-only controls shared by single-card and batch review. */
export const INTAKE_COPY = Object.freeze({
    cleanUnavailable: 'Clean import is unavailable until all contents can be inspected.',
    replaced: 'Replaced',
    openFailed: 'The character could not be opened. Refresh your collection and try again.',
    importTarget: 'Import destination',
    addCopy: 'Add a new copy',
    replaceCopy: 'Replace an installed copy',
    installedCopy: 'Installed copy',
    replaceWarning: 'Replacement overwrites this copy. There is no Undo for a replacement. Chats are kept.',
    revisionUnknown: 'This installed file could not be verified. Replacement is unavailable; you can still add a new copy.',
    comparing: 'Comparing the installed copy...',
    importCopyExactly: 'Import a copy exactly',
    replaceExactly: 'Replace exactly',
    replaceClean: 'Clean and replace',
    undoUnavailable: 'Undo is unavailable because this imported file could not be verified.',
    undone: 'Import undone.',
    nativeFinished: 'Check collection',
    batchStart: 'Start import',
    batchContinue: 'Continue remaining',
    batchStop: 'Stop after current card',
    batchStopping: 'Stopping after current card...',
    batchRetry: 'Retry failed cards',
    batchReview: 'Review card',
    batchNotStarted: 'Not started',
    batchInspectionUnknown: 'Not fully inspected. Review this card before importing.',
    batchExactPolicy: 'Imports exactly as downloaded. Existing copies, unavailable collection checks and incomplete inspections wait for review.',
    batchCleanPolicy: 'Uses clean import. Existing copies, unavailable collection checks and incomplete inspections wait for review.',
});

export function intakeScanWarning(inside) {
    if (inside?.scan?.complete === true) {
        return '';
    }
    return inside?.scan?.complete === false
        ? 'Not fully inspected. Some contents were not checked. Review the reported findings before importing exactly; clean import is unavailable.'
        : 'BotSearcher did not report how much of the card it checked. Anything not reported is unknown, not missing. Review is required and clean import is unavailable.';
}

export function intakeCompletionMessage(receipt) {
    if (receipt?.committed !== true) {
        return 'Neconyan did not confirm this import. Check your collection before trying again. Undo is unavailable.';
    }
    const parts = [receipt.replaced ? 'Replaced. There is no Undo for this replacement.' : 'Imported.'];
    if (!receipt.refreshed) {
        parts.push('The character list could not refresh. Reopen it to see the result.');
    }
    if (!receipt.replaced && !receipt.canUndo) {
        parts.push(INTAKE_COPY.undoUnavailable);
    }
    return parts.join(' ');
}

export const NAMED_SEARCH_COPY = Object.freeze({
    title: 'Named searches',
    optIn: 'Save named searches in Neconyan profile settings',
    privacy: uiText('Separate from search history. Names, search terms and filter values may be included in profile backups. Do not include private details in them. Card URLs, login fields and card contents are not saved. Turning this off clears all named searches.'),
    name: 'Search name',
    save: 'Save search',
    load: 'Load search',
    remove: 'Delete search',
    clear: 'Clear all named searches',
    empty: 'No named searches',
    disabled: uiText('Turn on named searches under Extensions > BotSearcher to save a search.'),
    invalid: 'Enter a name and a search without URLs or login details.',
    full: 'You can save up to 20 named searches. Delete one or replace an existing name.',
    saved: 'Search saved.',
    removed: 'Named search deleted.',
});
