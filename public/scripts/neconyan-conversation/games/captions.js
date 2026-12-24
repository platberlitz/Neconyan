import { formatInterfaceCount, formatLocaleSlots } from '../../localization-format.js';

function movingPiece(type, translate) {
    switch (type) {
        case 'P': return translate('Pawn', 'scoped.games.moving_pawn', { fallbackKey: 'Pawn' });
        case 'N': return translate('Knight', 'scoped.games.moving_knight', { fallbackKey: 'Knight' });
        case 'B': return translate('Bishop', 'scoped.games.moving_bishop', { fallbackKey: 'Bishop' });
        case 'R': return translate('Rook', 'scoped.games.moving_rook', { fallbackKey: 'Rook' });
        case 'Q': return translate('Queen', 'scoped.games.moving_queen', { fallbackKey: 'Queen' });
        case 'K': return translate('King', 'scoped.games.moving_king', { fallbackKey: 'King' });
        default: return translate('Piece', 'scoped.games.moving_piece', { fallbackKey: 'Piece' });
    }
}

function capturedPiece(type, translate) {
    switch (type) {
        case 'P': return translate('pawn', 'scoped.games.captured_pawn');
        case 'N': return translate('knight', 'scoped.games.captured_knight');
        case 'B': return translate('bishop', 'scoped.games.captured_bishop');
        case 'R': return translate('rook', 'scoped.games.captured_rook');
        case 'Q': return translate('queen', 'scoped.games.captured_queen');
        case 'K': return translate('king', 'scoped.games.captured_king');
        default: return translate('piece', 'scoped.games.captured_piece');
    }
}

function promotionPiece(type, translate) {
    switch (type) {
        case 'N': return translate('knight', 'scoped.games.promotion_knight');
        case 'B': return translate('bishop', 'scoped.games.promotion_bishop');
        case 'R': return translate('rook', 'scoped.games.promotion_rook');
        default: return translate('queen', 'scoped.games.promotion_queen');
    }
}

export function chessMoveCaption({ piece, from, to, capture, promotion, castle }, translate) {
    if (castle) return castle === 'king'
        ? translate('Castled kingside', 'scoped.games.castle_kingside', { fallbackKey: 'Castled kingside' })
        : translate('Castled queenside', 'scoped.games.castle_queenside', { fallbackKey: 'Castled queenside' });
    const args = [movingPiece(piece, translate), from, to];
    if (capture) args.push(capturedPiece(capture, translate));
    if (promotion) args.push(promotionPiece(promotion, translate));
    if (capture && promotion) return formatLocaleSlots(translate('${0} ${1} to ${2}, taking the ${3}, promoted to a ${4}', 'scoped.games.chess_capture_promotion'), ...args);
    if (capture) return formatLocaleSlots(translate('${0} ${1} to ${2}, taking the ${3}', 'scoped.games.chess_capture'), ...args);
    if (promotion) return formatLocaleSlots(translate('${0} ${1} to ${2}, promoted to a ${3}', 'scoped.games.chess_promotion'), ...args);
    return formatLocaleSlots(translate('${0} ${1} to ${2}', 'scoped.games.chess_move'), ...args);
}

export function gridMoveCaption(game, action, row, column, translate) {
    let frame;
    if (game === 'picross') {
        frame = action === 'mark' ? translate('Marked row ${0}, column ${1}', 'scoped.games.picross_mark')
            : action === 'clear' ? translate('Clear row ${0}, column ${1}', 'scoped.games.picross_hint_clear')
                : translate('Paint row ${0}, column ${1}', 'scoped.games.picross_hint_paint');
    } else {
        frame = action === 'flag' ? translate('Flagged row ${0}, column ${1}', 'scoped.games.mines_flag')
            : action === 'chord' ? translate('Opened around row ${0}, column ${1}', 'scoped.games.mines_chord')
                : translate('Uncover row ${0}, column ${1}', 'scoped.games.mines_hint_reveal');
    }
    return formatLocaleSlots(frame, row, column);
}

// Connect Four has no hint action. Its rule description remains available to other callers.
export function describeGameMove(rules, state, move, translate) {
    if (rules.id === 'chess') return rules.describeMove(state, move, details => chessMoveCaption(details, translate));
    return rules.describeMove(state, move, (action, row, col) => gridMoveCaption(rules.id, action, row, col, translate));
}

export function gameStatusCaption(rules, state, status, translate, locale = 'en') {
    if (rules.id === 'chess') {
        if (!status.over) {
            const player = state.toMove === state.you;
            const frame = status.inCheck
                ? (player ? translate('Check. Your move, ${0}, and the king is in check.', 'scoped.games.chess_your_check')
                    : translate('Check. Your pal\'s move, ${0}, and the king is in check.', 'scoped.games.chess_pal_check'))
                : (player ? translate('Your move, ${0}.', 'scoped.games.chess_your_move')
                    : translate('Your pal\'s move, ${0}.', 'scoped.games.chess_pal_move'));
            return formatLocaleSlots(frame, state.fullmove);
        }
        const result = status.winner === 'you' ? translate('You win', 'scoped.games.chess_you_win', { fallbackKey: 'You win' })
            : status.winner === 'pal' ? translate('Your pal wins', 'scoped.games.chess_pal_wins', { fallbackKey: 'Your pal wins' })
                : translate('Draw', 'scoped.games.chess_draw', locale === 'tr-tr' ? { fallbackKey: 'Draw' } : {});
        let reason;
        switch (state.reason) {
            case 'checkmate': reason = translate('Checkmate.'); break;
            case 'stalemate': reason = translate('Stalemate: the side to move has no legal move and is not in check.'); break;
            case 'fifty move rule': reason = translate('Fifty moves passed without a capture or a pawn move.'); break;
            case 'not enough pieces left to mate': reason = translate('not enough pieces left to mate.', 'scoped.games.insufficient_material'); break;
            default: reason = status.detail && `${status.detail.replace(/\.$/, '')}.`;
        }
        return reason ? formatLocaleSlots(translate('${0}. ${1}', 'scoped.games.chess_result_reason'), result, reason)
            : formatLocaleSlots(translate('${0}.', 'scoped.games.chess_result'), result);
    }
    if (rules.id === 'connect-four') {
        if (!status.over) return rules.turn(state) === 'you' ? translate('Your turn to drop.') : translate('Waiting on the other side.');
        if (!status.winner) return translate('Board full. A draw, nobody lined up four.', 'scoped.games.four_draw');
        return status.winner === 'you' ? translate('Four in a row. You lined up four.', 'scoped.games.four_you_win')
            : translate('Four in a row. They lined up four.', 'scoped.games.four_pal_wins');
    }
    if (rules.id === 'picross') {
        if (status.over) return formatInterfaceCount('games_picross_solved', state.moves, { translate, getCurrentLocale: () => locale });
        const progress = rules.progress(state);
        return formatLocaleSlots(translate('${0} of ${1} rows and ${2} of ${3} columns read correctly.', 'scoped.games.picross_progress'), progress.rowsDone, progress.rowsTotal, progress.colsDone, progress.colsTotal);
    }
    if (status.over) return state.won
        ? formatInterfaceCount('games_mines_won', state.moves, { translate, getCurrentLocale: () => locale })
        : translate('Mine hit. A mine went up and the field is lost.', 'scoped.games.mines_lost');
    const progress = rules.progress(state);
    return formatLocaleSlots(translate('${0} of ${1} safe cells uncovered. Flags placed: ${2}. Total mines: ${3}.', 'scoped.games.mines_progress_flags'), progress.revealed, progress.safe, progress.flags, progress.mines);
}

/** The name of a game to show to people. Text written for a model keeps the English `rules.name`. */
export function shownGameName(rules, translate) {
    switch (rules.id) {
        case 'chess': return translate('Chess', 'scoped.games.name_chess');
        case 'connect-four': return translate('Connect Four', 'scoped.games.name_connect_four');
        case 'minesweeper': return translate('Minesweeper', 'scoped.games.name_minesweeper');
        case 'picross': return translate('Picross', 'scoped.games.name_picross');
        default: return rules.name;
    }
}

export function gameResultCaption(rules, status, owner, lookup) {
    // Use the previously shipped winner and result frames when a full versus variant is missing.
    const translate = (english, key) => lookup(rules.kind === 'versus' ? '' : english, key);
    const name = shownGameName(rules, lookup);
    let frame;
    if (rules.kind === 'versus') {
        if (status.winner === 'you') frame = translate('${0} with ${1}: you won.', 'scoped.games.result_you_won');
        else if (status.winner === 'pal') frame = translate('${0} with ${1}: ${1} won.', 'scoped.games.result_pal_won');
        else frame = translate('${0} with ${1}: a draw.', 'scoped.games.result_draw');
        if (frame) return formatLocaleSlots(frame, name, owner);
        const outcome = status.winner === 'you' ? lookup('you won')
            : status.winner === 'pal' ? formatLocaleSlots(lookup('${0} won'), owner) : lookup('a draw');
        return formatLocaleSlots(lookup('${0} with ${1}: ${2}.'), name, owner, outcome);
    }
    if (rules.id === 'picross') frame = translate('${0}: puzzle solved.', 'scoped.games.result_solved');
    else frame = status.winner ? translate('${0}: field cleared.', 'scoped.games.result_field_cleared') : translate('${0}: mine hit.', 'scoped.games.result_mine_hit');
    return formatLocaleSlots(frame, name);
}
