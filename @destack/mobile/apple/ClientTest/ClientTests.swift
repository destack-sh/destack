import XCTest

@testable import Destack

/// The sign-in's addresses, answers, identifiers and stored login.
final class ClientTests: XCTestCase {
    /// An issuer.
    private let issuer = Issuer(
        universe: Universe(
            origin: URL(string: "https://universe.destack.app")!,
            domains: ["destack.app", "destack.space"], isBound: true))

    /// A universe whose issuer gives the next answers, apart from the app's own login.
    private let answering = Universe(
        origin: URL(string: "https://universe.example.org")!, domains: ["example.org"],
        isBound: false)

    /// Write the authorization request with the verifier's challenge of RFC 7636, appendix B.
    func testWriteAuthorization() {
        let address = issuer.authorization(
            client: "client-1", state: "state-1",
            verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(
            address.absoluteString,
            "https://universe.destack.app/oauth/oauth2/authorize?response_type=code"
                + "&client_id=client-1&redirect_uri=https://destack.app/mobile/callback"
                + "&scope=openid%20profile%20offline_access&state=state-1&prompt=login"
                + "&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
                + "&code_challenge_method=S256"
                + "&resource=urn:destack:package:package-01a0c80b-614c-76c1-90c6-f83bdcd72b32")
    }

    /// Read a returned code, and refuse every answer to another sign-in.
    func testReadCode() throws {
        // answer with a query
        let read = { (query: String) in
            try self.issuer.code(
                of: URL(string: "https://destack.app/mobile/callback?\(query)")!, state: "state-1")
        }
        let iss = "iss=https://universe.destack.app/oauth"
        XCTAssertEqual(try read("code=code-1&state=state-1&\(iss)"), "code-1")

        // refuse another state, another issuer, and an answer without a code
        let others = [
            "code=code-1&state=state-2&\(iss)",
            "code=code-1&state=state-1&iss=https://example.com/oauth",
            "code=code-1&state=state-1",
            "state=state-1&\(iss)",
        ]
        for query in others {
            XCTAssertThrowsError(try read(query)) { error in
                XCTAssertEqual((error as? URLError)?.code, .userAuthenticationRequired, query)
            }
        }

        // pass on the issuer's refusal
        XCTAssertThrowsError(try read("error=access_denied&error_description=not%20allowed")) {
            XCTAssertEqual($0.localizedDescription, "not allowed")
        }
    }

    /// Tell the universe's pages from other sites, and the spaces from Home's own domain.
    func testReadAddresses() {
        let universe = Universe(
            origin: URL(string: "https://universe.destack.app")!,
            domains: ["destack.app", "destack.space"], isBound: true)
        let read = { (address: String) in
            let url = URL(string: address)!

            return [
                universe.contains(url), universe.isSpace(url), universe.isSignIn(url),
                universe.isSignOut(url),
            ]
        }
        let addresses = [
            "https://destack.app/sign-in": [true, false, true, false],
            "https://destack.app/sign-out": [true, false, false, true],
            "https://home-ada.destack.space/tasks": [true, true, false, false],
            "http://home-ada.destack.space/": [false, false, false, false],
            "https://notdestack.space/": [false, false, false, false],
            "https://destack.space.example.com/sign-in": [false, false, false, false],
        ]
        for (address, expected) in addresses {
            XCTAssertEqual(read(address), expected, address)
        }
    }

    /// Create client identifiers as version 7 UUIDs with the time.
    func testCreateIdentifier() {
        let identifier = Login.identifier(at: Date(timeIntervalSince1970: 1_645_557_742))
        let pattern = /client-017f22e2-79b0-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/
        XCTAssertNotNil(identifier.wholeMatch(of: pattern), identifier)
    }

    /// Remove the login of a deleted installation on the first start alone.
    func testStart() async throws {
        // write a login, and start as a new installation
        let suite = suite()
        let keychain = Keychain(issuer: answering.issuer)
        let login = Login(client: "client-1", token: "dst_rt_1")
        try keychain.write(login)
        try await client(in: suite).start()
        let first = try keychain.read()

        // write another, and start again as after an update
        try keychain.write(login)
        try await client(in: suite).start()
        let second = try keychain.read()
        try keychain.remove()

        XCTAssertEqual([first, second], [nil, login])
    }

    /// Tell a revoked client from an expired login and from a failing issuer.
    func testRefusals() async throws {
        // answer a renewal, and read the outcome and whether the login remains
        let suite = suite()
        let keychain = Keychain(issuer: answering.issuer)
        var outcomes: [String] = []
        try await client(in: suite).start()
        for answer in [
            (401, #"{"error":"invalid_client"}"#), (400, #"{"error":"invalid_grant"}"#),
            (429, "{}"), (503, ""), (0, ""),
        ] {
            try keychain.write(Login(client: "client-1", token: "dst_rt_1"))
            Answer.next = [answer]
            let outcome: String
            do {
                let cookies = try await client(in: suite).open()
                outcome = cookies == nil ? "signed out" : "open"
            } catch let refusal as Refusal {
                outcome = refusal.isRevoked ? "revoked" : "refused"
            } catch {
                outcome = "failed"
            }
            let isStored = try keychain.read() != nil
            outcomes.append("\(answer.0) \(outcome), \(isStored ? "stored" : "removed")")
        }
        try keychain.remove()

        XCTAssertEqual(
            outcomes,
            [
                "401 revoked, stored", "400 signed out, removed", "429 failed, stored",
                "503 failed, stored", "0 failed, stored",
            ])
    }

    /// Renew the login of an opened app, and leave a login stored meanwhile.
    func testRenew() async throws {
        // answer each renewal, with another login stored meanwhile in the last
        let suite = suite()
        let keychain = Keychain(issuer: answering.issuer)
        let login = Login(client: "client-1", token: "dst_rt_1")
        let other = Login(client: "client-2", token: "dst_rt_2")
        let granted = (200, #"{"access_token":"access-1"}"#)
        let revoked = (401, #"{"error":"invalid_client"}"#)
        let expired = (400, #"{"error":"invalid_grant"}"#)
        try await client(in: suite).start()
        var outcomes: [String] = []
        for (answers, stored) in [
            ([granted], nil), ([revoked], nil), ([expired], nil), ([(0, "")], nil),
            ([revoked, granted], other), ([expired, granted], other),
        ] as [([(Int, String)], Login?)] {
            try keychain.write(login)
            Answer.next = answers
            Answer.meanwhile = { if let stored { try? keychain.write(stored) } }

            // renew twice, the second time within the interval
            let client = try client(in: suite)
            let outcome: String
            do {
                try await client.renew(after: 60)
                outcome = "answered"
            } catch let refusal as Refusal {
                outcome = refusal.error
            } catch {
                outcome = "failed"
            }
            let left = try keychain.read()
            if outcome == "answered", left != nil {
                try await client.renew(after: 60)
                XCTAssertEqual(try keychain.read(), left)
            }
            outcomes.append("\(outcome), \(left?.client ?? "removed")")
        }
        Answer.meanwhile = {}
        try keychain.remove()

        XCTAssertEqual(
            outcomes,
            [
                "answered, client-1", "invalid_client, client-1", "answered, removed",
                "failed, client-1", "answered, client-2", "answered, client-2",
            ])
    }

    /// Create a client of the issuer that gives the next answers.
    private func client(in suite: String) throws -> Client {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Answer.self]

        return Client(
            issuer: Issuer(universe: answering, configuration: configuration),
            settings: try XCTUnwrap(UserDefaults(suiteName: suite)))
    }

    /// Create the settings of a new installation, removed after the test.
    private func suite() -> String {
        let name = UUID().uuidString
        addTeardownBlock { UserDefaults.standard.removePersistentDomain(forName: name) }

        return name
    }
}

/// An issuer that gives the next answers, or is out of reach for the status zero.
final class Answer: URLProtocol {
    /// The status and the body of each answer.
    nonisolated(unsafe) static var next: [(Int, String)] = []

    /// What happens before an answer.
    nonisolated(unsafe) static var meanwhile: () -> Void = {}

    /// Answer every request.
    override class func canInit(with request: URLRequest) -> Bool { true }

    /// Leave a request unchanged.
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    /// Give the next answer.
    override func startLoading() {
        // fail without a connection
        Answer.meanwhile()
        Answer.meanwhile = {}
        let (status, body) = Answer.next.isEmpty ? (0, "") : Answer.next.removeFirst()
        guard status != 0, let url = request.url,
            let response = HTTPURLResponse(
                url: url, statusCode: status, httpVersion: nil, headerFields: nil)
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))

            return
        }

        // send the status and the body
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    /// Stop nothing, as the whole answer is sent at once.
    override func stopLoading() {}
}
