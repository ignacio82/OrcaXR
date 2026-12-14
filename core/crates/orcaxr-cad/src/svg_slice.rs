use crate::backend::ContourLoops2d;
use crate::budget::{CadError, DiagnosticCode};
use std::fmt::Write;

/// Generates a bounded (`<= max_svg_bytes`) 2D vector SVG projection of a Z-slice contour set.
/// Never allocates an RGBA framebuffer; coordinates are emitted in Z-up mm (Y inverted for SVG viewBox).
pub fn render_section_svg(
    z_mm: f64,
    labeled_loops: &[(&str, &ContourLoops2d)],
    max_svg_bytes: usize,
) -> Result<String, CadError> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for (_, loops) in labeled_loops {
        for contour in *loops {
            for p in contour {
                if p[0] < min_x {
                    min_x = p[0];
                }
                if p[0] > max_x {
                    max_x = p[0];
                }
                if p[1] < min_y {
                    min_y = p[1];
                }
                if p[1] > max_y {
                    max_y = p[1];
                }
            }
        }
    }

    if !min_x.is_finite() {
        return Ok(format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 10 10\" data-z-mm=\"{z_mm:.3}\"><!-- empty slice --></svg>"
        ));
    }

    let pad = 2.0;
    let vx = min_x - pad;
    let vy = -max_y - pad;
    let vw = (max_x - min_x + 2.0 * pad).max(1.0);
    let vh = (max_y - min_y + 2.0 * pad).max(1.0);
    let stroke_w = (vw.max(vh) * 0.004).clamp(0.05, 0.5);

    let palette = [
        "#2563eb", "#dc2626", "#16a34a", "#d97706", "#7c3aed", "#0891b2",
    ];
    let mut svg = String::with_capacity(2048);
    let _ = write!(
        &mut svg,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"{vx:.3} {vy:.3} {vw:.3} {vh:.3}\" data-z-mm=\"{z_mm:.3}\">"
    );

    for (idx, (tag, loops)) in labeled_loops.iter().enumerate() {
        if loops.is_empty() {
            continue;
        }
        let color = palette[idx % palette.len()];
        let _ = write!(
            &mut svg,
            "<g data-body=\"{}\" fill=\"{color}\" fill-opacity=\"0.12\" fill-rule=\"evenodd\" stroke=\"{color}\" stroke-width=\"{stroke_w:.3}\"><path d=\"",
            escape_xml(tag)
        );
        for contour in *loops {
            if contour.len() < 2 {
                continue;
            }
            let _ = write!(&mut svg, "M{:.3},{:.3}", contour[0][0], -contour[0][1]);
            for p in &contour[1..] {
                let _ = write!(&mut svg, "L{:.3},{:.3}", p[0], -p[1]);
                if svg.len() + 64 > max_svg_bytes {
                    return Err(CadError::new(
                        DiagnosticCode::BudgetExceeded,
                        format!("2D Z-section SVG exceeded {max_svg_bytes} byte limit"),
                        None,
                    ));
                }
            }
            svg.push('Z');
        }
        svg.push_str("\"/></g>");
    }
    svg.push_str("</svg>");

    if svg.len() > max_svg_bytes {
        return Err(CadError::new(
            DiagnosticCode::BudgetExceeded,
            format!(
                "2D Z-section SVG ({} bytes) exceeded {max_svg_bytes} byte limit",
                svg.len()
            ),
            None,
        ));
    }
    Ok(svg)
}

fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c => out.push(c),
        }
    }
    out
}
