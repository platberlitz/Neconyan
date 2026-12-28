import express from 'express';
import storage from 'node-persist';
import { RateLimiterMemory } from 'rate-limiter-flexible';

import { uiText } from '../../public/scripts/ui-text.js';
import { chooseRequestLocale, getPageTranslations, renderPageTemplate } from '../page-translations.js';
import { cancelShare, createShare, listShares, openShare } from '../shares/store.js';
import { KEY_PREFIX } from '../users.js';

// The page was built in someone's browser and the server cannot clean it, so nothing in it may run, load or submit.
const PAGE_POLICY = [
    'default-src \'none\'', 'img-src data:', 'style-src \'unsafe-inline\'', 'base-uri \'none\'', 'form-action \'none\'',
    'frame-ancestors \'none\'', 'sandbox allow-popups allow-popups-to-escape-sandbox',
].join('; ');
const NOTICE = {
    title: uiText('Not found'),
    heading: uiText('This page isn\'t here'),
    advice: uiText('The link may have expired, been cancelled or been copied wrongly. Ask the person who sent it for a new one.'),
    busy: uiText('Too many requests. Wait a minute, then try again.'),
};
const NOT_FOUND = '<!doctype html><html lang="{{lang}}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>{{t title}}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 16px"><h1 style="font-size:1.4rem">{{t heading}}</h1><p>{{t advice}}</p>';

/**
 * Chooses the language of the notice. A visitor has no account, so the browser decides. The link is never looked at
 * here, and unless every text has a translation the whole notice is English.
 */
async function noticeLanguage(request, localesRoot) {
    const english = { locale: 'en', translations: new Map() };
    try {
        const locale = chooseRequestLocale(request, { localesRoot });
        const keys = Object.values(NOTICE);
        const translations = await getPageTranslations(locale, keys, { localesRoot });
        return keys.every(key => translations.get(key)) ? { locale, translations } : english;
    } catch (error) {
        console.error('Could not translate the shared page notice:', error);
        return english;
    }
}

const accountEnabled = async owner => Boolean((await storage.getItem(KEY_PREFIX + owner))?.enabled);

/** Opened without a login, so every kind of bad link gets the same answer. */
export function createShareReader({ userEnabled = accountEnabled, limiter = new RateLimiterMemory({ points: 120, duration: 60 }), localesRoot } = {}) {
    const reader = express.Router();
    reader.get('/:token', async (request, response) => {
        response.set({
            'Cache-Control': 'no-store',
            'Content-Security-Policy': PAGE_POLICY,
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
            'X-Robots-Tag': 'noindex, nofollow, noarchive',
        });
        try {
            await limiter.consume(request.ip || 'unknown');
        } catch {
            const { locale, translations } = await noticeLanguage(request, localesRoot);
            return response.status(429).vary('Accept-Language').set('Content-Language', locale).type('text/plain').send(translations.get(NOTICE.busy) ?? NOTICE.busy);
        }
        let page = null;
        try {
            const share = openShare(request.params.token);
            if (share && await userEnabled(share.owner)) page = share.page;
        } catch (error) {
            console.error('Could not open a shared page.', error);
        }
        if (page) return response.status(200).type('html').send(page);
        const { locale, translations } = await noticeLanguage(request, localesRoot);
        return response.status(404).vary('Accept-Language').set('Content-Language', locale).type('html')
            .send(renderPageTemplate(NOT_FOUND, { locale, translations, context: NOTICE }));
    });
    return reader;
}

export const router = express.Router();

const messages = {
    invalid: () => uiText('This page could not be shared. Close the Share screen, open it again and retry.'),
    too_large: () => uiText('This page is too large for a link. Save it as a web page instead.'),
    too_many: () => uiText('You have too many live links. Cancel one, then try again.'),
};

const route = handler => (request, response) => {
    response.set('Cache-Control', 'no-store');
    try {
        return response.json(handler(request.user.profile.handle, request.body ?? {}));
    } catch (error) {
        if (messages[error.code]) return response.status(error.status).json({ error: messages[error.code](), code: error.code });
        console.error('Could not update the share links.', error);
        return response.status(500).json({ error: uiText('The share links could not be updated. Check the server log, then try again.') });
    }
};

router.post('/list', route(owner => ({ shares: listShares(owner) })));
router.post('/create', route((owner, body) => ({ share: createShare(owner, body) })));
router.post('/cancel', route((owner, body) => ({ cancelled: cancelShare(owner, body.id), shares: listShares(owner) })));
