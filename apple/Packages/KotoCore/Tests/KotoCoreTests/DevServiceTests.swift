import Foundation
import Testing
@testable import KotoCore

@Test func developmentServiceLinks() {
    for host in ["localhost", "LOCALHOST.", "[::1]", "127.1.2.3", "127.1", "2130706433"] {
        #expect(KotoDevService.isLoopback(URL(string: "https://\(host):5173/app.pdf")!))
    }
    for host in ["localhost.example.com", "128.0.0.1", "example.org"] {
        #expect(!KotoDevService.isLoopback(URL(string: "http://\(host)")!))
    }
}
