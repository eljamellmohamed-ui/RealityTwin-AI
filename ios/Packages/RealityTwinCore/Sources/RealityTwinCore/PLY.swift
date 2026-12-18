import Foundation

public enum PLYError: Error, Equatable { case notPLY, unsupportedFormat(String), truncated, missingXYZ }

/// PLY reader/writer. Reads ascii and binary (little/big endian) vertex x,y,z (+ optional
/// red,green,blue, nx,ny,nz, confidence) and triangle faces; writes binary_little_endian.
/// Interop verified against Python `plyfile` and the web app's reader (see tests/interop).
public enum PLY {
    public static func write(_ cloud: PointCloud, comment: String? = nil) -> Data {
        var h = "ply\nformat binary_little_endian 1.0\ncomment generator RealityTwinCore\n"
        if cloud.units != .unknown { h += "comment units \(cloud.units.rawValue)\n" }
        if let comment { h += "comment \(comment.replacingOccurrences(of: "\n", with: " "))\n" }
        h += "element vertex \(cloud.count)\nproperty float x\nproperty float y\nproperty float z\n"
        if cloud.normals != nil { h += "property float nx\nproperty float ny\nproperty float nz\n" }
        if cloud.colors != nil { h += "property uchar red\nproperty uchar green\nproperty uchar blue\n" }
        if cloud.confidence != nil { h += "property uchar confidence\n" }
        let faceCount = (cloud.faces?.count ?? 0) / 3
        if faceCount > 0 { h += "element face \(faceCount)\nproperty list uchar uint vertex_indices\n" }
        h += "end_header\n"
        var d = Data(h.utf8)
        d.reserveCapacity(d.count + cloud.count * 27 + faceCount * 13)
        func f(_ v: Float) { var x = v.bitPattern.littleEndian; withUnsafeBytes(of: &x) { d.append(contentsOf: $0) } }
        for i in 0..<cloud.count {
            let p = cloud.points[i]; f(p.x); f(p.y); f(p.z)
            if let n = cloud.normals?[i] { f(n.x); f(n.y); f(n.z) }
            if let c = cloud.colors?[i] { d.append(contentsOf: [c.x, c.y, c.z]) }
            if let c = cloud.confidence?[i] { d.append(c) }
        }
        if let faces = cloud.faces, faceCount > 0 {
            for t in 0..<faceCount {
                d.append(3)
                for k in 0..<3 { var v = faces[t * 3 + k].littleEndian; withUnsafeBytes(of: &v) { d.append(contentsOf: $0) } }
            }
        }
        return d
    }

    struct Prop { var name: String; var type: String; var listCount: String? }
    struct Element { var name: String; var count: Int; var props: [Prop] }

    static let sizes: [String: Int] = ["char": 1, "int8": 1, "uchar": 1, "uint8": 1, "short": 2, "int16": 2, "ushort": 2, "uint16": 2,
                                        "int": 4, "int32": 4, "uint": 4, "uint32": 4, "float": 4, "float32": 4, "double": 8, "float64": 8]

    public static func read(_ data: Data) throws -> PointCloud {
        let bytes = [UInt8](data)
        guard bytes.count > 10, String(decoding: bytes[0..<3], as: UTF8.self) == "ply" else { throw PLYError.notPLY }
        // locate end_header
        let marker = Array("end_header".utf8)
        var hdrEnd = -1
        var i = 0
        while i + marker.count <= min(bytes.count, 1 << 16) {
            if bytes[i] == marker[0], Array(bytes[i..<i + marker.count]) == marker { hdrEnd = i + marker.count; break }
            i += 1
        }
        guard hdrEnd > 0 else { throw PLYError.truncated }
        while hdrEnd < bytes.count, bytes[hdrEnd] != 0x0A { hdrEnd += 1 }
        hdrEnd += 1
        let header = String(decoding: bytes[0..<hdrEnd], as: UTF8.self)
        var format = "", elements: [Element] = [], units: LengthUnit = .unknown
        for raw in header.split(whereSeparator: \.isNewline) {
            let t = raw.split(separator: " ").map(String.init)
            guard let k = t.first else { continue }
            switch k {
            case "format": format = t.count > 1 ? t[1] : ""
            case "comment": if t.count >= 3, t[1] == "units", let u = LengthUnit(rawValue: t[2]) { units = u }
            case "element": elements.append(Element(name: t[1], count: Int(t[2]) ?? 0, props: []))
            case "property":
                if t[1] == "list" { elements[elements.count - 1].props.append(Prop(name: t[4], type: t[3], listCount: t[2])) }
                else { elements[elements.count - 1].props.append(Prop(name: t[2], type: t[1], listCount: nil)) }
            default: break
            }
        }
        guard ["ascii", "binary_little_endian", "binary_big_endian"].contains(format) else { throw PLYError.unsupportedFormat(format) }
        var points: [SIMD3<Float>] = [], colors: [SIMD3<UInt8>] = [], normals: [SIMD3<Float>] = [], conf: [UInt8] = [], faces: [UInt32] = []
        var hasColor = false, hasNormal = false, hasConf = false

        if format == "ascii" {
            let body = String(decoding: bytes[hdrEnd...], as: UTF8.self)
            var tokens = body.split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == "\r" || $0 == "\t" }).makeIterator()
            func next() throws -> Double { guard let s = tokens.next(), let v = Double(s) else { throw PLYError.truncated }; return v }
            for el in elements {
                for _ in 0..<el.count {
                    var vals: [String: Double] = [:]
                    var list: [Double] = []
                    for p in el.props {
                        if p.listCount != nil { let n = Int(try next()); list = try (0..<n).map { _ in try next() } }
                        else { vals[p.name] = try next() }
                    }
                    if el.name == "vertex" { try collect(vals, &points, &colors, &normals, &conf, &hasColor, &hasNormal, &hasConf) }
                    else if el.name == "face" { appendFace(list.map { UInt32($0) }, &faces) }
                }
            }
        } else {
            let big = format == "binary_big_endian"
            var off = hdrEnd
            func readNum(_ type: String) throws -> Double {
                guard let n = sizes[type] else { throw PLYError.unsupportedFormat(type) }
                guard off + n <= bytes.count else { throw PLYError.truncated }
                var raw: UInt64 = 0
                for b in 0..<n { let byte = UInt64(bytes[off + (big ? b : n - 1 - b)]); raw = (raw << 8) | byte }
                off += n
                switch type {
                case "char", "int8": return Double(Int8(truncatingIfNeeded: raw))
                case "uchar", "uint8": return Double(UInt8(truncatingIfNeeded: raw))
                case "short", "int16": return Double(Int16(truncatingIfNeeded: raw))
                case "ushort", "uint16": return Double(UInt16(truncatingIfNeeded: raw))
                case "int", "int32": return Double(Int32(truncatingIfNeeded: raw))
                case "uint", "uint32": return Double(UInt32(truncatingIfNeeded: raw))
                case "float", "float32": return Double(Float(bitPattern: UInt32(truncatingIfNeeded: raw)))
                default: return Double(bitPattern: raw)
                }
            }
            for el in elements {
                for _ in 0..<el.count {
                    var vals: [String: Double] = [:]
                    var list: [UInt32] = []
                    for p in el.props {
                        if let lc = p.listCount { let n = Int(try readNum(lc)); list = try (0..<n).map { _ in UInt32(try readNum(p.type)) } }
                        else { vals[p.name] = try readNum(p.type) }
                    }
                    if el.name == "vertex" { try collect(vals, &points, &colors, &normals, &conf, &hasColor, &hasNormal, &hasConf) }
                    else if el.name == "face" { appendFace(list, &faces) }
                }
            }
        }
        return PointCloud(points: points, colors: hasColor ? colors : nil, normals: hasNormal ? normals : nil,
                          confidence: hasConf ? conf : nil, units: units, faces: faces.isEmpty ? nil : faces)
    }

    private static func collect(_ v: [String: Double], _ pts: inout [SIMD3<Float>], _ cols: inout [SIMD3<UInt8>], _ nrm: inout [SIMD3<Float>],
                                _ conf: inout [UInt8], _ hc: inout Bool, _ hn: inout Bool, _ hf: inout Bool) throws {
        guard let x = v["x"], let y = v["y"], let z = v["z"] else { throw PLYError.missingXYZ }
        pts.append(SIMD3(Float(x), Float(y), Float(z)))
        if let r = v["red"] ?? v["r"], let g = v["green"] ?? v["g"], let b = v["blue"] ?? v["b"] {
            hc = true; cols.append(SIMD3(UInt8(clamping: Int(r)), UInt8(clamping: Int(g)), UInt8(clamping: Int(b))))
        }
        if let a = v["nx"], let b = v["ny"], let c = v["nz"] { hn = true; nrm.append(SIMD3(Float(a), Float(b), Float(c))) }
        if let c = v["confidence"] { hf = true; conf.append(UInt8(clamping: Int(c))) }
    }

    private static func appendFace(_ l: [UInt32], _ faces: inout [UInt32]) {
        guard l.count >= 3 else { return }
        for k in 1..<(l.count - 1) { faces.append(contentsOf: [l[0], l[k], l[k + 1]]) } // fan triangulation
    }
}
