import SwiftUI
import UIKit

final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        // A swipe down would lose the note without a word.
        isModalInPresentation = true
        let context = extensionContext
        let form = ShareForm(
            model: ShareModel(items: context?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []),
            onDone: { context?.completeRequest(returningItems: nil) },
            onCancel: { context?.cancelRequest(withError: CocoaError(.userCancelled)) }
        )
        let host = UIHostingController(rootView: form)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

@MainActor
final class ShareModel: ObservableObject {
    @Published var title = ""
    @Published var note = ""
    @Published var destination = Destination.phone
    @Published private(set) var destinations = [Destination.phone]
    @Published private(set) var content: SharedContent?
    @Published private(set) var thumbnail: UIImage?
    @Published var failure: String?

    private let items: [NSExtensionItem]
    private var queue: CaptureQueue?

    init(items: [NSExtensionItem]) {
        self.items = items
    }

    func load() async {
        guard queue == nil else { return }
        do {
            let queue = try CaptureQueue()
            self.queue = queue
            destinations = queue.destinations()
            destination = destinations[0]
            let content = await SharedContent.read(items, into: queue)
            if title.isEmpty { title = content.title }
            self.content = content
            failure = (content.failure ?? (content.isEmpty ? CaptureError.unsupported : nil))?.localizedDescription
            thumbnail = content.files.first { $0.type.hasPrefix("image/") }
                .flatMap { SharedContent.thumbnail(of: queue.url(of: $0)) }
            if title.isEmpty, let url = content.url, let found = await SharedContent.title(of: url), title.isEmpty {
                title = String(found.prefix(255))
            }
        } catch {
            failure = error.localizedDescription
        }
    }

    var canSave: Bool { content.map { !$0.isEmpty } ?? false }

    func save() -> Bool {
        guard let queue, let content else { return false }
        do {
            try queue.commit(CaptureItem(
                id: queue.id, createdAt: Date(), title: title.trimmed, note: note.trimmed,
                url: content.url?.absoluteString, text: content.text, files: content.files,
                destination: destination))
            return true
        } catch {
            failure = error.localizedDescription
            return false
        }
    }

    func cancel() {
        queue?.discard()
    }
}

struct ShareForm: View {
    @StateObject var model: ShareModel
    let onDone: () -> Void
    let onCancel: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(alignment: .top, spacing: 12) {
                        preview
                        VStack(alignment: .leading, spacing: 4) {
                            TextField("Title", text: $model.title, axis: .vertical)
                                .font(.headline)
                                .lineLimit(1...3)
                            if let detail {
                                Text(detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }
                    TextField("Add a note", text: $model.note, axis: .vertical).lineLimit(3...8)
                }
                Section {
                    Picker("Save to", selection: $model.destination) {
                        ForEach(model.destinations, id: \.self) { Text($0.label).tag($0) }
                    }
                } footer: {
                    Text(model.destination.isPhone
                        ? "Becomes a page the next time you open Lydie."
                        : "Becomes a private page the next time you open Lydie.")
                }
                if let failure = model.failure {
                    Section { Text(failure).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Save to Lydie")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        model.cancel()
                        onCancel()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if model.content == nil, model.failure == nil {
                        ProgressView()
                    } else {
                        Button("Save") {
                            guard model.save() else { return }
                            UINotificationFeedbackGenerator().notificationOccurred(.success)
                            onDone()
                        }
                        .disabled(!model.canSave)
                    }
                }
            }
        }
        .task { await model.load() }
    }

    @ViewBuilder private var preview: some View {
        if let thumbnail = model.thumbnail {
            Image(uiImage: thumbnail).resizable().scaledToFill()
                .frame(width: 52, height: 52)
                .clipShape(RoundedRectangle(cornerRadius: WebTheme.Radius.lg))
                .accessibilityHidden(true)
        } else {
            Image(systemName: symbol).font(.title3).foregroundStyle(.secondary)
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
        }
    }

    private var symbol: String {
        if model.content?.url != nil { return "link" }
        return model.content?.files.isEmpty == false ? "doc" : "text.alignleft"
    }

    private var detail: String? {
        guard let content = model.content else { return nil }
        if let url = content.url { return url.host ?? url.absoluteString }
        if content.files.count > 1 { return "\(content.files.count) files" }
        return content.files.first?.name ?? content.text
    }
}
