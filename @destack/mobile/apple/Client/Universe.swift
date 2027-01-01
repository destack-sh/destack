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

    /// Report whether an address is a page of the universe.
    func contains(_ url: URL) -> Bool {
        guard url.scheme == origin.scheme, let host = url.host() else {
            return false
        }

        return domains.contains { host == $0 || host.hasSuffix(".\($0)") }
    }

    /// Report whether an address is a page of a space, below the last domain.
    func isSpace(_ url: URL) -> Bool {
        guard contains(url), let host = url.host(), let domain = domains.last else {
            return false
        }

        return host.hasSuffix(".\(domain)")
    }

    /// Report whether an address is the page people sign in on.
    func isSignIn(_ url: URL) -> Bool {
        isHome(url, path: "/sign-in")
    }

    /// Report whether an address is the page people sign out on.
    func isSignOut(_ url: URL) -> Bool {
        isHome(url, path: "/sign-out")
    }

    /// Report whether an address is a page of Home's own domain.
    private func isHome(_ url: URL, path: String) -> Bool {
        contains(url) && url.host() == domains.first && url.path() == path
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

/// The address a sign-in returns to.
enum Redirect {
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
