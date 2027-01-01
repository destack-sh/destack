import UIKit

/// The description of this device, which the person's devices show.
struct Device: Encodable {
    /// The name from the system, such as iPhone.
    let name: String

    /// The operating system.
    let platform = "iOS"

    /// The operating system's version.
    let platformVersion: String

    /// The hardware model, such as iPhone18,1.
    let model: String

    /// The version of the app.
    let version: String

    /// Read this device, and the app's version from the bundle.
    @MainActor
    init(bundle: Bundle) {
        // require the version, which the build settings always write
        let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        guard let version else {
            preconditionFailure("the property list has no version")
        }
        self.version = version

        // read the system
        let device = UIDevice.current
        self.name = device.name
        self.platformVersion = device.systemVersion

        // read the model
        var system = utsname()
        uname(&system)
        self.model = withUnsafeBytes(of: &system.machine) { bytes in
            String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
    }
}
