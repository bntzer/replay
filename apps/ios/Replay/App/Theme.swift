import SwiftUI

/// The Kodachrome palette, shared with the web app: cream paper, ink, and a red, mustard and cyan
/// pulled from 1970s film packaging.
enum Theme {
    /// The page everything sits on.
    static let paper = Color(hex: 0xF4ECD8)
    /// Cards, fields and anything lifted off the paper.
    static let page = Color(hex: 0xFBF6E9)
    /// Mustard, for sticker labels and highlights.
    static let label = Color(hex: 0xE0A526)
    /// Kodachrome red, for actions, the wordmark and what is picked.
    static let accent = Color(hex: 0xC8321E)
    static let cyan = Color(hex: 0x5FA8B5)
    static let ink = Color(hex: 0x1F1A17)
    /// Quieter text on paper.
    static let pencil = Color(hex: 0x6A5F54)
    static let danger = Color(hex: 0xB3261E)
    /// A surface in the darkroom, the dark viewer.
    static let raised = Color(hex: 0x2B2522)

    /// The ink border round stickers, tiles and panels.
    static let line: CGFloat = 1.5
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}

// MARK: Type

enum BrandWeight {
    case regular, medium, semibold
}

extension Font {
    /// Barlow at the size of a system text style, so it follows Dynamic Type.
    static func brand(_ style: TextStyle = .body, weight: BrandWeight? = nil) -> Font {
        let weight = weight ?? (style == .headline ? .semibold : .regular)
        let name = switch weight {
        case .regular: "Barlow-Regular"
        case .medium: "Barlow-Medium"
        case .semibold: "Barlow-SemiBold"
        }
        return .custom(name, size: style.pointSize, relativeTo: style)
    }

    /// Barlow Condensed bold, for headings. Set in capitals with `displayType`.
    static func display(_ style: TextStyle = .title) -> Font {
        .custom("BarlowCondensed-Bold", size: style.pointSize, relativeTo: style)
    }

    /// Space Mono bold, the camcorder's on-screen display, for dates, times and counts.
    static func osd(_ size: CGFloat = 11, relativeTo style: TextStyle = .caption2) -> Font {
        .custom("SpaceMono-Bold", size: size, relativeTo: style)
    }
}

extension Font.TextStyle {
    /// The size of each text style at the default Dynamic Type setting.
    var pointSize: CGFloat {
        switch self {
        case .largeTitle: 34
        case .title: 28
        case .title2: 22
        case .title3: 20
        case .headline, .body: 17
        case .callout: 16
        case .subheadline: 15
        case .footnote: 13
        case .caption: 12
        case .caption2: 11
        default: 17
        }
    }
}

extension View {
    /// A heading: condensed capitals.
    func displayType(_ style: Font.TextStyle = .title) -> some View {
        font(.display(style)).textCase(.uppercase).tracking(0.3)
    }

    /// A date, time or count, the way a camcorder burned it into the frame.
    func osd(_ size: CGFloat = 11, relativeTo style: Font.TextStyle = .caption2) -> some View {
        font(.osd(size, relativeTo: style)).textCase(.uppercase).tracking(size * 0.06).monospacedDigit()
    }
}

/// A line of on-screen-display text.
struct OSDText: View {
    let text: String
    var size: CGFloat = 11

    init(_ text: String, size: CGFloat = 11) {
        self.text = text
        self.size = size
    }

    var body: some View {
        Text(text).osd(size)
    }
}

// MARK: Texture

/// An ink border and a hard offset shadow, like a print glued onto a page.
/// The shadow is a shape behind the view, so text inside is not shadowed too.
struct Sticker: ViewModifier {
    var cornerRadius: CGFloat = 6
    var fill: Color = Theme.page
    var shadow: CGFloat = 2
    var stroke: Color = Theme.ink

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius)
        content
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(stroke, lineWidth: Theme.line))
            .background(shape.fill(stroke).offset(x: shadow, y: shadow))
    }
}

extension View {
    func sticker(cornerRadius: CGFloat = 6, fill: Color = Theme.page, shadow: CGFloat = 2, stroke: Color = Theme.ink) -> some View {
        modifier(Sticker(cornerRadius: cornerRadius, fill: fill, shadow: shadow, stroke: stroke))
    }

    /// A card lifted off the page. In the darkroom it is a raised surface with a faint paper edge instead.
    func panel(dark: Bool = false, cornerRadius: CGFloat = 8) -> some View {
        Group {
            if dark {
                background(Theme.raised, in: RoundedRectangle(cornerRadius: cornerRadius))
                    .overlay(RoundedRectangle(cornerRadius: cornerRadius).strokeBorder(Theme.paper.opacity(0.25), lineWidth: Theme.line))
            } else {
                sticker(cornerRadius: cornerRadius)
            }
        }
    }

    /// A sticker label: mustard, or red and a little askew when it is the one chosen.
    func chip(active: Bool = false) -> some View {
        font(.brand(.subheadline, weight: .medium))
            .padding(.horizontal, 11)
            .frame(minHeight: 32)
            .foregroundStyle(active ? Color.white : Theme.ink)
            .sticker(cornerRadius: 4, fill: active ? Theme.accent : Theme.label, shadow: 1.5)
            .rotationEffect(.degrees(active ? -1 : 0))
    }
}

/// A sticker button. `wide` fills the width, as on the sign-in screen.
struct StickerButtonStyle: ButtonStyle {
    enum Kind {
        case primary, secondary, danger
    }

    var kind: Kind = .secondary
    var wide = true
    @Environment(\.isEnabled) private var isEnabled

    init(_ kind: Kind = .secondary, wide: Bool = true) {
        self.kind = kind
        self.wide = wide
    }

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed && isEnabled
        let shape = RoundedRectangle(cornerRadius: 6)
        return configuration.label
            .font(.brand(.body, weight: .medium))
            .padding(.horizontal, wide ? 0 : 14)
            .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? 50 : 36)
            .foregroundStyle(kind == .secondary ? Theme.ink : Color.white)
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(Theme.ink, lineWidth: Theme.line))
            .background(shape.fill(Theme.ink).offset(x: pressed ? 0 : 2, y: pressed ? 0 : 2))
            .offset(x: pressed ? 1 : 0, y: pressed ? 1 : 0)
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
    }

    private var fill: Color {
        switch kind {
        case .primary: Theme.accent
        case .secondary: Theme.page
        case .danger: Theme.danger
        }
    }
}

/// A chip that is a button.
struct ChipButtonStyle: ButtonStyle {
    var active = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .chip(active: active)
            .offset(x: configuration.isPressed ? 1 : 0, y: configuration.isPressed ? 1 : 0)
    }
}

/// A single-line text field on a card.
struct FieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.brand(.body))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .background(Theme.page, in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Theme.ink, lineWidth: Theme.line))
    }
}

struct ErrorNote: View {
    let message: String

    var body: some View {
        Text(message)
            .font(.brand(.subheadline))
            .foregroundStyle(Theme.danger)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(Theme.page, in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(Theme.danger, lineWidth: Theme.line))
    }
}

/// "REPLAY" in red condensed capitals on a mustard label.
struct Wordmark: View {
    var size: CGFloat = 44

    var body: some View {
        Text("REPLAY")
            .font(.custom("BarlowCondensed-Bold", fixedSize: size))
            .tracking(size * 0.04)
            .foregroundStyle(Theme.accent)
            .padding(.horizontal, size * 0.2)
            .padding(.top, size * 0.06)
            .padding(.bottom, size * 0.02)
            .sticker(cornerRadius: max(3, size * 0.1), fill: Theme.label, shadow: max(1.5, size * 0.05))
            .accessibilityLabel("Replay")
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// A sheet set on paper. It stays light even when it opens over the dark viewer.
    func paperSheet() -> some View {
        scrollContentBackground(.hidden)
            .background(Theme.paper.ignoresSafeArea())
            .presentationBackground(Theme.paper)
            .preferredColorScheme(.light)
    }

    /// A row of a form or list, on a card.
    func pageRow() -> some View {
        listRowBackground(Theme.page)
    }
}

/// A form on paper, with its rows on cards.
struct PaperForm<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        Form {
            Group { content }.pageRow()
        }
    }
}

extension ToolbarContent {
    /// Leaves a toolbar item as it is drawn, without the glass capsule newer systems put behind it.
    @ToolbarContentBuilder
    func withoutSharedBackground() -> some ToolbarContent {
        if #available(iOS 26.0, *) {
            sharedBackgroundVisibility(.hidden)
        } else {
            self
        }
    }
}
