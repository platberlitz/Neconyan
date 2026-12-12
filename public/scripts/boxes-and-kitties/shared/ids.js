export const CAMPAIGN_ID_PATTERN = /^[a-z2-7]{20}$/;
export const BUNDLED_ID_PATTERN = /^[a-z0-9-]{3,48}$/;

export function isCampaignId(value) {
    return typeof value === 'string' && CAMPAIGN_ID_PATTERN.test(value);
}

export function isBundledId(value) {
    return typeof value === 'string' && BUNDLED_ID_PATTERN.test(value);
}

export function cleanRoute(route) {
    const campaign = isCampaignId(route?.campaign) ? route.campaign : null;
    const chronicle = isCampaignId(route?.chronicle) ? route.chronicle : null;
    return { campaign, chronicle };
}
