import Foundation
import Security

/// A stored login: the client, and the refresh token for the next access token.
struct Login: Codable, Equatable {
    /// The client the person signed in as, such as client-01a2….
    let client: String

    /// The refresh token that renews the login.
    var token: String

    /// The next refresh token, drawn before a renewal sends the digest.
    var next: String?

    /// Create the identifier of a new client with a time-ordered UUID (RFC 9562 5.7).
    static func identifier(at now: Date = .now) -> String {
        // write the time over the first 48 bits of a random UUID, then the version
        let milliseconds = UInt64(now.timeIntervalSince1970 * 1000)
        var bytes = withUnsafeBytes(of: UUID().uuid) { Array($0) }
        for index in 0..<6 {
            bytes[index] = UInt8(truncatingIfNeeded: milliseconds >> (40 - 8 * index))
        }
        bytes[6] = bytes[6] & 0x0F | 0x70
        let uuid = bytes.withUnsafeBytes { $0.loadUnaligned(as: uuid_t.self) }

        return "client-\(UUID(uuid: uuid).uuidString.lowercased())"
    }
}

/// The device's Keychain, which stores one login for each issuer.
struct Keychain {
    /// The service the logins are stored below.
    private static let service = "app.destack.login"

    /// The issuer whose login is stored.
    let issuer: URL

    /// The query that finds the login.
    private var query: [CFString: Any] {
        [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: Keychain.service,
            kSecAttrAccount: issuer.absoluteString,
        ]
    }

    /// Read the login, absent for a signed-out person.
    func read() throws -> Login? {
        // read the stored bytes
        var found: CFTypeRef?
        let reading = query.merging([kSecReturnData: true]) { _, new in new }
        let status = SecItemCopyMatching(reading as CFDictionary, &found)

        // report a missing login as absent
        if status == errSecItemNotFound {
            return nil
        }
        try Keychain.require(status)

        // read the login from them
        guard let stored = found as? Data else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(errSecDecode))
        }

        return try JSONDecoder().decode(Login.self, from: stored)
    }

    /// Store the login on this device alone, readable after the first unlock.
    func write(_ login: Login) throws {
        // replace a stored login
        let stored: [CFString: Any] = [
            kSecValueData: try JSONEncoder().encode(login),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query as CFDictionary, stored as CFDictionary)

        // add the first one
        if status == errSecItemNotFound {
            let added = query.merging(stored) { _, new in new }
            try Keychain.require(SecItemAdd(added as CFDictionary, nil))
        } else {
            try Keychain.require(status)
        }
    }

    /// Remove the login.
    func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        if status != errSecItemNotFound {
            try Keychain.require(status)
        }
    }

    /// Require a call to the Keychain to succeed.
    private static func require(_ status: OSStatus) throws {
        if status != errSecSuccess {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
    }
}
