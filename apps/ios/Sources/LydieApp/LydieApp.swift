import LydieCore
import SwiftUI

public struct Lydie: App {
    public init() {}
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    public var body: some Scene {
        WindowGroup {
            #if DEBUG || HARNESS
            if let harness = Harness.view { harness } else { Launched(phase: phase) }
            #else
            Launched(phase: phase)
            #endif
        }
    }
}

private struct Launched: View {
    let phase: ScenePhase
    @State private var app = AppModel(core: Core(script: Scripts.core))

    var body: some View {
        WorkspaceView(app: app)
            .onAppear {
                Notifications.shared.onTap = { [app] in app.tapped(notification: $0) }
                Shortcuts.onChoose = { [app] in app.arrive($0) }
            }
            .onOpenURL { if let arrival = Arrival($0) { app.arrive(arrival) } }
            .comesAndGoes(app, phase)
    }
}

extension View {
    // `phase`: the scene's.
    func comesAndGoes(_ app: AppModel, _ phase: ScenePhase) -> some View { modifier(ComingAndGoing(app: app, phase: phase)) }
}
private struct ComingAndGoing: ViewModifier {
    let app: AppModel
    let phase: ScenePhase
    @State private var isAway = false

    func body(content: Content) -> some View {
        content.onChange(of: phase) { _, next in
            if next == .inactive { PageText.reportAll() }
            // Control Center and calls make it inactive only, and the connection stays.
            if next == .background {
                isAway = true
                app.enterBackground()
            } else if next == .active, isAway {
                isAway = false
                app.enterForeground()
            }
        }
    }
}

struct WorkspaceView: View {
    let app: AppModel

    var body: some View {
        if let workspace = app.workspace, workspace.kind == .open {
            RootView(shell: app.shell) { HomeScreen() }.id(workspace.opened)
        } else if let workspace = app.workspace, workspace.kind == .failed {
            ContentUnavailableView {
                Label("Could not open your notes", systemImage: "exclamationmark.triangle")
            } description: { Text(workspace.message ?? "") } actions: {
                Button("Try again") { app.tryAgain() }
                if workspace.hosted { Button("Open the notes on this phone") { app.openLocalWorkspace() } }
            }
        } else { Ink.surface.ignoresSafeArea() }
    }
}
