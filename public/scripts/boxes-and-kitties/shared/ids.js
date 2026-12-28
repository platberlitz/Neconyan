const CAMPAIGN_ID_PATTERN = /^[a-z2-7]{20}$/;

export function isCampaignId(value) {
    return typeof value === 'string' && CAMPAIGN_ID_PATTERN.test(value);
}

export function cleanRoute(route) {
    const campaign = isCampaignId(route?.campaign) ? route.campaign : null;
    const chronicle = isCampaignId(route?.chronicle) ? route.chronicle : null;
    const setup = ['new', 'make'].includes(route?.setup) ? route.setup : null;
    return { campaign, chronicle, setup };
}
