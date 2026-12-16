import CoreGraphics
import Foundation
import PeFfi

/// Holds the Rust editor and the slider values, and turns rendered frames into images.
/// Renders run on a background queue; while one runs, slider changes are coalesced into a single
/// follow-up render, so dragging never queues up stale frames.
@MainActor
final class EditorModel: ObservableObject {
    @Published var image: CGImage?
    @Published var status = "Open a RAW, JPEG, PNG or TIFF photo."
    @Published var timing = ""
    @Published var busy = false

    @Published var temperature = 0.0 { didSet { requestRender() } }
    @Published var tint = 0.0 { didSet { requestRender() } }
    @Published var exposure = 0.0 { didSet { requestRender() } }
    @Published var contrast = 0.0 { didSet { requestRender() } }
    @Published var highlights = 0.0 { didSet { requestRender() } }
    @Published var shadows = 0.0 { didSet { requestRender() } }
    @Published var whites = 0.0 { didSet { requestRender() } }
    @Published var blacks = 0.0 { didSet { requestRender() } }
    @Published var vibrance = 0.0 { didSet { requestRender() } }
    @Published var saturation = 0.0 { didSet { requestRender() } }

    private let editor = Editor()
    private let queue = DispatchQueue(label: "render", qos: .userInitiated)
    private var photoOpen = false
    private var rendering = false
    private var pending = false
    private var suspendRenders = false
    private var lastFrameAt: DispatchTime?

    init() {
        if let problem = editor.gpuProblem() {
            status = "GPU not available, using the CPU renderer: \(problem)"
        }
    }

    var adjustments: Adjustments {
        Adjustments(
            temperature: temperature, tint: tint, exposure: exposure, contrast: contrast,
            highlights: highlights, shadows: shadows, whites: whites, blacks: blacks,
            vibrance: vibrance, saturation: saturation)
    }

    func reset() {
        suspendRenders = true
        temperature = 0; tint = 0; exposure = 0; contrast = 0; highlights = 0
        shadows = 0; whites = 0; blacks = 0; vibrance = 0; saturation = 0
        suspendRenders = false
        requestRender()
    }

    func open(url: URL) {
        busy = true
        status = "Opening \(url.lastPathComponent)…"
        let editor = self.editor
        queue.async {
            let result = Result { try editor.open(path: url.path, maxSize: 2560) }
            Task { @MainActor in
                self.busy = false
                switch result {
                case .success(let s):
                    self.photoOpen = true
                    let camera = s.camera.isEmpty ? "" : "\(s.camera), "
                    self.status = "\(url.lastPathComponent): \(camera)\(s.width) × \(s.height), decoded in \(Int(s.decodeMs)) ms. Preview \(s.previewWidth) × \(s.previewHeight) on \(s.renderer)."
                    self.requestRender()
                case .failure(let error):
                    self.status = "\(error)"
                }
            }
        }
    }

    func requestRender() {
        guard photoOpen, !suspendRenders else { return }
        if rendering {
            pending = true
            return
        }
        rendering = true
        let adjustments = self.adjustments
        let editor = self.editor
        let started = DispatchTime.now()
        queue.async {
            let result = Result { try editor.render(adjustments: adjustments) }
            let image = (try? result.get()).flatMap(EditorModel.makeImage)
            let ms = Double(DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1e6
            Task { @MainActor in
                self.rendering = false
                switch result {
                case .success(let frame):
                    self.image = image
                    let now = DispatchTime.now()
                    var fps = ""
                    if let last = self.lastFrameAt {
                        let gap = Double(now.uptimeNanoseconds - last.uptimeNanoseconds) / 1e6
                        if gap < 1000 { fps = String(format: " · %.0f frames/s while dragging", 1000 / gap) }
                    }
                    self.lastFrameAt = now
                    self.timing = String(format: "Frame %.1f ms: GPU %.1f, read-back %.1f, Rust total %.1f, Swift image %.1f%@", ms, frame.computeMs, frame.readbackMs, frame.totalMs, ms - frame.totalMs, fps)
                case .failure(let error):
                    self.status = "\(error)"
                }
                if self.pending {
                    self.pending = false
                    self.requestRender()
                }
            }
        }
    }

    /// RGBA8 sRGB pixels → CGImage (no copy beyond the Data the bindings already made).
    nonisolated static func makeImage(_ frame: RenderedFrame) -> CGImage? {
        guard let provider = CGDataProvider(data: frame.rgba as CFData),
              let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return CGImage(
            width: Int(frame.width), height: Int(frame.height),
            bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: Int(frame.width) * 4,
            space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
            provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }
}
