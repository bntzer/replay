import SwiftUI
import UIKit

/// Pages sideways through items, one to a screen, asking for the ones either side as they are needed.
///
/// A page view controller rather than a SwiftUI pager because a month can hold thousands of
/// items, and the list either side keeps changing as neighbouring months load.
struct ViewerPager<Content: View>: UIViewControllerRepresentable {
    let current: ViewerPage
    /// The page before (-1) or after (+1) any other, or nil when there is none yet.
    let neighbor: (ViewerPage, Int) -> ViewerPage?
    @ViewBuilder let content: (Item) -> Content
    /// Called when a swipe settles on another page.
    let onShow: (ViewerPage) -> Void
    /// Swiping to another page is off, as while a box is being drawn on this one.
    var locked = false

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIPageViewController {
        let controller = UIPageViewController(
            transitionStyle: .scroll,
            navigationOrientation: .horizontal,
            options: [.interPageSpacing: 20]
        )
        controller.view.backgroundColor = UIColor(Theme.ink)
        controller.dataSource = locked ? nil : context.coordinator
        controller.delegate = context.coordinator
        context.coordinator.sync(controller)
        return controller
    }

    func updateUIViewController(_ controller: UIPageViewController, context: Context) {
        context.coordinator.parent = self
        let source: UIPageViewControllerDataSource? = locked ? nil : context.coordinator
        if (controller.dataSource == nil) != (source == nil) { controller.dataSource = source }
        context.coordinator.sync(controller)
    }

    final class Host: UIHostingController<AnyView> {
        var page: ViewerPage

        init(page: ViewerPage, rootView: AnyView) {
            self.page = page
            super.init(rootView: rootView)
            view.backgroundColor = UIColor(Theme.ink)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("Not built from a storyboard") }
    }

    @MainActor
    final class Coordinator: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
        var parent: ViewerPager
        /// What the pager was last told lies either side of each page, by "item|direction".
        private var told: [String: String] = [:]
        private var swiping = false
        private var syncWhenSettled = false

        init(_ parent: ViewerPager) {
            self.parent = parent
        }

        private func host(_ page: ViewerPage) -> Host {
            Host(page: page, rootView: AnyView(parent.content(page.item)))
        }

        /// Brings the pager into line with what SwiftUI says is showing. `settled` is for the
        /// call made after a swipe, when SwiftUI may not have heard about the new page yet.
        func sync(_ controller: UIPageViewController, settled: Bool = false) {
            // Changing pages under a finger would cancel the swipe.
            guard !swiping else {
                syncWhenSettled = true
                return
            }
            let shown = controller.viewControllers?.first as? Host
            if let shown, shown.page.item.id == parent.current.item.id {
                if shown.page != parent.current {
                    shown.page = parent.current
                    shown.rootView = AnyView(parent.content(parent.current.item))
                }
                // The pager remembers its neighbours. When they are no longer who it was told,
                // because a month loaded or something was deleted, showing the same page again makes it ask afresh.
                let stale = [-1, 1].contains { direction in
                    guard let was = told[key(shown.page, direction)] else { return false }
                    return was != (parent.neighbor(shown.page, direction)?.item.id ?? "")
                }
                if stale {
                    told = [:]
                    controller.setViewControllers([shown], direction: .forward, animated: false)
                }
            } else if !settled {
                told = [:]
                controller.setViewControllers([host(parent.current)], direction: .forward, animated: false)
            }
        }

        private func key(_ page: ViewerPage, _ direction: Int) -> String { "\(page.item.id)|\(direction)" }

        private func neighbor(of viewController: UIViewController, _ direction: Int) -> UIViewController? {
            guard let page = (viewController as? Host)?.page else { return nil }
            let found = parent.neighbor(page, direction)
            if told.count > 200 { told = [:] }
            told[key(page, direction)] = found?.item.id ?? ""
            return found.map(host)
        }

        func pageViewController(_ controller: UIPageViewController, viewControllerBefore viewController: UIViewController) -> UIViewController? {
            neighbor(of: viewController, -1)
        }

        func pageViewController(_ controller: UIPageViewController, viewControllerAfter viewController: UIViewController) -> UIViewController? {
            neighbor(of: viewController, 1)
        }

        func pageViewController(_ controller: UIPageViewController, willTransitionTo pendingViewControllers: [UIViewController]) {
            swiping = true
        }

        func pageViewController(
            _ controller: UIPageViewController,
            didFinishAnimating finished: Bool,
            previousViewControllers: [UIViewController],
            transitionCompleted completed: Bool
        ) {
            swiping = false
            if completed, let shown = controller.viewControllers?.first as? Host {
                parent.onShow(shown.page)
            }
            if syncWhenSettled {
                syncWhenSettled = false
                // After SwiftUI has taken in the new page, or this would put the old one back.
                DispatchQueue.main.async { [weak self, weak controller] in
                    if let self, let controller { self.sync(controller, settled: true) }
                }
            }
        }
    }
}
