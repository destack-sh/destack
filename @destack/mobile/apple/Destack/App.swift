import SwiftUI

/// The Destack app: windows with a screen each.
@main
struct DestackApp: App {
    /// The app's windows.
    var body: some Scene {
        WindowGroup {
            ScreenView().ignoresSafeArea()
        }
    }
}

/// A screen that opens the links people tap in other apps.
struct ScreenView: View {
    /// The link to open next.
    @State private var link: URL?

    /// The screen.
    var body: some View {
        Representable(link: $link).onOpenURL { link = $0 }
    }

    /// The screen as a SwiftUI view.
    private struct Representable: UIViewControllerRepresentable {
        /// The link to open next.
        @Binding var link: URL?

        /// Create the screen of the app's universe.
        func makeUIViewController(context: Context) -> Screen {
            Screen(universe: Universe(bundle: .main), settings: Settings(defaults: .standard))
        }

        /// Open the next link, and clear the link after the update.
        func updateUIViewController(_ screen: Screen, context: Context) {
            if let link {
                screen.open(link)
                Task { self.link = nil }
            }
        }
    }
}
