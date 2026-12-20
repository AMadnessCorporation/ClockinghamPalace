use std::path::Path;

use serde::Serialize;
use tauri_plugin_updater::{Updater, UpdaterExt};

pub const REFUSAL_MESSAGE: &str = "Stop the table before updating.";
pub const TRANSLOCATION_MESSAGE: &str =
    "Move Clockingham Palace to Applications before updates can install.";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct UpdateInfo {
    pub version: String,
    pub notes: Option<String>,
}

pub async fn check_update(
    updater: Updater,
    table_running: bool,
) -> Result<Option<UpdateInfo>, String> {
    if table_running {
        return Err(REFUSAL_MESSAGE.to_string());
    }
    let update = updater.check().await.map_err(|error| error.to_string())?;
    Ok(update.map(|update| UpdateInfo {
        version: update.version,
        notes: update.body,
    }))
}

pub fn is_translocated_path(path: &Path) -> bool {
    path.components()
        .any(|component| component.as_os_str() == "AppTranslocation")
}

pub fn translocation_message(path: &Path) -> Option<&'static str> {
    is_translocated_path(path).then_some(TRANSLOCATION_MESSAGE)
}

pub fn updater_from_app<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<Updater, String> {
    #[cfg(debug_assertions)]
    let builder = {
        let mut builder = app.updater_builder();
        if let Ok(endpoint) = std::env::var("CLOCKINGHAM_UPDATE_ENDPOINT") {
            let endpoint = endpoint.trim();
            if !endpoint.is_empty() {
                let url = endpoint
                    .parse()
                    .map_err(|error| format!("Invalid update endpoint: {error}"))?;
                builder = builder
                    .endpoints(vec![url])
                    .map_err(|error| error.to_string())?;
            }
        }
        builder
    };
    #[cfg(not(debug_assertions))]
    let builder = app.updater_builder();
    builder.build().map_err(|error| error.to_string())
}
