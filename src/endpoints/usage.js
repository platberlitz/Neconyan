import express from 'express';

import { uiText } from '../../public/scripts/ui-text.js';
import { readPrices } from '../usage/prices.js';
import { clearUsage, readUsage } from '../usage/store.js';

export const router = express.Router();

router.post('/read', (request, response) => {
    try {
        return response.json({ ...readUsage(request.user.directories), prices: readPrices(request.user.directories) });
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
