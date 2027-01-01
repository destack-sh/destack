import SwiftUI

/// The Destack app: one window with a page.
@main
struct DestackApp: App {
    /// The app's windows.
    var body: some Scene {
        WindowGroup {
            PageView().ignoresSafeArea()
        }
    }
}

/// A page as a SwiftUI view.
struct PageView: UIViewControllerRepresentable {
    /// Create the page of the app's universe.
    func makeUIViewController(context: Context) -> Page {
        Page(universe: Universe(bundle: .main))
    }

    /// Change nothing, since the page reads no SwiftUI state.
    func updateUIViewController(_ page: Page, context: Context) {}
}
