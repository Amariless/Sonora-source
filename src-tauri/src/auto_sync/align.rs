//! Alinea la letra REAL (renglón por renglón) contra los SEGMENTOS que
//! reconoció whisper.cpp (con sus tiempos) — a diferencia de la primera
//! versión de esto (que alineaba palabra por palabra usando el truco
//! "-ml 1" de whisper.cpp), esto compara RENGLONES ENTEROS contra los
//! tramos que whisper separó solo, siguiendo pausas reales de la voz.
//!
//! Por qué el cambio (bug real, reporte del usuario: "no detecta bien
//! cuando una línea acaba y se sale antes de tiempo y termina dejando
//! partes de letra dentro de un instrumental o en la línea siguiente"):
//! alinear palabra por palabra depende de timestamps de whisper a nivel de
//! TOKEN individual, bastante menos confiables que sus límites de
//! SEGMENTO natural — y "-ml 1" (máximo 1 carácter) a veces terminaba
//! cortando una palabra real en pedazos de token, haciendo fallar la
//! comparación de esa "palabra" entera contra la letra real. Comparar
//! RENGLONES contra los SEGMENTOS que whisper arma solo es mucho más
//! tolerante a que una palabra suelta se reconozca mal — alcanza con que
//! la MAYORÍA de las palabras de un renglón aparezcan parecidas en el
//! segmento, no cada una exacta.

use super::AsrSegment;

const GAP_COST: f64 = 0.7;
// Bug real (reporte del usuario, con "En la ciudad de la furia" de Soda
// Stereo): "la letra empieza en el segundo 41 pero para ese punto ya va
// en la línea 5" — whisper.cpp alucina texto de la nada durante tramos
// largos sin voz (el intro puramente instrumental, acá de 41 segundos),
// un problema bien conocido de los modelos Whisper en general. Ese texto
// inventado, aunque sea corto, alcanzaba para "matchear" contra renglones
// reales tempranos que comparten palabras cortas y comunísimas en
// español ("de", "la", "en", "que") — subido de 0.34 a 0.5 para exigir
// bastante más evidencia real antes de confiar en una pareja.
const MIN_OVERLAP_FRACTION: f64 = 0.5;
// Qué tan parecidas tienen que ser dos palabras individuales (0.0 =
// idénticas, 1.0 = totalmente distintas) para contar como "la misma"
// dentro de la comparación de un renglón entero.
const WORD_MATCH_THRESHOLD: f64 = 0.4;

fn normalize(word: &str) -> String {
    word.chars().filter(|c| c.is_alphanumeric()).map(|c| strip_accent(c.to_ascii_lowercase())).collect()
}

fn strip_accent(c: char) -> char {
    match c {
        'á' | 'à' | 'ä' | 'â' => 'a',
        'é' | 'è' | 'ë' | 'ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' => 'o',
        'ú' | 'ù' | 'ü' | 'û' => 'u',
        'ñ' => 'n',
        other => other,
    }
}

fn levenshtein(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let (n, m) = (a.len(), b.len());
    if n == 0 {
        return m;
    }
    if m == 0 {
        return n;
    }
    let mut prev: Vec<usize> = (0..=m).collect();
    let mut cur = vec![0usize; m + 1];
    for i in 1..=n {
        cur[0] = i;
        for j in 1..=m {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[m]
}

/// 0.0 = idénticas (normalizadas), 1.0 = totalmente distintas.
fn word_distance(a: &str, b: &str) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 0.0;
    }
    let max_len = a.chars().count().max(b.chars().count()).max(1);
    levenshtein(a, b) as f64 / max_len as f64
}

// Palabras cortas (artículos, preposiciones — "de", "la", "en", "que") son
// demasiado comunes para servir de evidencia real de que un renglón
// aparece en un segmento en particular; una palabra larga y distintiva sí
// dice algo. Pondera por longitud en vez de contar cada palabra por
// igual — mismo espíritu que el ajuste de MIN_OVERLAP_FRACTION de arriba.
fn word_weight(w: &str) -> f64 {
    (w.chars().count() as f64).max(1.0).min(8.0)
}

/// 0.0 = todo el PESO del renglón (ver word_weight) apareció parecido en
/// el segmento, 1.0 = nada. Cada palabra del segmento solo "presta" su
/// parecido a UNA palabra del renglón (no dos) — evita que una palabra
/// corta y común repetida varias veces en el segmento infle el puntaje.
fn line_distance(ref_words_norm: &[String], seg_words_norm: &[String]) -> f64 {
    let total_weight: f64 = ref_words_norm.iter().map(|w| word_weight(w)).sum();
    if total_weight <= 0.0 {
        return 1.0;
    }
    let mut used = vec![false; seg_words_norm.len()];
    let mut matched_weight = 0.0;
    for rw in ref_words_norm {
        let mut best: Option<(usize, f64)> = None;
        for (i, sw) in seg_words_norm.iter().enumerate() {
            if used[i] {
                continue;
            }
            let d = word_distance(rw, sw);
            if best.map_or(true, |(_, bd)| d < bd) {
                best = Some((i, d));
            }
        }
        if let Some((i, d)) = best {
            if d < WORD_MATCH_THRESHOLD {
                used[i] = true;
                matched_weight += word_weight(rw);
            }
        }
    }
    1.0 - (matched_weight / total_weight)
}

#[derive(Clone, Copy)]
enum Step {
    Match,
    Del, // saltear un renglón de la letra real (sin pareja confiable)
    Ins, // saltear un segmento de whisper (se ignora)
}

/// Alinea `ref_lines` (letra real, ya partida en palabras por renglón)
/// contra `asr_segments` (los segmentos que armó whisper solo, con sus
/// tiempos) y devuelve, para cada renglón, su tiempo estimado en ms — ya
/// interpolado para los que no encontraron un segmento de pareja
/// confiable.
pub fn align_line_times(ref_lines: &[Vec<String>], asr_segments: &[AsrSegment]) -> Vec<u32> {
    let n = ref_lines.len();
    let m = asr_segments.len();
    if n == 0 {
        return Vec::new();
    }
    if m == 0 {
        return vec![0; n];
    }

    let ref_norm: Vec<Vec<String>> = ref_lines.iter().map(|line| line.iter().map(|w| normalize(w)).collect()).collect();
    let seg_norm: Vec<Vec<String>> = asr_segments.iter().map(|s| s.text.split_whitespace().map(normalize).collect()).collect();

    let mut dp = vec![vec![0f64; m + 1]; n + 1];
    let mut bp = vec![vec![Step::Match; m + 1]; n + 1];
    for i in 1..=n {
        dp[i][0] = i as f64 * GAP_COST;
        bp[i][0] = Step::Del;
    }
    for j in 1..=m {
        dp[0][j] = j as f64 * GAP_COST;
        bp[0][j] = Step::Ins;
    }
    for i in 1..=n {
        for j in 1..=m {
            let sub_cost = dp[i - 1][j - 1] + line_distance(&ref_norm[i - 1], &seg_norm[j - 1]);
            let del_cost = dp[i - 1][j] + GAP_COST;
            let ins_cost = dp[i][j - 1] + GAP_COST;
            if sub_cost <= del_cost && sub_cost <= ins_cost {
                dp[i][j] = sub_cost;
                bp[i][j] = Step::Match;
            } else if del_cost <= ins_cost {
                dp[i][j] = del_cost;
                bp[i][j] = Step::Del;
            } else {
                dp[i][j] = ins_cost;
                bp[i][j] = Step::Ins;
            }
        }
    }

    let mut matched: Vec<Option<u32>> = vec![None; n];
    let (mut i, mut j) = (n, m);
    while i > 0 && j > 0 {
        match bp[i][j] {
            Step::Match => {
                if line_distance(&ref_norm[i - 1], &seg_norm[j - 1]) < 1.0 - MIN_OVERLAP_FRACTION {
                    matched[i - 1] = Some(asr_segments[j - 1].start_ms);
                }
                i -= 1;
                j -= 1;
            }
            Step::Del => i -= 1,
            Step::Ins => j -= 1,
        }
    }

    interpolate(&matched, asr_segments)
}

fn interpolate(matched: &[Option<u32>], asr_segments: &[AsrSegment]) -> Vec<u32> {
    let n = matched.len();
    let mut out = vec![0u32; n];
    let fallback_end = asr_segments.last().map(|s| s.end_ms).unwrap_or(0);
    // Cuánto se separan entre sí los renglones iniciales sin pareja
    // confiable (ver más abajo) — un valor chico, porque son un relleno
    // de última instancia, no una estimación real.
    const LEAD_IN_STEP_MS: u32 = 250;

    let mut i = 0;
    while i < n {
        if let Some(t) = matched[i] {
            out[i] = t;
            i += 1;
            continue;
        }
        let mut k = i;
        while k < n && matched[k].is_none() {
            k += 1;
        }
        if i == 0 {
            // Bug real (reporte del usuario, "En la ciudad de la furia"):
            // "la letra empieza en el segundo 41 pero para ese punto ya
            // va en la línea 5" — un tramo SIN pareja confiable al
            // principio (nada de voz real todavía, solo intro
            // instrumental) se repartía parejo desde el segundo 0 hasta
            // el primer punto confiable, inventando que ya se cantaba
            // desde el arranque mismo del archivo. En vez de eso, se
            // apiñan justo ANTES del primer punto confiable (si hay uno)
            // — mucho más parecido a lo que pasa de verdad cuando el
            // intro es puramente instrumental.
            if k < n {
                let end_t = matched[k].unwrap();
                for (offset, idx) in (i..k).enumerate() {
                    let back = (k - i - offset) as u32 * LEAD_IN_STEP_MS;
                    out[idx] = end_t.saturating_sub(back);
                }
            }
            // Si k == n (whisper no reconoció NADA usable en toda la
            // canción), no hay ancla de ningún tipo — se queda en 0, ya
            // inicializado así arriba.
        } else {
            // Tramo sin pareja confiable en el MEDIO de la canción: sí se
            // reparte parejo entre el último tiempo conocido y el
            // próximo (o el final de lo que reconoció whisper, si no
            // queda ninguno más adelante) — ahí sí hay una referencia
            // real de por dónde va la canción de los dos lados.
            let start_t = out[i - 1];
            let end_t = if k < n { matched[k].unwrap() } else { fallback_end.max(start_t) };
            let span = (k - i + 1) as u64;
            for (offset, idx) in (i..k).enumerate() {
                let frac_permille = (offset as u64 + 1) * 1000 / span;
                let t = start_t as u64 + (end_t.saturating_sub(start_t) as u64 * frac_permille) / 1000;
                out[idx] = t as u32;
            }
        }
        i = k;
    }
    out
}
