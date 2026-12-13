// Copyright (c) 2026 Kubai087 and the Kubai Icons contributors (MIT License)
// Adapted from KubaiIcons Swift Package (LineModel.swift) for KotoDesign.

import Foundation
import SwiftUI

/// One line icon: its layers at three stroke widths and its motion.
struct LineIcon: Decodable, Sendable {
    let name: String
    let category: String
    let tags: [String]
    let tone: String?
    let fx: [[String: KubaiJSONValue]]
    let geometries: [(stroke: Double, snapshot: LineSnapshot)]

    enum CodingKeys: String, CodingKey { case name, category, tags, tone, fx, w }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        category = try c.decodeIfPresent(String.self, forKey: .category) ?? ""
        tags = try c.decodeIfPresent([String].self, forKey: .tags) ?? []
        tone = try c.decodeIfPresent(String.self, forKey: .tone)
        fx = try c.decodeIfPresent([[String: KubaiJSONValue]].self, forKey: .fx) ?? []
        let w = try c.decode([String: LineSnapshot].self, forKey: .w)
        geometries = w.map { (stroke: Double($0.key) ?? 2, snapshot: $0.value) }
            .sorted { a, b in
                let ai = a.stroke == a.stroke.rounded(), bi = b.stroke == b.stroke.rounded()
                return ai != bi ? ai : a.stroke < b.stroke
            }
    }

    /// The layers drawn at stroke `s`: the nearest geometry, a tie going to the first.
    func snapshot(for s: Double) -> LineSnapshot {
        var best = geometries[0]
        for g in geometries.dropFirst() where abs(g.stroke - s) < abs(best.stroke - s) { best = g }
        return best.snapshot
    }
}

struct LineSnapshot: Decodable, Sendable {
    let o: [LineLayer]
    let f: [LineLayer]
    let x: [LineArea]
    let a: [LineArea]

    enum CodingKeys: String, CodingKey { case o, f, x, a }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        o = try c.decode([LineLayer].self, forKey: .o)
        f = try c.decode([LineLayer].self, forKey: .f)
        x = try c.decodeIfPresent([LineArea].self, forKey: .x) ?? []
        a = try c.decodeIfPresent([LineArea].self, forKey: .a) ?? []
    }
}

struct LineLayer: Decodable, Sendable {
    enum Kind: String, Decodable, Sendable { case line, shell, solid }

    let shape: SVGPath
    let kind: Kind
    let key: String
    let part: String?
    let lit: Bool
    let tint: Bool
    let ghost: Bool
    let gap: Bool
    let occ: Bool
    let on: String?
    let tf: CGAffineTransform?
    let sc: Double?
    let butt: Bool
    let cutD: SVGPath?
    let cut: (shape: SVGPath, width: Double)?
    let clip: [LineClip]

    enum CodingKeys: String, CodingKey { case d, k, key, part, lit, tint, ghost, gap, occ, on, tf, sc, cap, cutD, cut, clip }
    private struct Cut: Decodable { let d: String; let w: Double }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        shape = SVGPath(try c.decode(String.self, forKey: .d))
        kind = try c.decodeIfPresent(Kind.self, forKey: .k) ?? .line
        if let i = try? c.decode(Int.self, forKey: .key) { key = String(i) } else { key = try c.decode(String.self, forKey: .key) }
        part = try c.decodeIfPresent(String.self, forKey: .part)
        lit = try c.decodeIfPresent(Bool.self, forKey: .lit) ?? false
        tint = try c.decodeIfPresent(Bool.self, forKey: .tint) ?? false
        ghost = try c.decodeIfPresent(Bool.self, forKey: .ghost) ?? false
        gap = try c.decodeIfPresent(Bool.self, forKey: .gap) ?? false
        occ = try c.decodeIfPresent(Bool.self, forKey: .occ) ?? false
        on = try c.decodeIfPresent(String.self, forKey: .on)
        tf = try c.decodeIfPresent(String.self, forKey: .tf).map(SVGTransform.parse)
        sc = try c.decodeIfPresent(Double.self, forKey: .sc)
        butt = (try c.decodeIfPresent(String.self, forKey: .cap)) == "butt"
        cutD = try c.decodeIfPresent(String.self, forKey: .cutD).map(SVGPath.init)
        cut = try c.decodeIfPresent(Cut.self, forKey: .cut).map { (SVGPath($0.d), $0.w) }
        clip = try c.decodeIfPresent([LineClip].self, forKey: .clip) ?? []
    }
}

struct LineClip: Decodable, Sendable {
    enum Kind: String, Sendable { case `in`, out, side, strip }
    let key: String
    let kind: Kind
    let area: SVGPath?

    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        key = try c.decode(String.self)
        kind = Kind(rawValue: try c.decode(String.self)) ?? .side
        area = c.isAtEnd ? nil : SVGPath(try c.decode(String.self))
    }
}

struct LineArea: Decodable, Sendable {
    let key: String
    let shape: SVGPath
    let tf: CGAffineTransform?
    enum CodingKeys: String, CodingKey { case key, d, tf }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let i = try? c.decode(Int.self, forKey: .key) { key = String(i) } else { key = try c.decode(String.self, forKey: .key) }
        shape = SVGPath(try c.decode(String.self, forKey: .d))
        tf = try c.decodeIfPresent(String.self, forKey: .tf).map(SVGTransform.parse)
    }
}

enum SVGTransform {
    static func parse(_ s: String) -> CGAffineTransform {
        var t = CGAffineTransform.identity
        let re = try! NSRegularExpression(pattern: "(matrix|translate|scale|rotate|skewX|skewY)\\s*\\(([^)]*)\\)")
        for m in re.matches(in: s, range: NSRange(s.startIndex..., in: s)) {
            let name = String(s[Range(m.range(at: 1), in: s)!])
            let v = s[Range(m.range(at: 2), in: s)!].split(whereSeparator: { $0 == " " || $0 == "," }).compactMap { Double($0) }.map { CGFloat($0) }
            switch name {
            case "matrix" where v.count == 6:
                t = CGAffineTransform(a: v[0], b: v[1], c: v[2], d: v[3], tx: v[4], ty: v[5]).concatenating(t)
            case "translate":
                t = t.translatedBy(x: v.first ?? 0, y: v.count > 1 ? v[1] : 0)
            case "scale":
                t = t.scaledBy(x: v.first ?? 1, y: v.count > 1 ? v[1] : (v.first ?? 1))
            case "rotate":
                let a = (v.first ?? 0) * .pi / 180
                if v.count == 3 { t = t.translatedBy(x: v[1], y: v[2]).rotated(by: a).translatedBy(x: -v[1], y: -v[2]) }
                else { t = t.rotated(by: a) }
            case "skewX": t = CGAffineTransform(a: 1, b: 0, c: tan((v.first ?? 0) * .pi / 180), d: 1, tx: 0, ty: 0).concatenating(t)
            case "skewY": t = CGAffineTransform(a: 1, b: tan((v.first ?? 0) * .pi / 180), c: 0, d: 1, tx: 0, ty: 0).concatenating(t)
            default: break
            }
        }
        return t
    }
}

enum LineCatalog {
    static let icons: [String: LineIcon] = {
        let list = KubaiPackedResource.decode("kubai-line", as: [LineIcon].self) ?? []
        return Dictionary(uniqueKeysWithValues: list.map { ($0.name, $0) })
    }()

    static func icon(_ name: String) -> LineIcon? { icons[name] }
}
