pub mod scanner;

use rusqlite::Connection;
use std::path::Path;

pub fn open(db_path: &Path) -> anyhow::Result<Connection> {
    let conn = Connection::open(db_path)?;
    conn.execute_batch(include_str!("schema.sql"))?;
    migrate(&conn)?;
    Ok(conn)
}

/// `CREATE TABLE IF NOT EXISTS` en schema.sql no hace nada si la tabla ya
/// existe pero le falta una columna nueva (una base de una versión anterior
/// de Sonora) — a diferencia de agregar una tabla nueva entera (que sí
/// funciona sola), agregar una COLUMNA a `tracks` necesita este paso
/// aparte. Primera vez que hace falta en este proyecto (punto 5, ronda H).
fn migrate(conn: &Connection) -> anyhow::Result<()> {
    let has_embedded_rating: bool = conn
        .prepare("PRAGMA table_info(tracks)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == "embedded_rating");
    if !has_embedded_rating {
        conn.execute("ALTER TABLE tracks ADD COLUMN embedded_rating INTEGER", [])?;
    }
    Ok(())
}
