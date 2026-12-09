import AVFoundation
import SwiftUI
import UIKit

/// A photo, full screen: pinch or double-tap to zoom, and press and hold a Live Photo to see it move.
struct PhotoPage: View {
    let item: Item
    @Environment(LibraryModel.self) private var library
    @Environment(ViewerState.self) private var state

    @State private var image: UIImage?
    @State private var isSharp = false
    @State private var failed = false
    @State private var motion: LiveMotion?
    @State private var moving = false

    private var isCurrent: Bool { state.itemID == item.id }

    var body: some View {
        ZStack {
            ZoomablePhoto(
                image: image,
                aspect: item.aspectRatio,
                // The motion is shown at the photo's natural size, and the boxes round faces fit the photo
                // as it is fitted to the screen, so zooming is put away for both.
                zoomLocked: moving || (isCurrent && (state.facesShown || state.drawing)),
                onTap: { withAnimation(.easeInOut(duration: 0.2)) { state.barsHidden.toggle() } },
                onPress: item.isLive ? { pressed in pressed ? startMotion() : stopMotion() } : nil
            )
            .accessibilityElement()
            .accessibilityLabel(item.caption.isEmpty ? item.accessibilityLabel : item.caption)
            .accessibilityAddTraits(.isImage)

            if let motion, moving {
                LiveMotionView(player: motion.player)
                    .aspectRatio(item.aspectRatio, contentMode: .fit)
                    .allowsHitTesting(false)
                    .transition(.opacity)
            }

            if image == nil {
                if failed {
                    Text("This photo could not be loaded. Check your connection.")
                        .font(.brand(.subheadline))
                        .foregroundStyle(Theme.paper.opacity(0.6))
                        .multilineTextAlignment(.center)
                        .padding(32)
                } else {
                    ProgressView().controlSize(.large)
                }
            }
        }
        .ignoresSafeArea()
        .overlay {
            if isCurrent, image != nil, state.facesShown || state.drawing {
                FaceLayer(
                    aspect: item.aspectRatio,
                    faces: state.drawing ? [] : state.faces,
                    people: library.people,
                    drawing: state.drawing,
                    onFace: { state.faceSheet = $0 },
                    onBox: { state.mark = MarkRequest(item: item, box: $0) }
                )
                .ignoresSafeArea()
            }
        }
        .overlay(alignment: .topLeading) {
            if item.isLive, !state.barsHidden {
                liveBadge.padding(.top, ViewerMetrics.topBarHeight + 8).padding(.leading, 12)
            }
        }
        .task(id: library.mediaSession?.token) { await load() }
        .onChange(of: isCurrent) {
            if !isCurrent { stopMotion() }
        }
        .onDisappear { stopMotion() }
    }

    private var liveBadge: some View {
        Button {
            moving ? stopMotion() : startMotion()
        } label: {
            Label("LIVE", systemImage: "livephoto")
                .osd(11)
                .padding(.vertical, 4)
                .padding(.horizontal, 8)
                .foregroundStyle(Theme.ink)
                .sticker(cornerRadius: 3, fill: moving ? Theme.paper : Theme.label, shadow: 1.5)
        }
        .accessibilityLabel(moving ? "Stop the Live Photo" : "Play the Live Photo")
    }

    /// The thumbnail is almost always on the phone already, and fills in until the full picture arrives.
    private func load() async {
        guard !isSharp else { return }
        let store = ImageStore.shared
        if let sharp = store.cachedScreen(libraryID: library.libraryID, itemID: item.id) {
            image = sharp
            isSharp = true
            return
        }
        guard let session = library.mediaSession else { return }
        if image == nil {
            image = await store.thumbnail(
                libraryID: library.libraryID,
                itemID: item.id,
                url: session.thumbURL(itemID: item.id)
            )
        }
        if let sharp = await store.screen(
            libraryID: library.libraryID,
            itemID: item.id,
            url: session.screenURL(itemID: item.id)
        ) {
            image = sharp
            isSharp = true
            failed = false
        } else if !Task.isCancelled {
            failed = image == nil
        }
    }

    private func startMotion() {
        guard item.isLive, let session = library.mediaSession else { return }
        let motion = self.motion ?? LiveMotion(url: session.liveURL(itemID: item.id)) {
            withAnimation(.easeOut(duration: 0.15)) { moving = false }
        }
        self.motion = motion
        motion.play()
        withAnimation(.easeIn(duration: 0.15)) { moving = true }
    }

    private func stopMotion() {
        guard moving || motion != nil else { return }
        motion?.pause()
        withAnimation(.easeOut(duration: 0.15)) { moving = false }
    }
}

/// Plays the moving part of a Live Photo, once through, with its sound.
@MainActor
final class LiveMotion {
    let player: AVPlayer
    private var ended: NSObjectProtocol?

    init(url: URL, onEnd: @escaping @MainActor () -> Void) {
        player = AVPlayer(url: url)
        player.actionAtItemEnd = .pause
        ended = NotificationCenter.default.addObserver(
            forName: AVPlayerItem.didPlayToEndTimeNotification,
            object: player.currentItem,
            queue: .main
        ) { _ in
            MainActor.assumeIsolated { onEnd() }
        }
    }

    deinit {
        if let ended { NotificationCenter.default.removeObserver(ended) }
    }

    func play() {
        // Heard even with the phone on silent, as a press on a Live Photo in Photos is.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        player.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero)
        player.play()
    }

    func pause() {
        player.pause()
    }
}

struct LiveMotionView: UIViewRepresentable {
    let player: AVPlayer

    final class LayerView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }

    func makeUIView(context: Context) -> LayerView {
        let view = LayerView()
        view.playerLayer.videoGravity = .resizeAspect
        view.playerLayer.player = player
        view.backgroundColor = .clear
        return view
    }

    func updateUIView(_ view: LayerView, context: Context) {
        if view.playerLayer.player !== player { view.playerLayer.player = player }
    }
}

/// A picture that can be pinched and dragged about. At rest it is fitted to the screen.
struct ZoomablePhoto: UIViewRepresentable {
    let image: UIImage?
    /// Width over height, known before the picture has loaded.
    let aspect: Double
    var zoomLocked = false
    let onTap: () -> Void
    /// Told when a long press starts (true) and ends (false). Nil when a press does nothing.
    let onPress: ((Bool) -> Void)?

    func makeUIView(context: Context) -> ZoomView {
        let view = ZoomView()
        update(view)
        return view
    }

    func updateUIView(_ view: ZoomView, context: Context) {
        update(view)
    }

    private func update(_ view: ZoomView) {
        view.onTap = onTap
        view.onPress = onPress
        view.press.isEnabled = onPress != nil
        view.aspect = aspect.isFinite && aspect > 0 ? aspect : 1
        if view.imageView.image !== image { view.imageView.image = image }
        if zoomLocked, view.zoomScale != 1 { view.setZoomScale(1, animated: true) }
        view.maximumZoomScale = zoomLocked ? 1 : ZoomView.maximumZoom
    }

    final class ZoomView: UIScrollView, UIScrollViewDelegate {
        static let maximumZoom: CGFloat = 5

        let imageView = UIImageView()
        let press = UILongPressGestureRecognizer()
        var onTap: (() -> Void)?
        var onPress: ((Bool) -> Void)?
        var aspect: Double = 1 {
            didSet { if aspect != oldValue { fittedFor = .zero; setNeedsLayout() } }
        }

        /// The size the picture was last fitted to.
        private var fittedFor = CGSize.zero

        override init(frame: CGRect) {
            super.init(frame: frame)
            delegate = self
            minimumZoomScale = 1
            maximumZoomScale = Self.maximumZoom
            showsVerticalScrollIndicator = false
            showsHorizontalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            decelerationRate = .fast
            backgroundColor = UIColor(Theme.ink)
            imageView.contentMode = .scaleAspectFit
            imageView.clipsToBounds = true
            addSubview(imageView)

            let double = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
            double.numberOfTapsRequired = 2
            addGestureRecognizer(double)
            let single = UITapGestureRecognizer(target: self, action: #selector(tapped))
            single.require(toFail: double)
            addGestureRecognizer(single)
            press.minimumPressDuration = 0.25
            press.addTarget(self, action: #selector(pressed))
            addGestureRecognizer(press)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("Not built from a storyboard") }

        override func layoutSubviews() {
            super.layoutSubviews()
            // A new size, as after turning the phone, starts again from the fitted picture.
            if bounds.size != fittedFor, bounds.width > 0, bounds.height > 0 {
                fittedFor = bounds.size
                zoomScale = 1
                let fitted = bounds.width / bounds.height > aspect
                    ? CGSize(width: bounds.height * aspect, height: bounds.height)
                    : CGSize(width: bounds.width, height: bounds.width / aspect)
                imageView.bounds = CGRect(origin: .zero, size: fitted)
                contentSize = fitted
            }
            centre()
        }

        /// Keeps a picture smaller than the screen in the middle of it.
        private func centre() {
            imageView.center = CGPoint(
                x: max(contentSize.width, bounds.width) / 2,
                y: max(contentSize.height, bounds.height) / 2
            )
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }

        func scrollViewDidZoom(_ scrollView: UIScrollView) {
            centre()
        }

        @objc private func tapped() {
            onTap?()
        }

        @objc private func doubleTapped(_ gesture: UITapGestureRecognizer) {
            guard maximumZoomScale > 1 else { return }
            if zoomScale > 1 {
                setZoomScale(1, animated: true)
                return
            }
            // Zooms in on where the tap was.
            let point = gesture.location(in: imageView)
            let scale: CGFloat = 2.5
            let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }

        @objc private func pressed(_ gesture: UILongPressGestureRecognizer) {
            switch gesture.state {
            case .began: onPress?(true)
            case .ended, .cancelled, .failed: onPress?(false)
            default: break
            }
        }
    }
}
