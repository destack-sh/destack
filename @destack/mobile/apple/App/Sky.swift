import SwiftUI

/// The brand's planet in deep space, with what a screen without a page tells and offers.
struct Sky<Content: View>: View {
    /// The content around the planet, empty while a page loads.
    @ViewBuilder let content: Content

    /// The height class of the window, compact on a phone on its side.
    @Environment(\.verticalSizeClass) private var height

    /// The space, the stars and the planet in the middle, where the launch screen shows the planet.
    var body: some View {
        ZStack {
            Color("Space")
            Stars()
            Planet().frame(width: Planet.size(in: height), height: Planet.size(in: height))
            content
        }
        .foregroundStyle(Color("Cream"))
        .ignoresSafeArea()
    }
}

/// A title close under a sky's planet, and one button at the bottom of the screen.
struct Offer<Title: View>: View {
    /// The button's title.
    let action: LocalizedStringResource

    /// Act on a tap.
    let perform: () -> Void

    /// The title.
    @ViewBuilder let title: Title

    /// The height class of the window, compact on a phone on its side.
    @Environment(\.verticalSizeClass) private var height

    /// The title below the middle, and the button.
    var body: some View {
        VStack(spacing: 0) {
            Color.clear
            VStack {
                title.padding(.top, Planet.size(in: height) / 2)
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

/// The mark's planet with a moon on the ring, resting for people who prefer less motion.
struct Planet: View {
    /// The side of the drawing in points: the size of the image, or half in a compact height.
    static func size(in height: UserInterfaceSizeClass?) -> Double {
        height == .compact ? 120 : 240
    }

    /// The drawing units to a side.
    private static let side = 32.0

    /// The radius of the globe with the room around the globe.
    private static let globe = 10.07

    /// The extent of the moon's path to each side, and up and down.
    private static let orbit = CGSize(width: 13.39, height: 3.27)

    /// The tilt of the ring.
    private static let tilt = Angle.degrees(-22)

    /// The radius of the moon.
    private static let moon = 1.4

    /// The seconds of one turn of the moon.
    private static let turn = 12.0

    /// Whether the person prefers less motion.
    @Environment(\.accessibilityReduceMotion) private var isStill

    /// The planet and the moon at the time of each frame.
    var body: some View {
        TimelineView(.animation(paused: isStill)) { timeline in
            let seconds = timeline.date.timeIntervalSinceReferenceDate
            let angle = isStill ? 0.9 : seconds / Planet.turn * 2 * .pi
            ZStack {
                Image("Planet").resizable()
                Canvas { context, size in
                    Planet.draw(angle, in: &context, side: size.width)
                }
            }
        }
        .accessibilityHidden(true)
    }

    /// Draw the moon at an angle of the turn, behind the globe on the far half.
    private static func draw(_ angle: Double, in context: inout GraphicsContext, side: Double) {
        // work in the drawing's units around the globe's centre
        context.scaleBy(x: side / Planet.side, y: side / Planet.side)
        context.translateBy(x: Planet.side / 2, y: Planet.side / 2)
        if sin(angle) < 0 {
            context.clip(to: circle(.zero, radius: globe), options: .inverse)
        }

        // draw the moon on the ring
        context.rotate(by: tilt)
        let centre = CGPoint(x: cos(angle) * orbit.width, y: sin(angle) * orbit.height)
        context.fill(circle(centre, radius: moon + 0.5), with: .color(Color("Space")))
        context.fill(circle(centre, radius: moon), with: .color(Color("Cream")))
    }

    /// Outline a circle.
    private static func circle(_ centre: CGPoint, radius: Double) -> Path {
        Path(
            ellipseIn: CGRect(
                x: centre.x - radius, y: centre.y - radius, width: 2 * radius, height: 2 * radius))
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
