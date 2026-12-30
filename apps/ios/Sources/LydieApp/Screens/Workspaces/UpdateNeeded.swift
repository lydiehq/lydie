import LydieContracts
import SwiftUI

// The server refuses this version as too old. In a List, a Form or a stack.
struct UpdateNeeded: View {
    let update: LydieAccountUpdate
    let onUpdate: () -> Void

    var body: some View {
        Section {
            Text(update.text).font(.subheadline).foregroundStyle(Ink.text).accessibilityIdentifier("update")
            Button(update.button, action: onUpdate).font(.body.weight(.semibold)).accessibilityIdentifier("openStore")
        }
    }
}

extension Shell {
    // Where this app is updated: the page a build names in Info.plist (`LydieUpdate`, https), else the TestFlight app.
    func openStore() {
        let named = Bundle.main.object(forInfoDictionaryKey: "LydieUpdate") as? String
        open(address: named.flatMap { $0.hasPrefix("https://") ? $0 : nil } ?? "itms-beta://", failed: "Could not open the store")
    }
}
