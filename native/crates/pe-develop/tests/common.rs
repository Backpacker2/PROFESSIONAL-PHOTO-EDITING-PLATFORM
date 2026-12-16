//! Shared by the integration tests: loads the golden data written by
#![allow(dead_code)] // each test binary uses a different part of this module
//! native/golden/develop.golden.ts (the TypeScript CPU reference renderer).

use pe_develop::settings::{unsupported_settings, DevelopSettings};
use pe_develop::LinearImage;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct GoldenCase {
    pub name: String,
    #[serde(rename = "isRaw")]
    pub is_raw: bool,
    pub settings: serde_json::Value,
    pub encoded: Vec<f32>,
    pub srgb: Vec<f32>,
}

#[derive(Deserialize)]
pub struct Golden {
    pub width: u32,
    pub height: u32,
    pub input: Vec<f32>,
    pub cases: Vec<GoldenCase>,
}

pub fn load() -> Golden {
    serde_json::from_str(include_str!("golden/develop.json")).expect("golden data parses")
}

impl Golden {
    pub fn image(&self) -> LinearImage {
        let mut data = Vec::with_capacity(self.input.len() / 3 * 4);
        for px in self.input.chunks_exact(3) {
            data.extend_from_slice(&[px[0], px[1], px[2], 1.0]);
        }
        LinearImage { width: self.width, height: self.height, data }
    }
}

impl GoldenCase {
    pub fn settings(&self) -> DevelopSettings {
        assert!(unsupported_settings(&self.settings).is_empty(), "{}: case uses settings the port cannot render", self.name);
        serde_json::from_value(self.settings.clone()).expect("settings deserialise")
    }
}

/// Largest absolute difference between two float lists of the same length.
pub fn max_diff(a: &[f32], b: &[f32]) -> (f32, usize) {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).enumerate().fold((0.0, 0), |(m, mi), (i, (x, y))| {
        let d = (x - y).abs();
        if d > m { (d, i) } else { (m, mi) }
    })
}
