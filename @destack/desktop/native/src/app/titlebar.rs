use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, LogicalPosition, Manager, Runtime, Url, WebviewWindow};

/// The commands a page moves and zooms its own window with, all it may ask of the desktop.
const PERMISSIONS: [&str; 2] = [
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
];

/// The height of the row a page draws in place of a title bar, in logical pixels.
const HEIGHT: f64 = 36.0;

/// The room the window's buttons take at the row's start, in logical pixels.
const BUTTONS: f64 = 72.0;

/// Where the window's buttons sit from its top left corner, in the middle of the row.
pub const BUTTON_POSITION: LogicalPosition<f64> = LogicalPosition::new(10.0, 18.0);

/// Move the window by the free places of the page's top row, and zoom it by a double click.
///
/// The room of the window's buttons reaches the page as `--titlebar-area-x` and
/// `--titlebar-area-height`, after the web's Window Controls Overlay.
const SCRIPT: &str = r#"(() => {
    // leave controls, what a person drags, and what lies over the row
    const CONTROLS = [
        "a", "button", "input", "select", "textarea", "label", "summary", "dialog", "[popover]",
        "[contenteditable]:not([contenteditable=false])", "[tabindex]:not([tabindex='-1'])",
        "[draggable=true]", "[role=tab]", "[role=separator]", "[data-floating]",
        "[data-slot=shell-scrim]",
    ].join(",");
    let area = { x: __BUTTONS__, height: __HEIGHT__ };
    const isFree = (event) =>
        event.button === 0 &&
        event.clientY < area.height &&
        !event.composedPath().some((each) => each instanceof Element && each.matches(CONTROLS));

    // tell the page the room of the buttons
    const tell = () => {
        document.documentElement?.style.setProperty("--titlebar-area-x", `${area.x}px`);
        document.documentElement?.style.setProperty("--titlebar-area-height", `${area.height}px`);
    };
    tell();
    addEventListener("DOMContentLoaded", tell);
    addEventListener("destack:titlebar", ({ detail }) => {
        area = detail;
        tell();
    });

    // take a press on the row before the page does, so nothing else drags or opens by it
    const take = (event) => {
        const isTaken = isFree(event);
        if (isTaken) {
            event.stopImmediatePropagation();
        }

        return isTaken;
    };
    addEventListener("pointerdown", take, { capture: true });
    addEventListener("dblclick", take, { capture: true });

    // move the window by a press, and zoom it as a second click ends where it began
    let pressed;
    const press = (event) => {
        pressed = undefined;
        if (!take(event)) {
            return;
        }

        // leave the focused field without selecting text
        event.preventDefault();
        document.activeElement?.blur();
        if (event.detail === 2) {
            pressed = { x: event.clientX, y: event.clientY };
        } else {
            window.__TAURI_INTERNALS__.invoke("plugin:window|start_dragging");
        }
    };
    const release = (event) => {
        if (event.detail === 2 && pressed?.x === event.clientX && pressed.y === event.clientY) {
            window.__TAURI_INTERNALS__.invoke("plugin:window|internal_toggle_maximize");
        }
    };
    addEventListener("mousedown", press, { capture: true });
    addEventListener("mouseup", release, { capture: true });
})()"#;

/// Write the script a window's page starts with.
pub fn script() -> String {
    SCRIPT
        .replace("__BUTTONS__", &BUTTONS.to_string())
        .replace("__HEIGHT__", &HEIGHT.to_string())
}

/// Allow the pages of a window's own origin to move and zoom it.
pub fn allow(app: &AppHandle, id: &str, url: &Url) -> tauri::Result<()> {
    let capability = CapabilityBuilder::new(format!("titlebar-{id}"))
        .local(false)
        .remote(url.origin().ascii_serialization())
        .window(id);

    app.add_capability(PERMISSIONS.into_iter().fold(capability, CapabilityBuilder::permission))
}

/// Tell the page the room of the window's buttons, none in full screen, which hides them.
pub fn tell<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let (x, height) = if window.is_fullscreen()? {
        (0.0, 0.0)
    } else {
        (BUTTONS, HEIGHT)
    };

    window.eval(format!(
        "window.dispatchEvent(new CustomEvent('destack:titlebar', {{ detail: {{ x: {x}, height: {height} }} }}))"
    ))
}
