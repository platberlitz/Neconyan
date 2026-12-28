import { UI_PROFILE_SCHEMA, UiSchemaError, badValue, checkProfileName, checkUi, isPlainObject, unknown } from '../../public/scripts/boxes-and-kitties/shared/ui-schema.js';

export const UI_PROFILE_IMPORT_MAX_BYTES = 16 * 1024;

export function checkUiProfileFile(value) {
    try {
        if (!isPlainObject(value)) throw unknown('file');
        for (const key of Object.keys(value)) {
            if (!['schema', 'name', 'ui', 'exportedAt'].includes(key)) throw unknown(key);
        }
        if (value.schema !== UI_PROFILE_SCHEMA) throw badValue('schema');
        if (value.exportedAt !== undefined && (typeof value.exportedAt !== 'string' || value.exportedAt.length > 40)) throw badValue('exportedAt');
        const ui = checkUi(value.ui);
        const importedUi = { ...ui, profileId: null };
        if (importedUi.style) {
            importedUi.style = { enabled: false, css: importedUi.style.css };
            if (!importedUi.style.css) delete importedUi.style;
        }
        return { name: checkProfileName(value.name), ui: importedUi };
    } catch (error) {
        if (error instanceof UiSchemaError) {
            throw new UiSchemaError('bad_ui_profile', `That file is not a Table Studio look: ${error.message}`, error.path);
        }
        throw error;
    }
}
