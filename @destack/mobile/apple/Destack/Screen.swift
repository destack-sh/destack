import AuthenticationServices
import UIKit
import WebKit
import os

/// The screen of a window: signs a person in, and shows the pages of their universe.
final class Screen: UIViewController {
    /// The seconds for which a renewed session or login counts as current.
    private static let renewal = 60.0

    /// The universe whose pages open here.
    let universe: Universe

    /// What this installation remembers.
    private let settings: Settings

    /// The person signed in on this device.
    private let client: Client

    /// The page, which other pages open over.
    private lazy var page = Page(screen: self, configuration: configuration)

    /// The link to open once the person signs in.
    private var link: URL?

    /// When the page's session was last renewed.
    private var renewedAt: Date?

    /// The log of the screen.
    private let log = Logger(subsystem: "app.destack.mobile", category: "screen")

    /// Create the screen of a universe.
    init(universe: Universe, settings: Settings) {
        self.universe = universe
        self.settings = settings
        self.client = Client(issuer: Issuer(universe: universe))
        super.init(nibName: nil, bundle: nil)
    }

    /// Refuse storyboards, which the app does not have.
    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    /// The configuration of every page, which allows the service workers of the app's domains.
    private var configuration: WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.limitsNavigationsToAppBoundDomains = universe.isBound
        configuration.allowsInlineMediaPlayback = true

        return configuration
    }

    /// The address to show: a link, the last opened page, or Home.
    private var destination: URL {
        link ?? page.address ?? universe.home
    }

    /// Show the page across the screen, and start.
    override func viewDidLoad() {
        super.viewDidLoad()

        // fill the screen with the page
        addChild(page)
        page.view.frame = view.bounds
        page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(page.view)
        page.didMove(toParent: self)

        // follow the app, and open Home
        NotificationCenter.default.addObserver(
            self, selector: #selector(activate), name: UIApplication.didBecomeActiveNotification,
            object: nil)
        Task { await start() }
    }

    /// Style the status bar by the page.
    override var childForStatusBarStyle: UIViewController? { page }

    /// Open a link from outside the app, unless another app shows the link.
    func open(_ url: URL) {
        if universe.route(of: url) == .page {
            link = url
            dismiss(animated: false)
            page.load(url)
        }
    }

    /// Open the person's Home, without what a deleted installation left.
    private func start() async {
        page.cover = .loading
        do {
            if !settings.isStarted {
                await removeData()
                try await client.forget()
                settings.isStarted = true
            }
            page.load(link ?? settings.home ?? universe.home)
        } catch {
            page.cover = .failure(error) { [weak self] in Task { await self?.start() } }
        }
    }

    /// Renew the login of an opened app, and forget a person signed out elsewhere.
    @objc private func activate() {
        // leave the login of a deleted installation to the first start
        guard settings.isStarted else {
            return
        }

        // renew the login
        Task {
            do {
                try await client.renew(after: Screen.renewal)
            } catch let refusal as Refusal where refusal.isRevoked {
                await forget()
            } catch {
                log.notice("login not renewed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Open a session for the page that requires one, else offer the sign-in.
    func renew() async {
        // close the windows over the page
        let url = destination
        dismiss(animated: true)
        page.cover = .loading

        // open the session, which a person signed out on any device no longer can
        do {
            guard let cookies = try await client.openSession() else {
                offerSignIn()

                return
            }

            // offer the sign-in when the last session did not help
            if let renewedAt, renewedAt.timeIntervalSinceNow > -Screen.renewal {
                offerSignIn()

                return
            }

            // store the cookies, then load the page again
            for cookie in cookies {
                await page.cookies.setCookie(cookie)
            }
            renewedAt = .now
            page.load(url)
        } catch let refusal as Refusal where refusal.isRevoked {
            await forget()
        } catch {
            page.cover = .failure(error) { [weak self] in Task { await self?.renew() } }
        }
    }

    /// Sign the person in through the system's sheet.
    private func signIn() async {
        guard let window = view.window else {
            return
        }

        // open the link or Home once signed in, and offer the sign-in again once canceled
        let sheet = Sheet(window: window, redirect: universe.redirect, isPrivate: true)
        do {
            try await client.signIn { url in try await sheet.visit(url) }

            // remove the cookies of an earlier sign-in
            await removeData([WKWebsiteDataTypeCookies])
            renewedAt = nil
            link = link ?? universe.home
            await renew()
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            offerSignIn()
        } catch {
            page.cover = .failure(error) { [weak self] in self?.offerSignIn() }
        }
    }

    /// Show the sign-in's button over the page.
    private func offerSignIn() {
        page.cover = .signIn { [weak self] in Task { await self?.signIn() } }
    }

    /// Remove all stored pages and changes, then the login, and offer the sign-in.
    private func forget() async {
        // cover the page, and stop a load that would show over the sign-in
        dismiss(animated: true)
        page.cover = .loading
        page.stop()

        // remove the login last, so the next start repeats a stopped removal
        await removeData()
        do {
            try await client.forget()
            settings.home = nil
            offerSignIn()
        } catch {
            page.cover = .failure(error) { [weak self] in Task { await self?.forget() } }
        }
    }

    /// Remove what the pages store: by default the cookies, the pages and the changes.
    private func removeData(
        _ types: Set<String> = WKWebsiteDataStore.allWebsiteDataTypes()
    ) async {
        await WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast)
    }

    /// Remember the Home that a page loaded at, a space's origin.
    func finish(_ url: URL, on page: Page) {
        if page === self.page {
            link = nil
            settings.home = universe.space(of: url) ?? settings.home
        }
    }

    /// Find Home again when the remembered address no longer leads there.
    func recover(from url: URL) -> Bool {
        guard url == settings.home else {
            return false
        }
        settings.home = nil
        page.load(universe.home)

        return true
    }
}
