import XCTest

@testable import Destack

/// The sign-in's addresses, answers, identifiers and stored login.
final class ClientTests: XCTestCase {
    /// The universe of the released app.
    private let universe = Universe(
        origin: URL(string: "https://universe.destack.app")!,
        domains: ["destack.app", "destack.space"], isBound: true)

    /// A universe whose issuer gives the next answers, apart from the app's own login.
    private let answering = Universe(
        origin: URL(string: "https://universe.example.org")!, domains: ["example.org"],
        isBound: false)

    /// Write the authorization request with the verifier's challenge of RFC 7636, appendix B.
    func testWriteAuthorization() {
        let address = Issuer(universe: universe).authorization(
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
            try Issuer(universe: self.universe).code(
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

    /// Route each address of the cases that every platform shares.
    func testRoute() throws {
        // read the cases
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../case/route.json").standardized
        let cases = try JSONDecoder().decode(RouteCases.self, from: Data(contentsOf: file))
        let universe = Universe(origin: cases.origin, domains: cases.domains, isBound: true)

        // write each route as the cases do
        let routed = cases.routes.map { each in
            switch universe.route(of: each.address) {
            case .page: RouteCase(address: each.address, route: "page", redirect: nil)
            case .signIn: RouteCase(address: each.address, route: "signIn", redirect: nil)
            case .callback: RouteCase(address: each.address, route: "callback", redirect: nil)
            case .outside: RouteCase(address: each.address, route: "outside", redirect: nil)
            case .provider(let redirect):
                RouteCase(address: each.address, route: "provider", redirect: redirect.address)
            }
        }
        XCTAssertEqual(routed, cases.routes)
    }

    /// Read a space's origin, and nothing for Home's own domain and other sites.
    func testReadSpace() {
        let origins = [
            "https://home--ada.destack.space/tasks?view=board", "https://destack.app/tasks",
            "https://example.com/",
        ].map { universe.space(of: URL(string: $0)!)?.absoluteString }
        XCTAssertEqual(origins, ["https://home--ada.destack.space/", nil, nil])
    }

    /// Create client identifiers as version 7 UUIDs with the time.
    func testCreateIdentifier() {
        let identifier = Login.identifier(at: Date(timeIntervalSince1970: 1_645_557_742))
        let pattern = /client-017f22e2-79b0-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/
        XCTAssertNotNil(identifier.wholeMatch(of: pattern), identifier)
    }

    /// Tell a revoked client from an expired login and from a failing issuer.
    func testRefusals() async throws {
        // answer a renewal, and read the outcome and whether the login remains
        let keychain = Keychain(issuer: answering.issuer)
        var outcomes: [String] = []
        for answer in [
            (401, #"{"error":"invalid_client"}"#), (400, #"{"error":"invalid_grant"}"#),
            (429, "{}"), (503, ""), (0, ""),
        ] {
            try keychain.write(Login(client: "client-1", token: "dst_rt_1"))
            Answer.next = [answer]
            let outcome: String
            do {
                let cookies = try await client().openSession()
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
        let keychain = Keychain(issuer: answering.issuer)
        let login = Login(client: "client-1", token: "dst_rt_1")
        let other = Login(client: "client-2", token: "dst_rt_2")
        let granted = (200, #"{"access_token":"access-1"}"#)
        let revoked = (401, #"{"error":"invalid_client"}"#)
        let expired = (400, #"{"error":"invalid_grant"}"#)
        var outcomes: [String] = []
        for (answers, stored) in [
            ([granted], nil), ([revoked], nil), ([expired], nil), ([(0, "")], nil),
            ([revoked, granted], other), ([expired, granted], other),
        ] as [([(Int, String)], Login?)] {
            try keychain.write(login)
            Answer.next = answers
            Answer.meanwhile = { if let stored { try? keychain.write(stored) } }

            // renew twice, the second time within the interval
            let client = self.client()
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
    private func client() -> Client {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Answer.self]

        return Client(issuer: Issuer(universe: answering, configuration: configuration))
    }
}

/// The cases of the routes, in a universe.
struct RouteCases: Decodable {
    /// The universe's origin.
    let origin: URL

    /// The domains of Home and of the spaces.
    let domains: [String]

    /// The routes.
    let routes: [RouteCase]
}

/// An address with the expected route.
struct RouteCase: Decodable, Equatable {
    /// The address.
    let address: URL

    /// The name of the route.
    let route: String

    /// The address a provider returns to, absent for any other route.
    let redirect: String?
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
