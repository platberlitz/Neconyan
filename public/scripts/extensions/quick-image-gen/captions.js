// Captions whose English word has another meaning elsewhere, each under its own key.
// They stand outside lib/ because the catalogue builder reads keys with a name only here.
// Like the count forms, each one receives the page's translate, so this file needs no import.
export const SCOPED_CAPTIONS = {
    change: translate => translate("Change", "scoped.sandbox.change"),
    varyNothing: translate => translate("Nothing", "scoped.sandbox.vary_nothing"),
    addToQueue: translate => translate("Queue", "scoped.sandbox.add_to_queue"),
    leftPicture: translate => translate("Left", "scoped.sandbox.left_picture"),
    rightPicture: translate => translate("Right", "scoped.sandbox.right_picture"),
    pictureNumber: translate => translate("Picture ${0}", "scoped.sandbox.picture_number"),
    seedNumber: translate => translate("Seed ${0}", "scoped.sandbox.seed_number"),
    redraw: translate => translate("Redraw", "scoped.image_edit.redraw"),
    erase: translate => translate("Erase", "scoped.image_edit.erase"),
    paint: translate => translate("Paint", "scoped.image_edit.paint"),
    jobWaiting: translate => translate("Waiting", "scoped.sandbox.waiting"),
    jobDrawing: translate => translate("Drawing", "scoped.sandbox.drawing"),
    recentTab: translate => translate("Recent", "scoped.sandbox.recent"),
    qualityStandard: translate => translate("Standard", "scoped.qig.quality_standard"),
    styleMacro: translate => translate("Macro", "scoped.qig.style_macro"),
    styleLandscape: translate => translate("Landscape", "scoped.qig.style_landscape"),
};

/** The name to show for an art style, for display only. Two names mean something else elsewhere and have their own captions. */
export function shownStyleName(id, name, translate) {
    if (id === "macro") return SCOPED_CAPTIONS.styleMacro(translate);
    if (id === "landscape") return SCOPED_CAPTIONS.styleLandscape(translate);
    return name && translate(name);
}
