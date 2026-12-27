import express from 'express';

import { uiText } from '../../public/scripts/ui-text.js';
import { readPrices } from '../usage/prices.js';
import { withReferencePrices } from '../usage/reference-prices.js';
import { clearUsage, readUsage } from '../usage/store.js';

export const router = express.Router();

router.post('/read', async (request, response) => {
    try {
        const { directories } = request.user;
        const usage = readUsage(directories);
        return response.json({ ...usage, prices: await withReferencePrices(directories, usage.rows, readPrices(directories)) });
    } catch (error) {
        console.error('Could not read the usage totals.', error);
        return response.status(500).json({ error: uiText('The usage totals could not be read.') });
    }
});

router.post('/clear', async (request, response) => {
    try {
        await clearUsage(request.user.directories);
        return response.json({ ok: true });
    } catch (error) {
        console.error('Could not clear the usage totals.', error);
        return response.status(500).json({ error: uiText('The usage totals could not be cleared.') });
    }
});
