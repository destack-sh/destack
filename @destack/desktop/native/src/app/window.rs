#[cfg(target_os = "macos")]
use super::titlebar;
use crate::host::{Event, Input, lock_error};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::io;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::ipc::CapabilityBuilder;
use tauri::utils::config::{BackgroundThrottlingPolicy, WindowConfig};
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

/// The window commands a page may run.
const PERMISSIONS: [&str; 5] = [
    "core:window:allow-show",
    "core:window:allow-close",
    "core:window:allow-set-focus",
    "core:window:allow-start-dragging",
    "core:window:allow-internal-toggle-maximize",
];

/// The step from a window to the next, in logical pixels: the height of a title bar.
const CASCADE: f64 = 28.0;

/// How long a window stays hidden for its page to draw: 3 s, three times a warm start.
const SHOW_TIMEOUT: Duration = Duration::from_secs(3);

/// Show a new window once its page has text to read.
const SHOW_SCRIPT: &str = r#"(() => {
    // leave a page loaded again, whose window the person may have minimized
    const KEY = "destack:shown";
    if (window !== top || sessionStorage.getItem(KEY) !== null) {
        return;
    }

    // stop once the desktop showed the window itself
    const stop = () => {
        clearTimeout(late);
        observer.disconnect();
        sessionStorage.setItem(KEY, "");
    };
    addEventListener("destack:shown", stop, { once: true });

    // show the window with the first text the page draws
    const show = async () => {
        stop();
        await window.__TAURI_INTERNALS__.invoke("plugin:window|show");
        await window.__TAURI_INTERNALS__.invoke("plugin:window|set_focus");
    };
    const observer = new MutationObserver(async () => {
        if ((document.body?.innerText ?? "").trim() !== "") {
            await show();
        }
    });
    observer.observe(document, { childList: true, subtree: true, characterData: true });

    // show a slow page after a second, as its document shows its ring
    const late = setTimeout(show, 1000);
})()"#;

/// Report the window's place to its page, as WebKit reports zeros.
#[cfg(target_os = "macos")]
const PLACE_SCRIPT: &str = r#"if (window === top) {
    // update the place
    let place = { x: 0, y: 0, width: 0, height: 0 };
    addEventListener("destack:placed", ({ detail }) => (place = detail));

    // define the web's own properties
    const getters = {
        screenX: () => place.x,
        screenLeft: () => place.x,
        screenY: () => place.y,
        screenTop: () => place.y,
        outerWidth: () => place.width,
        outerHeight: () => place.height,
    };
    for (const [name, get] of Object.entries(getters)) {
        Object.defineProperty(window, name, { get, configurable: true });
    }
}"#;

/// The page event a standard action the Edit menu chooses arrives as, the action's name its detail.
const ACTION_EVENT: &str = "destack:action";

/// The query parameter with the origin of the framing page.
const HOST_PARAMETER: &str = "host";

/// The host suffix of the views a device host serves, as RFC 6761 reserves it for loopback.
const LOCAL_SUFFIX: &str = ".localhost";

/// The width of a new view window, in logical pixels.
const WINDOW_WIDTH: f64 = 1100.0;

/// The height of a new view window, in logical pixels.
const WINDOW_HEIGHT: f64 = 760.0;

/// The width of the command palette, in logical pixels, as Spotlight and Raycast size theirs.
const PALETTE_WIDTH: f64 = 680.0;

/// The height of the command palette, in logical pixels.
const PALETTE_HEIGHT: f64 = 420.0;

/// What a window shows.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum WindowKind {
    /// A view, or an object's opening, in a window the person places.
    View,
    /// The command palette, floating above the other windows until it loses focus.
    Palette,
}

/// A window's place on its screen, in logical pixels from the screen's top left corner.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Bounds {
    /// The left edge.
    pub x: f64,
    /// The top edge.
    pub y: f64,
    /// The width.
    pub width: f64,
    /// The height.
    pub height: f64,
}

impl Bounds {
    /// Read the place a page asks for, if it sets a corner and a size.
    fn of(features: &NewWindowFeatures) -> Option<Self> {
        let (corner, size) = (features.position()?, features.size()?);

        Some(Self {
            x: corner.x,
            y: corner.y,
            width: size.width,
            height: size.height,
        })
    }

    /// Send the window's place to its page.
    #[cfg(target_os = "macos")]
    fn send(self, window: &WebviewWindow) -> Result<(), Box<dyn Error>> {
        let detail = serde_json::to_string(&self)?;
        window.eval(format!(
            "window.dispatchEvent(new CustomEvent('destack:placed', {{ detail: {detail} }}))"
        ))?;

        Ok(())
    }
}

/// A window of one view or of the command palette, as its origin serves it.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Window {
    /// The window's identity, which later commands and events name.
    pub id: String,
    /// What the window shows.
    pub kind: WindowKind,
    /// The location, which its origin authorized.
    pub url: tauri::Url,
    /// The other origins the window navigates within, such as the universe signing it in.
    pub origins: Vec<tauri::Url>,
    /// The browser profile isolating the origin's storage.
    pub profile: Uuid,
    /// The title bar's text.
    pub title: String,
    /// Where the window sits, the shell's choice when absent.
    pub bounds: Option<Bounds>,
}

impl Window {
    /// Require encrypted or loopback locations without credentials, its own and its origins'.
    pub fn validate(&self) -> io::Result<()> {
        if !std::iter::once(&self.url)
            .chain(&self.origins)
            .all(Window::is_supported)
        {
            return Err(io::Error::other("unsupported view URL"));
        }

        Ok(())
    }

    /// Report whether a location is encrypted or on loopback (RFC 8252 7.3), without credentials.
    fn is_supported(url: &tauri::Url) -> bool {
        let is_local = url.scheme() == "http"
            && url.host_str().is_some_and(|host| {
                host.ends_with(LOCAL_SUFFIX) || host == "localhost" || host == "127.0.0.1"
            });

        (url.scheme() == "https" || is_local)
            && url.username().is_empty()
            && url.password().is_none()
    }

    /// Open the window with isolated storage, handing locations on other origins to the host.
    pub fn open(self, app: &AppHandle, input: Input) -> tauri::Result<()> {
        self.validate()?;

        // focus an existing window without changing its security context
        if let Some(window) = app.get_webview_window(&self.id) {
            window.set_focus()?;

            return Ok(());
        }

        // confine navigation to the window's origins, letting the host open locations on other origins
        let origins: Vec<_> = std::iter::once(&self.url)
            .chain(&self.origins)
            .map(tauri::Url::origin)
            .collect();
        allow(app, &self.id, &self.url)?;
        let location = self.url.clone();
        let navigation = input.clone();
        let opening = input.clone();
        let (id, kind) = (self.id.clone(), self.kind);
        let (navigated, opened) = (id.clone(), id.clone());
        let script = identify(&self.id, &self.url)?;
        // keep covered windows awake
        let configuration = WindowConfig {
            label: self.id.clone(),
            url: WebviewUrl::External(self.url),
            background_throttling: Some(BackgroundThrottlingPolicy::Disabled),
            // place the native buttons
            #[cfg(target_os = "macos")]
            traffic_light_position: (kind == WindowKind::View).then_some(titlebar::BUTTON_POSITION),
            ..WindowConfig::default()
        };
        let builder = WebviewWindowBuilder::from_config(app, &configuration)?
            .title(self.title)
            .visible(false)
            .initialization_script(SHOW_SCRIPT)
            .initialization_script(script)
            .on_navigation(move |destination| {
                if origins.contains(&destination.origin()) || is_frame(&location, destination) {
                    return true;
                }
                navigate(&navigation, &navigated, destination, None);

                false
            })
            .on_new_window(move |destination, features| {
                navigate(&opening, &opened, &destination, Bounds::of(&features));

                NewWindowResponse::Deny
            })
            .on_page_load(|window, load| {
                // finish what waited for the window's page
                if let Err(error) = settle(&window, load.event()) {
                    eprintln!("{error}");
                }
            })
            // title the window as its page, which the system lists it by
            .on_document_title_changed(|window, title| {
                if let Err(error) = window.set_title(&title) {
                    eprintln!("{error}");
                }
            });

        // size a view where it last sat, else beside another, and float the palette in the middle
        let builder = match (kind, self.bounds) {
            (WindowKind::View, Some(bounds)) => builder
                .inner_size(bounds.width, bounds.height)
                .position(bounds.x, bounds.y),
            (WindowKind::View, None) => {
                let builder = builder.inner_size(WINDOW_WIDTH, WINDOW_HEIGHT);
                match cascade(app) {
                    Some(place) => builder.position(place.x, place.y),
                    None => builder,
                }
            }
            (WindowKind::Palette, _) => builder
                .inner_size(PALETTE_WIDTH, PALETTE_HEIGHT)
                .center()
                .always_on_top(true)
                .decorations(false)
                .resizable(false)
                .skip_taskbar(true),
        };

        // draw to the top edge
        #[cfg(target_os = "macos")]
        let builder = if kind == WindowKind::View {
            builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .accept_first_mouse(true)
                .initialization_script(titlebar::script())
                .initialization_script(PLACE_SCRIPT)
        } else {
            builder
        };

        // separate each origin's storage across native webviews
        #[cfg(target_os = "macos")]
        let builder = builder.data_store_identifier(*self.profile.as_bytes());
        #[cfg(not(target_os = "macos"))]
        let builder = builder.data_directory(
            app.path()
                .app_local_data_dir()?
                .join("profile")
                .join(self.profile.to_string()),
        );
        let window = builder.build()?;

        // show a window whose page takes long, so the person sees that it opens
        let late = window.clone();
        thread::spawn(move || {
            thread::sleep(SHOW_TIMEOUT);
            if let Err(error) = show(&late) {
                eprintln!("{error}");
            }
        });

        // report what the person does to the window
        let handle = app.clone();
        let observed = window.clone();
        window.on_window_event(move |event| {
            observe(&handle, &input, &observed, &id, kind, event);
        });

        Ok(())
    }
}

/// Write the script that identifies the window to its pages.
fn identify(id: &str, url: &tauri::Url) -> serde_json::Result<String> {
    let id = serde_json::to_string(id)?;
    let origin = serde_json::to_string(&url.origin().ascii_serialization())?;

    Ok(format!(
        r#"if (window === top && location.origin === {origin}) {{
    sessionStorage.setItem("destack.window", {id});
    window.close = () => void window.__TAURI_INTERNALS__.invoke("plugin:window|close");
}}"#
    ))
}

/// Find the place of a new window: a step beside the one in focus, else beside the lowest.
fn cascade(app: &AppHandle) -> Option<LogicalPosition<f64>> {
    // read each view's corner, that of the one in focus last, leaving out one that goes meanwhile
    let mut places: Vec<_> = app
        .webview_windows()
        .into_values()
        .filter_map(|window| corner(&window).ok().flatten())
        .collect();
    places.sort_by(|(left, one, _), (right, other, _)| {
        left.cmp(right).then(one.y.total_cmp(&other.y))
    });

    // step from the last past the others, starting anew where the window would leave the screen
    let (_, mut place, bottom) = places.pop()?;
    place.x += CASCADE;
    place.y += CASCADE;
    while places.iter().any(|(_, taken, _)| *taken == place) {
        place.x += CASCADE;
        place.y += CASCADE;
    }

    (place.y + WINDOW_HEIGHT <= bottom).then_some(place)
}

/// Read whether a view is in focus, its corner and its screen's bottom, none for another window.
fn corner(window: &WebviewWindow) -> tauri::Result<Option<(bool, LogicalPosition<f64>, f64)>> {
    // leave out a palette, which has no frame, and a window put away
    if !window.is_decorated()? || window.is_minimized()? {
        return Ok(None);
    }

    // read the screen it is on
    let Some(screen) = window.current_monitor()? else {
        return Ok(None);
    };
    let scale = window.scale_factor()?;
    let top: LogicalPosition<f64> = screen.position().to_logical(screen.scale_factor());
    let size: LogicalSize<f64> = screen.size().to_logical(screen.scale_factor());

    Ok(Some((
        window.is_focused()?,
        window.outer_position()?.to_logical(scale),
        top.y + size.height,
    )))
}

/// The windows whose page loaded, and the locations to show once one does, as after a sign-in.
#[derive(Default)]
pub struct PageLoads {
    /// The windows showing a loaded page.
    pages: Mutex<HashSet<String>>,
    /// The location each window shows once its own page loaded.
    locations: Mutex<HashMap<String, tauri::Url>>,
}

/// Tell a loaded page the room of the window's buttons, and show it the location that waited.
fn settle(window: &WebviewWindow, event: PageLoadEvent) -> Result<(), Box<dyn Error>> {
    // record whether the window has a page
    let state = window.state::<PageLoads>();
    let mut pages = state.pages.lock().map_err(|_| lock_error())?;
    if matches!(event, PageLoadEvent::Started) {
        pages.remove(window.label());

        return Ok(());
    }
    pages.insert(window.label().to_owned());
    drop(pages);

    #[cfg(target_os = "macos")]
    {
        titlebar::notify(window)?;
        if let Some(bounds) = bounds(window)? {
            bounds.send(window)?;
        }
    }

    // take the location once the window is on its origin
    let origin = window.url()?.origin();
    let mut locations = state.locations.lock().map_err(|_| lock_error())?;
    let location = locations
        .extract_if(|id, url| id == window.label() && url.origin() == origin)
        .next();
    drop(locations);

    location.map_or(Ok(()), |(_, url)| enter(window, &url))
}

/// Add a location to the history of a window's page, which follows it as a step back or forward.
pub fn enter(window: &WebviewWindow, url: &tauri::Url) -> Result<(), Box<dyn Error>> {
    // wait for the window's own page while it loads or shows another origin's
    let state = window.state::<PageLoads>();
    let is_loaded = state
        .pages
        .lock()
        .map_err(|_| lock_error())?
        .contains(window.label());
    if !is_loaded || window.url()?.origin() != url.origin() {
        let mut locations = state.locations.lock().map_err(|_| lock_error())?;
        locations.insert(window.label().to_owned(), url.clone());

        return Ok(());
    }

    // add it, and tell the page
    let url = serde_json::to_string(url.as_str())?;
    let script = format!(
        r#"history.pushState(null, "", {url});
dispatchEvent(new PopStateEvent("popstate"));"#
    );

    Ok(window.eval(script)?)
}

/// Show a window its page has not shown yet, and tell the page, which then leaves it.
fn show(window: &WebviewWindow) -> tauri::Result<()> {
    if window.is_visible()? || window.is_minimized()? {
        return Ok(());
    }
    window.eval("window.dispatchEvent(new Event('destack:shown'))")?;

    window.show()
}

/// Allow a window's own pages to control it.
fn allow(app: &AppHandle, id: &str, url: &tauri::Url) -> tauri::Result<()> {
    let capability = CapabilityBuilder::new(format!("window-{id}"))
        .local(false)
        .remote(url.origin().ascii_serialization())
        .window(id);

    app.add_capability(PERMISSIONS.into_iter().fold(capability, CapabilityBuilder::permission))
}

/// Report a native window event to the host, closing the palette once it loses focus.
fn observe(
    app: &AppHandle,
    input: &Input,
    window: &WebviewWindow,
    id: &str,
    kind: WindowKind,
    event: &WindowEvent,
) {
    let id = id.to_owned();
    match (kind, event) {
        // report a closed window
        (_, WindowEvent::CloseRequested { .. }) => {
            Event::WindowClosed { id }.report(app, input);
        }
        // report where the person placed a view, and tell its page the room a resize leaves the buttons
        (WindowKind::View, WindowEvent::Moved(_) | WindowEvent::Resized(_)) => {
            #[cfg(target_os = "macos")]
            if matches!(event, WindowEvent::Resized(_))
                && let Err(error) = titlebar::notify(window)
            {
                Event::failed("window.titlebar", error).report(app, input);
            }
            match bounds(window) {
                Ok(Some(bounds)) => {
                    #[cfg(target_os = "macos")]
                    if let Err(error) = bounds.send(window) {
                        Event::failed("window.moved", error).report(app, input);
                    }
                    Event::WindowMoved { id, bounds }.report(app, input);
                }
                Ok(None) => {}
                Err(error) => Event::failed("window.moved", error).report(app, input),
            }
        }
        // report a window coming into focus
        (_, WindowEvent::Focused(true)) => Event::WindowFocused { id }.report(app, input),
        // close the palette once the person moves on, reporting it as a closed window
        (WindowKind::Palette, WindowEvent::Focused(false)) => match window.destroy() {
            Ok(()) => Event::WindowClosed { id }.report(app, input),
            Err(error) => Event::failed("window.close", error).report(app, input),
        },
        // leave other events to the shell
        _ => {}
    }
}

/// Read where a window sits, in logical pixels, none in full screen.
fn bounds(window: &WebviewWindow) -> tauri::Result<Option<Bounds>> {
    // leave the place from before full screen as it is
    if window.is_fullscreen()? {
        return Ok(None);
    }

    // read the window's position and size
    let scale = window.scale_factor()?;
    let position: LogicalPosition<f64> = window.outer_position()?.to_logical(scale);
    let size: LogicalSize<f64> = window.inner_size()?.to_logical(scale);

    Ok(Some(Bounds {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    }))
}

/// Report whether a page of this account frames the destination.
fn is_frame(location: &tauri::Url, destination: &tauri::Url) -> bool {
    // read the framing page
    let host = destination
        .query_pairs()
        .find(|(name, _)| name == HOST_PARAMETER)
        .and_then(|(_, value)| tauri::Url::parse(&value).ok());

    host.is_some_and(|host| is_beside(location, &host) && is_beside(location, destination))
}

/// Report whether two locations belong to one account.
fn is_beside(one: &tauri::Url, other: &tauri::Url) -> bool {
    // read the account and its host
    let place = |url: &tauri::Url| {
        let (label, parent) = url.domain()?.split_once('.')?;
        let account = label.rsplit("--").next()?;

        Some((account.to_owned(), parent.to_owned()))
    };

    place(one).is_some()
        && place(one) == place(other)
        && one.scheme() == other.scheme()
        && one.port_or_known_default() == other.port_or_known_default()
}

/// Ask the host to open a location a window navigated to off its origin.
fn navigate(input: &Input, id: &str, url: &tauri::Url, bounds: Option<Bounds>) {
    let event = Event::WindowNavigated {
        id: id.to_owned(),
        url: url.to_string(),
        bounds,
    };
    if let Err(error) = event.send(input) {
        eprintln!("{error}");
    }
}

/// Run a standard action, such as undo, in the focused window's page, as the Edit menu does.
pub fn perform(app: &AppHandle, action: &str) -> tauri::Result<()> {
    // find the focused window, none when the menu is chosen without one
    for window in app.webview_windows().into_values() {
        if window.is_focused()? {
            // dispatch the action to its page
            let script = format!(
                "window.dispatchEvent(new CustomEvent({ACTION_EVENT:?}, {{ detail: {action:?} }}))"
            );

            return window.eval(script);
        }
    }

    Ok(())
}

/// Remove a browser profile's stored data, reporting a failure to the host.
pub fn remove_profile(app: &AppHandle, input: &Input, profile: Uuid) {
    let handle = app.clone();
    let input = input.clone();
    tauri::async_runtime::spawn(async move {
        // remove the data store the profile's windows used
        #[cfg(target_os = "macos")]
        let result = handle
            .remove_data_store(*profile.as_bytes())
            .await
            .map_err(|error| error.to_string());
        #[cfg(not(target_os = "macos"))]
        let result = remove_directory(&handle, profile);

        // report a failure
        if let Err(error) = result {
            Event::failed("profile.remove", error).report(&handle, &input);
        }
    });
}

/// Remove a profile's data directory, a profile never used being removed already.
#[cfg(not(target_os = "macos"))]
fn remove_directory(app: &AppHandle, profile: Uuid) -> Result<(), String> {
    let directory = app
        .path()
        .app_local_data_dir()
        .map_err(|error| error.to_string())?
        .join("profile")
        .join(profile.to_string());
    match std::fs::remove_dir_all(directory) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

/// Open a web location in the default browser, reporting a refused one to the host.
pub fn browse(app: &AppHandle, input: &Input, url: &tauri::Url) {
    // open only web locations
    let result = if matches!(url.scheme(), "https" | "http") {
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|error| error.to_string())
    } else {
        Err(format!("unsupported browser URL {url}"))
    };
    if let Err(error) = result {
        Event::failed("browser.open", error).report(app, input);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Allow framed views of the same account only.
    #[test]
    fn test_frame_views() {
        let location = "https://florian.space.destack.app/pages/pages"
            .parse()
            .unwrap();
        let host = "host=https%3A%2F%2Fflorian.space.destack.app";
        let nested = "host=https%3A%2F%2Fpages--home--florian.space.destack.app";
        let foreign = "host=https%3A%2F%2Fexample.com";
        for (url, expected) in [
            (format!("https://pages--home--florian.space.destack.app/pages?{host}"), true),
            (format!("https://tasks--home--florian.space.destack.app/tasks?{nested}"), true),
            ("https://pages--home--florian.space.destack.app/pages".to_owned(), false),
            (format!("https://pages--home--florian.space.destack.app/pages?{foreign}"), false),
            (format!("https://mallory.space.destack.app/?{host}"), false),
            (format!("https://pages--home--mallory.space.destack.app/pages?{host}"), false),
            (format!("https://example.com/?{host}"), false),
            (format!("http://pages--home--florian.space.destack.app/pages?{host}"), false),
            (format!("https://pages--home--florian.space.destack.app:8443/pages?{host}"), false),
        ] {
            assert_eq!(is_frame(&location, &url.parse().unwrap()), expected, "{url}");
        }
    }

    /// Accept encrypted origins and loopback views, rejecting other schemes and credentials.
    #[test]
    fn test_validate_window_origin() {
        for (url, accepted) in [
            ("https://notes.personal.florian.destack.app/home", true),
            ("http://notes.personal.florian.localhost:7777/home", true),
            ("http://127.0.0.1:3210/", true),
            ("http://localhost.example.com/", false),
            ("http://destack.app/", false),
            ("file:///etc/passwd", false),
            ("javascript:alert(1)", false),
            ("https://user:password@destack.app/", false),
        ] {
            let window = Window {
                id: "window-1".into(),
                kind: WindowKind::View,
                url: url.parse().unwrap(),
                origins: vec!["https://destack.app".parse().unwrap()],
                profile: Uuid::nil(),
                title: "Notes".into(),
                bounds: None,
            };
            let result = window.validate().map_err(|error| error.to_string());
            let expected = if accepted {
                Ok(())
            } else {
                Err("unsupported view URL".to_owned())
            };
            assert_eq!(result, expected, "{url}");
        }

        // refuse an unencrypted origin to navigate within
        let window = Window {
            id: "window-1".into(),
            kind: WindowKind::View,
            url: "https://notes.personal.florian.destack.app/home"
                .parse()
                .unwrap(),
            origins: vec!["http://destack.app".parse().unwrap()],
            profile: Uuid::nil(),
            title: "Notes".into(),
            bounds: None,
        };
        assert_eq!(
            window.validate().map_err(|error| error.to_string()),
            Err("unsupported view URL".to_owned())
        );
    }
}
