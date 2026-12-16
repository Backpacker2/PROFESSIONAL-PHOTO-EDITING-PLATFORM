//! Monotone cubic interpolation (Fritsch–Carlson). Port of `src/modules/develop/curve.ts`.

use crate::settings::CurvePoint;

#[derive(Clone, Copy, Debug)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

pub struct MonotoneCurve {
    xs: Vec<f64>,
    ys: Vec<f64>,
    ms: Vec<f64>,
}

impl MonotoneCurve {
    pub fn new(points: &[Point]) -> Self {
        let mut sorted = points.to_vec();
        // Stable sort, like Array.prototype.sort.
        sorted.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
        let mut sorted = dedupe(&sorted);
        if sorted.is_empty() {
            sorted.push(Point { x: 0.0, y: 0.0 });
            sorted.push(Point { x: 1.0, y: 1.0 });
        }
        if sorted.len() == 1 {
            let p = sorted[0];
            sorted.push(Point { x: p.x + 1.0, y: p.y });
        }
        let xs: Vec<f64> = sorted.iter().map(|p| p.x).collect();
        let ys: Vec<f64> = sorted.iter().map(|p| p.y).collect();
        let ms = tangents(&xs, &ys);
        MonotoneCurve { xs, ys, ms }
    }

    pub fn evaluate(&self, x: f64) -> f64 {
        let (xs, ys, ms) = (&self.xs, &self.ys, &self.ms);
        let n = xs.len();
        if x <= xs[0] {
            return ys[0];
        }
        if x >= xs[n - 1] {
            return ys[n - 1];
        }
        let mut i = 0;
        let mut hi = n - 1;
        while hi - i > 1 {
            let mid = (i + hi) >> 1;
            if xs[mid] <= x {
                i = mid;
            } else {
                hi = mid;
            }
        }
        let h = xs[i + 1] - xs[i];
        let t = (x - xs[i]) / h;
        let t2 = t * t;
        let t3 = t2 * t;
        (2.0 * t3 - 3.0 * t2 + 1.0) * ys[i]
            + (t3 - 2.0 * t2 + t) * h * ms[i]
            + (-2.0 * t3 + 3.0 * t2) * ys[i + 1]
            + (t3 - t2) * h * ms[i + 1]
    }
}

fn dedupe(points: &[Point]) -> Vec<Point> {
    let mut out: Vec<Point> = Vec::with_capacity(points.len());
    for p in points {
        match out.last_mut() {
            Some(last) if (last.x - p.x).abs() < 1e-9 => *last = *p,
            _ => out.push(*p),
        }
    }
    out
}

fn tangents(xs: &[f64], ys: &[f64]) -> Vec<f64> {
    let n = xs.len();
    let d: Vec<f64> = (0..n - 1).map(|i| (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i])).collect();
    let mut m = vec![0.0; n];
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for i in 1..n - 1 {
        m[i] = if d[i - 1] * d[i] <= 0.0 { 0.0 } else { (d[i - 1] + d[i]) / 2.0 };
    }
    for i in 0..n - 1 {
        if d[i] == 0.0 {
            m[i] = 0.0;
            m[i + 1] = 0.0;
            continue;
        }
        let a = m[i] / d[i];
        let b = m[i + 1] / d[i];
        let s = a * a + b * b;
        if s > 9.0 {
            let tau = 3.0 / s.sqrt();
            m[i] = tau * a * d[i];
            m[i + 1] = tau * b * d[i];
        }
    }
    m
}

/// Converts Lightroom-style 0..255 points to a 0..1 curve.
pub fn curve_from_points(points: &[CurvePoint]) -> MonotoneCurve {
    let pts: Vec<Point> = points.iter().map(|p| Point { x: p.x / 255.0, y: p.y / 255.0 }).collect();
    MonotoneCurve::new(&pts)
}
