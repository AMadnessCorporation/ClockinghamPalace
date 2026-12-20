use serde::{Deserialize, Serialize};
use std::process::Command;

const SERVICE: &str = "com.clockingham.palace";
const ACCOUNT_SETTINGS: &str = "turn.settings";

const HOST_TURN_ENV: [&str; 6] = [
    "TURN_KEY_ID",
    "TURN_KEY_API_TOKEN",
    "TURN_URLS",
    "TURN_USERNAME",
    "TURN_CREDENTIAL",
    "TURN_URL",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TurnSettings {
    pub enabled: bool,
    pub key_id: String,
    pub api_token: String,
}

pub trait SecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, value: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

struct KeyringSecretStore {
    service: String,
    store: tauri_plugin_keyring_store::KeyringStore,
}

impl KeyringSecretStore {
    fn new() -> Self {
        let service = keyring_service();
        Self {
            store: tauri_plugin_keyring_store::KeyringStore::new(service.clone()),
            service,
        }
    }
}

fn keyring_service() -> String {
    #[cfg(debug_assertions)]
    if let Ok(service) = std::env::var("CLOCKINGHAM_KEYRING_SERVICE") {
        if !service.trim().is_empty() {
            return service;
        }
    }
    SERVICE.to_string()
}

#[cfg(target_os = "macos")]
fn mac_fallback<T>(
    primary: Result<T, String>,
    fallback: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    match primary {
        Ok(value) => Ok(value),
        Err(primary_error) => fallback().map_err(|fallback_error| {
            format!("{primary_error}; fallback keychain failed: {fallback_error}")
        }),
    }
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        let primary = self
            .store
            .get_password(account)
            .map_err(|error| error.to_string());
        #[cfg(target_os = "macos")]
        return mac_fallback(primary, || mac::get(&self.service, account));
        #[cfg(not(target_os = "macos"))]
        primary
    }

    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        let primary = self
            .store
            .set_password(account, value)
            .map_err(|error| error.to_string());
        #[cfg(target_os = "macos")]
        return mac_fallback(primary, || mac::set(&self.service, account, value));
        #[cfg(not(target_os = "macos"))]
        primary
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        let primary = self
            .store
            .delete(account)
            .map_err(|error| error.to_string());
        #[cfg(target_os = "macos")]
        return mac_fallback(primary, || mac::delete(&self.service, account));
        #[cfg(not(target_os = "macos"))]
        primary
    }
}

// When HOME is redirected (tests, sandboxes) macOS has no default keychain; use the user's real login keychain.
#[cfg(target_os = "macos")]
mod mac {
    use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};
    use std::ffi::CStr;
    use std::path::PathBuf;

    fn keychain() -> Result<SecKeychain, String> {
        if let Ok(keychain) = SecKeychain::default_for_domain(SecPreferencesDomain::User) {
            return Ok(keychain);
        }
        let home = real_home()?;
        SecKeychain::open(PathBuf::from(home).join("Library/Keychains/login.keychain-db"))
            .map_err(|error| error.to_string())
    }

    fn real_home() -> Result<String, String> {
        unsafe {
            let passwd = libc::getpwuid(libc::getuid());
            if passwd.is_null() || (*passwd).pw_dir.is_null() {
                return Err("Could not find the user home folder".to_string());
            }
            Ok(CStr::from_ptr((*passwd).pw_dir)
                .to_string_lossy()
                .into_owned())
        }
    }

    pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
        let keychain = keychain()?;
        match keychain.find_generic_password(service, account) {
            Ok((bytes, _)) => String::from_utf8(bytes.to_vec())
                .map(Some)
                .map_err(|error| error.to_string()),
            Err(error) if error.code() == -25300 => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn set(service: &str, account: &str, value: &str) -> Result<(), String> {
        keychain()?
            .set_generic_password(service, account, value.as_bytes())
            .map_err(|error| error.to_string())
    }

    pub fn delete(service: &str, account: &str) -> Result<(), String> {
        let keychain = keychain()?;
        match keychain.find_generic_password(service, account) {
            Ok((_, item)) => {
                item.delete();
                Ok(())
            }
            Err(error) if error.code() == -25300 => Ok(()),
            Err(error) => Err(error.to_string()),
        }
    }
}

#[cfg(debug_assertions)]
struct MemorySecretStore;

#[cfg(debug_assertions)]
static MEMORY: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::OnceLock::new();

#[cfg(debug_assertions)]
fn memory() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    MEMORY.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[cfg(debug_assertions)]
impl SecretStore for MemorySecretStore {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        Ok(memory()
            .lock()
            .map_err(|_| "memory store unavailable".to_string())?
            .get(account)
            .cloned())
    }

    fn set(&self, account: &str, value: &str) -> Result<(), String> {
        memory()
            .lock()
            .map_err(|_| "memory store unavailable".to_string())?
            .insert(account.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        memory()
            .lock()
            .map_err(|_| "memory store unavailable".to_string())?
            .remove(account);
        Ok(())
    }
}

fn store() -> Box<dyn SecretStore> {
    #[cfg(debug_assertions)]
    if std::env::var("CLOCKINGHAM_KEYRING_MEMORY").as_deref() == Ok("1") {
        return Box::new(MemorySecretStore);
    }
    Box::new(KeyringSecretStore::new())
}

pub fn load_settings() -> Result<TurnSettings, String> {
    let store = store();
    let Some(raw) = store.get(ACCOUNT_SETTINGS)? else {
        return Ok(TurnSettings::default());
    };
    Ok(serde_json::from_str::<TurnSettings>(&raw).unwrap_or_default())
}

pub fn save_settings(settings: &TurnSettings) -> Result<(), String> {
    let store = store();
    let encoded = serde_json::to_string(settings).unwrap_or_default();
    store
        .set(ACCOUNT_SETTINGS, &encoded)
        .map_err(|error| format!("Could not save TURN settings: {}", redact_text(&error, settings)))
}

pub fn clear_settings() -> Result<(), String> {
    store().delete(ACCOUNT_SETTINGS)
}

pub fn redact_text(text: &str, settings: &TurnSettings) -> String {
    let mut secrets: Vec<&str> = [settings.key_id.trim(), settings.api_token.trim()]
        .into_iter()
        .filter(|secret| !secret.is_empty())
        .collect();
    secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
    let mut redacted = text.to_string();
    for secret in secrets {
        redacted = redacted.replace(secret, "[redacted]");
    }
    redacted
}

pub fn apply_host_turn(command: &mut Command, settings: &TurnSettings) {
    for key in HOST_TURN_ENV {
        command.env_remove(key);
    }
    if settings.enabled {
        command.arg("--turn");
        command.env("TURN_KEY_ID", settings.key_id.trim());
        command.env("TURN_KEY_API_TOKEN", settings.api_token.trim());
    }
}
