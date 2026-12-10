import { localizeMessage, translate } from '../i18n.js';
import { formatLocaleSlots } from '../localization-format.js';
import { actionFeedback, element, button, textField } from './fields.js';
import { requestCreatorReply } from './assistant.js';
import { buildCreatorFieldRequest, acceptCreatorField, creatorFieldValue } from './field-generation.js';
import { parseCreatorJson } from './code-fence.js';
import { uiText } from '../ui-text.js';

export function attachCreatorGenerator(workspace, node, target) {
    let controller;
    const { box: feedback, say } = actionFeedback();
    const cancel = button('Cancel', () => controller?.abort(), false, 'creator-chip-btn');
    cancel.hidden = true;
    const generate = button('Generate', () => workspace.run(async () => {
        try {
            if (workspace.session.pending || workspace.session.publishing) throw new Error(uiText('Finish saving before generating.'));
            const source = structuredClone(workspace.session.draft);
            const referenceBooks = await (await import('./reference-lore.js')).prepareCreatorReferenceLore(workspace, source);
            const messages = buildCreatorFieldRequest(source, target, { referenceBooks });
            const focus = [creatorFieldValue(source, target), source.dossier ?? ''].join('\n');
            controller = new AbortController(); generate.disabled = true; cancel.hidden = false;
            say('Generating a suggestion…');
            const output = await requestCreatorReply(workspace, source, messages, { signal: controller.signal, recovery: { kind: 'field', target }, referenceBooks, focus,
                web: { text: `Research real-world background for the ${target} field of this character.` } });
            const parsed = parseCreatorJson(output);
            // Validate against the current draft before showing, and again when accepted.
            acceptCreatorField(workspace.session.draft, source, target, parsed.value);
            if (!node.isConnected) { workspace.status('The field page changed. Generate again on that page.'); return; }
            node.querySelector('.creator-generated-field')?.remove();
            const review = element('section', 'creator-review-item creator-generated-field');
            let value = parsed.value;
            const reviewActions = element('div', 'creator-actions creator-actions--pair');
            reviewActions.append(
                button('Use suggestion', () => workspace.change(current => acceptCreatorField(current, source, target, value), true), true, 'creator-chip-btn'),
                button('Discard suggestion', () => review.remove(), false, 'creator-chip-btn'),
            );
            review.append(textField('Generated suggestion', value, text => { value = text; }), reviewActions);
            node.append(review);
            say('Suggestion ready. Review it before applying.');
        } catch (error) {
            say('');
            throw error?.message ? error : new Error(String(error));
        } finally { generate.disabled = false; cancel.hidden = true; }
    }, { near: feedback }), false, 'creator-chip-btn');
    const field = node.querySelector('label');
    if (field) {
        field.textContent = localizeMessage(field.textContent);
        field.setAttribute('data-i18n-ignore', '');
    }
    generate.textContent = translate('Generate');
    generate.setAttribute('data-i18n-ignore', '');
    generate.setAttribute('aria-label', formatLocaleSlots(translate('Generate ${0}', 'scoped.creator.generate_field', { fallbackKey: 'Generate ${0}' }), field?.textContent || target));
    generate.title = translate('Generate from your Dossier and this field. Review the suggestion before replacing the text.');
    generate.disabled = workspace.session.draft.locks.includes(target.split(':')[0]);
    if (generate.disabled) generate.title = translate('Unlock this field to generate a suggestion.');
    node.querySelector('.creator-field-heading').append(generate, cancel);
    node.append(feedback);
    return node;
}
