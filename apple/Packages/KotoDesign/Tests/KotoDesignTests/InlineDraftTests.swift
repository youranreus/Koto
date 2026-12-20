import Testing
@testable import KotoDesign

struct InlineDraftTests {
    @Test func mindReferencesAndUploadsAreAtomicAndPreserveTheirSource() {
        let value = "前@koto://machine/device [photo.png](koto-attachment://draft/A)后"
        let parts = InlineDraftPart.parse(value, skills: nil, mind: true)
        #expect(parts.map(\.source).joined() == value)
        #expect(parts.compactMap(\.reference) == ["koto://machine/device"])
        #expect(parts.filter { $0.file != nil }.count == 1)
    }
}
