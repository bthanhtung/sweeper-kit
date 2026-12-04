//! Native macOS application icon extraction as PNG data URLs.
//!
//! Renders each `.app` bundle's real Finder icon (including `.icns` and
//! `Assets.car` asset catalogs) at 72x72px (36pt @2x Retina) entirely in-process
//! via `NSWorkspace::iconForFile`.

use std::path::Path;

/// Pixel size of extracted PNG icons (36pt @2x Retina).
#[cfg(target_os = "macos")]
const ICON_PX: isize = 72;

/// Returns a `data:image/png;base64,...` URI for the icon of `path`, or `None`
/// if unavailable or on non-macOS platforms.
#[cfg(target_os = "macos")]
pub fn app_icon_data_url(path: &Path) -> Option<String> {
    let png = render_icon_png(path)?;
    let mut uri = String::with_capacity("data:image/png;base64,".len() + png.len() * 4 / 3 + 4);
    uri.push_str("data:image/png;base64,");
    base64_encode_into(&png, &mut uri);
    Some(uri)
}

#[cfg(not(target_os = "macos"))]
pub fn app_icon_data_url(_path: &Path) -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
fn render_icon_png(path: &Path) -> Option<Vec<u8>> {
    use objc2::rc::autoreleasepool;
    use objc2::AnyThread;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSGraphicsContext, NSImageInterpolation,
        NSWorkspace,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

    let path_str = path.to_str()?;
    if !path.exists() {
        return None;
    }

    autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        let ns_path = NSString::from_str(path_str);
        let image = workspace.iconForFile(&ns_path);

        let color_space = NSString::from_str("NSCalibratedRGBColorSpace");
        // Safety: standard NSBitmapImageRep initializer with a NULL planes pointer
        // allocates its own RGBA8 backing buffer.
        let rep = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
                NSBitmapImageRep::alloc(),
                std::ptr::null_mut(),
                ICON_PX,
                ICON_PX,
                8,
                4,
                true,
                false,
                &color_space,
                0,
                0,
            )
        }?;

        let ctx = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&ctx));
        ctx.setImageInterpolation(NSImageInterpolation::High);

        let rect = NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(ICON_PX as f64, ICON_PX as f64),
        );
        image.drawInRect(rect);
        ctx.flushGraphics();
        NSGraphicsContext::restoreGraphicsState_class();

        let props = NSDictionary::new();
        let data = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props) }?;
        Some(data.to_vec())
    })
}

/// Standard RFC 4648 base64 encoder with `=` padding (zero external deps).
pub(crate) fn base64_encode_into(bytes: &[u8], out: &mut String) {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut chunks = bytes.chunks_exact(3);
    for c in &mut chunks {
        let n = ((c[0] as u32) << 16) | ((c[1] as u32) << 8) | (c[2] as u32);
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(TABLE[((n >> 6) & 63) as usize] as char);
        out.push(TABLE[(n & 63) as usize] as char);
    }
    let rem = chunks.remainder();
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_rfc4648() {
        let cases = [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"foobar", "Zm9vYmFy"),
        ];
        for (input, expected) in cases {
            let mut out = String::new();
            base64_encode_into(input, &mut out);
            assert_eq!(out, expected);
        }
    }

    #[test]
    fn missing_path_returns_none() {
        assert!(app_icon_data_url(Path::new("/nonexistent/SweeperMissing.app")).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn extracts_png_icon_for_real_system_app() {
        let candidate = Path::new("/System/Applications/Calculator.app");
        if candidate.exists() {
            let uri = app_icon_data_url(candidate).expect("expected icon PNG for Calculator.app");
            assert!(uri.starts_with("data:image/png;base64,iVBOR"));
        }
    }
}
