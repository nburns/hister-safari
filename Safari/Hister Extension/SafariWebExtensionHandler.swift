//
//  SafariWebExtensionHandler.swift
//  Hister Extension
//
//  Created by Nick Burns on 8/24/26.
//

import Foundation
import SafariServices

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem

        let message: Any?
        if #available(iOS 15.0, macOS 11.0, *) {
            message = request?.userInfo?[SFExtensionMessageKey]
        } else {
            message = request?.userInfo?["message"]
        }

        // Never log native messages: uploads contain access tokens and page data.
        if let upload = message as? [String: Any], upload["type"] as? String == "hister.upload.v1" {
            handleUpload(upload, context: context)
            return
        }

        reply(["ok": false, "errorCode": "invalid-request"], context: context)
    }

    private func handleUpload(_ message: [String: Any], context: NSExtensionContext) {
        let request: URLRequest
        do {
            request = try HisterNativeUpload.makeRequest(message)
        } catch HisterNativeUpload.ValidationError.tooLarge {
            reply(["ok": false, "errorCode": "request-too-large"], context: context)
            return
        } catch {
            reply(["ok": false, "errorCode": "invalid-request"], context: context)
            return
        }

        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 45
        let session = URLSession(configuration: configuration, delegate: HisterNoRedirectDelegate(), delegateQueue: nil)
        session.dataTask(with: request) { data, response, error in
            defer { session.finishTasksAndInvalidate() }
            guard error == nil, let response = response as? HTTPURLResponse else {
                self.reply(["ok": false, "errorCode": "network-error"], context: context)
                return
            }
            let data = data ?? Data()
            guard data.count <= 65536 else {
                self.reply(["ok": false, "errorCode": "response-too-large"], context: context)
                return
            }
            self.reply([
                "ok": true,
                "status": response.statusCode,
                "body": String(data: data, encoding: .utf8) ?? "",
            ], context: context)
        }.resume()
    }

    private func reply(_ payload: [String: Any], context: NSExtensionContext) {
        let response = NSExtensionItem()
        if #available(iOS 15.0, macOS 11.0, *) {
            response.userInfo = [SFExtensionMessageKey: payload]
        } else {
            response.userInfo = ["message": payload]
        }

        context.completeRequest(returningItems: [ response ], completionHandler: nil)
    }

}

// Kept in this existing target source so local Xcode signing edits need not be
// overwritten by project regeneration. This is not a generic native HTTP proxy.
enum HisterNativeUpload {
    enum ValidationError: Error { case invalid, tooLarge }

    static func makeRequest(_ message: [String: Any]) throws -> URLRequest {
        guard message["type"] as? String == "hister.upload.v1",
              let server = message["serverURL"] as? String,
              var components = URLComponents(string: server),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              let token = message["accessToken"] as? String, !token.isEmpty,
              token.utf8.count <= 8192, safeHeaderValue(token),
              let body = message["body"] as? String else {
            throw ValidationError.invalid
        }
        let data = Data(body.utf8)
        guard data.count <= 8 * 1024 * 1024 else { throw ValidationError.tooLarge }
        guard let document = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pageURL = document["url"] as? String, !pageURL.isEmpty else {
            throw ValidationError.invalid
        }
        while components.path.hasSuffix("/") { components.path.removeLast() }
        components.path += "/api/add"
        guard let url = components.url else { throw ValidationError.invalid }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = data
        request.httpShouldHandleCookies = false

        let blocked: Set<String> = [
            "origin", "cookie", "cookie2", "host", "content-length", "content-type",
            "connection", "transfer-encoding", "proxy-authorization", "proxy-connection",
            "authorization", "x-access-token", "x-csrf-token", "referer", "expect", "te", "trailer", "upgrade",
        ]
        for (name, value) in message["headers"] as? [String: String] ?? [:] {
            let lower = name.lowercased()
            guard !blocked.contains(lower), !lower.hasPrefix("sec-"),
                  safeHeaderValue(value),
                  name.range(of: "\\A[A-Za-z0-9!#$%&'*+.^_`|~-]+\\z", options: .regularExpression) != nil else { continue }
            request.setValue(value, forHTTPHeaderField: name)
        }
        request.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        request.setValue(token, forHTTPHeaderField: "X-Access-Token")
        // Hister explicitly supports this native-client origin. Authentication
        // still requires the access token; no browser session cookies are used.
        request.setValue("hister://", forHTTPHeaderField: "Origin")
        return request
    }

    private static func safeHeaderValue(_ value: String) -> Bool {
        // Check bytes, not Swift Characters: CRLF forms one grapheme cluster.
        !value.utf8.contains { ($0 < 32 && $0 != 9) || $0 == 127 }
    }
}

final class HisterNoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        // Never forward the access token or page contents through a redirect.
        completionHandler(nil)
    }
}
