import GameController
import UIKit

// Mod-f on a hardware keyboard when no text has it: UIKit gives a key to the first responder, and a
// page being read has none. The keyboard is watched only while a page is on screen, and keeps the key.
final class FindKey {
    static let shared = FindKey()

    private let views = NSHashTable<PlumeView>.weakObjects()
    private var watch: NSObjectProtocol?

    func add(_ view: PlumeView) {
        views.add(view)
        if watch == nil {
            watch = NotificationCenter.default.addObserver(
                forName: .GCKeyboardDidConnect, object: nil, queue: .main
            ) { [weak self] _ in self?.listen() }
        }
        listen()
    }

    func remove(_ view: PlumeView) {
        views.remove(view)
        guard views.allObjects.isEmpty else { return }
        watch.map(NotificationCenter.default.removeObserver)
        watch = nil
        GCKeyboard.coalesced?.keyboardInput?.keyChangedHandler = nil
    }

    private func listen() {
        GCKeyboard.coalesced?.keyboardInput?.keyChangedHandler = { [weak self] input, _, key, pressed in
            guard pressed, key == .keyF else { return }
            let isDown = { (code: GCKeyCode) in input.button(forKeyCode: code)?.isPressed == true }
            guard isDown(.leftGUI) || isDown(.rightGUI),
                ![GCKeyCode.leftShift, .rightShift, .leftAlt, .rightAlt, .leftControl, .rightControl].contains(where: isDown)
            else { return }
            DispatchQueue.main.async { self?.views.allObjects.forEach { $0.findAsked() } }
        }
    }
}
