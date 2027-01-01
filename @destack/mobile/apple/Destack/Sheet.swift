import AuthenticationServices

/// The system's sign-in sheet over a window.
@MainActor
final class Sheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    /// The window below the sheet.
    private let window: UIWindow

    /// The address the sheet returns to.
    private let redirect: Redirect

    /// Whether the sheet leaves out Safari's sessions, so the person picks the account.
    private let isPrivate: Bool

    /// Show sheets over a window until the issuer returns to an address.
    init(window: UIWindow, redirect: Redirect, isPrivate: Bool) {
        self.window = window
        self.redirect = redirect
        self.isPrivate = isPrivate
    }

    /// The redirect in the sheet's form.
    private var callback: ASWebAuthenticationSession.Callback {
        switch redirect {
        case .https(let host, let path): .https(host: host, path: path)
        case .scheme(let scheme): .customScheme(scheme)
        }
    }

    /// Show an issuer's page until the issuer returns to the app.
    func visit(_ url: URL) async throws -> URL {
        var shown: ASWebAuthenticationSession?
        defer { shown?.cancel() }

        return try await withCheckedThrowingContinuation { continuation in
            // answer with the returned address or the sheet's error
            let session = ASWebAuthenticationSession(url: url, callback: callback) {
                returned, error in
                if let returned {
                    continuation.resume(returning: returned)
                } else {
                    continuation.resume(throwing: error ?? URLError(.unknown))
                }
            }

            // show the page
            session.prefersEphemeralWebBrowserSession = isPrivate
            session.presentationContextProvider = self
            shown = session
            session.start()
        }
    }

    /// Show the sheet over the window.
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window
    }
}
