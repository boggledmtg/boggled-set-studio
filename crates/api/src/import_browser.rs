use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct Directory {
    path: PathBuf,
    parent: Option<PathBuf>,
    locations: Vec<Location>,
    entries: Vec<Entry>,
}

#[derive(Serialize)]
struct Location {
    name: String,
    path: PathBuf,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    path: PathBuf,
    directory: bool,
}

pub(crate) fn browse(path: Option<&Path>, support: &Path) -> std::io::Result<Directory> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
        .unwrap_or_else(|| support.to_path_buf());
    let path = crate::normalize(path.unwrap_or(&home));
    let mut entries = Vec::new();
    for file in fs::read_dir(&path)? {
        let file = file?;
        let path = file.path();
        let kind = file.file_type()?;
        let (directory, regular) = if kind.is_symlink() {
            let Ok(target) = fs::metadata(&path) else {
                continue;
            };
            (target.is_dir(), target.is_file())
        } else {
            (kind.is_dir(), kind.is_file())
        };
        if directory || regular {
            entries.push(Entry {
                name: file.file_name().to_string_lossy().into_owned(),
                path,
                directory,
            });
        }
    }
    entries.sort_by_key(|entry| {
        (
            !entry.directory,
            entry.name.to_lowercase(),
            entry.name.clone(),
        )
    });
    let mut locations = vec![
        Location {
            name: "Home".into(),
            path: home,
        },
        Location {
            name: "BSS sets".into(),
            path: support.join("sets"),
        },
    ];
    for root in roots() {
        locations.push(Location {
            name: root.display().to_string(),
            path: root,
        });
    }
    Ok(Directory {
        parent: path.parent().map(Path::to_path_buf),
        path,
        locations,
        entries,
    })
}

#[cfg(windows)]
fn roots() -> Vec<PathBuf> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
    }
    // GetLogicalDrives takes no pointers and returns a bit per drive letter.
    let drives = unsafe { GetLogicalDrives() };
    (b'A'..=b'Z')
        .filter(|letter| drives & (1 << (letter - b'A')) != 0)
        .map(|letter| PathBuf::from(format!("{}:\\", char::from(letter))))
        .collect()
}

#[cfg(not(windows))]
fn roots() -> Vec<PathBuf> {
    vec![PathBuf::from("/")]
}
