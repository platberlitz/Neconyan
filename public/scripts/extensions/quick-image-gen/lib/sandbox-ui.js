import { getCurrentLocale, translate } from "../../../i18n.js";
import { uiText } from "../../../ui-text.js";
import { formatInterfaceCount, formatLocaleSlots } from "../../../localization-format.js";
import { SCOPED_CAPTIONS, shownStyleName } from "../captions.js";
import { prefersReducedUiMotion } from "../../../ui-motion.js";
import { VARIATION_CONFIRM_ABOVE, VARIATION_LIMIT } from "./sandbox-plan.js";
import {
    IMPORT_PROMPT_LIMIT, NEGATIVE_PRESETS, appendTags, applySuggestion, parsePromptFile, suggestTags,
} from "./sandbox-prompt-tools.js";

const ASPECTS = Object.freeze(["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"]);
const RECENT_LIMIT = 60;
// These services have no way to cancel a task that has started.
const UNCANCELLABLE_PROVIDERS = Object.freeze(["pixai", "kie"]);
const REMOVABLE_ATTRIBUTES = Object.freeze(["hidden", "disabled", "aria-disabled", "data-state", "src"]);

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
    })[character]);
}

// Updates "target" to match "source" and keeps every element that is still there, so a redraw
// cannot take focus, or swallow a tap that is half finished.
function morph(target, source) {
    const next = [...source.childNodes];
    for (const [index, node] of next.entries()) {
        const old = target.childNodes[index];
        const same = old && old.nodeType === node.nodeType && old.nodeName === node.nodeName
            && (node.nodeType !== Node.ELEMENT_NODE || old.getAttribute("data-key") === node.getAttribute("data-key"));
        if (!same) {
            if (old) old.replaceWith(node);
            else target.append(node);
            continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) {
            if (old.nodeValue !== node.nodeValue) old.nodeValue = node.nodeValue;
            continue;
        }
        for (const name of REMOVABLE_ATTRIBUTES) if (!node.hasAttribute(name)) old.removeAttribute(name);
        for (const { name, value } of node.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
        morph(old, node);
        if (old === document.activeElement && old.matches("input:not([type='checkbox'], [type='range']), textarea")) continue;
        if (old.matches("input[type='checkbox']")) old.checked = node.hasAttribute("checked");
        else if (old.matches("textarea")) old.value = node.textContent;
        else if (old.matches("input")) old.value = node.getAttribute("value") || "";
        else if (old.matches("select")) old.value = node.querySelector("option[selected]")?.value ?? old.options[0]?.value ?? "";
    }
    while (target.childNodes.length > next.length) target.lastChild.remove();
}

function formatElapsed(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// The Image Sandbox page. "api" is the controller plus the parts of Quick Image Gen the page may
// use; this file never touches settings or a chat itself.
export function createSandboxView(mount, api) {
    const fill = (text, ...values) => formatLocaleSlots(translate(text), ...values);
    const rendered = new WeakMap();
    let pinned = null;
    let message = "";
    let suggestions = [];
    let recentFilter = "";
    let promptBeforeAi = null;
    let aiRequest = null;
    let dragDepth = 0;
    let destroyed = false;

    const button = (action, icon, label, { extra = "", attributes = "" } = {}) => `<button type="button" class="menu_button ${extra}" data-action="${action}" ${attributes}><span class="fa-solid ${icon}" aria-hidden="true"></span><span>${label}</span></button>`;
    const drawer = (key, label, open) => `<button type="button" class="menu_button qig-sandbox-drawer" data-action="toggle" data-open="${key}" aria-expanded="${open}"><span>${label}</span><span class="fa-solid ${open ? "fa-chevron-up" : "fa-chevron-down"}" aria-hidden="true"></span></button>`;

    mount.innerHTML = `
        <div class="qig-sandbox" data-qig-sandbox>
            <section class="qig-sandbox-controls" aria-label="${escapeHtml(translate(uiText("Prompt and settings")))}">
                <div class="qig-sandbox-summary" data-region="summary"></div>
                <div class="qig-sandbox-prompt">
                    <label for="qig-sandbox-prompt">${translate(uiText("Prompt"))}</label>
                    <textarea id="qig-sandbox-prompt" class="text_pole" rows="4" maxlength="20000" data-draft="prompt" placeholder="${escapeHtml(translate(uiText("Describe the picture you want")))}"></textarea>
                    <div class="qig-sandbox-chips" data-region="suggestions"></div>
                    <div data-region="helpers"></div>
                </div>
                <div class="qig-sandbox-tabs" role="tablist" aria-label="${escapeHtml(translate(uiText("Sandbox sections")))}" data-region="tabs"></div>
                <div class="qig-sandbox-panel" role="tabpanel" id="qig-sandbox-panel" tabindex="-1" data-region="panel"></div>
            </section>
            <section class="qig-sandbox-stage" aria-label="${escapeHtml(translate(uiText("Picture")))}" data-region="stage"></section>
            <div class="qig-sandbox-bar" data-region="bar"></div>
            <div class="qig-sandbox-live" role="status" aria-live="polite" data-region="live"></div>
            <input type="file" data-file="images" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
            <input type="file" data-file="metadata" accept="image/png" hidden>
            <input type="file" data-file="prompts" accept=".txt,text/plain" hidden>
        </div>`;
    const root = mount.querySelector(".qig-sandbox");
    const promptBox = root.querySelector("#qig-sandbox-prompt");
    const region = name => root.querySelector(`[data-region="${name}"]`);
    const fileInput = name => root.querySelector(`[data-file="${name}"]`);

    function paint(name, html) {
        const element = region(name);
        if (rendered.get(element) === html) return;
        rendered.set(element, html);
        const template = document.createElement("template");
        template.innerHTML = html.replace(/>\s+</g, "><").trim();
        morph(element, template.content);
    }

    const options = (items, selected) => items
        .map(({ id, name }) => `<option value="${escapeHtml(id)}" ${id === selected ? "selected" : ""}>${escapeHtml(name)}</option>`).join("");
    // For display only: some services have a description instead of a name.
    const shownProviders = () => api.listProviders().map(({ id, name }) => ({ id, name: name && translate(name) }));
    const providerName = id => shownProviders().find(provider => provider.id === id)?.name || id || "";
    const thumbnail = entry => entry.thumbnail || entry.url;

    function groupOf(job, jobs) {
        return job.group ? jobs.filter(item => item.group === job.group) : [job];
    }

    function renderSummary(info) {
        const { width, height } = info.values;
        const parts = [providerName(info.provider), info.modelName, width && height ? `${width} × ${height}` : ""].filter(Boolean);
        const warnings = info.warnings.length ? `
            <div class="qig-sandbox-callout" role="note">
                ${info.warnings.map(text => `<p>${escapeHtml(translate(text))}</p>`).join("")}
                ${button("open-settings", "fa-gear", translate(uiText("Open Quick Image Gen settings")))}
            </div>` : "";
        paint("summary", `
            <div class="qig-sandbox-summary-line">
                <span data-i18n-ignore>${escapeHtml(parts.join(" · "))}</span>
                ${button("change", "fa-sliders", SCOPED_CAPTIONS.change(translate))}
            </div>${warnings}`);
    }

    function renderHelpers({ draft }, info) {
        const { open } = draft;
        const writing = Boolean(aiRequest);
        const ai = open.ai ? `
            <div class="qig-sandbox-box" data-key="ai">
                <label for="qig-sandbox-ai">${translate(uiText("What should the prompt describe?"))}</label>
                <textarea id="qig-sandbox-ai" class="text_pole" rows="2" maxlength="2000" data-draft="aiRequest">${escapeHtml(draft.aiRequest)}</textarea>
                <div class="qig-sandbox-pair" role="group" aria-label="${escapeHtml(translate(uiText("Prompt style")))}">
                    <button type="button" class="menu_button" data-action="ai-style" data-value="tags" aria-pressed="${draft.aiStyle === "tags"}">${translate(uiText("Tags"))}</button>
                    <button type="button" class="menu_button" data-action="ai-style" data-value="natural" aria-pressed="${draft.aiStyle === "natural"}">${translate(uiText("Sentences"))}</button>
                </div>
                <div class="qig-sandbox-pair">
                    ${writing ? button("ai-stop", "fa-stop", translate(uiText("Stop writing"))) : button("ai-write", "fa-wand-magic-sparkles", translate(uiText("Write prompt")))}
                    ${button("ai-undo", "fa-rotate-left", translate(uiText("Undo")), { attributes: promptBeforeAi === null ? "disabled" : "" })}
                </div>
                <p class="qig-sandbox-note">${translate(uiText("Uses your text model. Nothing from the open chat is sent. The new prompt replaces the one above."))}</p>
            </div>` : "";
        const negative = open.negative ? `
            <div class="qig-sandbox-box" data-key="negative">
                <label for="qig-sandbox-negative">${translate(uiText("Negative prompt"))}</label>
                <textarea id="qig-sandbox-negative" class="text_pole" rows="3" maxlength="20000" data-draft="negative">${escapeHtml(draft.negative)}</textarea>
                ${info.supportsNegative ? "" : `<p class="qig-sandbox-note">${translate(uiText("This service ignores the negative prompt."))}</p>`}
                <div class="qig-sandbox-chips" role="group" aria-label="${escapeHtml(translate(uiText("Add to the negative prompt")))}">
                    ${NEGATIVE_PRESETS.map(({ id, label }) => `<button type="button" class="menu_button" data-action="negative-preset" data-value="${id}">${translate(label)}</button>`).join("")}
                </div>
            </div>` : "";
        paint("helpers", `
            <div class="qig-sandbox-pair">
                ${drawer("ai", translate(uiText("Write with AI")), open.ai)}
                ${drawer("negative", translate(uiText("Negative prompt")), open.negative)}
            </div>${ai}${negative}`);
    }

    function renderSuggestions() {
        paint("suggestions", suggestions
            .map(tag => `<button type="button" class="menu_button" data-action="suggest" data-value="${escapeHtml(tag)}" data-i18n-ignore>${escapeHtml(tag)}</button>`).join(""));
    }

    function renderTabs({ draft, jobs, images }) {
        const waiting = jobs.filter(job => ["queued", "running"].includes(job.state)).length;
        const tabs = [
            ["settings", translate(uiText("Settings")), 0],
            ["images", translate(uiText("Images")), images.length],
            ["variations", translate(uiText("Variations")), 0],
            ["queue", translate(uiText("Queue")), waiting],
            ["recent", SCOPED_CAPTIONS.recentTab(translate), 0],
        ];
        paint("tabs", tabs.map(([id, label, count]) => `<button type="button" role="tab" class="menu_button" id="qig-sandbox-tab-${id}" data-action="tab" data-value="${id}" aria-controls="qig-sandbox-panel" aria-selected="${draft.tab === id}" tabindex="${draft.tab === id ? 0 : -1}"><span>${label}</span>${count ? `<span class="qig-sandbox-count">${count}</span>` : ""}</button>`).join(""));
        region("panel").setAttribute("aria-labelledby", `qig-sandbox-tab-${draft.tab}`);
    }

    const field = (label, control, note = "") => `<label class="qig-sandbox-field"><span>${label}</span>${control}${note ? `<small>${note}</small>` : ""}</label>`;
    const numberInput = (key, value, { min, max, step = 1 }) => `<input type="number" class="text_pole" inputmode="decimal" data-override="${key}" value="${escapeHtml(value ?? "")}" min="${min}" max="${max}" step="${step}">`;
    const toggle = (attribute, label, checked, note = "") => `<label class="qig-sandbox-toggle checkbox_label"><input type="checkbox" ${attribute} ${checked ? "checked" : ""}><span>${label}${note ? `<small>${note}</small>` : ""}</span></label>`;

    function modelControl(info) {
        if (!info.hasModel) return "";
        const model = info.values.model ?? "";
        const known = info.models.length && (!model || info.models.some(item => item.id === model));
        return field(translate(uiText("Model")), known
            ? `<select class="text_pole" data-key="model-list" data-override="model" data-i18n-ignore>${options(info.models, model)}</select>`
            : `<input type="text" class="text_pole" data-key="model-text" data-override="model" value="${escapeHtml(model)}" autocomplete="off" spellcheck="false">`);
    }

    function settingsPanel({ draft }, info) {
        const { values, capabilities } = info;
        const configurations = [{ id: "", name: translate(uiText("Quick Image Gen settings")) }, ...api.listConfigurations()];
        const base = Math.min(values.width, values.height);
        const aspects = ASPECTS.map(ratio => {
            const [width, height] = api.dimensionsForAspect(ratio, base);
            const active = width === values.width && height === values.height;
            return `<button type="button" class="menu_button" data-action="aspect" data-value="${ratio}" aria-pressed="${active}">${ratio}</button>`;
        }).join("");
        const seed = Number(values.seed);
        const seedRow = capabilities.seed === false ? "" : `
            <div class="qig-sandbox-field" data-key="seed">
                <label for="qig-sandbox-seed">${translate(uiText("Seed"))}</label>
                <div class="qig-sandbox-inline">
                    <input id="qig-sandbox-seed" type="number" class="text_pole" inputmode="numeric" data-override="seed" value="${seed >= 0 ? seed : ""}" min="0" max="4294967295" placeholder="${escapeHtml(translate(uiText("Random")))}">
                    ${button("seed-random", "fa-dice", translate(uiText("Random")))}
                    ${button("seed-next", "fa-plus", translate(uiText("Next seed")), { attributes: seed >= 0 ? "" : "disabled" })}
                </div>
            </div>`;
        const fine = draft.open.fine ? `
            <div class="qig-sandbox-box" data-key="fine">
                <div class="qig-sandbox-grid">
                    ${capabilities.steps === false ? "" : field(translate(uiText("Steps")), numberInput("steps", values.steps, { min: 1, max: 150 }))}
                    ${capabilities.cfgScale === false ? "" : field(translate(uiText("CFG")), numberInput("cfgScale", values.cfgScale, { min: 0, max: 30, step: 0.5 }))}
                </div>
                ${capabilities.sampler === false ? "" : field(translate(uiText("Sampler")), `<select class="text_pole" data-override="sampler" data-i18n-ignore>${options(api.listSamplers(), values.sampler)}</select>`)}
                ${capabilities.sequentialSeeds === false ? "" : toggle("data-override=\"sequentialSeeds\"", translate(uiText("Sequential seeds")), values.sequentialSeeds)}
                ${info.usesExtraInstructions ? field(translate(uiText("Extra instructions")), `<textarea class="text_pole" rows="3" data-override="extraInstructions">${escapeHtml(values.extraInstructions || "")}</textarea>`) : ""}
                ${toggle("data-override=\"saveToServer\"", translate(uiText("Save to server")), values.saveToServer)}
                <div class="qig-sandbox-actions">
                    ${button("read-metadata", "fa-file-import", translate(uiText("Read settings from image")))}
                    ${button("save-configuration", "fa-floppy-disk", translate(uiText("Save as configuration")))}
                    ${button("apply", "fa-check", translate(uiText("Apply to Quick Image Gen")))}
                    ${button("open-settings", "fa-gear", translate(uiText("Open Quick Image Gen settings")))}
                    ${button("open-logs", "fa-list-check", translate(uiText("Logs")))}
                    ${button("reset", "fa-rotate-left", translate(uiText("Reset Sandbox")))}
                </div>
            </div>` : "";
        return `
            <p class="qig-sandbox-note">${translate(uiText("Changes here stay in the Sandbox."))}</p>
            ${field(translate(uiText("Service")), `<select class="text_pole" data-override="provider" data-i18n-ignore>${options(shownProviders(), info.provider)}</select>`,
        info.ignored.length ? fill(uiText("This service ignores: ${0}."), info.ignored.map(label => translate(label)).join(", ")) : "")}
            ${field(translate(uiText("Configuration")), `<select class="text_pole" data-configuration data-i18n-ignore>${options(configurations, draft.configurationId)}</select>`)}
            ${modelControl(info)}
            ${field(translate(uiText("Style")), `<select class="text_pole" data-override="style">${options(api.listStyles().map(({ id, name }) => ({ id, name: shownStyleName(id, name, translate) })), values.style)}</select>`)}
            <div class="qig-sandbox-field" role="group" aria-label="${escapeHtml(translate(uiText("Size")))}" data-key="size">
                <span>${translate(uiText("Size"))}</span>
                <div class="qig-sandbox-chips">${aspects}</div>
                <div class="qig-sandbox-grid">
                    ${field(translate(uiText("Width")), numberInput("width", values.width, { min: 256, max: 2048, step: 8 }))}
                    ${field(translate(uiText("Height")), numberInput("height", values.height, { min: 256, max: 2048, step: 8 }))}
                </div>
            </div>
            <div class="qig-sandbox-field" role="group" aria-label="${escapeHtml(translate(uiText("Number of images")))}" data-key="count">
                <span>${translate(uiText("Number of images"))}</span>
                <div class="qig-sandbox-stepper">
                    <button type="button" class="menu_button" data-action="count" data-value="-1" aria-label="${escapeHtml(translate(uiText("One fewer image")))}" ${values.batchCount <= 1 ? "disabled" : ""}><span class="fa-solid fa-minus" aria-hidden="true"></span></button>
                    <output>${escapeHtml(values.batchCount)}</output>
                    <button type="button" class="menu_button" data-action="count" data-value="1" aria-label="${escapeHtml(translate(uiText("One more image")))}" ${values.batchCount >= 10 ? "disabled" : ""}><span class="fa-solid fa-plus" aria-hidden="true"></span></button>
                </div>
            </div>
            ${seedRow}
            ${toggle("data-override=\"appendQuality\"", translate(uiText("Add quality tags")), values.appendQuality)}
            ${toggle("data-gallery", translate(uiText("Add to Gallery")), draft.addToGallery, translate(uiText("The Gallery keeps the newest 50 pictures on this device. Turn this off to keep Sandbox pictures on this page only.")))}
            ${drawer("fine", translate(uiText("Fine-tuning")), draft.open.fine)}${fine}`;
    }

    function imagesPanel({ images }, info) {
        const tray = images.map(image => `
            <li data-key="image-${image.id}"><img src="${escapeHtml(image.source)}" alt="${escapeHtml(image.name || translate(uiText("Input image")))}" data-i18n-ignore>
                <button type="button" class="menu_button" data-action="image-remove" data-value="${image.id}" aria-label="${escapeHtml(translate(uiText("Remove image")))}"><span class="fa-solid fa-xmark" aria-hidden="true"></span></button></li>`).join("");
        const use = info.provider === "local"
            ? translate(uiText("This service uses the last image as its starting picture."))
            : translate(uiText("This service uses these images as references."));
        return `
            <p class="qig-sandbox-note" ${info.acceptsImages ? "" : "data-state=\"warning\""}>${info.acceptsImages ? use : translate(uiText("This service does not take input images."))}</p>
            ${tray ? `<ul class="qig-sandbox-tray">${tray}</ul>` : ""}
            <div class="qig-sandbox-pair">
                ${button("images-add", "fa-upload", translate(uiText("Add images")))}
                ${button("images-clear", "fa-xmark", translate(uiText("Clear")), { attributes: images.length ? "" : "disabled" })}
            </div>
            <p class="qig-sandbox-note">${translate(uiText("Paste or drop images anywhere on this page. Only images shown here are sent, not the references saved in Quick Image Gen."))}</p>
            ${info.usesStrength ? field(translate(uiText("Strength")), `<span class="qig-sandbox-inline"><input type="range" data-override="strength" min="0" max="1" step="0.05" value="${escapeHtml(info.values.strength ?? 0.75)}"><output>${escapeHtml(info.values.strength ?? 0.75)}</output></span>`, translate(uiText("Higher values change the picture more."))) : ""}`;
    }

    function axisControl(axis, index) {
        const attributes = `class="text_pole" data-axis="${index}"`;
        if (axis.kind === "none") return "";
        if (axis.kind === "configuration" || axis.kind === "sampler") {
            const items = axis.kind === "sampler" ? api.listSamplers() : api.listConfigurations();
            const chosen = axis.values.split("\n");
            if (!items.length) return `<p class="qig-sandbox-note" data-key="axis-empty">${translate(uiText("You have no saved configurations yet."))}</p>`;
            return `<div class="qig-sandbox-checks" data-key="axis-${axis.kind}" data-i18n-ignore>${items.map(({ id, name }) => `<label class="checkbox_label" data-key="${escapeHtml(id)}"><input type="checkbox" data-axis-choice="${index}" value="${escapeHtml(id)}" ${chosen.includes(id) ? "checked" : ""}><span>${escapeHtml(name)}</span></label>`).join("")}</div>`;
        }
        if (axis.kind === "prompt") return field(translate(uiText("Prompts, one per line")), `<textarea ${attributes} rows="4">${escapeHtml(axis.values)}</textarea>`);
        const examples = { steps: "20, 28, 36", cfgScale: "5, 7, 9", seed: "1, 2, 3", size: "512x768, 768x512" };
        return field(translate(uiText("Values, separated by commas")), `<input type="text" ${attributes} data-key="axis-${axis.kind}" value="${escapeHtml(axis.values)}" placeholder="${examples[axis.kind]}" autocomplete="off">`);
    }

    function variationSummary() {
        const { total, factors, invalid } = api.countVariations();
        if (invalid.length) return { total, blocked: true, text: fill(uiText("These values cannot be used: ${0}."), invalid.join(", ")) };
        if (total > VARIATION_LIMIT) return { total, blocked: true, text: formatInterfaceCount("sandbox_too_many", total, { translate, getCurrentLocale }, VARIATION_LIMIT) };
        if (total < 2) return { total, blocked: true, text: translate(uiText("Add at least two values to compare.")) };
        return { total, blocked: false, text: formatInterfaceCount("sandbox_images", total, { translate, getCurrentLocale }, factors.length > 1 ? `${factors.join(" × ")} = ${total}` : total) };
    }

    function variationsPanel({ draft, busy }) {
        const kinds = [
            { id: "none", name: SCOPED_CAPTIONS.varyNothing(translate) }, { id: "prompt", name: translate(uiText("Prompt")) },
            { id: "configuration", name: translate(uiText("Configuration")) }, { id: "steps", name: translate(uiText("Steps")) },
            { id: "cfgScale", name: translate(uiText("CFG")) }, { id: "sampler", name: translate(uiText("Sampler")) },
            { id: "seed", name: translate(uiText("Seed")) }, { id: "size", name: translate(uiText("Size")) },
        ];
        const labels = [translate(uiText("Change this")), translate(uiText("And this"))];
        const summary = variationSummary();
        return `
            <p class="qig-sandbox-note">${translate(uiText("Draw one picture for every combination. In your prompt, [cat|dog] tries both words."))}</p>
            ${draft.axes.map((axis, index) => `<div class="qig-sandbox-box" data-key="axis-${index}">
                ${field(labels[index], `<select class="text_pole" data-axis-kind="${index}">${options(kinds, axis.kind)}</select>`)}
                ${axisControl(axis, index)}</div>`).join("")}
            <p class="qig-sandbox-total" ${summary.blocked ? "data-state=\"warning\"" : ""} data-i18n-ignore>${escapeHtml(summary.text)}</p>
            ${button("variations", "fa-layer-group", translate(uiText("Generate variations")), { attributes: summary.blocked || busy ? "disabled" : "" })}`;
    }

    const JOB_STATES = {
        queued: () => SCOPED_CAPTIONS.jobWaiting(translate), running: () => SCOPED_CAPTIONS.jobDrawing(translate), done: () => translate(uiText("Done")),
        failed: () => translate(uiText("Failed")), cancelled: () => translate(uiText("Stopped")),
    };

    function queuePanel({ jobs, paused }) {
        const list = jobs.slice().reverse().map(job => {
            const active = ["queued", "running"].includes(job.state);
            const detail = [providerName(job.provider), job.label].filter(Boolean).join(" · ");
            return `<li data-key="job-${job.id}">
                <div class="qig-sandbox-job"><strong data-i18n-ignore>${escapeHtml(job.prompt.slice(0, 140))}</strong>
                    <small data-i18n-ignore>${escapeHtml(detail)}</small>
                    <span class="qig-sandbox-state" data-state="${job.state}">${JOB_STATES[job.state]()}</span></div>
                <div class="qig-sandbox-inline">
                    ${active ? button("job-cancel", "fa-xmark", translate(uiText("Cancel")), { attributes: `data-value="${job.id}"` }) : `
                    ${button("job-retry", "fa-rotate-right", translate(uiText("Try again")), { attributes: `data-value="${job.id}"` })}
                    ${button("job-remove", "fa-xmark", translate(uiText("Remove")), { attributes: `data-value="${job.id}"` })}`}
                </div></li>`;
        }).join("");
        const active = jobs.some(job => ["queued", "running"].includes(job.state));
        const finished = jobs.some(job => !["queued", "running"].includes(job.state));
        return `
            ${paused ? `<div class="qig-sandbox-callout" data-key="paused"><p>${translate(uiText("The queue is paused."))}</p>${button("resume", "fa-play", translate(uiText("Resume")))}</div>` : ""}
            <div class="qig-sandbox-actions" data-key="queue-actions">
                ${button("import-prompts", "fa-upload", translate(uiText("Import prompts")))}
                ${button("stop-all", "fa-stop", translate(uiText("Stop all")), { attributes: active ? "" : "disabled" })}
                ${button("clear-finished", "fa-check", translate(uiText("Clear finished")), { attributes: finished ? "" : "disabled" })}
            </div>
            ${list ? `<ul class="qig-sandbox-jobs" data-key="jobs">${list}</ul>` : `<p class="qig-sandbox-note" data-key="jobs-empty">${translate(uiText("The queue is empty. Use + Queue to line up pictures."))}</p>`}`;
    }

    function recentEntries({ results }) {
        const seen = new Set();
        const query = recentFilter.trim().toLowerCase();
        return [...results.map(result => result.entry), ...api.listGallery()].filter(entry => {
            const key = entry.id || entry.url;
            if (seen.has(key)) return false;
            seen.add(key);
            return !query || String(entry.prompt || "").toLowerCase().includes(query);
        }).slice(0, RECENT_LIMIT);
    }

    function recentPanel(state) {
        const entries = recentEntries(state);
        const cards = entries.map((entry, index) => `
            <li data-key="recent-${escapeHtml(entry.id || index)}">
                <button type="button" class="qig-sandbox-thumb" data-action="recent-view" data-value="${index}" aria-label="${escapeHtml(translate(uiText("View picture")))}"><img src="${escapeHtml(thumbnail(entry))}" alt="" loading="lazy"></button>
                <p data-i18n-ignore>${escapeHtml(String(entry.prompt || "").slice(0, 90))}</p>
                ${button("recent-open", "fa-paintbrush", translate(uiText("Open in Sandbox")), { attributes: `data-value="${index}"` })}
                ${button("recent-download", "fa-download", translate(uiText("Download")), { attributes: `data-value="${index}"` })}
            </li>`).join("");
        return `
            ${field(translate(uiText("Search prompts")), `<input type="search" class="text_pole" data-recent-filter value="${escapeHtml(recentFilter)}">`)}
            ${cards ? `<ul class="qig-sandbox-recent" data-key="recent">${cards}</ul>` : `<p class="qig-sandbox-note" data-key="recent-empty">${recentFilter ? translate(uiText("No pictures match.")) : translate(uiText("Pictures from the Sandbox and your Gallery appear here."))}</p>`}`;
    }

    function renderPanel(state, info) {
        const panels = { settings: settingsPanel, images: imagesPanel, variations: variationsPanel, queue: queuePanel, recent: recentPanel };
        paint("panel", `<div data-key="${state.draft.tab}" class="qig-sandbox-panel-body">${panels[state.draft.tab](state, info)}</div>`);
    }

    function stageNote(state) {
        if (message) return `<p class="qig-sandbox-callout" role="alert" data-key="message">${escapeHtml(message)}</p>`;
        if (state.busy) return "";
        const last = state.jobs.filter(job => job.endedAt).sort((a, b) => b.endedAt - a.endedAt || b.id - a.id)[0];
        if (!last) return "";
        const group = groupOf(last, state.jobs);
        const drew = group.reduce((total, job) => total + job.entries.length, 0);
        const failed = group.reduce((total, job) => total + (job.failures.length || (job.state === "failed" ? 1 : 0)), 0);
        const problem = group.find(job => job.error)?.error || group.find(job => job.failures.length)?.failures[0].error;
        if (group.some(job => job.state === "cancelled")) {
            const uncancellable = group.find(job => job.startedAt && job.state === "cancelled" && UNCANCELLABLE_PROVIDERS.includes(job.provider));
            return `<div class="qig-sandbox-callout" data-key="stopped"><p>${translate(uiText("Stopped."))}</p>${uncancellable ? `<p data-i18n-ignore>${escapeHtml(fill(uiText("${0} cannot cancel a task once it has started, so it may still finish and use credits there."), providerName(uncancellable.provider)))}</p>` : ""}</div>`;
        }
        if (!failed) return "";
        const cause = api.errorText(problem);
        const text = drew ? fill(uiText("Drew ${0} of ${1}. ${2} failed: ${3}"), drew, drew + failed, failed, cause) : cause;
        const retry = group.length === 1 ? button("job-retry", "fa-rotate-right", translate(uiText("Try again")), { attributes: `data-value="${last.id}"` }) : "";
        return `<div class="qig-sandbox-callout" role="alert" data-key="failed">
            ${drew ? "" : `<strong>${translate(uiText("The picture could not be drawn"))}</strong>`}
            <p data-i18n-ignore>${escapeHtml(text)}</p>
            <div class="qig-sandbox-actions">${retry}${button("open-logs", "fa-list-check", translate(uiText("Open logs")))}${button("open-settings", "fa-gear", translate(uiText("Open Quick Image Gen settings")))}</div></div>`;
    }

    function progressText(state) {
        const job = state.jobs.find(item => item.state === "running");
        if (!job) return translate(uiText("Getting ready..."));
        const group = groupOf(job, state.jobs);
        const [index, count] = group.length > 1
            ? [group.indexOf(job), group.length]
            : [job.progress?.index ?? 0, job.progress?.count ?? job.count];
        return fill(uiText("Drawing image ${0} of ${1}"), index + 1, count);
    }

    function currentResult({ results, busy }) {
        return results.find(result => result.entry === pinned) || (busy ? null : results[0]) || null;
    }

    function renderStage(state) {
        const current = currentResult(state);
        const job = state.jobs.find(item => item.state === "running");
        const progress = state.busy ? `<div class="qig-sandbox-progress" data-key="progress">
            <strong data-i18n-ignore>${escapeHtml(progressText(state))}</strong><span data-elapsed></span>
            ${job?.status ? `<small data-i18n-ignore>${escapeHtml(job.status)}</small>` : ""}</div>` : "";
        let picture = "";
        if (current) {
            const { entry, label, jobId } = current;
            const metadata = entry.metadataSettings || {};
            const source = state.jobs.find(item => item.id === jobId);
            const caption = [
                providerName(metadata.provider || entry.provider),
                metadata.width && metadata.height ? `${metadata.width} × ${metadata.height}` : "",
                Number(metadata.seed) >= 0 ? formatLocaleSlots(SCOPED_CAPTIONS.seedNumber(translate), metadata.seed) : "",
                source?.state === "done" && source.entries.length === 1 ? formatElapsed(source.endedAt - source.startedAt) : "",
                label,
            ].filter(Boolean).join(" · ");
            const { open } = state.draft;
            picture = `
                <figure class="qig-sandbox-figure" data-key="figure">
                    <button type="button" class="qig-sandbox-picture" data-action="view" aria-label="${escapeHtml(translate(uiText("View full size")))}"><img src="${escapeHtml(entry.url)}" alt="${escapeHtml(entry.prompt)}" data-i18n-ignore></button>
                    <figcaption data-i18n-ignore>${escapeHtml(caption)}</figcaption>
                </figure>`;
            const more = open.more ? `<div class="qig-sandbox-actions" data-key="more-actions">
                ${button("lock-seed", "fa-lock", translate(uiText("Lock seed")), { attributes: Number(metadata.seed) >= 0 ? "" : "disabled" })}
                ${button("copy-prompt", "fa-copy", translate(uiText("Copy prompt")))}
                ${api.getEffectiveSettings().provider === "pixai" ? button("edit-pixai", "fa-pen", translate(uiText("Edit with PixAI"))) : ""}
                ${button("compare", "fa-code-compare", translate(uiText("Compare")), { attributes: state.results.length > 1 ? "" : "disabled" })}
                ${button("open-gallery", "fa-images", translate(uiText("Open Gallery")))}
                ${button("download-all", "fa-download", translate(uiText("Download all")), { attributes: state.results.length > 1 ? "" : "disabled" })}</div>` : "";
            picture += `<div class="qig-sandbox-result" data-key="result">
                <div class="qig-sandbox-actions">
                    ${button("download", "fa-download", translate(uiText("Download")))}
                    ${button("use-input", "fa-image", translate(uiText("Use as input")))}
                    ${button("vary", "fa-dice", translate(uiText("Vary")), { attributes: `title="${escapeHtml(translate(uiText("Same prompt and settings, new seed")))}"` })}
                    ${button("insert", "fa-comment", translate(uiText("Insert into chat")), { attributes: api.hasChat() ? "" : `disabled title="${escapeHtml(translate(uiText("Open a chat first")))}"` })}
                </div>${drawer("more", translate(uiText("More actions")), open.more)}${more}</div>`;
        } else if (state.busy) {
            const [width, height] = job?.size || [1, 1];
            picture = `<div class="qig-sandbox-placeholder" data-key="placeholder" style="aspect-ratio: ${Number(width) || 1} / ${Number(height) || 1}" aria-hidden="true"></div>`;
        }
        const note = stageNote(state);
        const empty = !current && !state.busy && !note ? `<div class="qig-sandbox-empty" data-key="empty"><strong>${translate(uiText("Nothing drawn yet"))}</strong><p>${translate(uiText("Type what you want to see, then press Generate."))}</p></div>` : "";
        const strip = state.results.length > 1 || (state.busy && state.results.length) ? `
            <div class="qig-sandbox-filmstrip" role="group" aria-label="${escapeHtml(translate(uiText("Pictures from this session")))}" data-key="filmstrip">
                ${state.results.map((result, index) => `<button type="button" class="qig-sandbox-thumb" data-key="result-${escapeHtml(result.entry.id || index)}" data-action="pick" data-value="${index}" aria-pressed="${result === current}" title="${escapeHtml(result.label || result.entry.prompt)}" aria-label="${escapeHtml(formatLocaleSlots(SCOPED_CAPTIONS.pictureNumber(translate), state.results.length - index))}" data-i18n-ignore><img src="${escapeHtml(thumbnail(result.entry))}" alt="" loading="lazy">${result.label ? `<span>${escapeHtml(result.label)}</span>` : ""}</button>`).join("")}
            </div>` : "";
        paint("stage", `${progress}${note}${empty}${picture.replace("<div class=\"qig-sandbox-result\"", `${strip}<div class="qig-sandbox-result"`)}${current ? "" : strip}`);
        updateElapsed();
    }

    function renderBar(state) {
        const paused = state.paused ? `<div class="qig-sandbox-paused" data-key="paused"><span data-i18n-ignore>${escapeHtml(fill(uiText("Queue paused, ${0} waiting"), state.waiting))}</span>${button("resume", "fa-play", translate(uiText("Resume")))}</div>` : "";
        paint("bar", `${paused}<div class="qig-sandbox-pair" data-key="main">
            ${state.busy ? button("stop", "fa-stop", translate(uiText("Stop"))) : button("generate", "fa-paintbrush", translate(uiText("Generate")), { extra: "menu_button_primary" })}
            ${button("queue", "fa-plus", SCOPED_CAPTIONS.addToQueue(translate))}</div>`);
        const live = state.busy ? progressText(state) : "";
        paint("live", escapeHtml(live));
    }

    function growPrompt() {
        promptBox.style.height = "auto";
        promptBox.style.height = `${promptBox.scrollHeight + promptBox.offsetHeight - promptBox.clientHeight}px`;
    }

    function render() {
        if (destroyed) return;
        const state = api.getState();
        const info = api.describe();
        if (promptBox.value !== state.draft.prompt) {
            promptBox.value = state.draft.prompt;
            growPrompt();
        }
        renderSummary(info);
        renderSuggestions();
        renderHelpers(state, info);
        renderTabs(state);
        renderPanel(state, info);
        renderStage(state);
        renderBar(state);
    }

    function updateElapsed() {
        const element = root.querySelector("[data-elapsed]");
        const job = api.getState().jobs.find(item => item.state === "running");
        if (element) element.textContent = job ? formatElapsed(Date.now() - job.startedAt) : "";
    }

    // Pressed buttons end here: "warning" is the reason nothing was started.
    function submitted(warning) {
        message = warning ? translate(warning) : "";
        if (!warning) pinned = null;
        render();
        readingAt = null;
        // From the top, because the stage grows once the picture and its buttons arrive.
        region("stage").scrollIntoView({ block: "start" });
        if (warning === "Type a prompt first.") promptBox.focus();
    }

    function generate() {
        if (!api.getState().busy) submitted(api.generate());
    }

    function enqueue(prompts = null) {
        const warning = api.enqueue(prompts);
        if (warning) return submitted(warning);
        message = "";
        const count = prompts?.length || 1;
        api.toast.success(count > 1 ? formatInterfaceCount("sandbox_prompts_added", count, { translate, getCurrentLocale }) : translate(uiText("Added to the queue.")), "Image Sandbox");
        render();
    }

    async function runVariations() {
        const { total, blocked } = variationSummary();
        if (blocked || api.getState().busy) return;
        if (!api.getState().draft.prompt.trim() && !api.getState().draft.axes.some(axis => axis.kind === "prompt" && axis.values.trim())) {
            submitted("Type a prompt first.");
            return;
        }
        if (total > VARIATION_CONFIRM_ABOVE
            && !await api.confirm(formatInterfaceCount("sandbox_draw_images", total, { translate, getCurrentLocale }), { okButton: "Generate", finalText: true })) return;
        if (!destroyed && !api.getState().busy) submitted(api.runVariations());
    }

    async function writeWithAi() {
        const { draft } = api.getState();
        const request = draft.aiRequest.trim() || draft.prompt.trim();
        if (!request) {
            root.querySelector("#qig-sandbox-ai")?.focus();
            return;
        }
        const controller = new AbortController();
        aiRequest = controller;
        render();
        try {
            const text = await api.writePrompt(request, draft.aiStyle, controller.signal);
            if (aiRequest !== controller || controller.signal.aborted) return;
            promptBeforeAi = api.getState().draft.prompt;
            api.updateDraft({ prompt: text });
        } catch (error) {
            if (!controller.signal.aborted) api.toast.error(api.errorText(error), "Image Sandbox");
        } finally {
            if (aiRequest === controller) aiRequest = null;
            render();
        }
    }

    async function addFiles(files) {
        const images = [...files].filter(file => file.type.startsWith("image/"));
        if (!images.length) return;
        const left = await api.addImageFiles(images);
        if (left) api.toast.warning(formatInterfaceCount("sandbox_no_room", left, { translate, getCurrentLocale }), "Image Sandbox");
        api.updateDraft({ tab: "images" });
    }

    function openViewer(entry) {
        api.createPopup("qig-sandbox-viewer", translate(uiText("Picture")), `<img class="qig-sandbox-viewer" src="${escapeHtml(entry.url)}" alt="${escapeHtml(entry.prompt)}" data-i18n-ignore>`);
    }

    function openCompare(first) {
        const { results } = api.getState();
        const names = results.map((result, index) => ({
            id: String(index), name: [formatLocaleSlots(SCOPED_CAPTIONS.pictureNumber(translate), results.length - index), result.label].filter(Boolean).join(" · "),
        }));
        const left = Math.max(0, results.findIndex(result => result.entry === first));
        const right = left + 1 < results.length ? left + 1 : left - 1;
        const picker = (side, label, selected) => field(label, `<select class="text_pole" data-side="${side}" data-i18n-ignore>${options(names, String(selected))}</select>`);
        api.createPopup("qig-sandbox-compare", translate(uiText("Compare")), `
            <div class="qig-sandbox-compare">
                <div class="qig-sandbox-grid">${picker("left", SCOPED_CAPTIONS.leftPicture(translate), left)}${picker("right", SCOPED_CAPTIONS.rightPicture(translate), right)}</div>
                <div class="qig-sandbox-compare-view" data-i18n-ignore><img data-image="right" alt=""><img data-image="left" alt=""><span aria-hidden="true"></span></div>
                <input type="range" min="0" max="100" value="50" aria-label="${escapeHtml(translate(uiText("Move the dividing line")))}">
            </div>`, popup => {
            const view = popup.querySelector(".qig-sandbox-compare-view");
            const range = popup.querySelector("input[type='range']");
            const split = value => {
                range.value = String(value);
                view.style.setProperty("--split", `${range.value}%`);
            };
            const load = () => {
                for (const side of ["left", "right"]) {
                    const result = results[Number(popup.querySelector(`[data-side="${side}"]`).value)];
                    const image = view.querySelector(`[data-image="${side}"]`);
                    image.src = result.entry.url;
                    image.alt = result.label || result.entry.prompt;
                }
            };
            const drag = event => {
                const box = view.getBoundingClientRect();
                split(Math.min(100, Math.max(0, (event.clientX - box.left) / box.width * 100)));
            };
            view.addEventListener("pointerdown", event => {
                event.preventDefault();
                view.setPointerCapture(event.pointerId);
                drag(event);
            });
            view.addEventListener("pointermove", event => { if (view.hasPointerCapture(event.pointerId)) drag(event); });
            range.addEventListener("input", () => split(range.value));
            popup.querySelectorAll("select").forEach(select => select.addEventListener("change", load));
            load();
            split(50);
        });
    }

    async function useAsInput(entry) {
        const left = await api.addEntryImage(entry);
        if (left) {
            api.toast.warning(translate(uiText("The Sandbox already holds 16 input images.")), "Image Sandbox");
            return;
        }
        api.updateDraft({ tab: "images" });
        api.toast.success(translate(uiText("Added to your input images.")), "Image Sandbox");
    }

    const isOneColumn = () => getComputedStyle(root.querySelector(".qig-sandbox-controls")).display === "contents";

    // A picture that arrives while someone reads a tab below it must not push that tab away.
    const scroller = root.closest(".sb-shell-panel-scroller");
    const tabsOffset = () => region("tabs").getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    // Where the tab row stands while someone reads a tab, or null while they look at the picture.
    let readingAt = null;
    let ownScroll = false;
    // The browser also moves the page when the picture area shrinks; only the reader's own scrolling counts.
    const onScroll = () => {
        if (!ownScroll && readingAt !== null) {
            const pictureInView = region("stage").getBoundingClientRect().top >= scroller.getBoundingClientRect().top;
            readingAt = pictureInView ? null : tabsOffset();
        }
        ownScroll = false;
    };
    const stageObserver = new ResizeObserver(() => {
        if (readingAt === null || !isOneColumn()) return;
        const from = scroller.scrollTop;
        scroller.scrollTop += tabsOffset() - readingAt;
        ownScroll ||= scroller.scrollTop !== from;
    });
    if (scroller) {
        scroller.addEventListener("scroll", onScroll, { passive: true });
        stageObserver.observe(region("stage"));
    }

    function setTab(tab, focus = false) {
        api.updateDraft({ tab });
        const element = root.querySelector(`#qig-sandbox-tab-${tab}`);
        element?.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (focus) element?.focus();
    }

    const actions = {
        generate,
        queue: () => enqueue(),
        stop: () => { api.stop(); },
        "stop-all": () => { api.stopAll(); },
        resume: () => { api.resume(); },
        change: () => {
            setTab("settings");
            region("tabs").scrollIntoView({ block: "start" });
        },
        tab: value => {
            setTab(value);
            // In one column the picture sits above the tabs and would leave their content behind the Generate bar.
            if (!isOneColumn()) return;
            region("tabs").scrollIntoView({ block: "start", behavior: prefersReducedUiMotion() ? "instant" : "smooth" });
            if (scroller) readingAt = tabsOffset();
        },
        toggle: (_value, element) => {
            const key = element.dataset.open;
            api.updateDraft({ open: { [key]: !api.getState().draft.open[key] } });
        },
        "open-settings": () => api.openSettings(),
        "open-logs": () => api.openLogs(),
        "open-gallery": (_value, element) => api.openGallery(element),
        suggest: value => {
            const next = applySuggestion(promptBox.value, promptBox.selectionStart, value);
            suggestions = [];
            api.updateDraft({ prompt: next.text });
            promptBox.focus();
            promptBox.setSelectionRange(next.caret, next.caret);
        },
        "ai-style": value => api.updateDraft({ aiStyle: value }),
        "ai-write": () => { if (!aiRequest) return writeWithAi(); },
        "ai-stop": () => { aiRequest?.abort(); },
        "ai-undo": () => {
            const prompt = promptBeforeAi;
            promptBeforeAi = null;
            if (prompt !== null) api.updateDraft({ prompt });
        },
        "negative-preset": value => {
            const preset = NEGATIVE_PRESETS.find(({ id }) => id === value);
            api.updateDraft({ negative: appendTags(api.getState().draft.negative, preset.tags) });
        },
        aspect: value => {
            const { width, height } = api.describe().values;
            const [nextWidth, nextHeight] = api.dimensionsForAspect(value, Math.min(width, height));
            api.updateOverrides({ width: nextWidth, height: nextHeight });
        },
        count: value => api.updateOverrides({ batchCount: Math.min(10, Math.max(1, Number(api.describe().values.batchCount) + Number(value))) }),
        "seed-random": () => api.updateOverrides({ seed: -1 }),
        "seed-next": () => api.updateOverrides({ seed: Math.min(4294967295, Number(api.describe().values.seed) + 1) }),
        "read-metadata": () => fileInput("metadata").click(),
        "save-configuration": async () => {
            const name = await api.saveAsConfiguration();
            if (name) api.toast.success(fill(uiText("Saved configuration: ${0}"), name), "Image Sandbox");
        },
        apply: async () => {
            if (await api.applyToQuickImageGen()) api.toast.success(translate(uiText("Quick Image Gen now uses these settings.")), "Image Sandbox");
        },
        reset: async () => {
            if (await api.confirm(translate(uiText("Clear the Sandbox prompt and settings? Your pictures and queue stay.")), { okButton: "Reset" })) api.resetDraft();
        },
        "images-add": () => fileInput("images").click(),
        "images-clear": () => api.clearImages(),
        "image-remove": value => api.removeImage(Number(value)),
        variations: runVariations,
        "job-cancel": value => api.cancelJob(Number(value)),
        "job-remove": value => api.removeJob(Number(value)),
        "job-retry": value => submitted(api.retry(Number(value))),
        "clear-finished": () => api.clearFinished(),
        "import-prompts": () => fileInput("prompts").click(),
        "recent-view": value => openViewer(recentEntries(api.getState())[Number(value)]),
        "recent-open": value => {
            api.useEntry(recentEntries(api.getState())[Number(value)]);
            promptBox.scrollIntoView({ block: "center" });
        },
        "recent-download": value => api.download([recentEntries(api.getState())[Number(value)]]),
        pick: value => {
            pinned = api.getState().results[Number(value)].entry;
            render();
        },
    };
    const resultActions = {
        view: ({ entry }) => openViewer(entry),
        download: ({ entry }) => api.download([entry]),
        "download-all": () => api.download(api.getState().results.map(result => result.entry)),
        "use-input": ({ entry }) => useAsInput(entry),
        vary: ({ entry }) => submitted(api.vary(entry)),
        insert: ({ entry }) => api.insertIntoChat(entry),
        "lock-seed": ({ entry }) => {
            api.updateOverrides({ seed: Number(entry.metadataSettings.seed) });
            api.toast.success(fill(uiText("Seed locked to ${0}."), entry.metadataSettings.seed), "Image Sandbox");
        },
        "copy-prompt": async ({ entry }) => {
            await navigator.clipboard.writeText(entry.prompt);
            api.toast.success(translate(uiText("Prompt copied.")), "Image Sandbox");
        },
        "edit-pixai": async ({ entry }) => submitted(await api.editEntryWithPixai(entry)),
        compare: ({ entry }) => openCompare(entry),
    };

    async function onClick(event) {
        const element = event.target.closest("[data-action]");
        if (!element || !root.contains(element) || element.disabled) return;
        const { action, value } = element.dataset;
        try {
            if (Object.hasOwn(resultActions, action)) {
                const current = currentResult(api.getState());
                if (current) await resultActions[action](current);
            } else {
                await actions[action]?.(value, element);
            }
        } catch (error) {
            api.toast.error(api.errorText(error), "Image Sandbox");
        }
    }

    function updateAxis(index, patch) {
        api.updateDraft({ axes: api.getState().draft.axes.map((axis, at) => (at === index ? { ...axis, ...patch } : axis)) });
    }

    function onInput({ target }) {
        const { draft, axis } = target.dataset;
        if (target === promptBox) {
            suggestions = suggestTags(promptBox.value, promptBox.selectionStart);
            message = "";
            growPrompt();
        }
        if (draft) api.updateDraft({ [draft]: target.value });
        else if (axis !== undefined) updateAxis(Number(axis), { values: target.value });
        else if (target.dataset.override === "strength") api.updateOverrides({ strength: Number(target.value) });
        else if (target.dataset.recentFilter !== undefined) {
            recentFilter = target.value;
            render();
        }
    }

    async function onChange({ target }) {
        const { override, axisKind, axisChoice, file } = target.dataset;
        if (file) {
            const files = [...target.files];
            target.value = "";
            if (files.length) await onFiles(file, files);
        } else if (override === "provider") {
            api.updateOverrides({ provider: target.value, model: undefined, extraInstructions: undefined, strength: undefined });
        } else if (override && target.type === "checkbox") {
            api.updateOverrides({ [override]: target.checked });
        } else if (override && target.type === "number") {
            const empty = target.value.trim() === "";
            api.updateOverrides({ [override]: empty ? (override === "seed" ? -1 : undefined) : Number(target.value) });
        } else if (override && override !== "strength") {
            api.updateOverrides({ [override]: target.value });
        } else if (target.dataset.configuration !== undefined) {
            // A configuration brings its own service and model.
            const overrides = { ...api.getState().draft.overrides };
            delete overrides.provider;
            delete overrides.model;
            api.updateDraft({ configurationId: target.value, overrides });
        } else if (target.dataset.gallery !== undefined) {
            api.updateDraft({ addToGallery: target.checked });
        } else if (axisKind !== undefined) {
            updateAxis(Number(axisKind), { kind: target.value, values: "" });
        } else if (axisChoice !== undefined) {
            const chosen = [...root.querySelectorAll(`[data-axis-choice="${axisChoice}"]:checked`)].map(input => input.value);
            updateAxis(Number(axisChoice), { values: chosen.join("\n") });
        }
    }

    async function onFiles(kind, files) {
        try {
            if (kind === "images") return await addFiles(files);
            if (kind === "metadata") {
                const warning = await api.readSettingsFromImage(files[0]);
                if (warning) api.toast.warning(translate(warning), "Image Sandbox");
                else api.toast.success(translate(uiText("Settings read from the image.")), "Image Sandbox");
                return;
            }
            const { prompts, skipped } = parsePromptFile(await files[0].text());
            if (!prompts.length) {
                api.toast.warning(translate(uiText("That file has no prompts in it.")), "Image Sandbox");
                return;
            }
            if (!await api.confirm(formatInterfaceCount("sandbox_add_prompts", prompts.length, { translate, getCurrentLocale }), { okButton: "Add", finalText: true })) return;
            enqueue(prompts);
            if (skipped) api.toast.warning(fill(uiText("Only the first ${0} prompts were added."), IMPORT_PROMPT_LIMIT), "Image Sandbox");
        } catch (error) {
            api.toast.error(api.errorText(error), "Image Sandbox");
        }
    }

    function onKeydown(event) {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            if (event.shiftKey) enqueue();
            else generate();
            return;
        }
        const tab = event.target.closest("[role='tab']");
        if (!tab || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const tabs = [...region("tabs").querySelectorAll("[role='tab']")];
        const index = tabs.indexOf(tab);
        const last = tabs.length - 1;
        const next = { ArrowLeft: index ? index - 1 : last, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key];
        setTab(tabs[next].dataset.value, true);
    }

    function onPaste(event) {
        const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith("image/"));
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void onFiles("images", files);
    }

    const carriesFiles = event => [...(event.dataTransfer?.types || [])].includes("Files");
    function onDrag(event) {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.type === "dragenter") dragDepth += 1;
        else if (event.type === "dragleave") dragDepth -= 1;
        else if (event.type === "drop") dragDepth = 0;
        root.toggleAttribute("data-dropping", dragDepth > 0);
        if (event.type === "drop") void onFiles("images", [...event.dataTransfer.files]);
    }

    root.addEventListener("click", onClick);
    root.addEventListener("input", onInput);
    root.addEventListener("change", onChange);
    root.addEventListener("keydown", onKeydown);
    root.addEventListener("paste", onPaste);
    for (const type of ["dragenter", "dragover", "dragleave", "drop"]) root.addEventListener(type, onDrag);
    const unsubscribe = api.subscribe(render);
    const timer = setInterval(updateElapsed, 1000);
    render();
    growPrompt();

    return {
        destroy() {
            destroyed = true;
            unsubscribe();
            clearInterval(timer);
            stageObserver.disconnect();
            scroller?.removeEventListener("scroll", onScroll);
            aiRequest?.abort();
            for (const id of ["qig-sandbox-viewer", "qig-sandbox-compare"]) {
                const popup = document.getElementById(id);
                if (popup) api.hidePopup(popup);
            }
            root.remove();
        },
    };
}
