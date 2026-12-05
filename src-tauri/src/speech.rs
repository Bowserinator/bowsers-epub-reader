//! Checks that the system has what it needs to read aloud.

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechSupport {
    pub platform: &'static str,
    /// False when the system's speech service is missing.
    pub engine_installed: bool,
}

pub fn support() -> SpeechSupport {
    SpeechSupport { platform: std::env::consts::OS, engine_installed: engine_installed() }
}

#[cfg(target_os = "linux")]
fn engine_installed() -> bool {
    use std::path::Path;
    const BINARY: &str = "speech-dispatcher";
    let on_path = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|d| d.join(BINARY).is_file()))
        .unwrap_or(false);
    let in_system_dirs = ["/usr/bin", "/usr/sbin", "/usr/local/bin"].iter().any(|d| Path::new(d).join(BINARY).is_file());
    let socket = std::env::var_os("XDG_RUNTIME_DIR")
        .map(|d| Path::new(&d).join("speech-dispatcher/speechd.sock").exists())
        .unwrap_or(false);
    on_path || in_system_dirs || socket
}

#[cfg(not(target_os = "linux"))]
fn engine_installed() -> bool {
    true
}
