use orcaxr_cad::{EvalOptions, evaluate_recipe_json};
use serde_json::json;
use std::env;
use std::fs;
use std::process;

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: eval_fixture <recipe.json> [section_z_mm]");
        process::exit(2);
    }
    let text = fs::read_to_string(&args[1]).unwrap_or_else(|e| {
        eprintln!("failed to read {}: {e}", args[1]);
        process::exit(2);
    });
    let section_z_mm = args.get(2).and_then(|s| s.parse::<f64>().ok());
    let opts = EvalOptions {
        section_z_mm,
        ..EvalOptions::default()
    };
    match evaluate_recipe_json(&text, &opts) {
        Ok(model) => {
            println!(
                "{}",
                json!({
                    "ok": true,
                    "recipeHash": model.recipe_hash,
                    "inspection": model.inspection,
                    "evalStepsUsed": model.eval_steps_used,
                    "sectionSvgBytes": model.section_svg.as_ref().map(|s| s.len()),
                })
            );
        }
        Err(err) => {
            println!("{}", json!({ "ok": false, "error": err }));
            process::exit(1);
        }
    }
}
