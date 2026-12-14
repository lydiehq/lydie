// lydie-ocr: reads the text in an image or a PDF with Apple's Vision framework, on this Mac.
//
//   lydie-ocr probe          exit 0 when this macOS can recognise text (15 or later)
//   lydie-ocr image < bytes  one page
//   lydie-ocr pdf   < bytes  every page: the text it carries, or recognised from its picture
//
// Writes one JSON object per line: {"type":"page",…} as each page is done, then {"type":"done"}.
// A process of its own so the app can stop it: Vision has hung on some systems.
import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import Vision

// The longest side a page is recognised at. Larger pictures cost time and memory, not accuracy.
let maxPixels = 3000
// A PDF page with at least this much text of its own is not recognised from its picture.
let enoughText = 20
let maxPdfPages = 1000

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object),
    let line = String(data: data, encoding: .utf8)
  else { return }
  print(line)
  fflush(stdout)
}

func fail(_ message: String) -> Never {
  emit(["type": "error", "message": message])
  exit(1)
}

// Lines in reading order, each with its box as fractions of the page from the top left.
@available(macOS 15.0, *)
func recognise(_ image: CGImage) async throws -> [[String: Any]] {
  var request = RecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  request.automaticallyDetectsLanguage = true
  let observations = try await request.perform(on: image)
  var lines: [[String: Any]] = []
  for observation in observations {
    guard let best = observation.topCandidates(1).first else { continue }
    let box = observation.boundingBox.cgRect
    lines.append([
      "text": best.string,
      "box": [
        round4(box.minX), round4(1 - box.maxY), round4(box.width), round4(box.height),
      ],
      "confidence": round4(CGFloat(best.confidence)),
    ])
  }
  return lines
}

func round4(_ value: CGFloat) -> Double {
  (Double(value) * 10000).rounded() / 10000
}

func textOf(_ lines: [[String: Any]]) -> String {
  lines.compactMap { $0["text"] as? String }.joined(separator: "\n")
}

// The picture upright (EXIF orientation applied) and no larger than `maxPixels`.
func decodeImage(_ data: Data) -> CGImage? {
  guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: maxPixels,
  ]
  return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
}

func render(_ page: PDFPage) -> CGImage? {
  let bounds = page.bounds(for: .mediaBox)
  let rotated = page.rotation % 180 != 0
  let width = rotated ? bounds.height : bounds.width
  let height = rotated ? bounds.width : bounds.height
  guard width > 0, height > 0 else { return nil }
  // 200 dpi of a 72 dpi page, within the cap.
  let scale = min(200.0 / 72.0, CGFloat(maxPixels) / max(width, height))
  let size = NSSize(width: (width * scale).rounded(), height: (height * scale).rounded())
  let image = page.thumbnail(of: size, for: .mediaBox)
  return image.cgImage(forProposedRect: nil, context: nil, hints: nil)
}

@available(macOS 15.0, *)
func readImage(_ data: Data) async {
  guard let image = decodeImage(data) else { fail("Not an image this Mac can read") }
  do {
    let lines = try await recognise(image)
    emit(["type": "page", "page": 1, "source": "ocr", "text": textOf(lines), "lines": lines])
    emit(["type": "done", "pages": 1])
  } catch {
    fail(error.localizedDescription)
  }
}

@available(macOS 15.0, *)
func readPdf(_ data: Data) async {
  guard let document = PDFDocument(data: data) else { fail("Not a PDF") }
  if document.isLocked { fail("The PDF needs a password") }
  let count = min(document.pageCount, maxPdfPages)
  for index in 0..<count {
    guard let page = document.page(at: index) else { continue }
    let own = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if own.count >= enoughText {
      emit(["type": "page", "page": index + 1, "source": "text-layer", "text": own])
      continue
    }
    guard let image = render(page) else { continue }
    do {
      let lines = try await recognise(image)
      emit([
        "type": "page", "page": index + 1, "source": "ocr", "text": textOf(lines),
        "lines": lines,
      ])
    } catch {
      fail(error.localizedDescription)
    }
  }
  emit(["type": "done", "pages": count])
}

@main
struct LydieOcr {
  static func main() async {
    let mode = CommandLine.arguments.dropFirst().first ?? ""
    if #available(macOS 15.0, *) {
      if mode == "probe" {
        emit(["type": "ready"])
        return
      }
      let input = FileHandle.standardInput.readDataToEndOfFile()
      switch mode {
      case "image": await readImage(input)
      case "pdf": await readPdf(input)
      default: fail("Usage: lydie-ocr probe | image | pdf")
      }
    } else {
      if mode == "probe" { exit(2) }
      fail("Text recognition needs macOS 15 or later")
    }
  }
}
