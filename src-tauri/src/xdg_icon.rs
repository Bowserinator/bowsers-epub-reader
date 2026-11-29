//! Registers a per-user desktop entry and icon so desktops that resolve window icons
//! from the application id can find them when no system entry is installed.

use crate::APP_NAME;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Icon sizes in pixels with their PNG data.
const ICONS: &[(u32, &[u8])] = &[
    (32, include_bytes!("../icons/32x32.png")),
    (128, include_bytes!("../icons/128x128.png")),
    (256, include_bytes!("../icons/128x128@2x.png")),
    (512, include_bytes!("../icons/icon.png")),
];

fn user_data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}

fn system_data_dirs() -> Vec<PathBuf> {
    match std::env::var_os("XDG_DATA_DIRS").filter(|v| !v.is_empty()) {
        Some(v) => std::env::split_paths(&v).collect(),
        None => vec![PathBuf::from("/usr/local/share"), PathBuf::from("/usr/share")],
    }
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if fs::read(path).is_ok_and(|current| current == bytes) {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Replacing the file, rather than rewriting it, makes icon caches notice the change.
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

fn install(data_home: &Path, app_id: &str, exe: &Path) -> io::Result<()> {
    for (size, png) in ICONS {
        let icon = data_home.join(format!("icons/hicolor/{size}x{size}/apps")).join(format!("{app_id}.png"));
        write_if_changed(&icon, png)?;
    }
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName={APP_NAME}\nExec=\"{}\" %f\nIcon={app_id}\nStartupWMClass={app_id}\nNoDisplay=true\nTerminal=false\n",
        exe.display()
    );
    write_if_changed(&data_home.join("applications").join(format!("{app_id}.desktop")), entry.as_bytes())
}

/// Best effort: does nothing when the app is packaged and already provides its own entry.
pub fn register(app_id: &str) {
    if std::env::var_os("FLATPAK_ID").is_some() {
        return;
    }
    let desktop_file = format!("{app_id}.desktop");
    if system_data_dirs().iter().any(|dir| dir.join("applications").join(&desktop_file).exists()) {
        return;
    }
    if let (Some(home), Ok(exe)) = (user_data_home(), std::env::current_exe()) {
        let _ = install(&home, app_id, &exe);
    }
}
