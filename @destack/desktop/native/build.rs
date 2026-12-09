use std::error::Error;

/// The app's capability files.
const CAPABILITIES: &str = "capabilities/*.json";

fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    // set the capability pattern, as the default watches a missing directory and rebuilds every time
    tauri_build::try_build(tauri_build::Attributes::new().capabilities_path_pattern(CAPABILITIES))?;

    Ok(())
}
