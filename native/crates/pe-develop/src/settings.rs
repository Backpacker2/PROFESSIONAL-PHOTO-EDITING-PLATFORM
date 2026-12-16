//! Develop settings: the part of `DevelopSettings` (src/modules/develop/settings.ts) that the Rust
//! port renders so far. The JSON shape is the same as in `.pepedit` files, so a settings object
//! written by the web app deserialises here; fields this port does not know are ignored by serde
//! and reported by [`unsupported_settings`], never silently dropped.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CurvePoint {
    pub x: f64,
    pub y: f64,
}

pub fn identity_curve() -> Vec<CurvePoint> {
    vec![CurvePoint { x: 0.0, y: 0.0 }, CurvePoint { x: 255.0, y: 255.0 }]
}

/// True when the point curve is the identity line.
pub fn is_identity_curve(points: &[CurvePoint]) -> bool {
    points.iter().all(|p| (p.x - p.y).abs() < 1e-6)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WhiteBalance {
    pub mode: String,
    pub temperature: f64,
    pub tint: f64,
}

impl Default for WhiteBalance {
    fn default() -> Self {
        WhiteBalance { mode: "asShot".into(), temperature: 0.0, tint: 0.0 }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Light {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub whites: f64,
    pub blacks: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneCurve {
    pub highlights: f64,
    pub lights: f64,
    pub darks: f64,
    pub shadows: f64,
    pub shadow_split: f64,
    pub midtone_split: f64,
    pub highlight_split: f64,
    pub master: Vec<CurvePoint>,
    pub red: Vec<CurvePoint>,
    pub green: Vec<CurvePoint>,
    pub blue: Vec<CurvePoint>,
}

impl Default for ToneCurve {
    fn default() -> Self {
        ToneCurve {
            highlights: 0.0,
            lights: 0.0,
            darks: 0.0,
            shadows: 0.0,
            shadow_split: 25.0,
            midtone_split: 50.0,
            highlight_split: 75.0,
            master: identity_curve(),
            red: identity_curve(),
            green: identity_curve(),
            blue: identity_curve(),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Color {
    pub vibrance: f64,
    pub saturation: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DevelopSettings {
    pub profile: String,
    pub profile_amount: f64,
    pub white_balance: WhiteBalance,
    pub light: Light,
    pub tone_curve: ToneCurve,
    pub color: Color,
}

impl Default for DevelopSettings {
    fn default() -> Self {
        DevelopSettings {
            profile: "standard".into(),
            profile_amount: 100.0,
            white_balance: WhiteBalance::default(),
            light: Light::default(),
            tone_curve: ToneCurve::default(),
            color: Color::default(),
        }
    }
}

fn clamp_or_zero(v: f64, min: f64, max: f64) -> f64 {
    if v.is_finite() {
        v.clamp(min, max)
    } else {
        0.0
    }
}

impl DevelopSettings {
    /// Clamps every slider into its valid range (the RANGES table in settings.ts).
    pub fn clamped(&self) -> DevelopSettings {
        let mut s = self.clone();
        s.profile_amount = clamp_or_zero(s.profile_amount, 0.0, 200.0);
        s.white_balance.temperature = clamp_or_zero(s.white_balance.temperature, -100.0, 100.0);
        s.white_balance.tint = clamp_or_zero(s.white_balance.tint, -100.0, 100.0);
        s.light.exposure = clamp_or_zero(s.light.exposure, -5.0, 5.0);
        for v in [&mut s.light.contrast, &mut s.light.highlights, &mut s.light.shadows, &mut s.light.whites, &mut s.light.blacks] {
            *v = clamp_or_zero(*v, -100.0, 100.0);
        }
        let tc = &mut s.tone_curve;
        for v in [&mut tc.highlights, &mut tc.lights, &mut tc.darks, &mut tc.shadows] {
            *v = clamp_or_zero(*v, -100.0, 100.0);
        }
        tc.shadow_split = clamp_or_zero(tc.shadow_split, 10.0, 70.0);
        tc.midtone_split = clamp_or_zero(tc.midtone_split, 20.0, 80.0);
        tc.highlight_split = clamp_or_zero(tc.highlight_split, 30.0, 90.0);
        s.color.vibrance = clamp_or_zero(s.color.vibrance, -100.0, 100.0);
        s.color.saturation = clamp_or_zero(s.color.saturation, -100.0, 100.0);
        s
    }
}

/// The web app's default settings (written by native/golden/develop.golden.ts).
const WEB_DEFAULTS: &str = include_str!("../tests/golden/default-settings.json");

/// Top-level groups this port renders (`profile` is checked separately below). Everything else
/// must be at its default value.
const SUPPORTED_GROUPS: [&str; 6] = ["profile", "profileAmount", "whiteBalance", "light", "toneCurve", "color"];

/// Dotted paths of settings that differ from the web app's defaults but are not rendered by
/// this port yet (for example `effects.clarity`), plus settings it renders only in part
/// (another profile than Standard, automatic white balance).
pub fn unsupported_settings(settings: &Value) -> Vec<String> {
    let defaults: Value = serde_json::from_str(WEB_DEFAULTS).expect("embedded defaults are valid JSON");
    let mut out = Vec::new();
    if let (Some(obj), Some(def)) = (settings.as_object(), defaults.as_object()) {
        for (key, value) in obj {
            if SUPPORTED_GROUPS.contains(&key.as_str()) {
                continue;
            }
            match def.get(key) {
                Some(d) => diff(key, value, d, &mut out),
                None => out.push(key.clone()),
            }
        }
    }
    if settings.get("profile").and_then(Value::as_str).is_some_and(|p| p != "standard") {
        out.push("profile".into());
    }
    if settings.pointer("/whiteBalance/mode").and_then(Value::as_str).is_some_and(|m| m != "asShot") {
        out.push("whiteBalance.mode".into());
    }
    out
}

fn diff(path: &str, value: &Value, default: &Value, out: &mut Vec<String>) {
    match (value, default) {
        (Value::Object(v), Value::Object(d)) => {
            for (k, child) in v {
                let p = format!("{path}.{k}");
                match d.get(k) {
                    Some(dc) => diff(&p, child, dc, out),
                    None => out.push(p),
                }
            }
        }
        (Value::Number(a), Value::Number(b)) => {
            if (a.as_f64().unwrap_or(f64::NAN) - b.as_f64().unwrap_or(f64::NAN)).abs() > 1e-9 {
                out.push(path.to_string());
            }
        }
        _ => {
            if value != default {
                out.push(path.to_string());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_defaults_deserialise_to_rust_defaults() {
        let v: Value = serde_json::from_str(WEB_DEFAULTS).unwrap();
        let s: DevelopSettings = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(s, DevelopSettings::default());
        assert!(unsupported_settings(&v).is_empty());
    }

    #[test]
    fn reports_settings_it_cannot_render() {
        let mut v: Value = serde_json::from_str(WEB_DEFAULTS).unwrap();
        v["effects"]["clarity"] = 30.into();
        v["profile"] = "vivid".into();
        v["light"]["exposure"] = 1.into();
        let list = unsupported_settings(&v);
        assert_eq!(list, vec!["effects.clarity".to_string(), "profile".to_string()]);
    }
}
