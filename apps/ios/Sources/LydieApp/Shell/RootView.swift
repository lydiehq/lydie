import LydieContracts
import LydieLogic
import SwiftUI

// The stack of pages, and over it the sheets, the questions and the toast of the shell.
struct RootView<Home: View>: View {
    @Bindable var shell: Shell
    @ViewBuilder let home: Home

    var body: some View {
        NavigationStack(path: $shell.path) {
            home.navigationDestination(for: Route.self) { route in
                if shell.source.isRecording { Unbuilt(route.place) } else { route.view }
            }
        }
        .modifier(SheetLevel(shell: shell, level: 0))
        .modifier(Questions(shell: shell, level: 0))
        .overlay(alignment: .bottom) { if shell.sheets.isEmpty { ToastView(shell: shell) } }
        .tint(Ink.text)
        .environment(shell)
        .onChange(of: shell.path.last?.pageId) { _, page in shell.source.shown(page: page) }
    }
}

// The sheet at a level, with the next over it.
private struct SheetLevel: ViewModifier {
    @Bindable var shell: Shell
    let level: Int

    func body(content: Content) -> some View {
        content.sheet(
            item: Binding(
                get: { shell.sheets.indices.contains(level) ? shell.sheets[level] : nil },
                set: { if $0 == nil, shell.sheets.count > level { shell.sheets.removeLast(shell.sheets.count - level) } })
        ) { sheet in
            NavigationStack { if shell.source.isRecording { Unbuilt(sheet.place) } else { sheet.view } }
                .presentationDetents([.medium, .large])
                .presentationBackground(Ink.surface)
                .overlay(alignment: .bottom) { if shell.sheets.count == level + 1 { ToastView(shell: shell) } }
                .modifier(NextLevel(shell: shell, level: level + 1))
                .tint(Ink.text)
                .environment(shell)
        }
    }
}
// A modifier's type cannot contain itself.
private struct NextLevel: ViewModifier {
    let shell: Shell
    let level: Int
    func body(content: Content) -> some View {
        AnyView(content.modifier(Questions(shell: shell, level: level)).background { AnyView(Color.clear.modifier(SheetLevel(shell: shell, level: level))) })
    }
}

private struct Questions: ViewModifier {
    @Bindable var shell: Shell
    let level: Int
    @State private var name = ""

    private var isHere: Bool { shell.sheets.count == level }

    func body(content: Content) -> some View {
        content
            .alert(
                shell.question?.message ?? "", isPresented: shows(\.question), presenting: shell.question
            ) { question in
                Button("Cancel", role: .cancel) { question.answer(false) }
                Button(question.confirm, role: question.isDestructive ? .destructive : nil) { question.answer(true) }.keyboardShortcut(.defaultAction)
            } message: { question in if let detail = question.detail { Text(detail) } }
            .alert("Rename", isPresented: shows(\.nameQuestion), presenting: shell.nameQuestion) { question in
                TextField("Untitled", text: $name)
                Button("Cancel", role: .cancel) {}
                Button("Rename") { question.answer(name) }
            }
            .onChange(of: shell.nameQuestion?.id) { name = shell.nameQuestion?.title ?? "" }
    }

    private func shows<T>(_ path: ReferenceWritableKeyPath<Shell, T?>) -> Binding<Bool> {
        Binding(get: { isHere && shell[keyPath: path] != nil }, set: { if !$0 { shell[keyPath: path] = nil } })
    }
}

private struct ToastView: View {
    let shell: Shell

    // Which way a finger takes it, once it goes anywhere.
    @State private var way: Way?
    @State private var by = 0.0

    var body: some View {
        ZStack {
            if let toast = shell.toast {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(toast.said.message).font(.subheadline.weight(.medium)).foregroundStyle(toast.said.kind == .error ? Ink.danger : Ink.text)
                        if let detail = toast.said.detail { Text(detail).font(.footnote).foregroundStyle(Ink.secondary) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine).accessibilityIdentifier("toast")
                    if let button = toast.said.button {
                        Button(button) {
                            toast.said.action?()
                            shell.hideToast(toast.id)
                        }
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Ink.text)
                    }
                }
                .padding(14)
                .background(Ink.elevated, in: .rect(cornerRadius: WebTheme.Radius.xl2, style: .continuous))
                .shadow(color: .black.opacity(0.18), radius: 12, y: 6)
                // The same again: it nods.
                .phaseAnimator([1, 1.04, 1], trigger: toast.repeats) { $0.scaleEffect($1) } animation: { _ in .snappy(duration: 0.15) }
                .padding(16)
                .offset(x: way == .x ? toastAt(.x, by: by) : 0, y: way == .y ? toastAt(.y, by: by) : 0)
                .gesture(throwing(toast.id))
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .id(toast.id)
            }
        }
        .animation(.snappy, value: shell.toast?.id)
        .onChange(of: shell.toast?.id) { (way, by) = (nil, 0) }
    }

    private func throwing(_ id: Int) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { drag in
                if way == nil, by == 0 { shell.holdToast(true) }
                way = way ?? wayOf(dx: drag.translation.width, dy: drag.translation.height)
                by = way == .x ? drag.translation.width : drag.translation.height
            }
            .onEnded { drag in
                // In points per millisecond.
                let speed = (way == .x ? drag.velocity.width : drag.velocity.height) / 1000
                if let way, let side = throwsAway(way, by: by, speed: speed) {
                    withAnimation(.easeOut(duration: 0.2)) { by = Double(side) * 500 } completion: {
                        shell.hideToast(id, thrown: true)
                        (self.way, by) = (nil, 0)
                    }
                } else {
                    shell.holdToast(false)
                    withAnimation(.snappy) { by = 0 } completion: { way = nil }
                }
            }
    }
}
