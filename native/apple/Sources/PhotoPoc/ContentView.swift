import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @EnvironmentObject private var model: EditorModel

    var body: some View {
        HStack(spacing: 0) {
            ZStack {
                Color(white: 0.12)
                if let image = model.image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .interpolation(.high)
                        .scaledToFit()
                        .padding(12)
                } else {
                    Text(model.busy ? "Opening…" : "No photo")
                        .foregroundStyle(.secondary)
                }
            }
            .onDrop(of: [.fileURL], isTargeted: nil) { providers in
                guard let provider = providers.first else { return false }
                _ = provider.loadObject(ofClass: URL.self) { url, _ in
                    if let url { Task { @MainActor in model.open(url: url) } }
                }
                return true
            }

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack {
                        Button("Open…", action: openPanel).keyboardShortcut("o")
                        Button("Reset", action: model.reset)
                    }
                    group("White balance") {
                        slider("Temperature", $model.temperature, -100...100)
                        slider("Tint", $model.tint, -100...100)
                    }
                    group("Light") {
                        slider("Exposure", $model.exposure, -5...5, format: "%+.2f")
                        slider("Contrast", $model.contrast, -100...100)
                        slider("Highlights", $model.highlights, -100...100)
                        slider("Shadows", $model.shadows, -100...100)
                        slider("Whites", $model.whites, -100...100)
                        slider("Blacks", $model.blacks, -100...100)
                    }
                    group("Colour") {
                        slider("Vibrance", $model.vibrance, -100...100)
                        slider("Saturation", $model.saturation, -100...100)
                    }
                    Text(model.status).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                    Text(model.timing).font(.caption.monospacedDigit()).foregroundStyle(.secondary).textSelection(.enabled)
                }
                .padding(16)
            }
            .frame(width: 300)
        }
    }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline)
            content()
        }
    }

    private func slider(_ label: String, _ value: Binding<Double>, _ range: ClosedRange<Double>, format: String = "%+.0f") -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(label)
                Spacer()
                Text(String(format: format, value.wrappedValue)).monospacedDigit().foregroundStyle(.secondary)
            }
            .font(.callout)
            Slider(value: value, in: range)
                // Double-click resets the slider, as in the web app.
                .onTapGesture(count: 2) { value.wrappedValue = 0 }
        }
    }

    private func openPanel() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.allowedContentTypes = [.image, .rawImage]
        if panel.runModal() == .OK, let url = panel.url {
            model.open(url: url)
        }
    }
}
