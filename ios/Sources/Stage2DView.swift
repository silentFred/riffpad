import PencilKit
import UIKit

/// The native 2D stage: a PencilKit canvas over the item's picture, shown behind the transparent web
/// page. PencilKit draws, pans and zooms. The page (web/stage2d-native.js) stays the model: this view
/// tells it about every stroke the user adds or erases, and shows whatever strokes and pins it lists.
final class Stage2DView: UIView, PKCanvasViewDelegate, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    /// Events for the page (`window.__riffpadS2D`).
    var send: (([String: Any]) -> Void)?

    private let canvas = PKCanvasView()
    private let underlay = UIImageView()
    private let pinsView = PinsView()
    private let dots = UIView()                  // the page's dotted stage background
    private var tap: UITapGestureRecognizer!
    private var tracker: StrokeTracker!
    private let preview = CAShapeLayer()
    private var shapes = ""                      // the page's snap mode: "hold", "auto" or "" (off)
    private var erasePan: UIPanGestureRecognizer!

    private(set) var itemId: String?
    private var doc = CGSize(width: 1600, height: 1200)
    private var stageRect = CGRect.zero
    private var insets = (top: CGFloat(8), bottom: CGFloat(0))
    private var tool = "pen", colorHex = "#ff3b30", width: CGFloat = 4, fingerDraw = false
    private var toolWidth: CGFloat = 4          // the ink width in document points, as last set
    private var cache: [String: [PKStroke]] = [:]   // page stroke key -> its PencilKit strokes
    private var keyOf: [StrokeKey: String] = [:]    // strokes on the canvas now -> page stroke key
    private var order: [String] = []
    private var applying = false, fitted = false
    private var lastViewSent = Date.distantPast
    private var counter = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        clipsToBounds = true
        canvas.delegate = self
        canvas.backgroundColor = .clear
        canvas.isOpaque = false
        canvas.overrideUserInterfaceStyle = .light      // ink colours as chosen, also in dark mode
        canvas.drawingPolicy = .pencilOnly
        canvas.contentInsetAdjustmentBehavior = .never
        canvas.showsVerticalScrollIndicator = false
        canvas.showsHorizontalScrollIndicator = false
        canvas.bouncesZoom = true
        underlay.layer.shadowColor = UIColor.black.cgColor
        underlay.layer.shadowOpacity = 0.25
        underlay.layer.shadowRadius = 9
        underlay.layer.shadowOffset = .zero
        canvas.insertSubview(underlay, at: 0)
        dots.isUserInteractionEnabled = false
        addSubview(dots)
        addSubview(canvas)
        pinsView.isUserInteractionEnabled = false
        pinsView.isOpaque = false
        addSubview(pinsView)

        tap = UITapGestureRecognizer(target: self, action: #selector(onTap(_:)))
        tap.delegate = self
        canvas.addGestureRecognizer(tap)
        erasePan = UIPanGestureRecognizer(target: self, action: #selector(onErasePan(_:)))
        erasePan.maximumNumberOfTouches = 1
        erasePan.delegate = self
        canvas.addGestureRecognizer(erasePan)
        // Watches the stroke being drawn, for hold-to-snap. It never takes touches from PencilKit.
        tracker = StrokeTracker(target: nil, action: nil)
        tracker.delegate = self
        tracker.onBegin = { [weak self] in self?.strokeBegan($0) }
        tracker.onHold = { [weak self] g, pts in self?.held(g, pts) }
        tracker.onEnd = { [weak self] in self?.preview.path = nil }
        canvas.addGestureRecognizer(tracker)
        preview.fillColor = nil
        preview.lineCap = .round; preview.lineJoin = .round
        let pencil = UIPencilInteraction()
        pencil.delegate = self
        addInteraction(pencil)
    }
    required init?(coder: NSCoder) { fatalError() }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    // MARK: messages from the page

    func open(id: String, docW: CGFloat, docH: CGFloat, underlay image: UIImage?, stageColor: UIColor?, dotColor: UIColor?) {
        itemId = id
        doc = CGSize(width: max(1, docW), height: max(1, docH))
        cache = [:]; keyOf = [:]; order = []; fitted = false
        applying = true
        canvas.minimumZoomScale = 1; canvas.maximumZoomScale = 1; canvas.zoomScale = 1
        canvas.drawing = PKDrawing()
        canvas.contentSize = doc
        applying = false
        underlay.image = image
        underlay.backgroundColor = .white
        if let stageColor { backgroundColor = stageColor }
        // One dot every 22 points, as `#stage` in web/style.css.
        dots.backgroundColor = dotColor.map { color in
            UIColor(patternImage: UIGraphicsImageRenderer(size: CGSize(width: 22, height: 22)).image { ctx in
                color.setFill(); ctx.cgContext.fillEllipse(in: CGRect(x: 10, y: 10, width: 2, height: 2))
            })
        }
        pinsView.pins = []
        isHidden = false
        layoutStage()
    }

    func close(id: String) {
        guard id == itemId else { return }
        itemId = nil
        isHidden = true
        applying = true; canvas.drawing = PKDrawing(); applying = false
        underlay.image = nil
        cache = [:]; keyOf = [:]; order = []
    }

    func layout(rect: CGRect, top: CGFloat, bottom: CGFloat) {
        insets = (top, bottom)
        guard rect != stageRect || !fitted else { centre(); return }
        stageRect = rect
        layoutStage()
    }

    func setUI(tool: String, colorHex: String, width: CGFloat, fingerDraw: Bool, shapes: String) {
        self.tool = tool; self.colorHex = colorHex; self.width = width; self.fingerDraw = fingerDraw; self.shapes = shapes
        applyTool()
    }

    func setState(order newOrder: [String], add: [[String: Any]], pins: [[String: Any]], underlay image: UIImage?) {
        for a in add {
            guard let key = a["key"] as? String, let paths = a["paths"] as? [[[Double]]] else { continue }
            let tool = a["tool"] as? String ?? "pen"
            let color = UIColor(hex: a["color"] as? String ?? "#ff3b30")
            let w = CGFloat(a["width"] as? Double ?? 4)
            cache[key] = paths.filter { !$0.isEmpty }.map { stroke(from: $0, tool: tool, color: color, width: w) }
        }
        if newOrder != order {
            order = newOrder
            let strokes = order.flatMap { cache[$0] ?? [] }
            keyOf = [:]
            for key in order { for s in cache[key] ?? [] { keyOf[StrokeKey(s)] = key } }
            applying = true; canvas.drawing = PKDrawing(strokes: strokes); applying = false
        }
        if let image { underlay.image = image }
        pinsView.pins = pins.compactMap { p in
            guard let x = p["x"] as? Double, let y = p["y"] as? Double else { return nil }
            return PinsView.Pin(at: CGPoint(x: x, y: y), n: p["n"] as? Int ?? 0, label: p["label"] as? String ?? "", color: UIColor(hex: p["color"] as? String ?? "#ff3b30"))
        }
        syncOverlay()
    }

    /// Zoom so the whole document sits between the top bar and the dock.
    func fit() {
        guard stageRect.width > 0 else { return }
        let h = max(100, stageRect.height - insets.top - insets.bottom)
        let z = min(stageRect.width / doc.width, h / doc.height) * 0.95
        canvas.minimumZoomScale = min(z, 1) * 0.5
        canvas.maximumZoomScale = max(8, z * 20)
        canvas.setZoomScale(z, animated: false)
        fitted = true
        centre()
        canvas.contentOffset = CGPoint(x: -canvas.contentInset.left, y: -canvas.contentInset.top)
        didChangeView(force: true)
    }

    /// A view set by the agent: scale, and where the document's origin sits in the stage.
    func setView(s: CGFloat, tx: CGFloat, ty: CGFloat) {
        canvas.minimumZoomScale = min(canvas.minimumZoomScale, s)
        canvas.maximumZoomScale = max(canvas.maximumZoomScale, s)
        canvas.setZoomScale(s, animated: false)
        centre()
        canvas.contentOffset = CGPoint(x: -tx, y: -ty)
        didChangeView(force: true)
    }

    // MARK: layout and view

    private func layoutStage() {
        canvas.frame = stageRect
        dots.frame = stageRect
        pinsView.frame = stageRect
        if !fitted, itemId != nil { fit() } else { centre(); syncOverlay() }
    }

    /// Keep a document smaller than the stage in the middle, above the dock.
    private func centre() {
        let z = canvas.zoomScale, w = doc.width * z, h = doc.height * z
        let free = max(0, stageRect.height - insets.top - insets.bottom - h) / 2
        let x = max(0, (stageRect.width - w) / 2)
        canvas.contentInset = UIEdgeInsets(top: insets.top + free, left: x, bottom: insets.bottom + free, right: x)
        underlay.frame = CGRect(x: 0, y: 0, width: w, height: h)
        underlay.layer.shadowPath = UIBezierPath(rect: underlay.bounds).cgPath
    }

    private func syncOverlay() {
        pinsView.zoom = canvas.zoomScale
        pinsView.offset = canvas.contentOffset
        pinsView.setNeedsDisplay()
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) { centre(); syncOverlay(); didChangeView(force: false) }
    func scrollViewDidScroll(_ scrollView: UIScrollView) { syncOverlay(); didChangeView(force: false) }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { applyTool(); didChangeView(force: true) }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) { didChangeView(force: true) }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { didChangeView(force: true) }

    /// Tell the page what the user sees, so its snapshots and shape snapping use the same view.
    private func didChangeView(force: Bool) {
        guard let itemId, force || Date().timeIntervalSince(lastViewSent) > 0.2 else { return }
        lastViewSent = Date()
        send?(["type": "view", "id": itemId, "s": canvas.zoomScale, "tx": -canvas.contentOffset.x, "ty": -canvas.contentOffset.y])
    }

    // MARK: tools

    private func applyTool() {
        let z = max(canvas.zoomScale, 0.01)
        let color = UIColor(hex: colorHex)
        switch tool {
        case "marker":
            toolWidth = clamp(width * 2.6 / z, PKInkingTool.InkType.marker.validWidthRange)
            canvas.tool = PKInkingTool(.marker, color: color, width: toolWidth)
        case "eraser":
            canvas.tool = PKEraserTool(.vector)
        default:
            toolWidth = clamp(width / z, PKInkingTool.InkType.pen.validWidthRange)
            canvas.tool = PKInkingTool(.pen, color: color, width: toolWidth)
        }
        canvas.drawingPolicy = fingerDraw ? .anyInput : .pencilOnly
        // After a stroke, PencilKit kept inking with the previous tool although `tool` had changed
        // (iOS 26.x). Restarting its drawing gesture makes the next stroke use the new one.
        canvas.drawingGestureRecognizer.isEnabled = false
        canvas.drawingGestureRecognizer.isEnabled = tool != "pin"
        let touches: [NSNumber] = (fingerDraw ? [UITouch.TouchType.pencil, .direct, .indirectPointer] : [.pencil]).map { NSNumber(value: $0.rawValue) }
        tap.allowedTouchTypes = touches; erasePan.allowedTouchTypes = touches; tracker.allowedTouchTypes = touches
        tracker.isEnabled = tool == "pen" && !shapes.isEmpty
        tap.isEnabled = tool == "pin" || tool == "eraser"
        erasePan.isEnabled = tool == "eraser"
    }

    private func clamp(_ v: CGFloat, _ r: ClosedRange<CGFloat>) -> CGFloat { min(max(v, r.lowerBound), r.upperBound) }

    // MARK: strokes drawn or erased here

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !applying, let itemId else { return }
        var seen = Set<StrokeKey>()
        for s in canvasView.drawing.strokes {
            let k = StrokeKey(s)
            seen.insert(k)
            guard keyOf[k] == nil else { continue }
            counter += 1
            let id = "n\(Int(Date().timeIntervalSince1970 * 1000))\(counter)"
            keyOf[k] = id; cache[id] = [s]; order.append(id)
            var event = webStroke(s, id: id, item: itemId)
            event["gesture"] = tracker.gesture     // pairs the stroke with a hold-to-snap the page may have done
            send?(event)
        }
        let gone = Set(keyOf.filter { !seen.contains($0.key) }.values)
        guard !gone.isEmpty else { return }
        keyOf = keyOf.filter { !gone.contains($0.value) }
        order.removeAll { gone.contains($0) }
        // The page keeps undo; it knows a stroke by its id (a snapped shape's key ends in ":s").
        send?(["type": "remove", "id": itemId, "strokes": gone.map { $0.replacingOccurrences(of: ":s", with: "") }])
    }

    /// A PencilKit stroke as the page's stroke: points in document pixels with a 0...1 pressure that
    /// gives the same thickness when the page draws it (see `pressureWidth` in web/draw.js).
    private func webStroke(_ s: PKStroke, id: String, item: String) -> [String: Any] {
        let marker = s.ink.inkType == .marker
        let base = marker ? toolWidth / 2.6 : toolWidth
        let step = max(0.5, 1.2 / max(canvas.zoomScale, 0.01))
        var points: [[Double]] = [], last: TimeInterval = 0, pencil = false
        for p in s.path.interpolatedPoints(by: .distance(step)) {
            let l = p.location.applying(s.transform)
            let pressure = marker ? 0.5 : min(1, max(0, (p.size.width / base - 0.3) / 1.1))
            points.append([(l.x * 100).rounded() / 100, (l.y * 100).rounded() / 100, (pressure * 1000).rounded() / 1000])
            last = p.timeOffset
            if p.altitude < 1.45 { pencil = true }   // a finger is always upright
        }
        let t0 = s.path.creationDate.timeIntervalSince1970 * 1000
        return ["type": "add", "id": item, "stroke": id, "tool": marker ? "marker" : "pen", "color": colorHex, "width": Double(base),
                "points": points, "t0": t0.rounded(), "t1": (t0 + last * 1000).rounded(), "pencil": pencil]
    }

    /// A stroke the page already had (a restored draft, a snapped shape), rebuilt for PencilKit.
    private func stroke(from pts: [[Double]], tool: String, color: UIColor, width: CGFloat) -> PKStroke {
        let type: PKInkingTool.InkType = tool == "marker" ? .marker : (tool == "shape" ? .monoline : .pen)
        func size(_ p: [Double]) -> CGFloat {
            if tool == "marker" { return width * 2.6 }
            if tool == "shape" { return width * 0.85 }
            return width * (0.3 + 1.1 * CGFloat(p.count > 2 ? p[2] : 0.5))
        }
        var cps: [PKStrokePoint] = [], t: TimeInterval = 0
        func add(_ x: Double, _ y: Double, _ w: CGFloat) {
            cps.append(PKStrokePoint(location: CGPoint(x: x, y: y), timeOffset: t, size: CGSize(width: w, height: w), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2))
            t += 0.004
        }
        // PencilKit's path is a B-spline, which rounds corners. Repeating a point three times pins the
        // curve to it; a shape's straight edges are filled in so they stay straight.
        for (i, p) in pts.enumerated() where p.count >= 2 {
            let w = size(p), corner = tool == "shape" || i == 0 || i == pts.count - 1
            if tool == "shape", i > 0, pts[i - 1].count >= 2 {
                let a = pts[i - 1], d = hypot(p[0] - a[0], p[1] - a[1]), n = Int(d / max(1.5, Double(w)))
                for k in stride(from: 1, to: max(n, 1), by: 1) { let f = Double(k) / Double(n); add(a[0] + (p[0] - a[0]) * f, a[1] + (p[1] - a[1]) * f, w) }
            }
            for _ in 0..<(corner ? 3 : 1) { add(p[0], p[1], w) }
        }
        counter += 1
        let path = PKStrokePath(controlPoints: cps, creationDate: Date().addingTimeInterval(Double(counter) * 1e-4))
        return PKStroke(ink: PKInk(type, color: color), path: path)
    }

    // MARK: Pencil double-tap and squeeze

    /// Double-tap or squeeze the Pencil to switch between the eraser and the tool before it, unless
    /// the user turned that gesture off in Settings.
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        if UIPencilInteraction.preferredTapAction != .ignore { toggleEraser() }
    }
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended, UIPencilInteraction.preferredSqueezeAction != .ignore { toggleEraser() }
    }
    private func toggleEraser() {
        guard let itemId else { return }
        send?(["type": "toggleEraser", "id": itemId])
    }

    // MARK: hold-to-snap (the page recognizes the shape with the Desert Ant Shapes SDK)

    private func strokeBegan(_ gesture: Int) {
        guard let itemId else { return }
        send?(["type": "down", "id": itemId, "gesture": gesture])   // the page loads Shapes on first use
    }

    private func held(_ gesture: Int, _ points: [CGPoint]) {
        guard let itemId, points.count >= 3 else { return }
        let z = max(canvas.zoomScale, 0.01)
        send?(["type": "hold", "id": itemId, "gesture": gesture,
               "points": points.map { [Double($0.x / z), Double($0.y / z), 0.5] }])
    }

    /// The recognized shape, shown over the ink until the Pencil lifts and the page swaps the stroke for it.
    func showSnap(gesture: Int, paths: [[[Double]]], colorHex: String, width: CGFloat) {
        guard gesture == tracker.gesture, tracker.isTracking else { return }
        let z = canvas.zoomScale, path = UIBezierPath()
        for pts in paths where pts.count > 1 {
            path.move(to: CGPoint(x: pts[0][0] * z, y: pts[0][1] * z))
            for p in pts.dropFirst() { path.addLine(to: CGPoint(x: p[0] * z, y: p[1] * z)) }
        }
        preview.strokeColor = UIColor(hex: colorHex).cgColor
        preview.lineWidth = max(2, width * 0.85 * z)
        preview.path = path.cgPath
        if preview.superlayer == nil { canvas.layer.addSublayer(preview) }
        if #available(iOS 17.5, *) { UICanvasFeedbackGenerator(view: canvas).alignmentOccurred(at: tracker.lastLocation) }
    }

    // MARK: pins

    private func docPoint(_ g: UIGestureRecognizer) -> CGPoint {
        let p = g.location(in: canvas), z = max(canvas.zoomScale, 0.01)   // in content coordinates
        return CGPoint(x: p.x / z, y: p.y / z)
    }

    private func pin(near d: CGPoint) -> Int? {
        let r = 27 / max(canvas.zoomScale, 0.01)
        return pinsView.pins.first { hypot($0.at.x - d.x, $0.at.y - d.y) < r }?.n
    }

    @objc private func onTap(_ g: UITapGestureRecognizer) {
        guard let itemId else { return }
        let d = docPoint(g)
        if tool == "eraser" { if let n = pin(near: d) { send?(["type": "unpin", "id": itemId, "n": n]) }; return }
        guard tool == "pin", d.x >= 0, d.y >= 0, d.x <= doc.width, d.y <= doc.height else { return }
        let c = g.location(in: self)     // page coordinates, for the label box
        send?(["type": "pin", "id": itemId, "x": d.x, "y": d.y, "cx": c.x, "cy": c.y])
    }

    @objc private func onErasePan(_ g: UIPanGestureRecognizer) {
        guard let itemId, tool == "eraser", g.state == .changed, let n = pin(near: docPoint(g)) else { return }
        send?(["type": "unpin", "id": itemId, "n": n])
    }
}

/// Identifies a stroke on the canvas. PencilKit strokes are values with no id of their own.
private struct StrokeKey: Hashable {
    let t: Double, n: Int, x: Double, y: Double
    init(_ s: PKStroke) {
        t = s.path.creationDate.timeIntervalSinceReferenceDate
        n = s.path.count
        let p = s.path.first?.location ?? .zero
        x = Double(p.x); y = Double(p.y)
    }
}

/// The user's numbered pins, drawn at a constant size over the canvas.
final class PinsView: UIView {
    struct Pin { let at: CGPoint; let n: Int; let label: String; let color: UIColor }
    var pins: [Pin] = [] { didSet { setNeedsDisplay() } }
    var zoom: CGFloat = 1
    var offset = CGPoint.zero

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        for p in pins {
            let c = CGPoint(x: p.at.x * zoom - offset.x, y: p.at.y * zoom - offset.y), r: CGFloat = 13
            ctx.setFillColor(p.color.cgColor); ctx.setStrokeColor(UIColor.white.cgColor); ctx.setLineWidth(2)
            let circle = CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)
            ctx.fillEllipse(in: circle); ctx.strokeEllipse(in: circle)
            let num = NSAttributedString(string: String(p.n), attributes: [.font: UIFont.systemFont(ofSize: 13, weight: .semibold), .foregroundColor: UIColor.white])
            let ns = num.size()
            num.draw(at: CGPoint(x: c.x - ns.width / 2, y: c.y - ns.height / 2))
            guard !p.label.isEmpty else { continue }
            let text = NSAttributedString(string: p.label, attributes: [.font: UIFont.systemFont(ofSize: 14, weight: .medium), .foregroundColor: UIColor(white: 0.07, alpha: 1)])
            let ts = text.size(), box = CGRect(x: c.x + r + 6, y: c.y - 11, width: ts.width + 12, height: 22)
            let path = UIBezierPath(roundedRect: box, cornerRadius: 6)
            UIColor(white: 1, alpha: 0.93).setFill(); path.fill()
            p.color.setStroke(); path.lineWidth = 1.5; path.stroke()
            text.draw(at: CGPoint(x: box.minX + 6, y: box.midY - ts.height / 2))
        }
    }
}

extension UIColor {
    /// "#rrggbb", or CSS "rgb(r, g, b)" / "rgba(r, g, b, a)" as the page reports computed colours.
    convenience init(hex s: String) {
        let str = s.trimmingCharacters(in: .whitespaces)
        if str.hasPrefix("rgb") {
            let v = str.drop { $0 != "(" }.dropFirst().dropLast().split(separator: ",").compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            if v.count >= 3 { self.init(red: v[0] / 255, green: v[1] / 255, blue: v[2] / 255, alpha: v.count > 3 ? v[3] : 1); return }
        }
        var n: UInt64 = 0
        Scanner(string: str.replacingOccurrences(of: "#", with: "")).scanHexInt64(&n)
        self.init(red: CGFloat((n >> 16) & 255) / 255, green: CGFloat((n >> 8) & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
    }
}

/// Follows one stroke while it is drawn and calls `onHold` once the Pencil stays still for 550 ms, as
/// `holdDetector` in web/snap.js does. It stays in `.possible`, so PencilKit keeps every touch.
final class StrokeTracker: UIGestureRecognizer {
    var onBegin: ((Int) -> Void)?
    var onHold: ((Int, [CGPoint]) -> Void)?
    var onEnd: (() -> Void)?
    private(set) var gesture = 0
    private(set) var isTracking = false
    private(set) var lastLocation = CGPoint.zero
    private var touch: UITouch?
    private var points: [CGPoint] = []
    private var anchor = CGPoint.zero
    private var timer: Timer?
    private var fired = false

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false; delaysTouchesBegan = false; delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard touch == nil, let t = touches.first, let v = view else { return }
        touch = t; gesture += 1; isTracking = true; fired = false
        let p = t.location(in: v)
        points = [p]; anchor = p; lastLocation = p
        onBegin?(gesture)
        restart()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touch, touches.contains(t), let v = view else { return }
        for c in event.coalescedTouches(for: t) ?? [t] { points.append(c.location(in: v)) }
        let p = t.location(in: v); lastLocation = p
        // Content coordinates of the canvas are screen points at any zoom, so this is 4 points on screen.
        if hypot(p.x - anchor.x, p.y - anchor.y) > 4 { anchor = p; if !fired { restart() } }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { finish(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { finish(touches) }

    private func finish(_ touches: Set<UITouch>) {
        guard let t = touch, touches.contains(t) else { return }
        timer?.invalidate(); timer = nil; touch = nil; isTracking = false
        onEnd?()
        state = .failed      // back to .possible for the next stroke
    }

    private func restart() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 0.55, repeats: false) { [weak self] _ in
            guard let self, self.isTracking, !self.fired else { return }
            self.fired = true
            self.onHold?(self.gesture, self.points)
        }
    }
}
