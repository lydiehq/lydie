import AuthenticationServices
import SwiftUI

// Apple's own button, as its guidelines ask. Not SwiftUI's, which asks Apple by itself: here the core does, with
// its nonce (Shell/SystemSheets.swift).
struct AppleButton: View {
    let isPending: Bool
    let isOff: Bool
    let action: () -> Void
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .body) private var height = WideButton.height

    var body: some View {
        Drawn(style: scheme == .dark ? .white : .black, action: action).disabled(isOff)
            // Its colour is set when it is made.
            .id(scheme)
            .frame(height: min(height, 64)).opacity(isOff ? 0.5 : 1)
            .overlay(alignment: .trailing) { if isPending { ProgressView().tint(Ink.surface).padding(.trailing, 16) } }
    }

    private struct Drawn: UIViewRepresentable {
        let style: ASAuthorizationAppleIDButton.Style
        let action: () -> Void

        func makeCoordinator() -> Presses { Presses() }
        func makeUIView(context: Context) -> ASAuthorizationAppleIDButton {
            let button = ASAuthorizationAppleIDButton(type: .continue, style: style)
            button.cornerRadius = WideButton.radius
            button.accessibilityIdentifier = "apple"
            button.addTarget(context.coordinator, action: #selector(Presses.pressed), for: .touchUpInside)
            return button
        }
        func updateUIView(_: ASAuthorizationAppleIDButton, context: Context) {
            context.coordinator.action = action
        }
    }
    private final class Presses: NSObject {
        var action: () -> Void = {}
        @objc func pressed() { action() }
    }
}

struct WideButton: View {
    static let height: CGFloat = 50
    static let radius: CGFloat = 12

    let title: String
    var mark: Image?
    var isPending = false
    var isPrimary = false
    var isDestructive = false
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(_ title: String, mark: Image? = nil, isPending: Bool = false, isPrimary: Bool = false, isDestructive: Bool = false, action: @escaping () -> Void) {
        (self.title, self.mark, self.isPending, self.isPrimary, self.isDestructive, self.action) = (title, mark, isPending, isPrimary, isDestructive, action)
    }

    private var isFilled: Bool { isPrimary || isDestructive }
    private var letters: Color { isDestructive ? .white : isPrimary ? Ink.surface : Ink.text }
    private var ground: Color { isDestructive ? Ink.swipeTrash : isPrimary ? Ink.text : .clear }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let mark { mark.resizable().frame(width: 18, height: 18) }
                Text(title).font(.body.weight(.semibold)).multilineTextAlignment(.center).foregroundStyle(letters)
            }
            .padding(.horizontal, 40).padding(.vertical, 8).frame(maxWidth: .infinity, minHeight: Self.height)
            .background(ground, in: .rect(cornerRadius: Self.radius, style: .continuous))
            .overlay { if !isFilled { RoundedRectangle(cornerRadius: Self.radius, style: .continuous).strokeBorder(Ink.outline) } }
            .overlay(alignment: .trailing) { if isPending { ProgressView().tint(letters).padding(.trailing, 16) } }
            .opacity(isEnabled ? 1 : 0.5).contentShape(.rect(cornerRadius: Self.radius))
        }
        .buttonStyle(.plain).accessibilityLabel(title)
    }
}

extension View {
    // Buttons in a Form without the ground and the insets of a row.
    func bare() -> some View { listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden) }
}
