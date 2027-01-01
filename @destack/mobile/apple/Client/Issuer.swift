import CryptoKit
import Foundation
import os

/// An OAuth refusal of the issuer (RFC 6749 5.2).
struct Refusal: LocalizedError, Decodable {
    /// The OAuth error, such as invalid_grant.
    let error: String

    /// What the issuer says about the refusal.
    let errorText: String?

    /// The refusal's text.
    var errorDescription: String? { errorText ?? error }

    /// The fields as the issuer writes them.
    enum CodingKeys: String, CodingKey {
        case error
        case errorText = "error_description"
    }

    /// Whether the login expired, or was replaced by another.
    var isExpired: Bool { error == "invalid_grant" }

    /// Whether the person signed this phone out, here or from another device.
    var isRevoked: Bool { error == "invalid_client" }
}

/// The issuer's tokens for a client (RFC 6749 5.1).
struct Tokens: Decodable {
    /// The access token.
    let access: String

    /// The refresh token, absent when the client drew the next one.
    let refresh: String?

    /// The fields as the issuer writes them.
    enum CodingKeys: String, CodingKey {
        case access = "access_token"
        case refresh = "refresh_token"
    }
}

extension Data {
    /// Draw the 32 random bytes of a secret, as PKCE and refresh tokens have.
    static func secret() -> Data {
        SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
    }

    /// The bytes as base64url without padding (RFC 4648 5).
    var base64url: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// The universe's issuer, which signs people in.
struct Issuer {
    /// The scopes a phone signs in with: the person's profile and a refresh token.
    private static let scopes = "openid profile offline_access"

    /// The account package, which a phone's tokens are for.
    private static let resource = "urn:destack:package:package-01a0c80b-614c-76c1-90c6-f83bdcd72b32"

    /// The issuer's address, such as https://universe.destack.app/oauth.
    let url: URL

    /// The address a sign-in returns to.
    let redirect: Redirect

    /// The session of the issuer's requests, which sends and stores no cookies.
    private let session: URLSession

    /// The log of the issuer's answers.
    private let log = Logger(subsystem: "app.destack.mobile", category: "issuer")

    /// Reach a universe's issuer.
    init(universe: Universe, configuration: URLSessionConfiguration = .ephemeral) {
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        self.url = universe.issuer
        self.redirect = universe.redirect
        self.session = URLSession(configuration: configuration)
    }

    /// Write the address where a person signs a client in, by a verifier's challenge (RFC 7636).
    func authorization(client: String, state: String, verifier: String) -> URL {
        let challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64url

        return url.appending(path: "oauth2/authorize").appending(queryItems: [
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "client_id", value: client),
            URLQueryItem(name: "redirect_uri", value: redirect.address),
            URLQueryItem(name: "scope", value: Issuer.scopes),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "prompt", value: "login"),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "resource", value: Issuer.resource),
        ])
    }

    /// Read the code of a returned sign-in, refusing another sign-in's or another issuer's.
    func code(of callback: URL, state: String) throws -> String {
        // read the answered fields
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let answered = Dictionary(items.map { ($0.name, $0.value ?? "") }) { first, _ in first }

        // pass on the issuer's refusal
        if let error = answered["error"] {
            throw Refusal(error: error, errorText: answered["error_description"])
        }

        // require this sign-in's code
        guard answered["state"] == state, answered["iss"] == url.absoluteString,
            let code = answered["code"]
        else {
            throw URLError(.userAuthenticationRequired)
        }

        return code
    }

    /// Redeem a code for a client's tokens.
    func redeem(_ code: String, client: String, verifier: String) async throws -> Tokens {
        try await tokens([
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect.address,
            "client_id": client,
            "code_verifier": verifier,
        ])
    }

    /// Renew a client's tokens, repeatably with the next refresh token of the client.
    func refresh(_ token: String, client: String, next: String) async throws -> Tokens {
        let digest = SHA256.hash(data: Data(next.utf8))

        return try await tokens([
            "grant_type": "refresh_token",
            "refresh_token": token,
            "client_id": client,
            "successor": digest.map { String(format: "%02x", $0) }.joined(),
        ])
    }

    /// End a client's login by the refresh token (RFC 7009).
    func revoke(_ token: String, client: String) async throws {
        _ = try await post(["token": token, "client_id": client], to: "oauth2/revoke")
    }

    /// Open a browser session of a phone's person, returning the cookies.
    func open(_ token: String, phone: Phone) async throws -> [HTTPCookie] {
        // send the token and the phone's description
        let address = url.appending(path: "sign-in/client")
        var request = URLRequest(url: address)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(phone)
        let (_, response) = try await send(request)

        // refuse an answer without a session
        guard response.statusCode == 200,
            let headers = response.allHeaderFields as? [String: String]
        else {
            throw URLError(.badServerResponse)
        }

        return HTTPCookie.cookies(withResponseHeaderFields: headers, for: address)
    }

    /// Request tokens by a grant.
    private func tokens(_ grant: [String: String]) async throws -> Tokens {
        try JSONDecoder().decode(Tokens.self, from: await post(grant, to: "oauth2/token"))
    }

    /// Send a request, and log an answer without success.
    private func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        // send the request
        let (body, response) = try await session.data(for: request)
        guard let answered = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }

        // log the status and the text of a refusal
        if answered.statusCode != 200 {
            let path = request.url?.path() ?? ""
            let text = String(decoding: body.prefix(300), as: UTF8.self)
            log.error("\(path, privacy: .public) \(answered.statusCode): \(text, privacy: .public)")
        }

        return (body, answered)
    }

    /// Post a form to an endpoint and read the answer.
    private func post(_ fields: [String: String], to path: String) async throws -> Data {
        // encode the form, whose values have no plus sign
        var form = URLComponents()
        form.queryItems = fields.map { URLQueryItem(name: $0, value: $1) }

        // post the form
        var request = URLRequest(url: url.appending(path: path))
        request.httpMethod = "POST"
        request.httpBody = form.percentEncodedQuery.map { Data($0.utf8) }
        request.setValue(
            "application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        let (body, response) = try await send(request)

        // read the answer, a refusal, or fail on any other
        switch response.statusCode {
        case 200:
            return body
        case 400, 401:
            throw try JSONDecoder().decode(Refusal.self, from: body)
        default:
            throw URLError(.badServerResponse)
        }
    }
}
