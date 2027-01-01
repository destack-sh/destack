import Foundation
import os

/// The person signed in on this phone.
actor Client {
    /// The setting that an installation started before.
    private static let startedKey = "started"

    /// The issuer the person signs in with.
    let issuer: Issuer

    /// The Keychain that stores the login.
    private let keychain: Keychain

    /// The settings of this installation, which iOS deletes with the app.
    private let settings: UserDefaults

    /// When the login was last renewed.
    private var renewedAt: Date?

    /// The log of the sign-ins.
    private let log = Logger(subsystem: "app.destack.mobile", category: "client")

    /// Sign people in to an issuer.
    init(issuer: Issuer, settings: UserDefaults) {
        self.issuer = issuer
        self.keychain = Keychain(issuer: issuer.url)
        self.settings = settings
    }

    /// Whether this installation started before.
    var isStarted: Bool { settings.bool(forKey: Client.startedKey) }

    /// Remove the login of a deleted installation, which the Keychain stores beyond the app.
    func start() throws {
        // leave the login of this installation
        if isStarted {
            return
        }

        // remove the login, then remember the first start
        if let login = try keychain.read() {
            log.notice("removing \(login.client, privacy: .public) of a deleted installation")
            try keychain.remove()
        }
        settings.set(true, forKey: Client.startedKey)
    }

    /// Sign a person in through a page that returns the issuer's callback.
    func signIn(through visit: @Sendable (URL) async throws -> URL) async throws {
        // send the person to the issuer as a new client
        let client = Login.identifier()
        let state = Data.secret().base64url
        let verifier = Data.secret().base64url
        let callback = try await visit(
            issuer.authorization(client: client, state: state, verifier: verifier))

        // redeem the code
        let code = try issuer.code(of: callback, state: state)
        let tokens = try await issuer.redeem(code, client: client, verifier: verifier)
        guard let token = tokens.refresh else {
            throw URLError(.userAuthenticationRequired)
        }

        // store the login
        try keychain.write(Login(client: client, token: token))
        log.info("signed in as \(client, privacy: .public)")
    }

    /// Open a web view's session, absent for a signed-out person, failing for a revoked client.
    func open() async throws -> [HTTPCookie]? {
        // renew the login of this installation
        try start()
        guard let token = try await token() else {
            return nil
        }

        // open the session
        let cookies = try await issuer.open(token, phone: Phone(bundle: .main))
        log.info("opened a session")

        return cookies
    }

    /// Renew a login last renewed longer ago than an interval, failing for a revoked client.
    func renew(after interval: TimeInterval) async throws {
        // leave the login of a deleted installation to the first start
        let isRecent = renewedAt.map { $0.timeIntervalSinceNow > -interval } ?? false
        if isStarted, !isRecent {
            _ = try await token()
        }
    }

    /// End the login at the issuer, unless ended before.
    func revoke() async throws {
        guard let login = try keychain.read() else {
            return
        }
        do {
            try await issuer.revoke(login.token, client: login.client)
        } catch let refusal as Refusal where refusal.isExpired || refusal.isRevoked {
            log.notice("login ended: \(refusal.localizedDescription, privacy: .public)")
        }
    }

    /// Remove the login from this phone.
    func forget() throws {
        try keychain.remove()
        log.info("signed out")
    }

    /// Renew the login and read the access token, absent for a signed-out person.
    private func token() async throws -> String? {
        // store the next token before asking, as a lost answer has the same request sent again
        guard var login = try keychain.read() else {
            return nil
        }
        let next = login.next ?? "dst_rt_\(Data.secret().base64url)"
        login.next = next
        try keychain.write(login)

        // renew the login
        let tokens: Tokens
        do {
            tokens = try await issuer.refresh(login.token, client: login.client, next: next)
        } catch let refusal as Refusal where refusal.isExpired || refusal.isRevoked {
            // go on with the login that another sign-in or renewal stored meanwhile
            if try keychain.read() != login {
                return try await self.token()
            }
            // remove an expired login
            else if refusal.isExpired {
                log.notice("login expired: \(refusal.localizedDescription, privacy: .public)")
                try keychain.remove()

                return nil
            }
            // pass on that the client is revoked
            else {
                throw refusal
            }
        }
        renewedAt = .now

        // go on with the next token, unless another sign-in or renewal changed the login meanwhile
        if try keychain.read() == login {
            try keychain.write(Login(client: login.client, token: next))
        }

        return tokens.access
    }
}
