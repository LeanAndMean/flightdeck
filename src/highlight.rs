//! Code colored by its language, as Scramjet's full screen colors a fenced code block that names
//! one and the files `read` and `write` show: bat's syntax definitions (two-face) parsed by
//! syntect, their scopes sorted into the classes of Scramjet's theme by the same selectors.

use std::path::Path;
use std::sync::LazyLock;
use syntect::easy::HighlightLines;
use syntect::highlighting::{Color, StyleModifier, Theme, ThemeItem, ThemeSettings};
use syntect::parsing::{SyntaxReference, SyntaxSet};
use syntect::util::LinesWithEndings;

/// Scope selectors and the page's class for what they select; the more specific selector wins.
/// Operators and punctuation stay plain, as Scramjet's do.
const RULES: &[(&str, &str)] = &[
    ("comment", "comment"),
    (
        "meta.annotation, meta.preprocessor, meta.diff.range, meta.diff.header, \
punctuation.definition.tag",
        "comment",
    ),
    ("string, constant.character", "string"),
    ("constant.numeric, constant.language", "number"),
    (
        "keyword, storage, variable.language, entity.name.tag",
        "keyword",
    ),
    ("keyword.operator", ""),
    (
        "keyword.operator.word, keyword.operator.new, keyword.operator.expression",
        "keyword",
    ),
    (
        "entity.name.function, variable.function, support.function",
        "function",
    ),
    (
        "support.function.builtin, support.macro, support.type, support.class, entity.name.type, \
entity.name.class, entity.name.struct, entity.name.enum, entity.name.trait, \
entity.name.interface, entity.name.union, entity.other.inherited-class",
        "type",
    ),
    (
        "variable.parameter, entity.other.attribute-name, support.type.property-name, \
meta.mapping.key string, entity.name.tag.yaml, entity.name.tag.toml, \
variable.other.readwrite.shell, punctuation.definition.variable.shell, \
punctuation.section.expansion.parameter",
        "variable",
    ),
    ("variable.parameter.option", ""),
    ("markup.inserted", "inserted"),
    ("markup.deleted", "deleted"),
];

static SYNTAXES: LazyLock<SyntaxSet> = LazyLock::new(two_face::syntax::extra_newlines);

/// The rules as a theme whose colors carry the index of a rule in `RULES`, from one; zero is
/// plain.
static THEME: LazyLock<Theme> = LazyLock::new(|| {
    let color = |index: usize| Color {
        r: index as u8,
        g: 0,
        b: 0,
        a: 0xff,
    };
    let scopes = (RULES.iter().enumerate())
        .map(|(index, (selectors, _))| ThemeItem {
            scope: selectors.parse().expect("the rules' selectors parse"),
            style: StyleModifier {
                foreground: Some(color(index + 1)),
                background: None,
                font_style: None,
            },
        })
        .collect();
    Theme {
        settings: ThemeSettings {
            foreground: Some(color(0)),
            ..ThemeSettings::default()
        },
        scopes,
        ..Theme::default()
    }
});

/// The language a code block's info string names, by its first word, as a name or alias
/// highlight.js knows.
fn named(info: &str) -> Option<&'static SyntaxReference> {
    let word = info
        .split([' ', '\t', ',', '{'])
        .next()?
        .to_ascii_lowercase();
    let token = match word.as_str() {
        "" => return None,
        "shell" | "console" | "shellsession" => "bash",
        "golang" => "go",
        "csharp" => "cs",
        "jsonc" | "json5" => "json",
        "python3" | "py3" => "python",
        "docker" => "dockerfile",
        "text" | "plaintext" => "txt",
        word => word,
    };
    SYNTAXES.find_syntax_by_token(token)
}

/// The language of a file, by its name (`Makefile`) or its extension, if it is code.
fn of_path(path: &str) -> Option<&'static SyntaxReference> {
    let name = Path::new(path).file_name()?.to_str()?;
    let extension = || Path::new(name).extension()?.to_str();
    let syntax = (SYNTAXES.find_syntax_by_extension(name))
        .or_else(|| SYNTAXES.find_syntax_by_extension(extension()?))?;
    (syntax.name != "Plain Text").then_some(syntax)
}

/// `code` as runs of text and their class (`""` for plain), in the language `info` names or
/// else that of the file at `path`; `None` when neither is code syntect knows.
pub fn spans(info: &str, path: &str, code: &str) -> Option<Vec<(&'static str, String)>> {
    let syntax = named(info).or_else(|| of_path(path))?;
    let mut lines = HighlightLines::new(syntax, &THEME);
    let mut spans: Vec<(&'static str, String)> = Vec::new();
    for line in LinesWithEndings::from(code) {
        let tokens = lines.highlight_line(line, &SYNTAXES).ok()?;
        for (style, text) in tokens {
            let class = match style.foreground.r as usize {
                0 => "",
                index => RULES[index - 1].1,
            };
            match spans.last_mut() {
                Some((last, run)) if *last == class => run.push_str(text),
                _ => spans.push((class, text.to_owned())),
            }
        }
    }
    Some(spans)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shown(info: &str, path: &str, code: &str) -> Vec<(&'static str, String)> {
        spans(info, path, code).unwrap()
    }

    #[test]
    fn code_is_sorted_into_the_classes_of_scramjets_theme() {
        let run = |class, text: &str| (class, text.to_owned());
        assert_eq!(
            shown("rust", "", "fn main() -> u8 { \"s\".len() + 1 } // done\n"),
            [
                run("keyword", "fn"),
                run("", " "),
                run("function", "main"),
                run("", "() -> "),
                run("keyword", "u8"),
                run("", " { "),
                run("string", "\"s\""),
                run("", "."),
                run("function", "len"),
                run("", "() + "),
                run("number", "1"),
                run("", " } "),
                run("comment", "// done\n"),
            ]
        );
        assert_eq!(
            shown("diff", "", "-old\n+new"),
            [run("deleted", "-old\n"), run("inserted", "+new")]
        );
        // A comment opened on one line goes on in the next.
        let spans = shown("js", "", "/* a\nstill */ let x;");
        assert_eq!(spans[0], run("comment", "/* a\nstill */"));
        assert_eq!(spans[2], run("keyword", "let"));
    }

    #[test]
    fn the_language_is_the_info_strings_else_the_files() {
        assert!(spans("ts {title=x}", "", "let a = 1").is_some());
        assert!(spans("console", "", "echo $HOME").is_some());
        assert!(spans("", "src/main.rs", "fn f() {}").is_some());
        assert!(spans("", "/x/Makefile", "a:\n\tb").is_some());
        assert!(spans("nonsense", "", "x").is_none());
        assert!(spans("", "notes.txt", "x").is_none());
        assert!(spans("", "", "x").is_none());
        // A named language wins over the file's.
        assert_eq!(shown("python", "a.rs", "None")[0].0, "number");
    }
}
