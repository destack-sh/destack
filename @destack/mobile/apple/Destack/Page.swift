import AuthenticationServices
import SafariServices
import SwiftUI
import WebKit
import os

/// A page of the universe in a web view, which opens other sites in Safari.
final class Page: UIViewController {
    /// WebKit's code of a load that a policy ended, WebKitErrorFrameLoadInterruptedByPolicyChange.
    private static let loadInterrupted = 102

    /// Waits until a view draws, whose body is empty before.
    private static let content = """
        const isView = document.getElementById("destack-view") !== null;
        const isShown = () =>
            !isView || document.body.matches(":has(> :not([data-sprite], :empty))");
        await new Promise((resolve) => {
            const observer = new MutationObserver(() => isShown() && resolve());
            observer.observe(document, { childList: true, subtree: true });
            isShown() && resolve();
        });
        """

    /// The screen, which opens the page's sessions.
    private weak var screen: Screen?

    /// The universe whose pages open here.
    private let universe: Universe

    /// The web view across the whole page, down to an open keyboard.
    private let web: WKWebView

    /// The downloads in progress.
    private lazy var downloads = Downloads(page: self)

    /// What continues a sign-in with the issuer's callback.
    private var continuation: CheckedContinuation<URL, any Error>?

    /// The observation of the page's theme color.
    private var theme: NSKeyValueObservation?

    /// The log of the page.
    private let log = Logger(subsystem: "app.destack.mobile", category: "page")

    /// The cover over the page, absent once the page shows.
    var cover: Cover? = .loading {
        didSet {
            contentUnavailableConfiguration = cover.map { cover in
                UIHostingConfiguration { cover }.margins(.all, 0)
            }
            web.accessibilityElementsHidden = cover != nil
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    /// Create a page of a screen with a web view of a configuration.
    init(screen: Screen, configuration: WKWebViewConfiguration) {
        self.screen = screen
        self.universe = screen.universe
        self.web = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
    }

    /// Refuse storyboards, which the app does not have.
    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    /// The address of the last opened page.
    var address: URL? { web.backForwardList.currentItem?.url }

    /// The cookies of the web view.
    var cookies: WKHTTPCookieStore { web.configuration.websiteDataStore.httpCookieStore }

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

        // style the status bar by each page's theme color
        theme = web.observe(\.themeColor) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.setNeedsStatusBarAppearanceUpdate() }
        }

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

    /// Load an address, below a cover until the page shows.
    func load(_ url: URL) {
        cover = .loading
        web.load(URLRequest(url: url))
    }

    /// Whether the page shows a sign-in.
    var isSigningIn: Bool { continuation != nil }

    /// Show the issuer's sign-in in place of an earlier one, until the issuer's callback.
    func visit(_ url: URL) async throws -> URL {
        end(.failure(CancellationError()))

        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            load(url)
        }
    }

    /// End a sign-in that waits.
    private func end(_ result: Result<URL, any Error>) {
        continuation?.resume(with: result)
        continuation = nil
    }

    /// Stop loading.
    func stop() {
        web.stopLoading()
    }

    /// Write the status bar in light text over a cover and a dark page.
    override var preferredStatusBarStyle: UIStatusBarStyle {
        // follow the system over a page without a theme color
        guard cover == nil else {
            return .lightContent
        }
        guard let color = web.themeColor else {
            return .default
        }

        // read the color's lightness
        var white: CGFloat = 0
        color.resolvedColor(with: traitCollection).getWhite(&white, alpha: nil)

        return white < 0.5 ? .lightContent : .darkContent
    }

    /// Show a provider's sign-in in the system's sheet, then load the page the provider returns to.
    private func connect(_ url: URL, redirect: Redirect) async {
        guard let window = view.window else {
            return
        }

        // stay on the page once canceled
        let sheet = Sheet(window: window, redirect: redirect)
        do {
            web.load(URLRequest(url: try await sheet.visit(url)))
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            log.info("canceled a provider's sign-in")
        } catch {
            show(error, at: address ?? universe.home)
        }
    }

    /// Open a location outside the app: a site in Safari, any other in another app.
    private func openOutside(_ url: URL) {
        if url.scheme == "https" || url.scheme == "http" {
            present(SFSafariViewController(url: url), animated: true)
        } else {
            UIApplication.shared.open(url)
        }
    }

    /// Show a failure, with a button to load an address again.
    private func show(_ error: any Error, at url: URL) {
        cover = .failure(error) { [weak self] in self?.load(url) }
    }

    /// Show a load that failed, unless another load, the app or a download replaced the load.
    private func showFailed(_ error: any Error) {
        let failure = error as NSError
        let isReplaced =
            failure.code == NSURLErrorCancelled || failure.code == Page.loadInterrupted
        let failed = failure.userInfo[NSURLErrorFailingURLErrorKey] as? URL
        if !isReplaced {
            show(error, at: failed ?? address ?? universe.home)
        }
    }
}

extension Page: WKNavigationDelegate {
    /// Open the universe's pages here, a sign-in through the screen, and all others outside.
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

        // follow the route
        switch universe.route(of: url) {
        case .page:
            return .allow
        // show the sign-in of the app alone, and read the callback
        case .signIn where isSigningIn:
            return .allow
        case .signIn:
            Task { await screen?.renew() }
        case .callback:
            end(.success(url))
        case .provider(let redirect):
            Task { await connect(url, redirect: redirect) }
        case .outside:
            openOutside(url)
        }

        return .cancel
    }

    /// Download attachments (RFC 6266 4.2), and what the web view cannot show.
    func webView(
        _ web: WKWebView,
        decidePolicyFor response: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        // find Home again in place of a missing page
        let answered = response.response as? HTTPURLResponse
        let isMissing = [403, 404, 410].contains(answered?.statusCode)
        if response.isForMainFrame, isMissing, let url = answered?.url,
            screen?.recover(from: url) == true
        {
            return .cancel
        }

        // read how the server wants the answer used
        let disposition = answered?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        let isAttachment = disposition.lowercased().hasPrefix("attachment")

        return response.canShowMIMEType && !isAttachment ? .allow : .download
    }

    /// Show a page that loaded, once the page has content.
    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
        Task {
            // leave the cover to the next page when a load replaced this one
            do {
                _ = try await web.callAsyncJavaScript(Page.content, contentWorld: .defaultClient)
            } catch {
                log.info("left a page that had no content")

                return
            }

            // keep the cover of a failure
            if case .loading = cover {
                cover = nil
            }
        }
        if let url = web.url {
            screen?.finish(url, on: self)
        }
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
    /// Open a window with a size in a sheet, a page of the universe here, and any other outside.
    func webView(
        _ web: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        // tell the page that other sites open outside
        guard let screen, let url = action.request.url, universe.contains(url) else {
            action.request.url.map(openOutside)

            return nil
        }

        // open a window with a size over this page, which the page can follow
        if windowFeatures.width != nil {
            let window = Page(screen: screen, configuration: configuration)
            present(window, animated: true)

            return window.web
        }
        // open any other in place of this page
        else {
            web.load(action.request)

            return nil
        }
    }

    /// Close a window that its page closed.
    func webViewDidClose(_ web: WKWebView) {
        if presentingViewController != nil {
            dismiss(animated: true)
        }
    }
}
