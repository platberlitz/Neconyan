import {
    PIXAI_DEFAULT_SDEDIT_PRESET,
    PIXAI_INPAINT_CONSTRAINTS,
    PIXAI_SDEDIT_PRESETS,
    PIXAI_TOOLBOX_TOOLS,
    findPixaiToolboxMode,
    findPixaiToolboxTool,
    validatePixaiToolbox,
} from "./pixai-editing.js";
import {
    composePixaiMask,
    composePixaiMasked,
} from "./pixai-editing-pixels.js";
import {
    asCanvasImageData,
    buildPixaiOutpaintImages,
    createPixaiMaskPainter,
    decodePixaiEditImage,
    encodePixaiPng,
    fitPixaiEditImage,
} from "./pixai-editing-canvas.js";
import { uiText } from "../../../ui-text.js";
import { SCOPED_CAPTIONS } from "../captions.js";

// The PixAI editing dialog: redraw a whole picture, repaint a painted area, extend the canvas,
// or apply one ready-made Toolbox edit. The dialog only builds the edit; the caller uploads the
// pictures and spends the credits. The original picture is never changed.

const SDEDIT_LABELS = Object.freeze({
    original: uiText("Keep the original"),
    following: uiText("Follow the prompt a little"),
    moreFollowing: uiText("Follow the prompt"),
    slightlyCreative: uiText("A little creative"),
    creative: uiText("Most creative"),
});

const KINDS = Object.freeze([
    { kind: "redraw", label: "Redraw" },
    { kind: "inpaint", label: uiText("Repaint an area") },
    { kind: "outpaint", label: uiText("Extend picture") },
    { kind: "toolbox", label: uiText("Toolbox edit") },
]);

const DEFAULT_LOAD = Object.freeze({
    decode: decodePixaiEditImage,
    png: encodePixaiPng,
    fit: fitPixaiEditImage,
    outpaint: buildPixaiOutpaintImages,
    painter: createPixaiMaskPainter,
});

export function humanisePixaiLabel(key) {
    const text = String(key ?? "").replace(/-/g, " ");
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
    })[character]);
}

function picture(source, image) {
    return { source, width: image.width, height: image.height };
}

function padNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

/**
 * Turns the dialog's form values into the edit the request builder expects.
 * `pictures` holds the decoded pictures: base ({ source, width, height }), mask and masked for a
 * repaint, outpaint ({ base, mask, masked, offset }) for an extended canvas, and the Toolbox
 * subject and reference. Throws an Error with a message for the person when something is missing.
 */
export function buildPixaiEditSpec(state, pictures = {}) {
    const kind = String(state?.kind || "redraw");
    const prompt = String(state?.prompt || "").trim();
    if (!prompt) throw new Error(uiText("Prompt cannot be empty"));
    if (kind === "toolbox") {
        const tool = findPixaiToolboxTool(state.toolbox?.tool);
        if (!tool) throw new Error(uiText("Choose a PixAI Toolbox edit first."));
        const mode = findPixaiToolboxMode(tool, state.toolbox?.mode);
        if (!mode) throw new Error(uiText("PixAI Toolbox ${0} has no mode named ${1}."));
        const values = {};
        for (const param of mode.params) {
            const value = state.toolbox?.values?.[param.key] || {};
            if (param.kind === "color") {
                if (value.useColor) values[param.key] = { color: String(value.color || "") };
                continue;
            }
            if (value.option === "__custom") values[param.key] = { text: String(value.text || "") };
            else if (value.option) values[param.key] = { option: String(value.option) };
        }
        const candidate = { key: tool.key, mode: mode.key, values };
        if (tool.strength && state.toolbox?.strength !== "" && state.toolbox?.strength !== undefined) {
            candidate.strength = Number(state.toolbox.strength);
        }
        if (!pictures.subject) throw new Error(uiText("Choose the image for PixAI to edit."));
        // The validator works on media IDs; placeholders of the same shape let it check everything else now.
        const checked = validatePixaiToolbox({
            ...candidate,
            subject: "picture",
            ...(mode.reference === "required" ? { reference: pictures.reference ? "reference" : "" } : {}),
        });
        const edit = {
            kind,
            toolbox: { key: checked.key, mode: checked.mode, values: checked.values, ...(checked.strength !== undefined && checked.strength !== null ? { strength: checked.strength } : {}) },
            subject: pictures.subject,
            ...(mode.reference === "required" ? { reference: pictures.reference } : {}),
        };
        return { edit, prompt };
    }
    if (!pictures.base) throw new Error(uiText("Choose the image for PixAI to edit."));
    const base = pictures.base;
    if (kind === "redraw") {
        const strength = Number(state.strength);
        if (!Number.isFinite(strength) || strength < 0 || strength > 1) throw new Error(uiText("PixAI strength runs from 0 to 1."));
        const sdeditPreset = PIXAI_SDEDIT_PRESETS.includes(state.sdeditPreset) ? state.sdeditPreset : PIXAI_DEFAULT_SDEDIT_PRESET;
        return { edit: { kind, base, strength, sdeditPreset }, prompt };
    }
    if (!pictures.mask || !pictures.masked) {
        throw new Error(uiText(kind === "outpaint" ? "PixAI outpaint needs a mask over the new area. Extend the canvas again." : "PixAI needs the mask and the masked image together. Paint the area again."));
    }
    const strength = state.strength === "" || state.strength === undefined || state.strength === null ? null : Number(state.strength);
    if (strength !== null && (!Number.isFinite(strength) || strength < 0 || strength > 1)) throw new Error(uiText("PixAI strength runs from 0 to 1."));
    const edit = {
        kind,
        base: kind === "outpaint" ? pictures.outpaintBase || base : base,
        mask: pictures.mask,
        masked: pictures.masked,
        ...(strength !== null ? { strength } : {}),
    };
    if (kind === "outpaint") edit.offset = { left: padNumber(pictures.offset?.left), top: padNumber(pictures.offset?.top) };
    return { edit, prompt };
}

function toolboxFormHtml(tool, values) {
    const modeKey = tool.modes.some((mode) => mode.key === values.mode) ? values.mode : tool.modes[0].key;
    const parts = [];
    if (tool.modes.length > 1) {
        parts.push(`<label class="qig-pixai-edit-label" for="qig-pixai-edit-mode">${escapeHtml(uiText("Mode"))}</label>`);
        parts.push(`<select id="qig-pixai-edit-mode" class="qig-pixai-edit-mode">${tool.modes.map((mode) => `<option value="${escapeHtml(mode.key)}" ${mode.key === modeKey ? "selected" : ""}>${escapeHtml(humanisePixaiLabel(mode.key))}</option>`).join("")}</select>`);
    }
    const mode = tool.modes.find((entry) => entry.key === modeKey) || tool.modes[0];
    for (const param of mode.params) {
        const label = escapeHtml(humanisePixaiLabel(param.key));
        if (param.kind === "color") {
            parts.push(`<label class="qig-pixai-edit-check"><input type="checkbox" data-param-color-use="${escapeHtml(param.key)}"> ${label}</label>`);
            parts.push(`<input type="color" data-param-color="${escapeHtml(param.key)}" value="#c0392b" aria-label="${label}">`);
            continue;
        }
        const options = [`<option value="">${escapeHtml(uiText("Keep"))}</option>`];
        for (const option of param.options || []) options.push(`<option value="${escapeHtml(option)}">${escapeHtml(humanisePixaiLabel(option))}</option>`);
        if (param.custom === "allowed") options.push(`<option value="__custom">${escapeHtml(uiText("Describe your own"))}</option>`);
        parts.push(`<label class="qig-pixai-edit-label" for="qig-pixai-edit-param-${escapeHtml(param.key)}">${label}</label>`);
        parts.push(`<select id="qig-pixai-edit-param-${escapeHtml(param.key)}" data-param-option="${escapeHtml(param.key)}">${options.join("")}</select>`);
        if (param.custom === "allowed") {
            parts.push(`<input type="text" class="qig-pixai-edit-custom" data-param-text="${escapeHtml(param.key)}" placeholder="${escapeHtml(uiText("Your own short description"))}" hidden>`);
        }
    }
    if (mode.reference === "required") {
        parts.push(`<label class="qig-pixai-edit-label">${escapeHtml(uiText("Reference picture"))}</label>`);
        parts.push(`<input type="file" class="qig-pixai-edit-reference" accept="image/*">`);
    }
    if (tool.strength) {
        parts.push(`<label class="qig-pixai-edit-label" for="qig-pixai-edit-toolbox-strength">${escapeHtml(uiText("Strength"))}</label>`);
        parts.push(`<input id="qig-pixai-edit-toolbox-strength" class="qig-pixai-edit-toolbox-strength" type="range" min="${tool.strength.min}" max="${tool.strength.max}" step="${tool.strength.step}" value="${tool.strength.default}">`);
    }
    return parts.join("");
}

/**
 * Opens the editing dialog. Resolves with `{ edit, prompt }` when the person chooses to generate,
 * or with null when the dialog is closed. `createPopup` and `hidePopup` come from the extension.
 */
export function openPixaiEditDialog({
    image,
    prompt = "",
    toolbox = false,
    constraints = PIXAI_INPAINT_CONSTRAINTS,
    createPopup,
    hidePopup,
    load = DEFAULT_LOAD,
    translate = text => text,
}) {
    return new Promise((resolve) => {
        let settled = false;
        let painter = null;
        const pictures = {};
        const finish = (value) => {
            if (settled) return;
            settled = true;
            painter?.destroy();
            painter = null;
            resolve(value);
        };

        const tabs = KINDS.filter((entry) => entry.kind !== "toolbox" || toolbox || PIXAI_TOOLBOX_TOOLS.length)
            .map((entry, index) => `<button type="button" class="menu_button qig-pixai-edit-tab" data-kind="${entry.kind}" aria-pressed="${index === 0 ? "true" : "false"}">${escapeHtml(entry.kind === "redraw" ? SCOPED_CAPTIONS.redraw(translate) : uiText(entry.label))}</button>`)
            .join("");

        const html = `
        <div class="qig-pixai-edit">
            <div class="qig-pixai-edit-tabs" role="group" aria-label="${escapeHtml(uiText("Edit kind"))}">${tabs}</div>
            <div class="qig-pixai-edit-panel" data-panel="redraw">
                <div class="qig-pixai-edit-canvas-wrap"><canvas class="qig-pixai-edit-canvas qig-pixai-edit-static" aria-label="${escapeHtml(uiText("Picture to edit"))}"></canvas></div>
                <label class="qig-pixai-edit-label" for="qig-pixai-edit-strength">${escapeHtml(uiText("Strength"))} <output id="qig-pixai-edit-strength-value">0.6</output></label>
                <input id="qig-pixai-edit-strength" class="qig-pixai-edit-strength" type="range" min="0.05" max="1" step="0.05" value="0.6">
                <label class="qig-pixai-edit-label" for="qig-pixai-edit-preset">${escapeHtml(uiText("How closely to follow the original"))}</label>
                <select id="qig-pixai-edit-preset" class="qig-pixai-edit-preset">${PIXAI_SDEDIT_PRESETS.map((preset) => `<option value="${preset}" ${preset === PIXAI_DEFAULT_SDEDIT_PRESET ? "selected" : ""}>${escapeHtml(uiText(SDEDIT_LABELS[preset] || humanisePixaiLabel(preset)))}</option>`).join("")}</select>
            </div>
            <div class="qig-pixai-edit-panel" data-panel="inpaint" hidden>
                <div class="qig-pixai-edit-canvas-wrap"><canvas class="qig-pixai-edit-canvas qig-pixai-edit-paint" aria-label="${escapeHtml(uiText("Picture to edit"))}"></canvas></div>
                <div class="qig-pixai-edit-controls">
                    <button type="button" class="menu_button qig-pixai-edit-brush" data-erase="false" aria-pressed="true">${escapeHtml(SCOPED_CAPTIONS.paint(translate))}</button>
                    <button type="button" class="menu_button qig-pixai-edit-brush" data-erase="true" aria-pressed="false">${escapeHtml(SCOPED_CAPTIONS.erase(translate))}</button>
                    <label class="qig-pixai-edit-label" for="qig-pixai-edit-brush-size">${escapeHtml(uiText("Brush size"))}</label>
                    <input id="qig-pixai-edit-brush-size" class="qig-pixai-edit-brush-size" type="range" min="4" max="200" step="2" value="48">
                    <button type="button" class="menu_button qig-pixai-edit-clear">${escapeHtml(uiText("Clear paint"))}</button>
                </div>
                <label class="qig-pixai-edit-label" for="qig-pixai-edit-inpaint-strength">${escapeHtml(uiText("Strength (empty leaves it to PixAI)"))}</label>
                <input id="qig-pixai-edit-inpaint-strength" class="qig-pixai-edit-inpaint-strength" type="number" min="0" max="1" step="0.05" placeholder="PixAI">
                <div class="qig-pixai-edit-status" role="status">${escapeHtml(uiText("Paint over the area to redraw. Everything outside the paint stays as it is."))}</div>
            </div>
            <div class="qig-pixai-edit-panel" data-panel="outpaint" hidden>
                <div class="qig-pixai-edit-canvas-wrap"><canvas class="qig-pixai-edit-canvas qig-pixai-edit-static" aria-label="${escapeHtml(uiText("Extended canvas preview"))}"></canvas></div>
                <span class="qig-pixai-edit-label">${escapeHtml(uiText("Pixels to add to each side (steps of 32)"))}</span>
                <div class="qig-pixai-edit-grid">
                    ${["left", "top", "right", "bottom"].map((side) => `<label class="qig-pixai-edit-label" for="qig-pixai-edit-pad-${side}">${escapeHtml(uiText(humanisePixaiLabel(side)))}</label><input id="qig-pixai-edit-pad-${side}" class="qig-pixai-edit-pad" data-side="${side}" type="number" min="0" max="2048" step="32" value="0">`).join("")}
                </div>
                <div class="qig-pixai-edit-status">${escapeHtml(uiText("The white area is new. Describe the whole scene in the prompt."))}</div>
            </div>
            <div class="qig-pixai-edit-panel" data-panel="toolbox" hidden>
                ${toolbox ? "" : `<div class="qig-pixai-edit-status">${escapeHtml(uiText("Toolbox edits need Tsubaki 3.5 or Tsubaki 3.5 Flash."))}</div>`}
                <label class="qig-pixai-edit-label" for="qig-pixai-edit-tool">${escapeHtml(uiText("Edit"))}</label>
                <select id="qig-pixai-edit-tool" class="qig-pixai-edit-tool" ${toolbox ? "" : "disabled"}>${PIXAI_TOOLBOX_TOOLS.map((tool) => `<option value="${escapeHtml(tool.key)}">${escapeHtml(humanisePixaiLabel(tool.key))}</option>`).join("")}</select>
                <div class="qig-pixai-edit-toolbox-form"></div>
            </div>
            <label class="qig-pixai-edit-label" for="qig-pixai-edit-prompt">${escapeHtml(uiText("Prompt"))}</label>
            <textarea id="qig-pixai-edit-prompt" class="qig-pixai-edit-prompt" rows="3" placeholder="${escapeHtml(uiText("Describe the whole picture. Name what must stay the same."))}">${escapeHtml(prompt)}</textarea>
            <div class="qig-pixai-edit-status" role="status" aria-live="polite"></div>
        </div>
        <div class="qig-popup-actions">
            <button type="button" class="qig-pixai-edit-cancel">${escapeHtml(uiText("Cancel"))}</button>
            <button type="button" class="qig-popup-action--primary qig-pixai-edit-run">${escapeHtml(uiText("Generate edit"))}</button>
        </div>`;

        const popup = createPopup("qig-pixai-edit-popup", uiText("Edit with PixAI"), html, (element) => {
            const query = (selector) => element.querySelector(selector);
            const queryAll = (selector) => [...element.querySelectorAll(selector)];
            const status = queryAll(".qig-pixai-edit-status");
            const lastStatus = status[status.length - 1];
            const runButton = query(".qig-pixai-edit-run");
            const promptBox = query(".qig-pixai-edit-prompt");
            const toolSelect = query(".qig-pixai-edit-tool");
            const toolboxForm = query(".qig-pixai-edit-toolbox-form");
            const toolboxValues = { tool: PIXAI_TOOLBOX_TOOLS[0]?.key || "", mode: "", values: {}, strength: "" };
            let kind = "redraw";
            let ready = false;

            const say = (message) => { if (lastStatus) lastStatus.textContent = message; };

            const dismiss = element._qigDismiss;
            element._qigDismiss = (event) => {
                finish(null);
                dismiss?.(event);
            };
            query(".qig-pixai-edit-cancel").onclick = (event) => element._qigDismiss?.(event);

            const showPanel = (next) => {
                kind = next;
                for (const tab of queryAll(".qig-pixai-edit-tab")) tab.setAttribute("aria-pressed", tab.dataset.kind === next ? "true" : "false");
                for (const panel of queryAll(".qig-pixai-edit-panel")) panel.hidden = panel.dataset.panel !== next;
            };
            for (const tab of queryAll(".qig-pixai-edit-tab")) {
                tab.onclick = () => showPanel(tab.dataset.kind);
            }

            const redrawStrength = query(".qig-pixai-edit-strength");
            const redrawStrengthValue = query("#qig-pixai-edit-strength-value");
            redrawStrength.oninput = () => { if (redrawStrengthValue) redrawStrengthValue.textContent = redrawStrength.value; };

            const renderToolboxForm = () => {
                const tool = findPixaiToolboxTool(toolSelect.value);
                toolboxValues.tool = tool?.key || "";
                toolboxValues.values = {};
                if (!tool) { toolboxForm.innerHTML = ""; return; }
                if (!tool.modes.some((mode) => mode.key === toolboxValues.mode)) toolboxValues.mode = tool.modes[0].key;
                toolboxForm.innerHTML = toolboxFormHtml(tool, toolboxValues);
            };
            toolSelect.onchange = () => { toolboxValues.mode = ""; renderToolboxForm(); };
            toolboxForm.addEventListener("change", (event) => {
                const target = event.target;
                if (target.classList.contains("qig-pixai-edit-mode")) toolboxValues.mode = target.value;
                if (target.dataset.paramOption) {
                    const text = toolboxForm.querySelector(`[data-param-text="${target.dataset.paramOption}"]`);
                    if (text) text.hidden = target.value !== "__custom";
                }
                if (target.classList.contains("qig-pixai-edit-reference") && target.files?.[0]) {
                    const file = target.files[0];
                    const reader = new FileReader();
                    reader.onload = async () => {
                        try {
                            const decoded = await load.decode(String(reader.result));
                            pictures.reference = picture(load.png(decoded), decoded);
                            say(uiText("Reference picture added."));
                        } catch (error) {
                            pictures.reference = null;
                            say(error.message);
                        }
                    };
                    reader.readAsDataURL(file);
                }
            });
            toolboxForm.addEventListener("input", (event) => {
                if (event.target.classList.contains("qig-pixai-edit-toolbox-strength")) toolboxValues.strength = event.target.value;
            });
            if (toolbox) renderToolboxForm();

            const readToolboxValues = () => {
                const tool = findPixaiToolboxTool(toolSelect.value);
                const mode = tool ? findPixaiToolboxMode(tool, toolboxForm.querySelector(".qig-pixai-edit-mode")?.value || toolboxValues.mode) : null;
                const values = {};
                for (const param of mode?.params || []) {
                    if (param.kind === "color") {
                        values[param.key] = {
                            useColor: Boolean(toolboxForm.querySelector(`[data-param-color-use="${param.key}"]`)?.checked),
                            color: toolboxForm.querySelector(`[data-param-color="${param.key}"]`)?.value || "",
                        };
                        continue;
                    }
                    values[param.key] = {
                        option: toolboxForm.querySelector(`[data-param-option="${param.key}"]`)?.value || "",
                        text: toolboxForm.querySelector(`[data-param-text="${param.key}"]`)?.value || "",
                    };
                }
                return { tool: tool?.key || "", mode: mode?.key || "", values, strength: toolboxForm.querySelector(".qig-pixai-edit-toolbox-strength")?.value ?? "" };
            };

            const padInputs = queryAll(".qig-pixai-edit-pad");
            const previewCanvases = queryAll(".qig-pixai-edit-static");
            let fitted = null;
            let outpaintTimer = 0;

            const drawStatic = (canvas, image) => {
                if (!canvas || !image) return;
                canvas.width = image.width;
                canvas.height = image.height;
                canvas.getContext("2d").putImageData(asCanvasImageData(image), 0, 0);
            };

            const refreshOutpaint = () => {
                outpaintTimer = 0;
                if (!fitted) return;
                const pad = {};
                for (const input of padInputs) pad[input.dataset.side] = padNumber(input.value);
                const composed = load.outpaint(fitted.image, pad, constraints);
                pictures.outpaint = composed;
                pictures.offset = { left: composed.plan.left, top: composed.plan.top };
                drawStatic(previewCanvases[1], composed.base);
            };
            for (const input of padInputs) {
                input.addEventListener("input", () => {
                    if (!outpaintTimer) outpaintTimer = requestAnimationFrame(refreshOutpaint);
                });
            }

            const paintCanvas = query(".qig-pixai-edit-paint");
            const brushSize = query(".qig-pixai-edit-brush-size");
            brushSize.oninput = () => painter?.setRadius(brushSize.value);
            for (const button of queryAll(".qig-pixai-edit-brush")) {
                button.onclick = () => {
                    painter?.setErase(button.dataset.erase === "true");
                    for (const other of queryAll(".qig-pixai-edit-brush")) other.setAttribute("aria-pressed", other === button ? "true" : "false");
                };
            }
            query(".qig-pixai-edit-clear").onclick = () => {
                painter?.clear();
                say(uiText("Paint over the area to redraw. Everything outside the paint stays as it is."));
            };

            runButton.onclick = async () => {
                if (!ready) return;
                let state;
                try {
                    if (kind === "inpaint" && painter.measure().painted === 0) {
                        throw new Error(uiText("Paint over the area to redraw. Everything outside the paint stays as it is."));
                    }
                    const pad = Object.fromEntries(padInputs.map((input) => [input.dataset.side, padNumber(input.value)]));
                    if (kind === "outpaint" && !Object.values(pad).some(Boolean)) {
                        throw new Error(uiText("PixAI outpaint needs a mask over the new area. Extend the canvas again."));
                    }
                    if (kind === "inpaint") {
                        // The mask is white over the paint and black elsewhere; the masked picture has the painted area grey.
                        pictures.mask = picture(load.png(composePixaiMask(painter.coverage, fitted.image.width, fitted.image.height)), fitted.image);
                        pictures.masked = picture(load.png(composePixaiMasked(fitted.image, painter.coverage)), fitted.image);
                    }
                    if (kind === "outpaint" && pictures.outpaint) {
                        pictures.outpaintBase = picture(load.png(pictures.outpaint.base), pictures.outpaint.base);
                        pictures.mask = picture(load.png(pictures.outpaint.mask), pictures.outpaint.mask);
                        pictures.masked = picture(load.png(pictures.outpaint.masked), pictures.outpaint.masked);
                    }
                    state = {
                        kind,
                        prompt: promptBox.value,
                        strength: kind === "inpaint" ? query(".qig-pixai-edit-inpaint-strength").value.trim() : redrawStrength.value,
                        sdeditPreset: query(".qig-pixai-edit-preset").value,
                        toolbox: readToolboxValues(),
                    };
                    const spec = buildPixaiEditSpec(state, { ...pictures, base: pictures.base });
                    finish(spec);
                    hidePopup(element);
                } catch (error) {
                    say(error?.message || uiText("The edit could not be prepared."));
                }
            };

            // Load the picture once the dialog is on screen.
            (async () => {
                try {
                    const decoded = await load.decode(image);
                    fitted = load.fit(decoded, constraints);
                    pictures.base = picture(load.png(fitted.image), fitted.image);
                    pictures.subject = pictures.base;
                    drawStatic(previewCanvases[0], fitted.image);
                    painter = load.painter(paintCanvas, fitted.image, {
                        onPaint: () => {
                            const measure = painter.measure();
                            say(uiText("Painted ${0} % of the picture.").replace("${0}", String(Math.round(measure.fraction * 100))));
                        },
                    });
                    painter.setRadius(brushSize.value);
                    refreshOutpaint();
                    ready = true;
                } catch (error) {
                    runButton.disabled = true;
                    say(error?.message || uiText("The picture could not be loaded."));
                }
            })();
        }, { popupClass: "pixai-edit", resizable: true });
        return popup;
    });
}
