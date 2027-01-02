import XCTest

/// The app against a local universe, whose mail file DESTACK_MAIL locates.
final class SignInTests: XCTestCase {
    /// The app.
    @MainActor private lazy var app = XCUIApplication()

    /// Stop at the first failure.
    override func setUp() {
        continueAfterFailure = false
    }

    /// Sign in and out, each of which a restart keeps.
    @MainActor
    func testSignIn() throws {
        // sign in on the first screen
        app.launch()
        let next = app.webViews.buttons["Continue with email"].firstMatch.wait()
        keep("sign-in")
        try enterCode(next)

        // open Home twice, the second time without a sign-in
        requireHome("home")
        app.terminate()
        app.launch()
        requireHome("restarted")

        // sign out in the person's menu, then on the page that asks
        app.webViews.buttons["Apps"].firstMatch.wait().tap()
        _ = app.webViews.buttons["Calendar"].firstMatch.wait()
        for name in ["Account", "Sign out"] {
            app.webViews.buttons[name].firstMatch.wait().tap()
        }
        _ = app.webViews.staticTexts["Sign out of Destack?"].firstMatch.wait()
        app.webViews.buttons["Sign out"].firstMatch.wait().tap()

        // expect the sign-in, also once opened again
        _ = app.webViews.buttons["Continue with email"].firstMatch.wait()
        app.terminate()
        app.launch()
        _ = app.webViews.buttons["Continue with email"].firstMatch.wait()
        keep("signed-out")
    }

    /// Enter the operator's email and the mailed code.
    @MainActor
    private func enterCode(_ next: XCUIElement) throws {
        // ask for the code
        let mail = try Mail()
        let email = app.webViews.textFields.firstMatch.wait()
        email.tap()
        email.typeText("operator@destack.test")
        next.tap()

        // enter the code
        let code = try mail.code()
        let field = app.webViews.textFields.firstMatch.wait()
        field.tap()
        field.typeText(code)
        keep("code")
    }

    /// Require a page of Home in place of the sign-in and of a failure.
    @MainActor
    private func requireHome(_ name: String) {
        let search = app.webViews.buttons["Search"].firstMatch
        let isShown = search.waitForExistence(timeout: 30)
        keep(name)
        XCTAssertTrue(isShown, "Home does not show")
        XCTAssertFalse(app.webViews.buttons["Continue with email"].exists)
    }

    /// Attach a picture of the screen.
    @MainActor
    private func keep(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}

/// The settings of a new simulator.
final class SimulatorTests: XCTestCase {
    /// Let the local universe's pages use cookies, as WebKit reads each .localhost name as a site.
    @MainActor
    func testAllowLocalCookies() {
        // open the app's settings, which iOS lists once the app has started
        XCUIApplication().launch()
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()
        for name in ["Apps", "Destack"] {
            let row = settings.staticTexts[name].firstMatch
            for _ in 0..<8 where !row.isHittable {
                settings.swipeUp()
            }
            row.wait().tap()
        }

        // turn tracking prevention off
        let tracking = settings.switches["Allow Cross-Website Tracking"].firstMatch.wait()
        if tracking.value as? String == "0" {
            tracking.switches.firstMatch.tap()
        }
        XCTAssertEqual(tracking.value as? String, "1")
    }
}

extension XCUIElement {
    /// Wait until the element shows.
    @MainActor
    func wait(file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        XCTAssertTrue(
            waitForExistence(timeout: 20), "\(self) does not show", file: file, line: line)

        return self
    }
}

/// The mail a local universe writes to a file.
struct Mail {
    /// The file.
    private let file: URL

    /// The length of the file before the mail to wait for.
    private let start: Int

    /// Start waiting for the next mail.
    init() throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["DESTACK_MAIL"])
        self.file = URL(filePath: path)
        self.start = try Data(contentsOf: file).count
    }

    /// Read the code of the next mail.
    func code() throws -> String {
        // read the file until the mail arrives
        for _ in 0..<100 {
            let added = String(decoding: try Data(contentsOf: file).dropFirst(start), as: UTF8.self)
            if let found = added.firstMatch(of: /: (\d{6}) is your code/) {
                return String(found.1)
            }
            Thread.sleep(forTimeInterval: 0.1)
        }

        throw URLError(.timedOut)
    }
}
