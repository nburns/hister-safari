// Run with the extension handler source; no server, credentials, or phone needed.
import Foundation

@main
struct NativeUploadTests {
    static func main() throws {
        let base: [String: Any] = [
            "type": "hister.upload.v1", "serverURL": "https://server.test/hister/",
            "accessToken": "test-token", "body": "{\"url\":\"https://page.test/\",\"html\":\"test\"}",
            "headers": ["Cookie": "private-cookie", "Origin": "https://other.test", "Host": "other.test",
                        "X-Access-Token": "wrong", "X-CSRF-Token": "wrong", "Authorization": "wrong",
                        "Sec-Fetch-Site": "same-origin", "Content-Length": "1", "X-Custom": "preserved",
                        "X-Injected": "a\r\nOther: value", "X-Bad-Name\n": "bad"],
        ]
        let request = try HisterNativeUpload.makeRequest(base)
        precondition(request.url?.absoluteString == "https://server.test/hister/api/add")
        precondition(request.httpMethod == "POST")
        precondition(request.value(forHTTPHeaderField: "Origin") == "hister://")
        precondition(request.value(forHTTPHeaderField: "X-Access-Token") == "test-token")
        precondition(request.value(forHTTPHeaderField: "Content-Type") == "application/json; charset=UTF-8")
        precondition(request.value(forHTTPHeaderField: "X-Custom") == "preserved")
        precondition(!request.httpShouldHandleCookies)
        for name in ["Cookie", "Host", "Authorization", "X-CSRF-Token", "Sec-Fetch-Site", "Content-Length", "X-Injected", "X-Bad-Name"] {
            precondition(request.value(forHTTPHeaderField: name) == nil, "unsafe header forwarded")
        }

        for server in ["https://server.test", "https://server.test/", "https://server.test/hister", "https://server.test/hister/"] {
            var message = base
            message["serverURL"] = server
            let result = try HisterNativeUpload.makeRequest(message)
            precondition(result.url?.path.hasSuffix("/api/add") == true)
        }
        for (index, pair) in [
            ("serverURL", "http://server.test/hister"), ("serverURL", "file:///hister"),
            ("serverURL", "https://user:password@server.test"), ("serverURL", "https://server.test/?token=secret"),
            ("serverURL", "https://server.test/#fragment"), ("accessToken", ""),
            ("accessToken", "token\r\nOther: value"), ("body", "not json"),
            ("body", "{}"), ("type", "generic-fetch"),
        ].enumerated() {
            let (key, value) = pair
            var message = base
            message[key] = value
            do {
                _ = try HisterNativeUpload.makeRequest(message)
                preconditionFailure("invalid native request accepted: case \(index), \(key)")
            } catch { /* Expected. */ }
        }
        var oversized = base
        oversized["body"] = String(repeating: "x", count: 8 * 1024 * 1024 + 1)
        do {
            _ = try HisterNativeUpload.makeRequest(oversized)
            preconditionFailure("oversized native request accepted")
        } catch HisterNativeUpload.ValidationError.tooLarge { /* Expected. */ }

        let task = URLSession.shared.dataTask(with: request)
        let redirect = HTTPURLResponse(url: request.url!, statusCode: 302, httpVersion: nil, headerFields: nil)!
        var redirectBlocked = false
        HisterNoRedirectDelegate().urlSession(URLSession.shared, task: task, willPerformHTTPRedirection: redirect,
                                            newRequest: URLRequest(url: URL(string: "https://other.test/")!)) { next in
            redirectBlocked = next == nil
        }
        precondition(redirectBlocked, "native redirects must be refused")
        task.cancel()
        print("Native upload checks passed: HTTPS/subpaths, token-only auth, header filtering, invalid inputs, size limit, no redirects")
    }
}
