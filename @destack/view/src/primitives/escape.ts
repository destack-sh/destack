/** The layers Escape closes by itself: modal dialogs, and popovers but manual ones. */
const LAYERS = "dialog:modal, :popover-open:not([popover=manual])";

/** Find the layer around an element that takes the next Escape, absent outside one. */
export function escapeLayerOf(element: Element): Element | undefined {
    return element.closest(LAYERS) ?? undefined;
}

/** Report whether a layer over the page takes the next Escape. */
export function isEscapeTaken(): boolean {
    return document.querySelector(LAYERS) !== null;
}
