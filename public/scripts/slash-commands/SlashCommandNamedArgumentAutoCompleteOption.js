import { AutoCompleteOption } from '../autocomplete/AutoCompleteOption.js';
import { SlashCommand } from './SlashCommand.js';
import { SlashCommandNamedArgument } from './SlashCommandArgument.js';
import { commandText, translate } from './SlashCommandHelp.js';
import { formatLocaleSlots } from '../localization-format.js';

export class SlashCommandNamedArgumentAutoCompleteOption extends AutoCompleteOption {
    /** @type {SlashCommandNamedArgument} */ arg;
    /** @type {SlashCommand} */ cmd;

    /**
     * @param {SlashCommandNamedArgument} arg
     */
    constructor(arg, cmd) {
        super(`${arg.name}=`);
        this.arg = arg;
        this.cmd = cmd;
    }


    renderItem() {
        let li;
        const description = commandText(this.arg.description ?? '');
        li = this.makeItem(this.name, '⌗', true, [], [], null, this.arg.isRequired ? description
            : formatLocaleSlots(translate('(optional) ${0}', 'scoped.command_help.optional', { fallbackKey: '(optional) ${0}' }), description));
        li.setAttribute('data-name', this.name);
        li.setAttribute('data-option-type', 'namedArgument');
        return li;
    }


    renderDetails() {
        return this.cmd.renderHelpDetails();
    }
}
