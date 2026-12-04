//! Moving user data between installations: exporting the store and merging another store into it.

use crate::persistence::{latest_schema_version, Bookmark, Db, Highlight, OVERRIDE_KEYS, SETTING_KEYS};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

const MAX_SETTING_BYTES: usize = 65_536;
const MAX_VALUE_CHARS: usize = 80;

/// One line of the import preview. `old` is None when the value is new, `new` None when it disappears.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Change {
    pub key: String,
    pub old: Option<String>,
    pub new: Option<String>,
}

#[derive(Default, Clone)]
struct BookRow {
    title: Option<String>,
    author: Option<String>,
    language: Option<String>,
    modified_at: Option<String>,
    last_spine_href: Option<String>,
    last_cfi: Option<String>,
    last_percentage: Option<f64>,
    last_opened_at: Option<String>,
}

#[derive(Default, Clone)]
struct Snapshot {
    settings: BTreeMap<String, Value>,
    books: BTreeMap<String, BookRow>,
    overrides: BTreeMap<(String, String), Value>,
    bookmarks: BTreeMap<String, (String, Bookmark)>,
    highlights: BTreeMap<String, (String, Highlight)>,
}

fn err(e: rusqlite::Error) -> String {
    e.to_string()
}

fn read_snapshot(c: &Connection) -> rusqlite::Result<Snapshot> {
    let mut s = Snapshot::default();

    let mut st = c.prepare("SELECT key,value_json FROM settings")?;
    for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (k, v) = r?;
        if let Ok(j) = serde_json::from_str::<Value>(&v) {
            s.settings.insert(k, j);
        }
    }

    let mut st = c.prepare("SELECT book_id,title,author,language,modified_at,last_spine_href,last_cfi,last_percentage,last_opened_at FROM books")?;
    for r in st.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            BookRow {
                title: r.get(1)?,
                author: r.get(2)?,
                language: r.get(3)?,
                modified_at: r.get(4)?,
                last_spine_href: r.get(5)?,
                last_cfi: r.get(6)?,
                last_percentage: r.get(7)?,
                last_opened_at: r.get(8)?,
            },
        ))
    })? {
        let (id, row) = r?;
        s.books.insert(id, row);
    }

    let mut st = c.prepare("SELECT book_id,key,value_json FROM book_overrides")?;
    for r in st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))? {
        let (b, k, v) = r?;
        if let Ok(j) = serde_json::from_str::<Value>(&v) {
            s.overrides.insert((b, k), j);
        }
    }

    let mut st = c.prepare("SELECT id,book_id,cfi,label,chapter_href,created_at FROM bookmarks")?;
    for r in st.query_map([], |r| {
        Ok((
            r.get::<_, String>(1)?,
            Bookmark { id: r.get(0)?, cfi: r.get(2)?, label: r.get(3)?, chapter_href: r.get(4)?, created_at: r.get(5)? },
        ))
    })? {
        let (book, b) = r?;
        s.bookmarks.insert(b.id.clone(), (book, b));
    }

    let mut st = c.prepare(
        "SELECT id,book_id,cfi_range,color,selected_text,quote_prefix,quote_suffix,spine_href,created_at,updated_at FROM highlights",
    )?;
    for r in st.query_map([], |r| {
        Ok((
            r.get::<_, String>(1)?,
            Highlight {
                id: r.get(0)?, cfi_range: r.get(2)?, color: r.get(3)?, selected_text: r.get(4)?, quote_prefix: r.get(5)?,
                quote_suffix: r.get(6)?, spine_href: r.get(7)?, created_at: r.get(8)?, updated_at: r.get(9)?,
            },
        ))
    })? {
        let (book, h) = r?;
        s.highlights.insert(h.id.clone(), (book, h));
    }
    Ok(s)
}

fn read_store(path: &Path) -> Result<Snapshot, String> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| format!("cannot open the file: {e}"))?;
    let not_a_store = |_| "this is not a Bowser's Epub Reader store".to_string();
    let version: i64 = c
        .query_row("SELECT COALESCE(MAX(version),0) FROM schema_migrations", [], |r| r.get(0))
        .map_err(not_a_store)?;
    if version > latest_schema_version() {
        return Err("this store was made by a newer version of the app".into());
    }
    read_snapshot(&c).map_err(not_a_store)
}

/// Writes a consistent copy of the user's data to `dest`, replacing any file already there.
pub fn export_store(db: &Db, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        std::fs::remove_file(dest).map_err(|e| format!("cannot replace the file: {e}"))?;
    }
    {
        let conn = db.lock()?;
        conn.execute("VACUUM INTO ?1", params![dest.to_string_lossy()]).map_err(err)?;
    }
    let out = Connection::open(dest).map_err(err)?;
    out.execute_batch("DELETE FROM search_sections; DELETE FROM dictionary_entries; DELETE FROM dictionaries;").map_err(err)?;
    out.pragma_update(None, "journal_mode", "DELETE").ok();
    out.execute_batch("VACUUM;").map_err(err)
}

fn merge(c: &Connection, inc: &Snapshot) -> rusqlite::Result<()> {
    for (k, v) in &inc.settings {
        let text = v.to_string();
        if !SETTING_KEYS.contains(&k.as_str()) || text.len() > MAX_SETTING_BYTES {
            continue;
        }
        c.execute(
            "INSERT INTO settings(key,value_json,updated_at) VALUES (?1,?2,?3)
             ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at",
            params![k, text, crate::persistence::now_iso()],
        )?;
    }

    for (id, b) in &inc.books {
        c.execute(
            "INSERT INTO books(book_id,title,author,language,modified_at,last_spine_href,last_cfi,last_percentage,last_opened_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(book_id) DO UPDATE SET last_cfi=excluded.last_cfi, last_percentage=excluded.last_percentage,
               last_spine_href=excluded.last_spine_href, last_opened_at=excluded.last_opened_at
             WHERE COALESCE(excluded.last_opened_at,'') > COALESCE(books.last_opened_at,'')",
            params![id, b.title, b.author, b.language, b.modified_at, b.last_spine_href, b.last_cfi, b.last_percentage, b.last_opened_at],
        )?;
    }

    for ((book, key), v) in &inc.overrides {
        if !inc.books.contains_key(book) || !OVERRIDE_KEYS.contains(&key.as_str()) {
            continue;
        }
        c.execute(
            "INSERT INTO book_overrides(book_id,key,value_json) VALUES (?1,?2,?3)
             ON CONFLICT(book_id,key) DO UPDATE SET value_json=excluded.value_json",
            params![book, key, v.to_string()],
        )?;
    }

    for (book, b) in inc.bookmarks.values() {
        if !inc.books.contains_key(book) {
            continue;
        }
        c.execute(
            "INSERT OR IGNORE INTO bookmarks(id,book_id,cfi,label,chapter_href,created_at)
             SELECT ?1,?2,?3,?4,?5,?6 WHERE NOT EXISTS (SELECT 1 FROM bookmarks WHERE book_id=?2 AND cfi=?3)",
            params![b.id, book, b.cfi, b.label, b.chapter_href, b.created_at],
        )?;
    }

    for (book, h) in inc.highlights.values() {
        if !inc.books.contains_key(book) {
            continue;
        }
        let same_id: Option<String> = c
            .query_row("SELECT updated_at FROM highlights WHERE id=?1", params![h.id], |r| r.get(0))
            .ok();
        if let Some(local) = same_id {
            if h.updated_at > local {
                c.execute(
                    "UPDATE highlights SET cfi_range=?2,color=?3,selected_text=?4,quote_prefix=?5,quote_suffix=?6,spine_href=?7,updated_at=?8 WHERE id=?1",
                    params![h.id, h.cfi_range, h.color, h.selected_text, h.quote_prefix, h.quote_suffix, h.spine_href, h.updated_at],
                )?;
            }
            continue;
        }
        let same_range: Option<String> = c
            .query_row("SELECT updated_at FROM highlights WHERE book_id=?1 AND cfi_range=?2", params![book, h.cfi_range], |r| r.get(0))
            .ok();
        if let Some(local) = same_range {
            if h.updated_at <= local {
                continue;
            }
            c.execute("DELETE FROM highlights WHERE book_id=?1 AND cfi_range=?2", params![book, h.cfi_range])?;
        }
        c.execute(
            "INSERT INTO highlights(id,book_id,cfi_range,color,selected_text,quote_prefix,quote_suffix,spine_href,created_at,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![h.id, book, h.cfi_range, h.color, h.selected_text, h.quote_prefix, h.quote_suffix, h.spine_href, h.created_at, h.updated_at],
        )?;
    }
    Ok(())
}

fn show(v: &Value) -> String {
    let t = v.to_string();
    if t.chars().count() <= MAX_VALUE_CHARS {
        return t;
    }
    let cut: String = t.chars().take(MAX_VALUE_CHARS - 1).collect();
    format!("{cut}…")
}

fn percent(p: Option<f64>) -> Option<String> {
    p.map(|p| format!("{:.0}%", p * 100.0))
}

fn book_name(s: &Snapshot, id: &str) -> String {
    s.books
        .get(id)
        .and_then(|b| b.title.clone().filter(|t| !t.is_empty()))
        .unwrap_or_else(|| id.chars().take(8).collect())
}

fn count_by_book<'a>(items: impl Iterator<Item = &'a String>) -> BTreeMap<&'a String, usize> {
    let mut m = BTreeMap::new();
    for b in items {
        *m.entry(b).or_insert(0) += 1;
    }
    m
}

fn diff(before: &Snapshot, after: &Snapshot) -> Vec<Change> {
    let mut out = Vec::new();
    let mut push = |key: String, old: Option<String>, new: Option<String>| {
        if old != new {
            out.push(Change { key, old, new });
        }
    };

    for k in before.settings.keys().chain(after.settings.keys()).collect::<std::collections::BTreeSet<_>>() {
        push(format!("settings.{k}"), before.settings.get(k).map(show), after.settings.get(k).map(show));
    }

    for (id, b) in &after.books {
        let name = book_name(after, id);
        match before.books.get(id) {
            None => push(format!("book[{name}]"), None, Some("added".into())),
            Some(old) => push(format!("book[{name}].position"), percent(old.last_percentage), percent(b.last_percentage)),
        }
    }

    for ((book, key), v) in &after.overrides {
        let old = before.overrides.get(&(book.clone(), key.clone()));
        push(format!("book[{}].{key}", book_name(after, book)), old.map(show), Some(show(v)));
    }

    let counts = |s: &Snapshot| {
        (
            count_by_book(s.bookmarks.values().map(|(b, _)| b)).into_iter().map(|(k, v)| (k.clone(), v)).collect::<BTreeMap<_, _>>(),
            count_by_book(s.highlights.values().map(|(b, _)| b)).into_iter().map(|(k, v)| (k.clone(), v)).collect::<BTreeMap<_, _>>(),
        )
    };
    let ((bm_before, hl_before), (bm_after, hl_after)) = (counts(before), counts(after));
    for (label, was, now) in [("bookmarks", &bm_before, &bm_after), ("highlights", &hl_before, &hl_after)] {
        for (book, n) in now {
            let old = was.get(book).copied().unwrap_or(0);
            push(format!("book[{}].{label}", book_name(after, book)), Some(old.to_string()), Some(n.to_string()));
        }
    }
    out
}

/// Merges the store at `path` into the user's data and lists what changes. Nothing is kept unless `apply` is set.
pub fn merge_store(db: &Db, path: &Path, apply: bool) -> Result<Vec<Change>, String> {
    let incoming = read_store(path)?;
    let mut conn = db.lock()?;
    let before = read_snapshot(&conn).map_err(err)?;
    let tx = conn.transaction().map_err(err)?;
    merge(&tx, &incoming).map_err(err)?;
    let after = read_snapshot(&tx).map_err(err)?;
    if apply {
        tx.commit().map_err(err)?;
    } else {
        tx.rollback().map_err(err)?;
    }
    Ok(diff(&before, &after))
}
