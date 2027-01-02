import Foundation

/// The universe the app signs in to, as the app's property list declares it.
struct Universe {
    /// The universe's origin, such as https://universe.destack.app.
    let origin: URL

    /// The domains of Home and of the spaces, whose pages open in the app.
    let domains: [String]

    /// Whether the app is bound to the domains, absent for a local universe's .localhost names.
    let isBound: Bool

    /// The universe's issuer.
    var issuer: URL { origin.appending(path: "oauth") }

    /// The address that leads a signed-in person Home, and any other to sign in.
    var home: URL { issuer.appending(path: "home") }

    /// The address a sign-in returns to, which no other app receives (RFC 8252 7.2).
    var redirect: Redirect {
        // return to Home's domain, as the association file there lists the app
        if origin.scheme == "https", let home = domains.first {
            return .https(host: home, path: "/mobile/callback")
        }
        // return to the app's scheme from a local universe
        else {
            return .scheme("app.destack.mobile")
        }
    }

    /// Read where a provider's sign-in returns to, absent unless Home's domain or the issuer's.
    private func redirect(of url: URL) -> Redirect? {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let address = items.first { $0.name == "redirect_uri" }?.value
        guard let returned = address.flatMap(URL.init(string:)), returned.scheme == "https",
            let host = returned.host(), host == domains.first || host == origin.host()
        else {
            return nil
        }

        return .https(host: host, path: returned.path())
    }

    /// Report whether an address is a page of the universe.
    func contains(_ url: URL) -> Bool {
        guard url.scheme == origin.scheme, let host = url.host() else {
            return false
        }

        return domains.contains { host == $0 || host.hasSuffix(".\($0)") }
    }

    /// Read the origin of a space's page, absent for a page of another domain.
    func space(of url: URL) -> URL? {
        guard contains(url), let host = url.host(), let domain = domains.last,
            host.hasSuffix(".\(domain)")
        else {
            return nil
        }

        return URL(string: "/", relativeTo: url)?.absoluteURL
    }

    /// Read where an address opens.
    func route(of url: URL) -> Route {
        if url.absoluteString.hasPrefix("\(redirect.address)?") {
            return .callback
        } else if contains(url) {
            return url.host() == domains.first && url.path() == "/sign-in" ? .signIn : .page
        } else {
            return redirect(of: url).map(Route.provider) ?? .outside
        }
    }
}

extension Universe {
    /// Read the universe a bundle is built for.
    init(bundle: Bundle) {
        // require what the build settings always write
        let address = bundle.object(forInfoDictionaryKey: "DestackUniverse") as? String
        guard let origin = address.flatMap(URL.init(string:)),
            let domains = bundle.object(forInfoDictionaryKey: "DestackDomains") as? [String]
        else {
            preconditionFailure("the property list has no universe")
        }
        self.origin = origin
        self.domains = domains
        self.isBound = bundle.object(forInfoDictionaryKey: "WKAppBoundDomains") != nil
    }
}

/// Where an address opens.
enum Route: Equatable {
    /// In the page.
    case page

    /// In the app's own sign-in.
    case signIn

    /// At the end of the app's own sign-in.
    case callback

    /// In the system's sheet, until the provider returns to an address.
    case provider(Redirect)

    /// In another app.
    case outside
}

/// The address a sign-in returns to.
enum Redirect: Equatable {
    /// An address of a domain that lists the app.
    case https(host: String, path: String)

    /// The callback of a scheme the app reserves.
    case scheme(String)

    /// The address in a request to the issuer.
    var address: String {
        switch self {
        case .https(let host, let path): "https://\(host)\(path)"
        case .scheme(let scheme): "\(scheme):/callback"
        }
    }
}
