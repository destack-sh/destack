import Foundation

/// What an installation remembers, which iOS deletes with the app.
struct Settings {
    /// The key of the person's Home.
    private static let homeKey = "home"

    /// The key of an installation that started before.
    private static let startedKey = "started"

    /// The system's store.
    let defaults: UserDefaults

    /// The address of the person's Home, absent before the first sign-in.
    var home: URL? {
        get { defaults.url(forKey: Settings.homeKey) }
        nonmutating set { defaults.set(newValue, forKey: Settings.homeKey) }
    }

    /// Whether this installation started before.
    var isStarted: Bool {
        get { defaults.bool(forKey: Settings.startedKey) }
        nonmutating set { defaults.set(newValue, forKey: Settings.startedKey) }
    }
}
