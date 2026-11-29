import { expect } from '@playwright/test';

async function renderSearch(list, input, text) {
    // The search redraw is debounced. Clear first and wait for that render, then
    // wait for the render of this term: a count that already matched the previous
    // search is not proof that this fill has been drawn.
    await input.fill('');
    await expect(list).toHaveAttribute('data-rendered-search', '');
    await input.fill(text);
    await expect(list).toHaveAttribute('data-rendered-search', text);
}

/**
 * Types into the Agents search box and waits for the debounced redraw. Acting on a
 * card before that redraw can hit a row the filter is about to remove, and the blur
 * caused by the click no longer rebuilds the list under the pointer.
 */
export async function searchAgentList(page, text, { count = null, agentId = null } = {}) {
    const list = page.locator('#ica--agentList');
    await renderSearch(list, page.locator('#ica--search'), text);
    const cards = list.locator('.ica--agent-card');
    if (count !== null) await expect(cards).toHaveCount(count);
    if (agentId) await expect(list.locator(`.ica--agent-card[data-agent-id="${agentId}"]`)).toBeVisible();
}

/** Fills the agent library search and waits for its debounced result list. */
export async function searchAgentTemplates(page, text, { count = null, templateId = null } = {}) {
    const library = page.locator('.ica--template-browser');
    await renderSearch(library, page.locator('.ica--template-search'), text);
    const cards = library.locator('.ica--template-card');
    if (count !== null) await expect(cards).toHaveCount(count);
    if (templateId) await expect(library.locator(`.ica--template-card[data-id="${templateId}"]`)).toBeVisible();
}

/**
 * Shows every agent in the list. It opens on switched-on agents once any agent is on,
 * and that filter also applies to searches, so a switched-off agent would stay hidden.
 */
export async function showAllAgents(page) {
    const allTab = page.locator('#ica--agentTabs .ica--agent-tab[data-tab="all"]');
    await allTab.click();
    await expect(allTab).toHaveAttribute('aria-selected', 'true');
}

/** Opens the Library tab of the Agents workspace. */
export async function openAgentLibrary(page) {
    await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="library"]').click();
    await expect(page.locator('.ica--template-browser')).toBeVisible();
}

/** Goes back from the Library tab to the agent list. */
export async function closeAgentLibrary(page) {
    await page.locator('#ica--workspaceNav .ica--workspace-tab[data-workspace-view="manage"]').click();
    await expect(page.locator('.ica--template-browser')).toBeHidden();
}

/**
 * Adds a bundled agent from the Library tab and returns its id. Fresh accounts only
 * get a light starter set, so a test that needs any other bundled agent adds it here.
 */
export async function addAgentFromLibrary(page, templateId, name) {
    await openAgentLibrary(page);
    await searchAgentTemplates(page, name, { templateId });
    const saved = page.waitForResponse(response => response.url().endsWith('/api/in-chat-agents/save')
        && response.request().postDataJSON()?.sourceTemplateId === templateId);
    await page.locator(`.ica--template-browser .ica--template-card[data-id="${templateId}"] .ica--template-add`).click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    const id = response.request().postDataJSON().id;
    await expect.poll(() => page.evaluate(async agentId => {
        const store = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        return Boolean(store.getAgentById(agentId));
    }, id)).toBe(true);
    await closeAgentLibrary(page);
    return id;
}
