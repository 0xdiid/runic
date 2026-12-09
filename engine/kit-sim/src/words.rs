//! A game's word filter, from `bad-words.json` in its pack files. `words` are masked in chat
//! and refused in names; `names` (staff and the game itself) are refused in names only. A pack
//! without the file filters nothing.
//!
//! An entry is a word (`ass`: the whole word), a word start (`shit*`) or a word part (`*fuck*`).
//! Text is read as words: letters in any case, digits and `@ $` read as the letters they stand
//! for in a word that has a real letter, a letter repeated any number of times, and single
//! letters split by spaces or punctuation joined into one word. A pack that masks text
//! itself keeps a twin of [`Words::mask`] and runs the same test vectors.

use std::borrow::Cow;

use serde::Deserialize;

/// The pack file the list is read from.
pub const FILE: &str = "bad-words.json";
/// What every masked character becomes.
pub const MASK: char = '*';

#[derive(Clone, Debug, Default)]
pub struct Words {
    words: Vec<Entry>,
    names: Vec<Entry>,
}

/// Why a name was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NameRefusal {
    /// It holds a word on the list.
    Word,
    /// It poses as staff or as the game.
    Staff,
}

#[derive(Clone, Debug)]
struct Entry {
    runs: Vec<(char, usize)>,
    /// Must begin at the start of a word / end at its end.
    start: bool,
    end: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    #[serde(default, rename = "_about")]
    _about: Option<String>,
    #[serde(default)]
    words: Vec<String>,
    #[serde(default)]
    names: Vec<String>,
}

#[derive(Clone, Copy)]
struct Letter {
    c: char,
    at: usize,
    real: bool,
}

/// How text is split into words.
#[derive(Clone, Copy)]
struct View {
    /// Digits and `@ $` read as letters; otherwise they split words.
    leet: bool,
    /// A lowercase letter followed by a capital starts a new word (`BigName`).
    camel: bool,
    /// Nothing splits words: the whole text is one.
    join: bool,
}

const TEXT_VIEWS: [View; 2] = [
    View {
        leet: true,
        camel: false,
        join: false,
    },
    View {
        leet: false,
        camel: false,
        join: false,
    },
];

impl Words {
    /// The list in a pack's files; none when the pack has no list.
    pub fn from_files(
        files: Option<&serde_json::Map<String, serde_json::Value>>,
    ) -> Result<Self, String> {
        match files.and_then(|f| f.get(FILE)) {
            None => Ok(Self::default()),
            Some(v) => Self::parse(v.as_str().ok_or(format!("{FILE} is not text"))?),
        }
    }

    pub fn parse(json: &str) -> Result<Self, String> {
        let f: File = serde_json::from_str(json).map_err(|e| format!("{FILE}: {e}"))?;
        let entries = |list: Vec<String>| -> Result<Vec<Entry>, String> {
            list.iter().map(|s| Entry::parse(s)).collect()
        };
        Ok(Self {
            words: entries(f.words)?,
            names: entries(f.names)?,
        })
    }

    /// `text` with every listed word masked, borrowed when nothing is.
    pub fn mask<'a>(&self, text: &'a str) -> Cow<'a, str> {
        if self.words.is_empty() {
            return Cow::Borrowed(text);
        }
        let mut chars: Vec<char> = text.chars().collect();
        let mut hit = false;
        for view in TEXT_VIEWS {
            for word in split(&chars, view) {
                if matches(&self.words, &word) {
                    hit = true;
                    for c in &mut chars[word[0].at..=word[word.len() - 1].at] {
                        if !c.is_whitespace() {
                            *c = MASK;
                        }
                    }
                }
            }
        }
        if hit {
            Cow::Owned(chars.into_iter().collect())
        } else {
            Cow::Borrowed(text)
        }
    }

    /// Why `name` may not be taken, if it may not.
    pub fn refuse_name(&self, name: &str) -> Option<NameRefusal> {
        let chars: Vec<char> = name.chars().collect();
        let views = [false, true].into_iter().flat_map(|leet| {
            [(false, false), (true, false), (false, true)].map(|(camel, join)| View {
                leet,
                camel,
                join,
            })
        });
        let words: Vec<Vec<Letter>> = views.flat_map(|v| split(&chars, v)).collect();
        let any = |list: &[Entry]| words.iter().any(|w| matches(list, w));
        if any(&self.words) {
            Some(NameRefusal::Word)
        } else if any(&self.names) {
            Some(NameRefusal::Staff)
        } else {
            None
        }
    }
}

impl Entry {
    fn parse(s: &str) -> Result<Self, String> {
        let body = s.trim_matches('*');
        if body.is_empty() || !body.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err(format!(
                "{FILE}: {s:?} must be letters, with an optional * at either end"
            ));
        }
        let letters: Vec<char> = body.chars().map(|c| c.to_ascii_lowercase()).collect();
        Ok(Self {
            runs: runs(&letters),
            start: !s.starts_with('*'),
            end: !s.ends_with('*'),
        })
    }
}

fn letter(c: char, leet: bool) -> Option<(char, bool)> {
    if c.is_alphabetic() {
        return c.to_lowercase().next().map(|l| (l, true));
    }
    if !leet {
        return None;
    }
    let l = match c {
        '0' => 'o',
        '1' => 'i',
        '3' => 'e',
        '4' | '@' => 'a',
        '5' | '$' => 's',
        '7' => 't',
        '8' => 'b',
        c if c.is_ascii_digit() => c,
        _ => return None,
    };
    Some((l, false))
}

/// The words of `chars` in `view`; runs of single letters are joined into one word.
fn split(chars: &[char], view: View) -> Vec<Vec<Letter>> {
    let mut words: Vec<Vec<Letter>> = Vec::new();
    let mut word = Vec::new();
    for (at, &c) in chars.iter().enumerate() {
        match letter(c, view.leet) {
            Some((l, real)) => {
                if view.camel && at > 0 && chars[at - 1].is_lowercase() && c.is_uppercase() {
                    words.push(std::mem::take(&mut word));
                }
                word.push(Letter { c: l, at, real });
            }
            None if !view.join => words.push(std::mem::take(&mut word)),
            None => {}
        }
    }
    words.push(word);
    let mut out: Vec<Vec<Letter>> = Vec::new();
    let mut single = false;
    for w in words.into_iter().filter(|w| !w.is_empty()) {
        match out.last_mut() {
            Some(last) if single && w.len() == 1 => last.extend(w),
            _ => {
                single = w.len() == 1;
                out.push(w);
            }
        }
    }
    // A number alone is not a word: 455 is not "ass".
    out.retain(|w| w.iter().any(|l| l.real));
    out
}

/// Each run of one letter and its length.
fn runs(letters: &[char]) -> Vec<(char, usize)> {
    let mut out: Vec<(char, usize)> = Vec::new();
    for &c in letters {
        match out.last_mut() {
            Some(r) if r.0 == c => r.1 += 1,
            _ => out.push((c, 1)),
        }
    }
    out
}

/// Whether any entry matches `word`.
fn matches(entries: &[Entry], word: &[Letter]) -> bool {
    let letters: Vec<char> = word.iter().map(|l| l.c).collect();
    let runs = runs(&letters);
    entries.iter().any(|e| {
        let n = e.runs.len();
        (0..(runs.len() + 1).saturating_sub(n)).any(|s| {
            (!e.start || s == 0)
                && (!e.end || s + n == runs.len())
                && (e.runs.iter().zip(&runs[s..s + n])).all(|(p, r)| p.0 == r.0 && r.1 >= p.1)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_game_without_a_list_changes_nothing() {
        let none = Words::from_files(None).unwrap();
        assert!(matches!(none.mask("you fuck"), Cow::Borrowed("you fuck")));
        assert_eq!(none.refuse_name("admin"), None);
    }

    #[test]
    fn entries_are_whole_words_starts_or_parts() {
        let w = Words::parse(r#"{"words":["ass","shit*","*fuck*"],"names":["mod"]}"#).unwrap();
        assert_eq!(
            w.mask("class ass bullshit shitty motherfucker"),
            "class *** bullshit ****** ************"
        );
        assert_eq!(w.refuse_name("Mod Bob"), Some(NameRefusal::Staff));
        assert_eq!(
            w.mask("mod"),
            "mod",
            "staff names are only kept out of names"
        );
        assert!(Words::parse(r#"{"words":["a b"]}"#).is_err());
    }
}
