import SwiftUI
import UIKit

extension View {
    // For a field of several lines inside something that scrolls. The system makes it of a text view, which is a
    // scroll view of its own: under a bar it would get a second blur, as wide as the field, and an inset that pushes
    // its text down and out of its frame.
    func stillText() -> some View { background(StillText().accessibilityHidden(true)) }
}

private struct StillText: UIViewRepresentable {
    final class Beside: UIView {
        override func layoutSubviews() {
            super.layoutSubviews()
            hold()
        }
        // The field can come after this view.
        func hold() { DispatchQueue.main.async { [weak self] in self?.find()?.stayStill() } }

        private func find() -> UITextView? {
            let mine = convert(bounds, to: nil)
            var above = superview
            while let view = above {
                if let found = Self.fields(view).first(where: { $0.convert($0.bounds, to: nil).insetBy(dx: -8, dy: -8).intersects(mine) }) { return found }
                above = view.superview
            }
            return nil
        }
        private static func fields(_ view: UIView) -> [UITextView] {
            if let field = view as? UITextView { return [field] }
            return view.subviews.flatMap(fields)
        }
    }

    func makeUIView(context: Context) -> Beside {
        let view = Beside()
        view.isUserInteractionEnabled = false
        return view
    }
    func updateUIView(_ view: Beside, context: Context) { view.hold() }
}

private extension UITextView {
    func stayStill() {
        contentInsetAdjustmentBehavior = .never
        backgroundColor = .clear
        if #available(iOS 26, *) { for edge in [topEdgeEffect, bottomEdgeEffect] { edge.isHidden = true } }
    }
}
