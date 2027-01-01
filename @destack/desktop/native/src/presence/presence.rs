use crate::host::{Event, Input};
use serde::Serialize;
use std::thread;
use std::time::Duration;
use tauri::AppHandle;

/// How long a person goes without input before they leave the computer.
///
/// A person who comes and goes is reported at most once a minute.
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// How often the time since the last input is read: one cheap system call every five seconds.
const IDLE_INTERVAL: Duration = Duration::from_secs(5);

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    /// Read the seconds since the last event of a kind in a session.
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
}

#[cfg(target_os = "windows")]
#[link(name = "user32")]
unsafe extern "system" {
    /// Read the tick count at the last input of the session.
    fn GetLastInputInfo(input: *mut LastInput) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
unsafe extern "system" {
    /// Read the milliseconds since the system started.
    fn GetTickCount() -> u32;
}

/// The last input of a session: `LASTINPUTINFO` of `winuser.h`.
#[cfg(target_os = "windows")]
#[repr(C)]
struct LastInput {
    /// The bytes of this structure.
    size: u32,
    /// The tick count at the input.
    time: u32,
}

/// Whether the person is at the computer, from the time since their last input.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Presence {
    /// The person is at the computer.
    Viewing,
    /// The person left the computer.
    Idle,
}

impl Presence {
    /// Read the presence from the time since the last input.
    pub fn of(elapsed: Duration) -> Self {
        if elapsed < IDLE_TIMEOUT {
            Self::Viewing
        } else {
            Self::Idle
        }
    }

    /// Report each change of the presence to the host, on a thread of its own.
    pub fn follow(app: &AppHandle, input: &Input) {
        let (app, input) = (app.clone(), input.clone());
        thread::spawn(move || {
            // report nothing on a system without the time since the last input
            let mut last = Self::Idle;
            while let Some(elapsed) = elapsed() {
                // report a change
                let presence = Self::of(elapsed);
                if presence != last {
                    Event::ComputerPresence { status: presence }.report(&app, &input);
                    last = presence;
                }

                thread::sleep(IDLE_INTERVAL);
            }
        });
    }
}

/// Read the time since the last input of the person's session, which requires no permission.
#[cfg(target_os = "macos")]
fn elapsed() -> Option<Duration> {
    // read any input of the login session: `kCGEventSourceStateCombinedSessionState`, `kCGAnyInputEventType`
    let seconds = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };

    Duration::try_from_secs_f64(seconds).ok()
}

/// Read the time since the last input of the person's session, which requires no permission.
#[cfg(target_os = "windows")]
fn elapsed() -> Option<Duration> {
    // read both on the same tick count, which wraps after 49 days
    let mut last = LastInput {
        size: size_of::<LastInput>() as u32,
        time: 0,
    };
    let (is_read, now) = unsafe { (GetLastInputInfo(&mut last) != 0, GetTickCount()) };

    is_read.then(|| Duration::from_millis(now.wrapping_sub(last.time).into()))
}

/// Read no time on a system without one call for every desktop environment.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn elapsed() -> Option<Duration> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Leave the computer after a minute without input.
    #[test]
    fn test_read_presence() {
        let presences = [0, 59, 60, 3600].map(|seconds| Presence::of(Duration::from_secs(seconds)));
        assert_eq!(
            presences,
            [
                Presence::Viewing,
                Presence::Viewing,
                Presence::Idle,
                Presence::Idle
            ]
        );
    }

    /// Read the time since the last input of this system.
    #[test]
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn test_read_elapsed() {
        assert!(elapsed().is_some());
    }
}
