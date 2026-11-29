import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const readFixture = url => JSON.parse(readFileSync(url, 'utf8'));
const directory = new URL('./fixtures/scoped-captions/', import.meta.url);
const fixtures = [
    readFixture(new URL('./fixtures/localisation-batch2-scoped.json', import.meta.url)),
    ...readdirSync(directory).filter(name => name.endsWith('.json')).sort()
        .map(name => readFixture(new URL(name, directory))),
];

// These reviewed lists are independent of the runtime collector and the shipped dictionaries.
export const reviewedScopedKeys = fixtures.flatMap(fixture => fixture.keys);
export const retiredScoped = new Map(fixtures.flatMap(fixture => Object.entries(fixture.retiredScoped ?? {})));
export const retiredExact = new Set(fixtures.flatMap(fixture => fixture.retiredExact ?? []));
const registeredExact = new Set(fixtures.flatMap(fixture => fixture.existingExact));
export const independentExact = [...registeredExact].filter(text => !retiredExact.has(text));

assert.equal(new Set(reviewedScopedKeys).size, reviewedScopedKeys.length, 'scoped key listed in more than one fixture');
for (const key of retiredScoped.keys()) assert.ok(reviewedScopedKeys.includes(key), `unknown retired scoped key: ${key}`);
for (const text of retiredExact) assert.ok(registeredExact.has(text), `unknown retired ordinary key: ${text}`);
