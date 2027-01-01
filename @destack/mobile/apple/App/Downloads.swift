import UIKit
import WebKit
import os

/// The downloads of a page, each offered to the person's apps and folders.
@MainActor
final class Downloads: NSObject, WKDownloadDelegate {
    /// The page that shows the share sheet.
    private weak var page: UIViewController?

    /// The log of the downloads.
    private let log = Logger(subsystem: "app.destack.mobile", category: "downloads")

    /// The file of each download in progress.
    private var files: [ObjectIdentifier: URL] = [:]

    /// Save the downloads of a page.
    init(page: UIViewController) {
        self.page = page
    }

    /// Save a download in a new temporary directory, under the sent file name.
    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String
    ) async -> URL? {
        // create the directory
        let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
        do {
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true)
        } catch {
            show(error)

            return nil
        }

        // remember the file until the download ends
        let file = directory.appending(path: suggestedFilename)
        files[ObjectIdentifier(download)] = file

        return file
    }

    /// Offer the file to the person's apps and folders.
    func downloadDidFinish(_ download: WKDownload) {
        guard let page, let file = files.removeValue(forKey: ObjectIdentifier(download)) else {
            return
        }

        // remove the file once the person closes the sheet
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { [weak self] activity, isCompleted, _, _ in
            if isCompleted || activity == nil {
                self?.remove(file)
            }
        }

        // show the sheet, on an iPad from the middle of the page
        sheet.popoverPresentationController?.sourceView = page.view
        sheet.popoverPresentationController?.sourceRect = CGRect(
            x: page.view.bounds.midX, y: page.view.bounds.midY, width: 0, height: 0)
        page.present(sheet, animated: true)
    }

    /// Show a download that failed.
    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        if let file = files.removeValue(forKey: ObjectIdentifier(download)) {
            remove(file)
        }
        show(error)
    }

    /// Remove a file and the directory around the file.
    private func remove(_ file: URL) {
        do {
            try FileManager.default.removeItem(at: file.deletingLastPathComponent())
        } catch {
            log.error("cannot remove a download: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// Show a failure over the page.
    private func show(_ error: any Error) {
        let alert = UIAlertController(
            title: nil, message: error.localizedDescription, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "OK"), style: .cancel))
        page?.present(alert, animated: true)
    }
}
