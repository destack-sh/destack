import SwiftUI

/// The brand's planet in space, over a page that does not show.
enum Cover: View {
    /// A page that loads.
    case loading

    /// The sign-in, with what starts the sign-in.
    case signIn(() -> Void)

    /// A failure in the system's words, with what tries again.
    case failure(any Error, () -> Void)

    /// The space, the stars and the planet in the middle, where the launch screen shows the planet.
    var body: some View {
        ZStack {
            Color("Space")
            Stars()
            Planet()
            switch self {
            case .loading:
                EmptyView()
            case .signIn(let perform):
                Offer(title: nil, action: "Sign in", perform: perform)
            case .failure(let error, let perform):
                Offer(title: error.localizedDescription, action: "Try again", perform: perform)
            }
        }
        .foregroundStyle(Color("Cream"))
        .ignoresSafeArea()
        // give VoiceOver each element at its own frame
        .accessibilityElement(children: .contain)
    }
}

/// A title close under a cover's planet, and one button at the bottom of the screen.
private struct Offer: View {
    /// The title, absent for a button alone.
    let title: String?

    /// The button's title.
    let action: LocalizedStringResource

    /// Act on a tap.
    let perform: () -> Void

    /// The height class of the window, compact on a phone on its side.
    @Environment(\.verticalSizeClass) private var height

    /// The title below the middle, and the button.
    var body: some View {
        VStack(spacing: 0) {
            Color.clear
            VStack {
                if let title {
                    Text(title)
                        .font(.title3)
                        .multilineTextAlignment(.center)
                        .padding(.top, Planet.size(in: height) / 2)
                }
                Spacer()
                Button(action: perform) {
                    Text(action)
                        .font(.headline)
                        .foregroundStyle(Color("Space"))
                        .frame(maxWidth: 320)
                        .padding(.vertical, 8)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color("Signal"))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(.horizontal, 32)
        .padding(.vertical, height == .compact ? 24 : 56)
    }
}

/// Stars spread evenly over the space, each with a size and a light.
struct Stars: View {
    /// How many stars show: about one for each square of 60 points on a phone.
    private static let count = 90

    /// The fractions that spread points evenly in two dimensions (Roberts' R2 sequence).
    private static let step = CGSize(width: 0.754_877_666, height: 0.569_840_291)

    /// The stars.
    var body: some View {
        Canvas { context, size in
            for index in 1...Stars.count {
                // place the star, and draw a few larger and brighter than the rest
                let x = (Double(index) * Stars.step.width).truncatingRemainder(dividingBy: 1)
                let y = (Double(index) * Stars.step.height).truncatingRemainder(dividingBy: 1)
                let light = pow((Double(index) * 0.618_034).truncatingRemainder(dividingBy: 1), 4)
                let side = 1 + 1.5 * light
                let star = CGRect(x: x * size.width, y: y * size.height, width: side, height: side)
                context.fill(
                    Path(ellipseIn: star),
                    with: .color(Color("Cream").opacity(0.25 + 0.65 * light)))
            }
        }
        .accessibilityHidden(true)
    }
}
