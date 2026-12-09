import AVKit
import SwiftUI

/// The system video player: scrubbing, AirPlay, picture-in-picture and full screen come with it.
struct PlayerView: UIViewControllerRepresentable {
    let player: AVPlayer

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = player
        controller.delegate = context.coordinator
        controller.allowsPictureInPicturePlayback = true
        controller.canStartPictureInPictureAutomaticallyFromInline = true
        controller.updatesNowPlayingInfoCenter = true
        controller.videoGravity = .resizeAspect
        controller.view.backgroundColor = UIColor(Theme.ink)
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if controller.player !== player { controller.player = player }
    }

    final class Coordinator: NSObject, AVPlayerViewControllerDelegate {
        /// The system pauses a video when it leaves full screen. Carry on playing inline
        /// instead, so closing full screen does not look like the video stopped.
        func playerViewController(
            _ playerViewController: AVPlayerViewController,
            willEndFullScreenPresentationWithAnimationCoordinator coordinator: any UIViewControllerTransitionCoordinator
        ) {
            let wasPlaying = playerViewController.player?.timeControlStatus != .paused
            coordinator.animate(alongsideTransition: nil) { context in
                if wasPlaying, !context.isCancelled { playerViewController.player?.play() }
            }
        }
    }
}
