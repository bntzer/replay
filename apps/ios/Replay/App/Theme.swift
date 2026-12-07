import SwiftUI

/// Colours shared with the web app.
enum Theme {
    static let background = Color(red: 12 / 255, green: 10 / 255, blue: 9 / 255)
    static let surface = Color(red: 28 / 255, green: 25 / 255, blue: 23 / 255)
    static let field = Color(red: 41 / 255, green: 37 / 255, blue: 36 / 255)
    static let accent = Color(red: 251 / 255, green: 191 / 255, blue: 36 / 255)
    static let danger = Color(red: 252 / 255, green: 165 / 255, blue: 165 / 255)
}

struct Wordmark: View {
    var size: CGFloat = 44

    var body: some View {
        Text("Replay")
            .font(.system(size: size, weight: .semibold, design: .serif))
            .foregroundStyle(Theme.accent)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A full-width button, filled with the accent colour or with a quiet surface.
struct WideButtonStyle: ButtonStyle {
    var prominent = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(prominent ? Theme.accent : Theme.field, in: RoundedRectangle(cornerRadius: 10))
            .foregroundStyle(prominent ? Color.black : Color.primary)
            .opacity(!isEnabled ? 0.5 : configuration.isPressed ? 0.8 : 1)
    }
}

/// A single-line text field styled for the dark background.
struct FieldStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .background(Theme.field, in: RoundedRectangle(cornerRadius: 10))
    }
}

struct ErrorNote: View {
    let message: String

    var body: some View {
        Text(message)
            .font(.subheadline)
            .foregroundStyle(Theme.danger)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(Color.red.opacity(0.18), in: RoundedRectangle(cornerRadius: 10))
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
