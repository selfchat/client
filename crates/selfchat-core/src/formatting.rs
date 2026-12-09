//! Message text without its formatting marks, for places that can't show
//! formatting: notifications. `**hi**` becomes "hi", a code block keeps its
//! code, and a spoiler stays hidden. The app draws the formatting itself
//! (`src/app/lib/markdown.ts`); this follows the same marks.

/// What a spoiler shows as where it can't be revealed.
const HIDDEN: &str = "▒▒▒";

/// `text` with formatting marks taken out.
pub fn plain_text(text: &str) -> String {
    let mut out = Vec::new();
    let mut in_code = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            // A fence: its own line goes, apart from code written on it.
            let rest = line.trim_start().trim_start_matches('`');
            let rest = if in_code { rest } else { rest.split_once(char::is_whitespace).map_or("", |(_, r)| r) };
            in_code = !in_code;
            if !rest.trim().is_empty() {
                out.push(rest.trim_end_matches('`').to_string());
            }
            continue;
        }
        if in_code {
            out.push(line.to_string());
            continue;
        }
        let mut l = line;
        for heading in ["### ", "## ", "# "] {
            if let Some(r) = l.strip_prefix(heading) {
                l = r;
                break;
            }
        }
        while let Some(r) = l.strip_prefix("> ").or_else(|| l.strip_prefix('>')) {
            l = r;
        }
        let l = l.strip_prefix("- ").or_else(|| l.strip_prefix("* ")).unwrap_or(l);
        out.push(inline(&l.chars().collect::<Vec<_>>()));
    }
    out.join("\n")
}

/// Where the mark `m` that opens at `from` closes, if it does.
fn closing(c: &[char], from: usize, m: &[char]) -> Option<usize> {
    let single = m.len() == 1;
    let mut i = from + m.len();
    while i + m.len() <= c.len() {
        if c[i] == '\\' {
            i += 2;
            continue;
        }
        if c[i..i + m.len()] == *m && i > from + m.len() && !c[i - 1].is_whitespace() {
            let after = c.get(i + m.len()).copied();
            // `_` inside a word (snake_case) never closes; neither does a
            // single mark that's really half of a double one.
            let ok = match m {
                ['_'] => !after.is_some_and(char::is_alphanumeric) && after != Some('_'),
                // A run of marks closes at its end (`***both***`).
                _ => after != Some(m[0]),
            };
            if ok && !(single && c[i - 1] == m[0]) {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn inline(c: &[char]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if ch == '\\' && c.get(i + 1).is_some_and(|n| n.is_ascii_punctuation()) {
            out.push(c[i + 1]);
            i += 2;
            continue;
        }
        if ch == '`' {
            let n = c[i..].iter().take_while(|&&x| x == '`').count();
            let mut j = i + n;
            let mut found = None;
            while j < c.len() {
                let run = c[j..].iter().take_while(|&&x| x == '`').count();
                if run == n {
                    found = Some(j);
                    break;
                }
                j += run.max(1);
            }
            if let Some(end) = found {
                let code: String = c[i + n..end].iter().collect();
                out.push_str(if code.len() > 2 && code.starts_with(' ') && code.ends_with(' ') { &code[1..code.len() - 1] } else { &code });
                i = end + n;
            } else {
                out.extend(&c[i..i + n]);
                i += n;
            }
            continue;
        }
        let opens = c.get(i + 1).is_some_and(|n| !n.is_whitespace());
        let mut done = false;
        for m in [&['|', '|'][..], &['*', '*'], &['_', '_'], &['~', '~'], &['*'], &['_']] {
            if c[i..].starts_with(m) && c.get(i + m.len()).is_some_and(|n| !n.is_whitespace()) && opens {
                if m == ['_'] && i > 0 && c[i - 1].is_alphanumeric() {
                    continue;
                }
                if let Some(end) = closing(c, i, m) {
                    if m == ['|', '|'] {
                        out.push_str(HIDDEN);
                    } else {
                        out.push_str(&inline(&c[i + m.len()..end]));
                    }
                    i = end + m.len();
                    done = true;
                    break;
                }
            }
        }
        if !done {
            out.push(ch);
            i += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::plain_text;

    #[test]
    fn marks_come_out() {
        assert_eq!(plain_text("**hi** there"), "hi there");
        assert_eq!(plain_text("*soft* and _slanted_ and ~~gone~~ and __under__"), "soft and slanted and gone and under");
        assert_eq!(plain_text("run `cargo test` now"), "run cargo test now");
        assert_eq!(plain_text("``a ` b``"), "a ` b");
        assert_eq!(plain_text("the answer is ||42||"), "the answer is ▒▒▒");
        assert_eq!(plain_text("# Plans\n> quoted\n- one"), "Plans\nquoted\none");
        assert_eq!(plain_text("```rust\nfn main() {}\n```"), "fn main() {}");
        assert_eq!(plain_text("***both***"), "both");
    }

    #[test]
    fn text_that_only_looks_like_marks_stays() {
        assert_eq!(plain_text("snake_case_name"), "snake_case_name");
        assert_eq!(plain_text("2 * 3 * 4"), "2 * 3 * 4");
        assert_eq!(plain_text("https://example.com/a_b_c"), "https://example.com/a_b_c");
        assert_eq!(plain_text("\\*not bold\\*"), "*not bold*");
        assert_eq!(plain_text("a lone ` tick"), "a lone ` tick");
        assert_eq!(plain_text("**open"), "**open");
    }
}
