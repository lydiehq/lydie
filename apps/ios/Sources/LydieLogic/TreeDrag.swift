// Dragging a page in Home's tree: where it would land. Places are the list's own: y from the top of what scrolls.

public struct TreePage: Equatable, Sendable {
    public var id: String
    // How many pages above it are in the same section, and the one right above.
    public var depth: Int
    public var parent: String?
    public init(id: String, depth: Int, parent: String?) {
        self.id = id
        self.depth = depth
        self.parent = parent
    }
}

public struct TreeSection: Equatable, Sendable {
    public var id: String
    // Whether its pages have their place there. Favorites and the cards are pages that live elsewhere.
    public var isTree: Bool
    // Whether pages can be put at its top level.
    public var canArrange: Bool
    public init(id: String, isTree: Bool, canArrange: Bool) {
        self.id = id
        self.isTree = isTree
        self.canArrange = canArrange
    }
}

public struct TreeItem: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case heading
        case page(TreePage)
        case more(depth: Int)
        // In place of the pages where there are none.
        case empty
        case jump
    }
    // Its own in the whole list: the same page can stand among the favorites too.
    public var key: String
    public var section: TreeSection
    public var kind: Kind
    public init(key: String, section: TreeSection, kind: Kind) {
        self.key = key
        self.section = section
        self.kind = kind
    }
    var page: TreePage? { if case .page(let page) = kind { page } else { nil } }
}

// What State says of a section, for `treeItems`.
public struct ListedSection: Equatable, Sendable {
    public enum Entry: Equatable, Sendable {
        case page(id: String, depth: Int)
        case more(id: String, depth: Int)
    }
    public enum Kind: Equatable, Sendable { case jump, favorites, pages }
    public var id: String
    public var kind: Kind
    public var hasTitle: Bool
    public var hasMessage: Bool
    public var canArrange: Bool
    public var entries: [Entry]
    public init(id: String, kind: Kind, hasTitle: Bool, hasMessage: Bool, canArrange: Bool, entries: [Entry]) {
        self.id = id
        self.kind = kind
        self.hasTitle = hasTitle
        self.hasMessage = hasMessage
        self.canArrange = canArrange
        self.entries = entries
    }
}

// Home's sections as the one list it draws. A page's parent is the page above it one level out.
public func treeItems(_ sections: [ListedSection]) -> [TreeItem] {
    var items: [TreeItem] = []
    for listed in sections {
        let section = TreeSection(id: listed.id, isTree: listed.kind == .pages, canArrange: listed.canArrange)
        if listed.hasTitle { items.append(TreeItem(key: "section:\(listed.id)", section: section, kind: .heading)) }
        if listed.hasMessage {
            items.append(TreeItem(key: "empty:\(listed.id)", section: section, kind: .empty))
            continue
        }
        if listed.kind == .jump {
            if !listed.entries.isEmpty { items.append(TreeItem(key: listed.id, section: section, kind: .jump)) }
            continue
        }
        // By depth: the last page seen there.
        var above: [Int: String] = [:]
        for entry in listed.entries {
            switch entry {
            case .more(let id, let depth): items.append(TreeItem(key: id, section: section, kind: .more(depth: depth)))
            case .page(let id, let depth):
                above[depth] = id
                let page = TreePage(id: id, depth: depth, parent: depth == 0 ? nil : above[depth - 1])
                items.append(TreeItem(key: listed.kind == .favorites ? "favorite:\(id)" : id, section: section, kind: .page(page)))
            }
        }
    }
    return items
}

// Where a page stands in the tree; nil for one that only stands among the favorites.
public func rowIn(_ items: [TreeItem], _ id: String) -> (page: TreePage, section: TreeSection)? {
    for item in items {
        if let page = item.page, item.key == id, item.section.isTree { return (page, item.section) }
    }
    return nil
}

// The page and what shows of what is in it.
public func subtreeIn(_ items: [TreeItem], _ id: String) -> [String] {
    var pages: [TreePage] = []
    for item in items { if let page = item.page, item.key == page.id { pages.append(page) } }
    guard let at = pages.firstIndex(where: { $0.id == id }) else { return [] }
    var inside = [id]
    for page in pages[(at + 1)...] {
        if page.depth <= pages[at].depth { break }
        inside.append(page.id)
    }
    return inside
}

public struct Spot: Equatable, Sendable {
    public var y: Double
    public var height: Double
    public init(y: Double, height: Double) {
        self.y = y
        self.height = height
    }
}

public struct TreeDrop: Equatable, Sendable {
    public enum Edge: Equatable, Sendable { case top, bottom }
    // The row it goes into, or the item and edge the line is drawn at, as deep as it will stand.
    public enum Mark: Equatable, Sendable {
        case into(id: String)
        case line(key: String, edge: Edge, depth: Int)
    }
    // As `dropPage` takes it. Without a neighbour it goes last.
    public var parent: String?
    public var before: String?
    public var after: String?
    public var section: String
    public var mark: Mark
    public init(parent: String?, before: String? = nil, after: String? = nil, section: String, mark: Mark) {
        self.parent = parent
        self.before = before
        self.after = after
        self.section = section
        self.mark = mark
    }
}

// As much of a row's height at its top and its bottom is beside it; between, a page goes into it.
private let edge = 0.25

// `y`: where the finger is. `deeper`: how many levels it has moved to the right since it took the row.
// Nil: no place to go, or where it is already.
public func treeDrop(_ items: [TreeItem], _ spots: [String: Spot], id: String, y: Double, deeper: Int) -> TreeDrop? {
    guard let from = rowIn(items, id) else { return nil }
    // The lowest that begins above the finger. Of two at one place the later: it is drawn over the other.
    var over: Int?
    var highest = -Double.infinity
    for (i, item) in items.enumerated() {
        if let spot = spots[item.key], spot.y <= y, spot.y >= highest {
            over = i
            highest = spot.y
        }
    }
    guard let at = over, items[at].section.isTree else { return nil }
    let moving = subtreeIn(items, id)
    guard let drop = placeAt(items, spots, at, y, moving, wanted: from.page.depth + deeper) else { return nil }
    if drop.parent == nil && !items[at].section.canArrange { return nil }
    return isWhereItIs(items, from.page, from.section, drop) ? nil : drop
}

private func placeAt(_ items: [TreeItem], _ spots: [String: Spot], _ at: Int, _ y: Double, _ moving: [String], wanted: Int) -> TreeDrop? {
    let item = items[at]
    let section = item.section.id
    switch item.kind {
    case .jump: return nil
    case .heading, .empty:
        // The top of the section: before its first page, if it has one.
        for next in items[(at + 1)...] {
            if next.section.id != section { break }
            if let first = next.page { return moving.contains(first.id) ? nil : before(first, section) }
        }
        return TreeDrop(parent: nil, section: section, mark: .line(key: item.key, edge: .bottom, depth: 0))
    case .more(let depth):
        let last = pagesOf(items, section).last { $0.depth == depth && (spots[$0.id]?.y ?? .infinity) <= y }
        guard let last, !moving.contains(last.id) else { return nil }
        return TreeDrop(parent: last.parent, after: last.id, section: section, mark: .line(key: item.key, edge: .bottom, depth: last.depth))
    case .page(let page):
        guard !moving.contains(page.id), let spot = spots[item.key] else { return nil }
        let part = (y - spot.y) / spot.height
        if part < edge { return before(page, section) }
        if part < 1 - edge { return TreeDrop(parent: page.id, section: section, mark: .into(id: page.id)) }
        return below(items, page, section, moving, wanted)
    }
}

private func before(_ page: TreePage, _ section: String) -> TreeDrop {
    TreeDrop(parent: page.parent, before: page.id, section: section, mark: .line(key: page.id, edge: .top, depth: page.depth))
}

// Under a row: its first page when they show; else beside it, or beside one it is the last of, as far to the
// left as the finger is.
private func below(_ items: [TreeItem], _ page: TreePage, _ section: String, _ moving: [String], _ wanted: Int) -> TreeDrop? {
    let pages = pagesOf(items, section).filter { !moving.contains($0.id) }
    guard let at = pages.firstIndex(where: { $0.id == page.id }) else { return nil }
    let next = at + 1 < pages.count ? pages[at + 1] : nil
    if let next, next.depth > page.depth {
        return TreeDrop(parent: page.id, before: next.id, section: section, mark: .line(key: page.id, edge: .bottom, depth: next.depth))
    }
    let depth = max(next?.depth ?? 0, wanted)
    var anchor = page
    var j = at
    while j >= 0 && anchor.depth > depth {
        if pages[j].depth < anchor.depth { anchor = pages[j] }
        j -= 1
    }
    return TreeDrop(parent: anchor.parent, after: anchor.id, section: section, mark: .line(key: page.id, edge: .bottom, depth: anchor.depth))
}

private func pagesOf(_ items: [TreeItem], _ section: String) -> [TreePage] {
    var pages: [TreePage] = []
    for item in items { if item.section.id == section, let page = item.page { pages.append(page) } }
    return pages
}

private func isWhereItIs(_ items: [TreeItem], _ page: TreePage, _ section: TreeSection, _ drop: TreeDrop) -> Bool {
    if drop.section != section.id || drop.parent != page.parent { return false }
    let siblings = pagesOf(items, section.id).filter { $0.parent == page.parent }.map { $0.id }
    guard let at = siblings.firstIndex(of: page.id) else { return false }
    if let before = drop.before { return at + 1 < siblings.count && siblings[at + 1] == before }
    if let after = drop.after { return at > 0 && siblings[at - 1] == after }
    return at == siblings.count - 1
}
