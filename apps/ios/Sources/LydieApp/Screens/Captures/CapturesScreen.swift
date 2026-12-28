import LydieContracts
import SwiftUI

enum Captures: Contract {
    typealias State = CapturesState
    typealias Action = CapturesAction
    typealias Effect = CapturesEffect
    static let name = "captures"
}

// What other apps shared that is not saved yet, and what the widgets show.
struct CapturesScreen: View {
    @Environment(Shell.self) private var shell

    var body: some View {
        ScreenView(Captures.self) { state, dispatch in
            List {
                Group {
                    ForEach(state.items) { item in
                        Section {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.title).font(.headline).foregroundStyle(Ink.text).lineLimit(2)
                                Text(item.reason).font(.subheadline).foregroundStyle(Ink.secondary)
                            }
                            .accessibilityElement(children: .ignore).accessibilityLabel("\(item.title), \(item.reason)").accessibilityIdentifier("item:\(item.id)")
                            if let redirect = item.redirect {
                                Button(redirect) { dispatch(.redirectItem(.init(item: item.id))) }.disabled(state.busy).accessibilityIdentifier("redirect:\(item.id)")
                            }
                            Button("Delete", role: .destructive) { dispatch(.deleteItem(.init(item: item.id))) }.disabled(state.busy)
                                .accessibilityLabel("Delete \(item.title)").accessibilityIdentifier("delete:\(item.id)")
                        }
                    }
                    if let retry = state.retry {
                        Section {
                            Button { dispatch(.retry) } label: {
                                HStack {
                                    Text(retry).font(.body.weight(.semibold))
                                    Spacer()
                                    if state.busy { ProgressView() }
                                }
                            }
                            .disabled(state.busy).accessibilityLabel(retry).accessibilityIdentifier("retry")
                        }
                    }
                    if let message = state.message {
                        Section { Text(message).font(.subheadline).foregroundStyle(Ink.secondary).accessibilityIdentifier("message") }
                    }
                    if let widgets = state.widgets {
                        Section {
                            Toggle(widgets.label, isOn: Binding(get: { widgets.on }, set: { dispatch(.setWidgetTitles(.init(on: $0))) }))
                                .tint(Ink.success).disabled(!widgets.enabled).accessibilityIdentifier("widgets")
                        } footer: { Text(widgets.note).foregroundStyle(Ink.secondary).accessibilityIdentifier("note") }
                    }
                }
                .listRowBackground(Ink.pressed)
            }
            .listStyle(.insetGrouped).scrollContentBackground(.hidden).background(Ink.surface)
            .animation(.snappy(duration: 0.25), value: state.items)
        } perform: { effect, dispatch in
            switch effect {
            case .confirm(let ask):
                shell.ask(ask.message, detail: ask.detail, confirm: ask.confirm, isDestructive: ask.destructive) {
                    dispatch(.answer(.init(ask: ask.ask, yes: $0)))
                }
            case .toast(let toast): shell.say(toast.style, toast.message, detail: toast.detail)
            case .unknown: break
            }
        }
        .navigationTitle("Sharing and widgets").navigationBarTitleDisplayMode(.inline)
    }
}
