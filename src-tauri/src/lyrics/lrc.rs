//! Parser de letras sincronizadas (.lrc y variante "enhanced LRC" con
//! timestamps por palabra, que es lo que permite el efecto estilo Spotify
//! de resaltar palabra por palabra en vez de solo línea por línea).
//!
//! LRC estándar:   [00:12.34]Línea de la canción
//! Enhanced LRC:   [00:12.34]<00:12.34>Una <00:12.80>palabra <00:13.10>a la vez

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricWord {
    pub start_ms: u32,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyricLine {
    pub start_ms: u32,
    pub text: String,
    /// Presente solo si el archivo trae timestamps por palabra (enhanced LRC).
    pub words: Option<Vec<LyricWord>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SyncedLyrics {
    pub lines: Vec<LyricLine>,
    /// true si al menos una línea tiene timestamps por palabra.
    pub has_word_level_sync: bool,
    /// Bug real (reporte del usuario): "antes sentía que la mayoría de
    /// canciones estaban muy bien sincronizadas de manera predeterminada,
    /// ahora es como que ninguna lo está sin hacerlo manual". Causa: se
    /// había agregado letra embebida (tag del archivo) como respaldo de
    /// letra LOCAL, consultada ANTES que LRCLIB — pero la letra embebida
    /// casi siempre es texto plano sin sincronía real (viene de un editor
    /// de metadata externo), así que terminaba tapando la sincronía DE
    /// VERDAD que LRCLIB sí tenía para la mayoría de canciones, apenas
    /// hubiera algo (lo que sea) escrito en el tag. `false` cuando los
    /// timestamps son reales (parseados de un LRC de verdad, local o de
    /// LRCLIB); `true` cuando son inventados por `build_synthetic_lines`
    /// (repartidos parejo a lo largo de la duración) — el frontend usa
    /// esto para no dejar que una sincronía inventada le gane el paso a
    /// una de verdad todavía no consultada (ver `lyrics-loader.ts`).
    #[serde(default)]
    pub is_synthetic_sync: bool,
    /// Renglones de texto que el .lrc trae SIN marca de tiempo (lo que quedó por sincronizar en el
    /// sincronizador): se conservan para no perderlos, pero no se reproducen ni mueven la letra.
    #[serde(default)]
    pub untimed: Vec<String>,
}

fn parse_timestamp(s: &str) -> Option<u32> {
    // "mm:ss", "mm:ss.xx" o "mm:ss.xxx" (algunos .lrc omiten la fracción)
    let (min_str, rest) = s.split_once(':')?;
    let (sec_str, frac_str) = match rest.split_once('.') {
        Some((sec, frac)) => (sec, frac),
        None => (rest, ""),
    };
    let min: u32 = min_str.parse().ok()?;
    let sec: u32 = sec_str.parse().ok()?;
    let frac_ms = if frac_str.is_empty() {
        0
    } else {
        // Se normaliza a milisegundos mirando los primeros 3 dígitos
        // ("5" -> 500, "25" -> 250, "250" -> 250, "2500" -> 250).
        let digits: String = frac_str.chars().take(3).collect();
        let value: u32 = digits.parse().ok()?;
        match digits.len() {
            1 => value * 100,
            2 => value * 10,
            _ => value,
        }
    };
    Some(min * 60_000 + sec * 1000 + frac_ms)
}

pub fn parse(raw: &str) -> SyncedLyrics {
    let mut lines = Vec::new();
    let mut has_word_level_sync = false;
    let mut rest = raw;

    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        if !rest.starts_with('[') {
            // Contenido sin timestamp antes del próximo '[' (poco común,
            // pero por las dudas saltamos hasta ahí en vez de trabarnos).
            match rest.find('[') {
                Some(idx) => {
                    rest = &rest[idx..];
                    continue;
                }
                None => break,
            }
        }

        // Tags de tiempo consecutivos al arranque de esta entrada:
        // [00:12.34][00:45.00]Letra repetida en dos momentos.
        let mut timestamps = Vec::new();
        loop {
            if !rest.starts_with('[') {
                break;
            }
            let Some(close) = rest.find(']') else { break };
            let tag = &rest[1..close];
            if is_timestamp_tag(tag) {
                if let Some(ms) = parse_timestamp(tag) {
                    timestamps.push(ms);
                }
                rest = &rest[close + 1..];
            } else {
                // Tag de metadata (ar/ti/al/by/offset) u otra cosa: no es
                // parte de esta entrada, cortamos acá.
                break;
            }
        }
        if timestamps.is_empty() {
            // Era puramente un tag de metadata sin ningún timestamp de
            // letra — lo saltamos entero y seguimos escaneando.
            match rest.find(']') {
                Some(close) => {
                    rest = &rest[close + 1..];
                    continue;
                }
                None => break,
            }
        }

        // Punto 24: el texto de esta entrada llega hasta el próximo tag de
        // timestamp O hasta el próximo salto de línea real, lo que venga
        // primero — así, aunque el archivo tenga varias entradas pegadas
        // en una sola línea física (sin \n entre ellas), igual se separan
        // bien en vez de quedar todas concatenadas como una sola letra.
        let newline_pos = rest.find(['\n', '\r']).unwrap_or(rest.len());
        let next_tag_pos = find_next_timestamp_tag(rest).unwrap_or(rest.len());
        let text_end = newline_pos.min(next_tag_pos);
        let text_part = rest[..text_end].trim();
        rest = &rest[text_end..];

        let words = parse_word_level(text_part);
        if words.is_some() {
            has_word_level_sync = true;
        }
        let plain_text = strip_word_tags(text_part);

        for ts in timestamps {
            lines.push(LyricLine {
                start_ms: ts,
                text: plain_text.clone(),
                words: words.clone(),
            });
        }
    }

    lines.sort_by_key(|l| l.start_ms);
    // Renglones de texto sin marca de tiempo (los pendientes del sincronizador), solo si ya hay algo sincronizado.
    let untimed = if lines.is_empty() {
        Vec::new()
    } else {
        raw.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && (!l.starts_with('[') || is_bracket_text(l)))
            .map(str::to_string)
            .collect()
    };
    SyncedLyrics {
        lines,
        has_word_level_sync,
        is_synthetic_sync: false,
        untimed,
    }
}

/// `[Estribillo]`: un renglón entre corchetes que no es una marca de tiempo ni una etiqueta (`[ar:...]`).
fn is_bracket_text(line: &str) -> bool {
    line.find(']').is_some_and(|close| !line[1..close].contains(':'))
}

fn is_timestamp_tag(tag: &str) -> bool {
    tag.contains(':')
        && tag.chars().next().is_some_and(|c| c.is_ascii_digit())
        && tag.split(':').next().is_some_and(|mm| mm.len() <= 2)
}

/// Busca el próximo tag `[mm:ss.xx]` dentro de `s` (sin importar si hay un
/// salto de línea real antes o no) — es lo que permite separar entradas
/// pegadas en la misma línea física.
fn find_next_timestamp_tag(s: &str) -> Option<usize> {
    let mut search_from = 0;
    while let Some(rel) = s[search_from..].find('[') {
        let idx = search_from + rel;
        if let Some(close) = s[idx..].find(']') {
            let tag = &s[idx + 1..idx + close];
            if is_timestamp_tag(tag) {
                return Some(idx);
            }
        }
        search_from = idx + 1;
    }
    None
}

fn parse_word_level(text: &str) -> Option<Vec<LyricWord>> {
    if !text.contains('<') {
        return None;
    }
    let mut words = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find('<') {
        let Some(close) = rest[open..].find('>') else { break };
        let ts_str = &rest[open + 1..open + close];
        let Some(ms) = parse_timestamp(ts_str) else {
            rest = &rest[open + close + 1..];
            continue;
        };
        let after = &rest[open + close + 1..];
        let next_tag = after.find('<').unwrap_or(after.len());
        let word_text = after[..next_tag].to_string();
        if !word_text.trim().is_empty() {
            words.push(LyricWord {
                start_ms: ms,
                text: word_text,
            });
        }
        rest = &after[next_tag..];
    }
    if words.is_empty() {
        None
    } else {
        Some(words)
    }
}

fn strip_word_tags(text: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in text.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.trim().to_string()
}

/// Dado el tiempo actual de reproducción, devuelve el índice de la línea
/// activa (la última cuyo `start_ms` sea <= `position_ms`).
pub fn active_line_index(lyrics: &SyncedLyrics, position_ms: u32) -> Option<usize> {
    lyrics
        .lines
        .iter()
        .rposition(|l| l.start_ms <= position_ms)
}

fn format_timestamp(ms: u32) -> String {
    let mm = ms / 60_000;
    let ss = (ms % 60_000) / 1000;
    let cs = (ms % 1000) / 10;
    format!("{mm:02}:{ss:02}.{cs:02}")
}

/// Contraparte de `parse` — arma el texto .lrc real a partir de líneas ya
/// sincronizadas. Usado para migrar una sincronía embebida (SYLT, ver
/// `migrate_embedded_sync_to_lrc` en mod.rs) al .lrc real: de ahí en más,
/// ESE archivo es la única fuente de verdad para la canción, sin importar
/// de dónde haya salido originalmente la sincronía.
pub fn to_lrc_text(lyrics: &SyncedLyrics) -> String {
    lyrics
        .lines
        .iter()
        .map(|l| {
            if let Some(words) = &l.words {
                let words_part: String = words
                    .iter()
                    .map(|w| format!("<{}>{}", format_timestamp(w.start_ms), w.text))
                    .collect::<Vec<_>>()
                    .join("");
                format!("[{}]{words_part}", format_timestamp(l.start_ms))
            } else {
                format!("[{}]{}", format_timestamp(l.start_ms), l.text)
            }
        })
        .chain(lyrics.untimed.iter().cloned())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod untimed_tests {
    use super::*;

    #[test]
    fn renglones_sin_marca_se_conservan_y_se_reescriben() {
        let raw = "[ar:Alguien]\n[00:10.00]Primera\n[00:14.50]Segunda\nTercera sin marca\n[Estribillo]\n";
        let p = parse(raw);
        assert_eq!(p.lines.len(), 2);
        assert_eq!(p.untimed, vec!["Tercera sin marca".to_string(), "[Estribillo]".to_string()]);
        let back = parse(&to_lrc_text(&p));
        assert_eq!(back.lines.len(), 2);
        assert_eq!(back.untimed, p.untimed);
    }

    #[test]
    fn solo_texto_no_cuenta_como_sin_marca() {
        assert!(parse("Solo texto\nOtra linea").untimed.is_empty());
    }
}
