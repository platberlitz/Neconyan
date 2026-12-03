/*
 * The web search providers and the API key each one reads. Shared by Scratchpad's Context form and Catelier's
 * compact form, so both offer the same account-wide configuration.
 */
export const WEB_SEARCH_PROVIDERS = Object.freeze([
    ['off', 'Off'],
    ['brave', 'Brave Search'],
    ['searxng', 'SearXNG'],
    ['nanogpt', 'NanoGPT (Linkup)'],
    ['exa', 'Exa'],
    ['tavily', 'Tavily'],
    ['custom', 'Custom address'],
]);

/** Provider id -> { key, label } for the key manager button, or null when the provider needs no key of its own. */
export const WEB_SEARCH_KEYS = Object.freeze({
    brave: Object.freeze({ key: 'api_key_brave_search', label: 'Manage Brave Search key' }),
    nanogpt: Object.freeze({ key: 'api_key_nanogpt', label: 'Manage NanoGPT key' }),
    exa: Object.freeze({ key: 'api_key_exa', label: 'Manage Exa key' }),
    tavily: Object.freeze({ key: 'api_key_tavily', label: 'Manage Tavily key' }),
    custom: Object.freeze({ key: 'api_key_custom_search', label: 'Manage custom search key' }),
});
