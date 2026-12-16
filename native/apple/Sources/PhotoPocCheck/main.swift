// Calls the Rust core from Swift without a window: opens a photo and simulates dragging the
// exposure slider. Used by CI on a macOS runner and for quick measurements.
import Foundation
import PeFfi

let args = CommandLine.arguments
guard args.count >= 2 else {
    print("usage: PhotoPocCheck <photo> [max-size]")
    exit(2)
}
let maxSize = args.count >= 3 ? UInt32(args[2]) ?? 2560 : 2560

print("LibRaw \(librawVersion())")
let editor = Editor()
if let problem = editor.gpuProblem() {
    print("GPU not used: \(problem)")
}

do {
    let s = try editor.open(path: args[1], maxSize: maxSize)
    print("opened \(s.camera.isEmpty ? "photo" : s.camera): \(s.width) × \(s.height), RAW: \(s.isRaw), decode \(String(format: "%.0f", s.decodeMs)) ms")
    print("preview \(s.previewWidth) × \(s.previewHeight) on \(s.renderer)")

    var swiftTimes: [Double] = []
    var rustTimes: [Double] = []
    var previousMean = -1.0
    let steps = 20
    for i in 0..<steps {
        let ev = -1.0 + 2.0 * Double(i) / Double(steps - 1)
        let adjustments = Adjustments(
            temperature: 0, tint: 0, exposure: ev, contrast: 20, highlights: -40,
            shadows: 30, whites: 0, blacks: 0, vibrance: 20, saturation: 0)
        let start = DispatchTime.now()
        let frame = try editor.render(adjustments: adjustments)
        let ms = Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1e6
        guard frame.rgba.count == Int(frame.width) * Int(frame.height) * 4 else {
            print("error: frame has \(frame.rgba.count) bytes")
            exit(1)
        }
        // Brighter exposure must give a brighter picture.
        let mean = frame.rgba.withUnsafeBytes { raw -> Double in
            let bytes = raw.bindMemory(to: UInt8.self)
            var sum = 0
            var count = 0
            var j = 0
            while j < bytes.count { sum += Int(bytes[j]); count += 1; j += 97 }
            return Double(sum) / Double(count)
        }
        if mean <= previousMean {
            print("error: exposure \(ev) is not brighter than the previous step")
            exit(1)
        }
        previousMean = mean
        swiftTimes.append(ms)
        rustTimes.append(frame.totalMs)
    }
    let rest = swiftTimes.dropFirst()
    let avg = rest.reduce(0, +) / Double(rest.count)
    let rustAvg = rustTimes.dropFirst().reduce(0, +) / Double(rest.count)
    print(String(format: "slider step from Swift: first %.1f ms, then average %.1f ms (in Rust %.1f ms), worst %.1f ms", swiftTimes[0], avg, rustAvg, rest.max() ?? 0))
    print("Swift → Rust check passed")
} catch {
    print("error: \(error)")
    exit(1)
}
