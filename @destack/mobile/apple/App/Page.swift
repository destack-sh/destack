import AuthenticationServices
import SafariServices
import SwiftUI
import WebKit
import os

/// A page of the universe, which signs a person in and opens other sites in Safari.
final class Page: UIViewController {
    /// WebKit's code of a load that a policy ended, WebKitErrorFrameLoadInterruptedByPolicyChange.
    private static let loadInterrupted = 102

    /// The setting with the address of the person's Home.
    private static let homeKey = "home"

    /// The seconds for which a renewed session or login counts as current.
    private static let renewal = 60.0

    /// The universe whose pages open here.
    private let universe: Universe

    /// The person signed in on this phone.
    private let client: Client

    /// When the session was last renewed.
    private var renewedAt: Date?

    /// The web view across the whole screen, down to an open keyboard.
    private let web: WKWebView

    /// The log of the page.
    private let log = Logger(subsystem: "app.destack.mobile", category: "page")

    /// The downloads in progress.
    private lazy var downloads = Downloads(page: self)

    /// Create a page that starts at the person's Home.
    init(universe: Universe) {
        // allow service workers, which require app-bound navigation
        let configuration = WKWebViewConfiguration()
        configuration.limitsNavigationsToAppBoundDomains = universe.isBound
        configuration.allowsInlineMediaPlayback = true

        // create the web view and the client
        self.universe = universe
        self.client = Client(issuer: Issuer(universe: universe), settings: .standard)
        self.web = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
    }

    /// Refuse storyboards, which the app does not have.
    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    /// Lay the web view out across the view.
    override func loadView() {
        // let the page draw below the notch and the home bar
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        web.backgroundColor = .systemBackground

        // answer navigations and new windows
        web.navigationDelegate = self
        web.uiDelegate = self

        // end the web view at the open keyboard
        view = UIView()
        view.backgroundColor = .systemBackground
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        view.addSubview(web)
        web.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])

        #if DEBUG
            web.isInspectable = true
        #endif
    }

    /// Load the person's Home, from the address on this phone when there is one.
    override func viewDidLoad() {
        super.viewDidLoad()
        NotificationCenter.default.addObserver(
            self, selector: #selector(activate), name: UIApplication.didBecomeActiveNotification,
            object: nil)
        let home = UserDefaults.standard.url(forKey: Page.homeKey) ?? universe.home
        show(Sky {})
        Task {
            do {
                if await !client.isStarted {
                    await removeData()
                    try await client.start()
                }
                load(home)
            } catch {
                show(error, at: home)
            }
        }
    }

    /// Load a page, below a sky until the page shows.
    private func load(_ url: URL) {
        show(Sky {})
        web.load(URLRequest(url: url))
    }

    /// Renew the login of an opened app, and remove all data of a phone that was signed out.
    @objc private func activate() {
        Task {
            do {
                try await client.renew(after: Page.renewal)
            } catch let refusal as Refusal where refusal.isRevoked {
                await forget(web.url ?? universe.home)
            } catch {
                log.notice("login not renewed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Open the web view's session again and load a page, else show the sign-in.
    private func renew(_ url: URL) async {
        // show the sign-in when a new session did not help
        if let renewedAt, renewedAt.timeIntervalSinceNow > -Page.renewal {
            showSignIn()

            return
        }

        // store the session's cookies, then load the page again
        do {
            guard let cookies = try await client.open() else {
                showSignIn()

                return
            }
            for cookie in cookies {
                await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
            }
            renewedAt = .now
            load(url)
        } catch let refusal as Refusal where refusal.isRevoked {
            await forget(url)
        } catch {
            show(error, at: url)
        }
    }

    /// Sign the person in through the system's sheet.
    private func signIn() async {
        guard let window = view.window else {
            return
        }

        // open Home once signed in, and offer the sign-in again once canceled
        let sheet = Sheet(window: window, redirect: universe.redirect)
        do {
            try await client.signIn { url in try await sheet.visit(url) }

            // remove the cookies of an earlier sign-in
            await removeData([WKWebsiteDataTypeCookies])
            renewedAt = nil
            await renew(universe.home)
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            showSignIn()
        } catch {
            show(error, at: universe.home)
        }
    }

    /// Sign the person out, or return to the page that asks when that fails.
    private func signOut(_ url: URL) async {
        do {
            try await client.revoke()
            await forget(url)
        } catch {
            show(error, at: url)
        }
    }

    /// Remove all stored pages and changes, then the login, and show the sign-in.
    private func forget(_ url: URL) async {
        // cover the page, and remove the login last, so the next start repeats a stopped removal
        show(Sky {})
        await removeData()
        do {
            try await client.forget()
            showSignIn()
        } catch {
            show(error, at: url)
        }
    }

    /// Remove what the web view stores: by default the cookies, the pages and the changes.
    private func removeData(
        _ types: Set<String> = WKWebsiteDataStore.allWebsiteDataTypes()
    ) async {
        await web.configuration.websiteDataStore.removeData(
            ofTypes: types, modifiedSince: .distantPast)
    }

    /// Open a location outside the app: a site in Safari, any other in another app.
    private func openOutside(_ url: URL) {
        if url.scheme == "https" || url.scheme == "http" {
            present(SFSafariViewController(url: url), animated: true)
        } else {
            UIApplication.shared.open(url)
        }
    }

    /// Forget the person's Home, and show the brand's sky with a button to sign in.
    private func showSignIn() {
        UserDefaults.standard.removeObject(forKey: Page.homeKey)
        show(
            Sky {
                Offer(action: "Sign in") { [weak self] in
                    Task { await self?.signIn() }
                } title: {
                    Image("Wordmark").accessibilityLabel(Text(verbatim: "Destack"))
                }
            })
    }

    /// Show a failure, in the system's words, with a button to load a page again.
    private func show(_ error: any Error, at url: URL) {
        show(
            Sky {
                Offer(action: "Try again") { [weak self] in
                    self?.load(url)
                } title: {
                    Text(error.localizedDescription).font(.title3).multilineTextAlignment(.center)
                }
            })
    }

    /// Show a sky in place of the web view.
    private func show(_ sky: Sky<some View>) {
        contentUnavailableConfiguration = UIHostingConfiguration { sky }.margins(.all, 0)
        web.accessibilityElementsHidden = true
        setNeedsStatusBarAppearanceUpdate()
    }

    /// Write the status bar in light text over a sky, and by the appearance over a page.
    override var preferredStatusBarStyle: UIStatusBarStyle {
        contentUnavailableConfiguration == nil ? .default : .lightContent
    }

    /// Show a load that failed, unless another load, the app or a download replaced the load.
    private func showFailed(_ error: any Error) {
        let failure = error as NSError
        let isReplaced =
            failure.code == NSURLErrorCancelled || failure.code == Page.loadInterrupted
        let failed = failure.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        if !isReplaced {
            show(error, at: failed ?? web.url ?? universe.home)
        }
    }
}

extension Page: WKNavigationDelegate {
    /// Open the universe's pages here, the sign-in as the app's own, and all others outside.
    func webView(
        _ web: WKWebView,
        decidePolicyFor action: WKNavigationAction
    ) async -> WKNavigationActionPolicy {
        // allow frames, and new windows until WebKit creates the windows
        if action.shouldPerformDownload {
            return .download
        }
        guard let url = action.request.url, action.targetFrame?.isMainFrame == true else {
            return .allow
        }

        // sign out of the app once the page signed the person out
        let opened = web.backForwardList.currentItem?.url ?? universe.home
        if universe.isSignIn(url), universe.isSignOut(opened) {
            Task { await signOut(opened) }

            return .cancel
        }
        // sign in as the app, then go back to the last opened page
        else if universe.isSignIn(url) {
            Task { await renew(opened) }

            return .cancel
        }
        // open a page of the universe here
        else if universe.contains(url) {
            return .allow
        }
        // open any other outside
        else {
            openOutside(url)

            return .cancel
        }
    }

    /// Download attachments (RFC 6266 4.2), and what the web view cannot show.
    func webView(
        _ web: WKWebView,
        decidePolicyFor response: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        // find Home again when the address on this phone no longer leads there
        let answered = response.response as? HTTPURLResponse
        let home = UserDefaults.standard.url(forKey: Page.homeKey)
        let isMissing = [403, 404, 410].contains(answered?.statusCode)
        if response.isForMainFrame, isMissing, let home, answered?.url == home {
            UserDefaults.standard.removeObject(forKey: Page.homeKey)
            load(universe.home)

            return .cancel
        }

        // read how the server wants the answer used
        let disposition = answered?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let isAttachment = disposition.lowercased().hasPrefix("attachment")

        return response.canShowMIMEType && !isAttachment ? .allow : .download
    }

    /// Show a page that loaded, and remember the Home.
    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        // remember the origin of a space, whose pages Home frames
        if let url = web.url, universe.isSpace(url), let home = URL(string: "/", relativeTo: url) {
            UserDefaults.standard.set(home.absoluteURL, forKey: Page.homeKey)
        }

        // show the page
        contentUnavailableConfiguration = nil
        web.accessibilityElementsHidden = false
        setNeedsStatusBarAppearanceUpdate()
    }

    /// Show a page that did not load.
    func webView(
        _ web: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: any Error
    ) {
        showFailed(error)
    }

    /// Show a page that stopped while loading.
    func webView(
        _ web: WKWebView,
        didFail navigation: WKNavigation!,
        withError error: any Error
    ) {
        showFailed(error)
    }

    /// Load the page again after iOS ended the process in the background.
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
        web.reload()
    }

    /// Save a link's download.
    func webView(
        _ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
    ) {
        download.delegate = downloads
    }

    /// Save a page's download.
    func webView(
        _ web: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
    ) {
        download.delegate = downloads
    }
}

extension Page: WKUIDelegate {
    /// Open a new window of the universe in this page, and any other outside.
    func webView(
        _ web: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = action.request.url {
            if universe.contains(url) {
                web.load(action.request)
            } else {
                openOutside(url)
            }
        }

        return nil
    }
}
