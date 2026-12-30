import LydieContracts

// Which of the system's symbols stands for what a contract names.
extension LydieViewType {
    var symbol: String {
        switch self {
        case .table: "tablecells"
        case .board: "rectangle.split.3x1"
        case .list, .unknown: "list.bullet"
        case .calendar: "calendar"
        case .chart: "chart.bar"
        }
    }
}

extension LydiePropertyType {
    var symbol: String {
        switch self {
        case .title: "textformat"
        case .text, .unknown: "text.alignleft"
        case .number: "number"
        case .select: "chevron.down.circle"
        case .multiSelect: "tag"
        case .status: "circle.lefthalf.filled"
        case .date: "calendar"
        case .checkbox: "checkmark.square"
        case .url: "link"
        case .email: "envelope"
        case .phone: "phone"
        case .person: "person"
        case .files: "paperclip"
        case .relation: "arrow.up.right"
        case .rollup: "magnifyingglass"
        case .formula: "function"
        case .uniqueId: "list.number"
        case .createdTime, .updatedTime: "clock"
        case .createdBy, .updatedBy: "person.crop.circle"
        case .button: "bolt"
        }
    }
}
