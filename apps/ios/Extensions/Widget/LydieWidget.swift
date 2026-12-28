import SwiftUI
import WidgetKit

// What the app writes: packages/host/src/capture-widget.ts.
struct Snapshot: Decodable {
    struct Page: Decodable, Identifiable {
        var id: String
        var title: String
    }

    var titles: Bool
    var hosted: Bool
    var pages: [Page]

    static let none = Snapshot(titles: true, hosted: false, pages: [])

    // co.lydie.app.widget belongs to co.lydie.app, the development build to its own.
    private static let app = (Bundle.main.bundleIdentifier ?? "").split(separator: ".").dropLast().joined(separator: ".")
    private static let scheme = app.hasSuffix(".dev") ? "lydie-dev" : "lydie"

    static let newNote = URL(string: "\(scheme)://capture-new")!

    static func read() -> Snapshot {
        guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.\(app)"),
              let data = try? Data(contentsOf: container.appendingPathComponent("capture/widget.json")),
              let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data)
        else { return .none }
        return snapshot
    }

    func url(of page: Page) -> URL {
        URL(string: "\(Self.scheme)://\(hosted ? "cloud" : "d")/\(page.id)") ?? Self.newNote
    }
}

struct Entry: TimelineEntry {
    var date = Date()
    var snapshot: Snapshot
}

// The app reloads the widgets when the pages change.
struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry {
        Entry(snapshot: Snapshot(titles: true, hosted: false, pages: ["Groceries", "Ideas", "Trip to Lisbon"].map {
            Snapshot.Page(id: $0, title: $0)
        }))
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        let snapshot = Snapshot.read()
        completion(context.isPreview && snapshot.pages.isEmpty ? placeholder(in: context) : Entry(snapshot: snapshot))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(snapshot: .read())], policy: .never))
    }
}

private let paper = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
        ? UIColor(red: 0x17 / 255, green: 0x17 / 255, blue: 0x17 / 255, alpha: 1)
        : UIColor(red: 1, green: 0xfe / 255, blue: 0xfc / 255, alpha: 1)
})

struct NewNoteView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if family == .accessoryCircular {
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: "square.and.pencil").font(.title2)
                }
            } else {
                VStack(alignment: .leading) {
                    Image(systemName: "square.and.pencil").font(.system(size: 30, weight: .medium))
                    Spacer()
                    Text("New note").font(.headline)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("New note")
        .widgetURL(Snapshot.newNote)
        .containerBackground(paper, for: .widget)
    }
}

struct RecentPagesView: View {
    @Environment(\.widgetFamily) private var family
    let snapshot: Snapshot

    private var pages: ArraySlice<Snapshot.Page> { snapshot.pages.prefix(family == .systemLarge ? 8 : 3) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(family == .systemSmall ? "Last page" : "Recent pages")
                    .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                if family != .systemSmall {
                    Link(destination: Snapshot.newNote) {
                        Image(systemName: "square.and.pencil").font(.title3)
                    }
                    .accessibilityLabel("New note")
                }
            }
            .padding(.bottom, 6)
            content
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        // A small widget is one button.
        .widgetURL(family == .systemSmall ? pages.first.map(snapshot.url) : nil)
        .containerBackground(paper, for: .widget)
    }

    @ViewBuilder private var content: some View {
        if pages.isEmpty {
            Text(snapshot.titles ? "Pages you open in Lydie show here." : "Page titles are turned off in Lydie.")
                .font(.subheadline).foregroundStyle(.secondary)
        } else if family == .systemSmall {
            title(pages.first!).font(.headline).lineLimit(4)
        } else {
            ForEach(pages) { page in
                Link(destination: snapshot.url(of: page)) {
                    title(page).font(.subheadline).lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                        .contentShape(Rectangle())
                }
            }
        }
    }

    private func title(_ page: Snapshot.Page) -> some View {
        Text(page.title).privacySensitive()
    }
}

struct NewNoteWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "NewNote", provider: Provider()) { _ in NewNoteView() }
            .configurationDisplayName("New note")
            .description("Start a page in Lydie.")
            .supportedFamilies([.systemSmall, .accessoryCircular])
    }
}

struct RecentPagesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RecentPages", provider: Provider()) { RecentPagesView(snapshot: $0.snapshot) }
            .configurationDisplayName("Recent pages")
            .description("Go back to the pages you opened last.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

@main
struct LydieWidgets: WidgetBundle {
    var body: some Widget {
        NewNoteWidget()
        RecentPagesWidget()
    }
}
