import AuthenticationServices

/// The system's sheet with a provider's sign-in over a window.
@MainActor
final class Sheet: NSObject, ASWebAuthenticationPresentationContextProviding {
    /// The window below the sheet.
    private let window: UIWindow

    /// The address the sheet returns to.
    private let redirect: Redirect

    /// Show sheets over a window until the provider returns to an address.
    init(window: UIWindow, redirect: Redirect) {
        self.window = window
        self.redirect = redirect
    }

    /// The redirect in the sheet's form.
    private var callback: ASWebAuthenticationSession.Callback {
        switch redirect {
        case .https(let host, let path): .https(host: host, path: path)
        case .scheme(let scheme): .customScheme(scheme)
        }
    }

    /// Show a provider's page, with Safari's sessions, until the provider returns to the app.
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
