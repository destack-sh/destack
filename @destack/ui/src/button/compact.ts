/** The icon in a button. */
const ICON = "[data-slot=icon]";

/** List the buttons with an icon and words, whose words hide where room is short. */
export function labeledOf(buttons: readonly HTMLElement[]): readonly HTMLElement[] {
    return buttons.filter(
        (button) => button.querySelector(ICON) !== null && button.textContent.trim() !== "",
    );
}
