import SwiftUI

/// The surface of the brand's planet, over a page that does not show.
enum Cover: View {
    /// A page that loads.
    case loading

    /// A failure in the system's words, with what tries again.
    case failure(any Error, () -> Void)

    /// The planet, and in the sky above a failure.
    var body: some View {
        ZStack {
            Horizon()
            switch self {
            case .loading:
                EmptyView()
            case .failure(let error, let perform):
                Failure(error: error, perform: perform)
            }
        }
        .foregroundStyle(Color("Cream"))
        .ignoresSafeArea()
        // give VoiceOver each element at its own frame
        .accessibilityElement(children: .contain)
    }
}

/// A failure over a button that tries again, in the sky above the planet.
private struct Failure: View {
    /// The failure.
    let error: any Error

    /// Try again.
    let perform: () -> Void

    /// The height class of the window, compact on a phone on its side.
    @Environment(\.verticalSizeClass) private var height

    /// The failure's text over the button.
    var body: some View {
        VStack(spacing: height == .compact ? 16 : 28) {
            Text(error.localizedDescription)
                .font(.system(.title2, design: .serif, weight: .semibold))
                .multilineTextAlignment(.center)
            Button(action: perform) {
                Text("Try again")
                    .font(.headline)
                    .foregroundStyle(Color("Space"))
                    .frame(maxWidth: 352)
                    .padding(.vertical, 10)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.roundedRectangle(radius: 12))
            .tint(Color("Signal"))
        }
        .padding(.horizontal, 24)
        .containerRelativeFrame(.vertical) { length, _ in 0.66 * length }
        .frame(maxHeight: .infinity, alignment: .top)
    }
}
