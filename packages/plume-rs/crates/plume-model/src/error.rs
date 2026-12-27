use std::fmt;

/// The class of what JavaScript throws in the same place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ErrorKind {
    Range,
    /// Where JavaScript reads a property of `undefined` or `null`.
    Type,
    Syntax,
    Replace,
    Transform,
    Other,
}

impl ErrorKind {
    pub fn name(self) -> &'static str {
        match self {
            ErrorKind::Range => "RangeError",
            ErrorKind::Type => "TypeError",
            ErrorKind::Syntax => "SyntaxError",
            ErrorKind::Replace => "ReplaceError",
            ErrorKind::Transform => "TransformError",
            ErrorKind::Other => "Error",
        }
    }
}

#[derive(Clone, Debug)]
pub struct Error(Box<(ErrorKind, String)>);

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Error {
        Error(Box::new((kind, message.into())))
    }

    pub fn range(message: impl Into<String>) -> Error {
        Error::new(ErrorKind::Range, message)
    }

    pub fn missing(what: &str) -> Error {
        Error::new(ErrorKind::Type, format!("{what} is missing"))
    }

    pub fn kind(&self) -> ErrorKind {
        self.0.0
    }

    pub fn message(&self) -> &str {
        &self.0.1
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.kind().name(), self.message())
    }
}

impl std::error::Error for Error {}
