import LydieContracts
import SwiftUI

// A page: its head and what stands under it. The head's contract and the editor come next (AGENTS.md).
struct PageScreen: View {
    let id: String
    let isNew: Bool

    var body: some View { Unbuilt("page:\(id)").navigationBarTitleDisplayMode(.inline) }
}
