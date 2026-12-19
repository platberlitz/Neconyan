import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { applyCampaignAssetOverrides, isBundledGm, subjectIdForSlot } from '../src/boxes-and-kitties/art/store.js';
import { hasGmReferenceBytes, prepareCampaignQigRequest } from '../src/boxes-and-kitties/art/qig.js';
import { openingArtJobs } from '../src/boxes-and-kitties/service.js';

const SHIPPED = Object.freeze({
    neutral: 'img/boxes-and-kitties/core/gm-beau-neutral.webp',
    smug: 'img/boxes-and-kitties/core/gm-beau-pleased.webp',
});
const FEDORA = '/api/boxes-and-kitties/campaigns/aaaaaaaaaaaaaaaaaaaa/assets/fedora-1';
const beau = { id: 'beau', kind: 'house', displayName: 'Beau' };
const custom = { id: 'gm-abc', kind: 'custom', displayName: 'Mira' };

function apply(assets, { gm = beau, manifest = null, gmSprites = SHIPPED } = {}) {
    return applyCampaignAssetOverrides({
        state: { scene: { location: 'bazaar' }, assets },
        art: { actorSprites: {} },
        gmSprites: { ...gmSprites },
        gm,
        assetsManifest: manifest,
    });
}

describe('Boxes & Kitties art identity', () => {
    it('names the subject of every slot', () => {
        assert.equal(subjectIdForSlot({ group: 'gm', key: 'neutral' }, 'beau'), 'gm:beau');
        assert.equal(subjectIdForSlot('gm:neutral', 'beau'), 'gm:beau');
        assert.equal(subjectIdForSlot('cast:c-nahida', 'beau'), 'cast:c-nahida');
        assert.equal(subjectIdForSlot('party:tighnari', 'beau'), 'party:tighnari');
        assert.equal(subjectIdForSlot('pc:neutral', 'beau'), 'pc');
        assert.equal(subjectIdForSlot('location:bazaar', 'beau'), 'location:bazaar');
        assert.equal(subjectIdForSlot('scene', 'beau'), 'scene');
        assert.equal(isBundledGm(beau), true);
        assert.equal(isBundledGm({ kind: 'bundled' }), true);
        assert.equal(isBundledGm(custom), false);
    });

    it('never lets an automatic picture overwrite an official House GM sprite', () => {
        const assets = { 'gm:neutral': { assetId: 'fedora-1', url: FEDORA, auto: true, subjectId: 'gm:beau' } };
        const out = apply(assets);
        assert.equal(out.gmSprites.neutral, SHIPPED.neutral);
        assert.equal(out.art.assignedSlots['gm:neutral'], undefined);
    });

    it('reads the automatic flag from the asset manifest for older saves', () => {
        const assets = { 'gm:neutral': { assetId: 'fedora-1', url: FEDORA } };
        const out = apply(assets, { manifest: { items: { 'fedora-1': { auto: true } } } });
        assert.equal(out.gmSprites.neutral, SHIPPED.neutral);
    });

    it('keeps a picture the player chose for the House GM', () => {
        const assets = { 'gm:neutral': { assetId: 'fedora-1', url: FEDORA, subjectId: 'gm:beau' } };
        const out = apply(assets, { manifest: { items: { 'fedora-1': { auto: false } } } });
        assert.equal(out.gmSprites.neutral, FEDORA);
    });

    it('rejects a GM slot drawn for someone else', () => {
        const assets = { 'gm:neutral': { assetId: 'other', url: FEDORA, subjectId: 'gm:bella' } };
        assert.equal(apply(assets).gmSprites.neutral, SHIPPED.neutral);
    });

    it('lets automatic art dress a custom GM', () => {
        const assets = { 'gm:neutral': { assetId: 'mira-1', url: FEDORA, auto: true, subjectId: 'gm:gm-abc' } };
        const out = apply(assets, { gm: custom, gmSprites: {} });
        assert.equal(out.gmSprites.neutral, FEDORA);
    });

    it('gm:default only fills expressions the House GM has no shipped sprite for', () => {
        const assets = { 'gm:default': { assetId: 'look-1', url: FEDORA, subjectId: 'gm:beau' } };
        const out = apply(assets);
        assert.equal(out.gmSprites.neutral, SHIPPED.neutral);
        assert.equal(out.gmSprites.smug, SHIPPED.smug);
        assert.equal(out.gmSprites.worried, FEDORA);
    });

    it('never writes a bare cast id that another actor could collide with', () => {
        const assets = { 'cast:c-nahida': { assetId: 'n-1', url: FEDORA, subjectId: 'cast:c-nahida' } };
        const out = apply(assets);
        assert.equal(out.art.actorSprites['cast:c-nahida'], FEDORA);
        assert.equal(out.art.actorSprites['c-nahida'], undefined);
    });

    it('never queues an opening sprite for Beau, Bella or Mecha-Kris', () => {
        for (const id of ['beau', 'bella', 'mecha-kris']) {
            for (const kind of ['house', 'bundled']) {
                const jobs = openingArtJobs({ background: true, gm: true }, {
                    state: { scene: { location: 'grand-bazaar' } },
                    campaign: { frozen: { gm: { id, kind } } },
                });
                assert.deepEqual(jobs.map(job => job.kind), ['background'], `${id} (${kind})`);
                assert.equal(jobs[0].slot, 'location:grand-bazaar');
            }
        }
        const custom = openingArtJobs({ gm: true }, { campaign: { frozen: { gm: { id: 'gm-abc', kind: 'custom' } } } });
        assert.deepEqual(custom, [{ kind: 'sprite', slot: 'gm:neutral', cutout: true, autoAssign: true }]);
    });

    it('gives every house GM a real identity reference for generated scenes', () => {
        for (const id of ['beau', 'bella', 'mecha-kris']) {
            for (const kind of ['house', 'bundled']) assert.equal(hasGmReferenceBytes('/nowhere', { id, kind }), true, `${id} (${kind})`);
        }
    });

    it('rejects an auto-assigned sprite that names no subject', () => {
        assert.throws(
            () => prepareCampaignQigRequest({ root: '/nowhere', campaignId: 'aaaaaaaaaaaaaaaaaaaa', kind: 'sprite' }),
            error => error.status === 400 && error.code === 'slot_required',
        );
    });
});
