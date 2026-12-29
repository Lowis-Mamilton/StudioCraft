//! ISO 10303-21 ("Part 21") parser: turns the DATA section of a STEP file into
//! an entity map. It knows nothing about geometry; see `brep` for that.

use std::collections::HashMap;
use std::fmt;

/// One parameter of an entity record.
#[derive(Debug, Clone, PartialEq)]
pub enum Param {
    /// `$`: value not given.
    Null,
    /// `*`: value derived by the schema.
    Derived,
    Int(i64),
    Real(f64),
    /// String content with `''` unescaped; `\X2\` style encodings are kept raw.
    Str(String),
    /// `.NAME.` without the dots.
    Enum(String),
    /// `#123`.
    Ref(u64),
    List(Vec<Param>),
    /// `NAME(value)`, e.g. `LENGTH_MEASURE(1.0)`.
    Typed(String, Box<Param>),
    /// `"0123ABC"` binary literal, kept as written.
    Binary(String),
}

impl Param {
    pub fn as_ref(&self) -> Option<u64> {
        match self {
            Param::Ref(id) => Some(*id),
            _ => None,
        }
    }

    /// Numeric value; integers are widened so `1` and `1.` both read as 1.0.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Param::Real(v) => Some(*v),
            Param::Int(v) => Some(*v as f64),
            Param::Typed(_, inner) => inner.as_f64(),
            _ => None,
        }
    }

    pub fn as_list(&self) -> Option<&[Param]> {
        match self {
            Param::List(items) => Some(items),
            _ => None,
        }
    }

    pub fn as_enum(&self) -> Option<&str> {
        match self {
            Param::Enum(name) => Some(name),
            _ => None,
        }
    }

    /// `.T.` / `.F.`; `.U.` (unknown) and anything else give `None`.
    pub fn as_bool(&self) -> Option<bool> {
        match self.as_enum()? {
            "T" => Some(true),
            "F" => Some(false),
            _ => None,
        }
    }
}

/// `NAME(param, ...)`.
#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub name: String,
    pub params: Vec<Param>,
}

/// A simple entity has one record; a complex entity `(A(...) B(...))` has several.
#[derive(Debug, Clone, PartialEq)]
pub enum Entity {
    Simple(Record),
    Complex(Vec<Record>),
}

impl Entity {
    /// The record with this type name, whether simple or part of a complex entity.
    pub fn record(&self, name: &str) -> Option<&Record> {
        match self {
            Entity::Simple(r) => (r.name == name).then_some(r),
            Entity::Complex(rs) => rs.iter().find(|r| r.name == name),
        }
    }

    /// Type name of a simple entity; `None` for complex entities.
    pub fn simple_name(&self) -> Option<&str> {
        match self {
            Entity::Simple(r) => Some(&r.name),
            Entity::Complex(_) => None,
        }
    }
}

#[derive(Debug, Default)]
pub struct StepFile {
    pub entities: HashMap<u64, Entity>,
}

impl StepFile {
    pub fn get(&self, id: u64) -> Option<&Entity> {
        self.entities.get(&id)
    }

    /// The simple record `#id` if its type is `name`.
    pub fn simple(&self, id: u64, name: &str) -> Option<&Record> {
        match self.entities.get(&id)? {
            Entity::Simple(r) if r.name == name => Some(r),
            _ => None,
        }
    }

    /// All entities containing a record of type `name`, in id order.
    /// All entities in id order, so readers never depend on hash order.
    pub fn sorted(&self) -> Vec<(u64, &Entity)> {
        let mut out: Vec<_> = self.entities.iter().map(|(id, e)| (*id, e)).collect();
        out.sort_unstable_by_key(|(id, _)| *id);
        out
    }

    pub fn all(&self, name: &str) -> Vec<(u64, &Record)> {
        let mut out: Vec<_> = self
            .entities
            .iter()
            .filter_map(|(id, e)| e.record(name).map(|r| (*id, r)))
            .collect();
        out.sort_by_key(|(id, _)| *id);
        out
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParseError {
    pub offset: usize,
    pub message: String,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "STEP parse error at byte {}: {}",
            self.offset, self.message
        )
    }
}

impl std::error::Error for ParseError {}

/// Parses a whole STEP file. Only the DATA section is read. Input is bytes
/// because real files carry stray non-UTF-8 characters in names; strings are
/// decoded lossily.
pub fn parse(src: &[u8]) -> Result<StepFile, ParseError> {
    let start = find_section(src, b"DATA;").ok_or_else(|| ParseError {
        offset: 0,
        message: "no DATA section".into(),
    })?;
    let mut p = Parser { src, pos: start };
    let mut file = StepFile::default();
    loop {
        p.skip_ws();
        if p.peek_keyword("ENDSEC") {
            return Ok(file);
        }
        if p.at_end() {
            return Err(p.err("DATA section not closed by ENDSEC"));
        }
        let (id, entity) = p.instance()?;
        file.entities.insert(id, entity);
    }
}

/// Byte offset just past `keyword`, skipping strings and comments in the
/// header so a `'DATA;'` inside a file description is not matched.
fn find_section(bytes: &[u8], keyword: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\'' => {
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\'' {
                        if bytes.get(i + 1) == Some(&b'\'') {
                            i += 2;
                            continue;
                        }
                        break;
                    }
                    i += 1;
                }
                i += 1;
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = bytes[i + 2..]
                    .windows(2)
                    .position(|w| w == b"*/")
                    .map_or(bytes.len(), |e| i + 2 + e + 2);
            }
            _ => {
                if bytes[i..].starts_with(keyword) {
                    return Some(i + keyword.len());
                }
                i += 1;
            }
        }
    }
    None
}

struct Parser<'a> {
    src: &'a [u8],
    pos: usize,
}

impl Parser<'_> {
    fn err(&self, message: impl Into<String>) -> ParseError {
        ParseError {
            offset: self.pos,
            message: message.into(),
        }
    }

    fn at_end(&self) -> bool {
        self.pos >= self.src.len()
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(c) = self.peek() {
            if c.is_ascii_whitespace() {
                self.pos += 1;
            } else if c == b'/' && self.src.get(self.pos + 1) == Some(&b'*') {
                let rest = &self.src[self.pos + 2..];
                let end = rest.windows(2).position(|w| w == b"*/");
                self.pos = end.map_or(self.src.len(), |e| self.pos + 2 + e + 2);
            } else {
                break;
            }
        }
    }

    fn expect(&mut self, c: u8) -> Result<(), ParseError> {
        self.skip_ws();
        if self.peek() == Some(c) {
            self.pos += 1;
            Ok(())
        } else {
            Err(self.err(format!("expected '{}'", c as char)))
        }
    }

    fn peek_keyword(&self, kw: &str) -> bool {
        self.src[self.pos..].starts_with(kw.as_bytes())
    }

    /// `#id = entity ;`
    fn instance(&mut self) -> Result<(u64, Entity), ParseError> {
        self.expect(b'#')?;
        let id = self.unsigned()?;
        self.expect(b'=')?;
        self.skip_ws();
        let entity = if self.peek() == Some(b'(') {
            self.pos += 1;
            let mut records = Vec::new();
            loop {
                self.skip_ws();
                if self.peek() == Some(b')') {
                    self.pos += 1;
                    break;
                }
                records.push(self.record()?);
            }
            Entity::Complex(records)
        } else {
            Entity::Simple(self.record()?)
        };
        self.expect(b';')?;
        Ok((id, entity))
    }

    fn record(&mut self) -> Result<Record, ParseError> {
        let name = self.keyword()?;
        self.expect(b'(')?;
        let params = self.param_list_body()?;
        Ok(Record { name, params })
    }

    /// Parameters after an opening `(`, up to and including the closing `)`.
    fn param_list_body(&mut self) -> Result<Vec<Param>, ParseError> {
        let mut params = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b')') {
            self.pos += 1;
            return Ok(params);
        }
        loop {
            params.push(self.param()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b')') => {
                    self.pos += 1;
                    return Ok(params);
                }
                _ => return Err(self.err("expected ',' or ')' in parameter list")),
            }
        }
    }

    fn param(&mut self) -> Result<Param, ParseError> {
        self.skip_ws();
        match self
            .peek()
            .ok_or_else(|| self.err("unexpected end of input"))?
        {
            b'$' => {
                self.pos += 1;
                Ok(Param::Null)
            }
            b'*' => {
                self.pos += 1;
                Ok(Param::Derived)
            }
            b'#' => {
                self.pos += 1;
                Ok(Param::Ref(self.unsigned()?))
            }
            b'\'' => self.string().map(Param::Str),
            b'"' => {
                self.pos += 1;
                let start = self.pos;
                while self.peek().is_some_and(|c| c != b'"') {
                    self.pos += 1;
                }
                let s = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
                self.expect(b'"')?;
                Ok(Param::Binary(s))
            }
            b'.' => {
                self.pos += 1;
                let start = self.pos;
                while self.peek().is_some_and(|c| c != b'.') {
                    self.pos += 1;
                }
                let s = String::from_utf8_lossy(&self.src[start..self.pos]).into_owned();
                self.expect(b'.')?;
                Ok(Param::Enum(s))
            }
            b'(' => {
                self.pos += 1;
                Ok(Param::List(self.param_list_body()?))
            }
            c if c == b'-' || c == b'+' || c.is_ascii_digit() => self.number(),
            c if c.is_ascii_alphabetic() || c == b'!' => {
                let name = self.keyword()?;
                self.expect(b'(')?;
                let mut inner = self.param_list_body()?;
                let value = if inner.len() == 1 {
                    inner.remove(0)
                } else {
                    Param::List(inner)
                };
                Ok(Param::Typed(name, Box::new(value)))
            }
            c => Err(self.err(format!("unexpected character '{}'", c as char))),
        }
    }

    fn keyword(&mut self) -> Result<String, ParseError> {
        self.skip_ws();
        let start = self.pos;
        if self.peek() == Some(b'!') {
            self.pos += 1;
        }
        while self
            .peek()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == b'_')
        {
            self.pos += 1;
        }
        if self.pos == start {
            return Err(self.err("expected keyword"));
        }
        Ok(String::from_utf8_lossy(&self.src[start..self.pos]).into_owned())
    }

    fn unsigned(&mut self) -> Result<u64, ParseError> {
        self.skip_ws();
        let start = self.pos;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.pos += 1;
        }
        std::str::from_utf8(&self.src[start..self.pos])
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| self.err("expected integer"))
    }

    fn number(&mut self) -> Result<Param, ParseError> {
        let start = self.pos;
        let mut is_real = false;
        if matches!(self.peek(), Some(b'-' | b'+')) {
            self.pos += 1;
        }
        while let Some(c) = self.peek() {
            match c {
                b'0'..=b'9' => {}
                b'.' | b'E' | b'e' => is_real = true,
                b'-' | b'+' if matches!(self.src[self.pos - 1], b'E' | b'e') => {}
                _ => break,
            }
            self.pos += 1;
        }
        let text =
            std::str::from_utf8(&self.src[start..self.pos]).map_err(|_| self.err("bad number"))?;
        if is_real {
            // Part 21 allows "1." which Rust's parser accepts as well.
            text.parse()
                .map(Param::Real)
                .map_err(|_| self.err(format!("bad real '{text}'")))
        } else {
            text.parse()
                .map(Param::Int)
                .map_err(|_| self.err(format!("bad integer '{text}'")))
        }
    }

    fn string(&mut self) -> Result<String, ParseError> {
        self.pos += 1; // opening quote
        let mut out = Vec::new();
        loop {
            match self.peek() {
                None => return Err(self.err("unterminated string")),
                Some(b'\'') if self.src.get(self.pos + 1) == Some(&b'\'') => {
                    out.push(b'\'');
                    self.pos += 2;
                }
                Some(b'\'') => {
                    self.pos += 1;
                    return Ok(String::from_utf8_lossy(&out).into_owned());
                }
                Some(c) => {
                    out.push(c);
                    self.pos += 1;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wrap(data: &str) -> Vec<u8> {
        format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('DATA; in a string'),'1');\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n").into_bytes()
    }

    #[test]
    fn parses_simple_entities_and_param_kinds() {
        let f = parse(&wrap(
            "#1 = CARTESIAN_POINT ( 'NONE', ( 1.5, -2., 3.0E-1 ) ) ;\n\
             #2 = ADVANCED_FACE ( 'it''s', ( #3, #4 ), #5, .F. ) ;\n\
             #3 = UNCERTAINTY ( LENGTH_MEASURE( 1.0E-05 ), $, * ) ;",
        ))
        .unwrap();
        let p = f.simple(1, "CARTESIAN_POINT").unwrap();
        let coords: Vec<f64> = p.params[1]
            .as_list()
            .unwrap()
            .iter()
            .filter_map(Param::as_f64)
            .collect();
        assert_eq!(coords, vec![1.5, -2.0, 0.3]);

        let face = f.simple(2, "ADVANCED_FACE").unwrap();
        assert_eq!(face.params[0], Param::Str("it's".into()));
        assert_eq!(
            face.params[1],
            Param::List(vec![Param::Ref(3), Param::Ref(4)])
        );
        assert_eq!(face.params[3].as_bool(), Some(false));

        let u = f.simple(3, "UNCERTAINTY").unwrap();
        assert_eq!(u.params[0].as_f64(), Some(1.0e-5));
        assert_eq!(u.params[1], Param::Null);
        assert_eq!(u.params[2], Param::Derived);
    }

    #[test]
    fn parses_complex_entities() {
        let f = parse(&wrap(
            "#9 = ( REPRESENTATION_RELATIONSHIP ('NONE','NONE', #2286, #251 ) \
             REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION ( #1598 )SHAPE_REPRESENTATION_RELATIONSHIP( ) ) ;",
        ))
        .unwrap();
        let e = f.get(9).unwrap();
        assert!(e.simple_name().is_none());
        let rr = e.record("REPRESENTATION_RELATIONSHIP").unwrap();
        assert_eq!(rr.params[2].as_ref(), Some(2286));
        let t = e
            .record("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")
            .unwrap();
        assert_eq!(t.params[0].as_ref(), Some(1598));
        assert_eq!(f.all("SHAPE_REPRESENTATION_RELATIONSHIP").len(), 1);
    }

    #[test]
    fn skips_comments_and_reports_errors() {
        let f = parse(&wrap(
            "/* comment */ #1 = DIRECTION ( 'NONE', ( 0.0, 0.0, 1.0 ) ) ;",
        ))
        .unwrap();
        assert!(f.simple(1, "DIRECTION").is_some());

        let err = parse(&wrap("#1 = DIRECTION ( 'NONE', ( 0.0, 0.0 1.0 ) ) ;")).unwrap_err();
        assert!(err.message.contains("expected ','"), "{err}");
    }

    #[test]
    fn parses_real_solidworks_file() {
        let f = parse(include_bytes!("../../tests/fixtures/01-0005.step")).unwrap();
        assert_eq!(f.entities.len(), 1218);
        assert_eq!(f.all("ADVANCED_FACE").len(), 34);
        assert_eq!(f.all("CYLINDRICAL_SURFACE").len(), 26);
    }
}
