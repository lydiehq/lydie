import LydieContracts
import SwiftUI

// What the sheets over a page and a collection are made of: something to pick, a heading, a control in a row.
struct PickRow: View {
    let id: String
    let label: String
    var symbol: String?
    // An option, drawn as a chip.
    var color: LydieColor?
    var isSelected = false
    var isDestructive = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Row.gap) {
                if let symbol { RowSymbol(name: symbol) }
                if let color {
                    Text(label).font(.callout).foregroundStyle(color.letters).padding(.horizontal, 8).padding(.vertical, 2).background(color.fill, in: .rect(cornerRadius: WebTheme.Radius.md))
                } else {
                    Text(label).font(.body).foregroundStyle(isDestructive ? Ink.danger : Ink.text)
                }
                Spacer(minLength: 0)
                if isSelected { Image(systemName: "checkmark").font(.callout.weight(.semibold)).foregroundStyle(Ink.text) }
            }
            .multilineTextAlignment(.leading).padding(.vertical, 6)
        }
        .buttonStyle(RowStyle()).listed()
        .accessibilityLabel(label).accessibilityAddTraits(isSelected ? .isSelected : []).accessibilityIdentifier(id)
    }
}

struct RowSymbol: View {
    let name: String
    @ScaledMetric(relativeTo: .body) private var width = 24

    var body: some View { Image(systemName: name).font(.body).foregroundStyle(Ink.secondary).frame(width: width).accessibilityHidden(true) }
}

struct PickHeading: View {
    let text: String

    var body: some View {
        Text(text).font(.subheadline.weight(.medium)).foregroundStyle(Ink.secondary).padding(.horizontal, Row.pad).padding(.top, 14).padding(.bottom, 2).listed()
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    // A Toggle, a Picker or a field, where a row to press would stand.
    func controlRow() -> some View {
        font(.body).foregroundStyle(Ink.text).padding(.horizontal, Row.pad).padding(.vertical, 4).frame(maxWidth: .infinity, minHeight: Row.height, alignment: .leading).listed()
    }
}

// A sheet's screen in a recording, which goes on after the sheet would have closed.
struct ClosingHost<Content: View>: View {
    @ViewBuilder let content: (@escaping () -> Void) -> Content
    @State private var closed = 0

    var body: some View {
        content { closed += 1 }
            .overlay(alignment: .bottomLeading) { Text("\(closed)").font(.caption2).opacity(0.02).accessibilityIdentifier("closed") }
    }
}
