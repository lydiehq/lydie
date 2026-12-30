import SwiftUI
import UIKit

extension Color {
    // 0xrrggbbaa, for light and dark.
    init(light: UInt32, dark: UInt32) {
        self.init(UIColor { UIColor(rgba: $0.userInterfaceStyle == .dark ? dark : light) })
    }
}

extension UIColor {
    convenience init(rgba: UInt32) {
        func part(_ shift: UInt32) -> CGFloat { CGFloat(rgba >> shift & 0xff) / 255 }
        self.init(red: part(24), green: part(16), blue: part(8), alpha: part(0))
    }
}
