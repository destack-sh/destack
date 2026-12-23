/** The layers Escape closes by itself: modal dialogs, and popovers but manual ones. */
const LAYERS = "dialog:modal, :popover-open:not([popover=manual])";

/** Report whether a layer over the page takes the next Escape. */
export function isEscapeTaken(): boolean {
    return document.querySelector(LAYERS) !== null;
}
