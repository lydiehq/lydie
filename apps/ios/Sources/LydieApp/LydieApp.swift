import LydieCore
import SwiftUI

public struct Lydie: App {
    public init() {}
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    public var body: some Scene {
        WindowGroup {
            if let harness = Harness.view { harness } else { Launched(phase: phase) }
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
            .onChange(of: phase) { _, next in
            if next == .background { app.enterBackground() } else if next == .active { app.enterForeground() }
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
                if workspace.hosted { Button("Open the notes on this phone") { app.openLocalWorkspace() } }
            }
        } else { Ink.surface.ignoresSafeArea() }
    }
}
