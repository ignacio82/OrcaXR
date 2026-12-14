use crate::budget::{CadError, DiagnosticCode};
use std::collections::BTreeMap;

pub const MAX_EXPR_CHARS: usize = 256;
pub const MAX_EXPR_DEPTH: usize = 8;

/// Evaluates a bounded scalar expression string against resolved recipe parameters.
/// Uses `libm` exclusively (never host `std::f64` libm calls) for cross-target determinism.
pub fn eval_expr(
    source: &str,
    params: &BTreeMap<String, f64>,
    node_id: Option<&str>,
) -> Result<f64, CadError> {
    if source.is_empty() || source.len() > MAX_EXPR_CHARS {
        return Err(CadError::new(
            DiagnosticCode::ExpressionError,
            format!("Expression length must be between 1 and {MAX_EXPR_CHARS} bytes"),
            node_id,
        ));
    }
    let tokens = tokenize(source, node_id)?;
    let mut parser = Parser {
        tokens: &tokens,
        pos: 0,
        params,
        node_id,
    };
    let val = parser.parse_additive(0)?;
    if parser.pos != parser.tokens.len() {
        return Err(CadError::new(
            DiagnosticCode::ExpressionError,
            format!("Unexpected trailing token in expression `{source}`"),
            node_id,
        ));
    }
    if !val.is_finite() {
        return Err(CadError::new(
            DiagnosticCode::ExpressionError,
            format!("Expression `{source}` evaluated to non-finite value"),
            node_id,
        ));
    }
    Ok(val)
}

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Number(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Caret,
    LParen,
    RParen,
    Comma,
}

fn tokenize(source: &str, node_id: Option<&str>) -> Result<Vec<Token>, CadError> {
    let bytes = source.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b' ' | b'\t' | b'\r' | b'\n' => i += 1,
            b'+' => {
                out.push(Token::Plus);
                i += 1;
            }
            b'-' => {
                out.push(Token::Minus);
                i += 1;
            }
            b'*' => {
                out.push(Token::Star);
                i += 1;
            }
            b'/' => {
                out.push(Token::Slash);
                i += 1;
            }
            b'%' => {
                out.push(Token::Percent);
                i += 1;
            }
            b'^' => {
                out.push(Token::Caret);
                i += 1;
            }
            b'(' => {
                out.push(Token::LParen);
                i += 1;
            }
            b')' => {
                out.push(Token::RParen);
                i += 1;
            }
            b',' => {
                out.push(Token::Comma);
                i += 1;
            }
            b'0'..=b'9' | b'.' => {
                let start = i;
                let mut seen_dot = b == b'.';
                i += 1;
                while i < bytes.len() {
                    let c = bytes[i];
                    if c.is_ascii_digit() {
                        i += 1;
                    } else if c == b'.' && !seen_dot {
                        seen_dot = true;
                        i += 1;
                    } else if c == b'e' || c == b'E' {
                        i += 1;
                        if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                            i += 1;
                        }
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                        break;
                    } else {
                        break;
                    }
                }
                let slice = &source[start..i];
                let num: f64 = slice.parse().map_err(|_| {
                    CadError::new(
                        DiagnosticCode::ExpressionError,
                        format!("Invalid numeric literal `{slice}`"),
                        node_id,
                    )
                })?;
                if !num.is_finite() {
                    return Err(CadError::new(
                        DiagnosticCode::ExpressionError,
                        format!("Non-finite numeric literal `{slice}`"),
                        node_id,
                    ));
                }
                out.push(Token::Number(num));
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                let start = i;
                i += 1;
                while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                    i += 1;
                }
                out.push(Token::Ident(source[start..i].to_string()));
            }
            _ => {
                return Err(CadError::new(
                    DiagnosticCode::ExpressionError,
                    format!("Unsupported character `{}` in expression", b as char),
                    node_id,
                ));
            }
        }
    }
    Ok(out)
}

struct Parser<'a> {
    tokens: &'a [Token],
    pos: usize,
    params: &'a BTreeMap<String, f64>,
    node_id: Option<&'a str>,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<&Token> {
        let tok = self.tokens.get(self.pos);
        if tok.is_some() {
            self.pos += 1;
        }
        tok
    }

    fn check_depth(&self, depth: usize) -> Result<(), CadError> {
        if depth > MAX_EXPR_DEPTH {
            return Err(CadError::new(
                DiagnosticCode::ExpressionError,
                format!("Expression nesting exceeded maximum depth {MAX_EXPR_DEPTH}"),
                self.node_id,
            ));
        }
        Ok(())
    }

    fn parse_additive(&mut self, depth: usize) -> Result<f64, CadError> {
        self.check_depth(depth)?;
        let mut lhs = self.parse_multiplicative(depth)?;
        while let Some(tok) = self.peek() {
            match tok {
                Token::Plus => {
                    self.next();
                    lhs += self.parse_multiplicative(depth)?;
                }
                Token::Minus => {
                    self.next();
                    lhs -= self.parse_multiplicative(depth)?;
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_multiplicative(&mut self, depth: usize) -> Result<f64, CadError> {
        let mut lhs = self.parse_power(depth)?;
        while let Some(tok) = self.peek() {
            match tok {
                Token::Star => {
                    self.next();
                    lhs *= self.parse_power(depth)?;
                }
                Token::Slash => {
                    self.next();
                    let rhs = self.parse_power(depth)?;
                    if rhs == 0.0 {
                        return Err(CadError::new(
                            DiagnosticCode::ExpressionError,
                            "Division by zero in expression",
                            self.node_id,
                        ));
                    }
                    lhs /= rhs;
                }
                Token::Percent => {
                    self.next();
                    let rhs = self.parse_power(depth)?;
                    if rhs == 0.0 {
                        return Err(CadError::new(
                            DiagnosticCode::ExpressionError,
                            "Modulo by zero in expression",
                            self.node_id,
                        ));
                    }
                    lhs = libm::fmod(lhs, rhs);
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_power(&mut self, depth: usize) -> Result<f64, CadError> {
        let base = self.parse_unary(depth)?;
        if matches!(self.peek(), Some(Token::Caret)) {
            self.next();
            let exp = self.parse_power(depth + 1)?;
            return Ok(libm::pow(base, exp));
        }
        Ok(base)
    }

    fn parse_unary(&mut self, depth: usize) -> Result<f64, CadError> {
        self.check_depth(depth)?;
        match self.peek() {
            Some(Token::Plus) => {
                self.next();
                self.parse_unary(depth + 1)
            }
            Some(Token::Minus) => {
                self.next();
                Ok(-self.parse_unary(depth + 1)?)
            }
            _ => self.parse_primary(depth),
        }
    }

    fn parse_primary(&mut self, depth: usize) -> Result<f64, CadError> {
        self.check_depth(depth)?;
        match self.next().cloned() {
            Some(Token::Number(n)) => Ok(n),
            Some(Token::LParen) => {
                let inner = self.parse_additive(depth + 1)?;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err(CadError::new(
                        DiagnosticCode::ExpressionError,
                        "Expected closing ')' in expression",
                        self.node_id,
                    ));
                }
                Ok(inner)
            }
            Some(Token::Ident(name)) => {
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.next(); // consume '('
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Token::RParen)) {
                        loop {
                            args.push(self.parse_additive(depth + 1)?);
                            if matches!(self.peek(), Some(Token::Comma)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    if !matches!(self.next(), Some(Token::RParen)) {
                        return Err(CadError::new(
                            DiagnosticCode::ExpressionError,
                            format!("Expected ')' after arguments to `{name}`"),
                            self.node_id,
                        ));
                    }
                    eval_builtin(&name, &args, self.node_id)
                } else {
                    match name.as_str() {
                        "pi" | "PI" => Ok(std::f64::consts::PI),
                        _ => self.params.get(&name).copied().ok_or_else(|| {
                            CadError::new(
                                DiagnosticCode::ExpressionError,
                                format!("Unknown parameter `{name}`"),
                                self.node_id,
                            )
                        }),
                    }
                }
            }
            _ => Err(CadError::new(
                DiagnosticCode::ExpressionError,
                "Expected number, parameter, or '(' in expression",
                self.node_id,
            )),
        }
    }
}

fn eval_builtin(name: &str, args: &[f64], node_id: Option<&str>) -> Result<f64, CadError> {
    let expect = |n: usize| -> Result<(), CadError> {
        if args.len() != n {
            Err(CadError::new(
                DiagnosticCode::ExpressionError,
                format!(
                    "Function `{name}` expects {n} argument(s), got {}",
                    args.len()
                ),
                node_id,
            ))
        } else {
            Ok(())
        }
    };
    match name {
        "abs" => {
            expect(1)?;
            Ok(libm::fabs(args[0]))
        }
        "sqrt" => {
            expect(1)?;
            if args[0] < 0.0 {
                return Err(CadError::new(
                    DiagnosticCode::ExpressionError,
                    "sqrt() of negative value",
                    node_id,
                ));
            }
            Ok(libm::sqrt(args[0]))
        }
        "sin" => {
            expect(1)?;
            Ok(libm::sin(args[0]))
        }
        "cos" => {
            expect(1)?;
            Ok(libm::cos(args[0]))
        }
        "tan" => {
            expect(1)?;
            Ok(libm::tan(args[0]))
        }
        "floor" => {
            expect(1)?;
            Ok(libm::floor(args[0]))
        }
        "ceil" => {
            expect(1)?;
            Ok(libm::ceil(args[0]))
        }
        "round" => {
            expect(1)?;
            Ok(libm::round(args[0]))
        }
        "min" => {
            expect(2)?;
            Ok(libm::fmin(args[0], args[1]))
        }
        "max" => {
            expect(2)?;
            Ok(libm::fmax(args[0], args[1]))
        }
        "clamp" => {
            expect(3)?;
            if args[1] > args[2] {
                return Err(CadError::new(
                    DiagnosticCode::ExpressionError,
                    "clamp() min bound exceeds max bound",
                    node_id,
                ));
            }
            Ok(libm::fmin(libm::fmax(args[0], args[1]), args[2]))
        }
        _ => Err(CadError::new(
            DiagnosticCode::ExpressionError,
            format!("Unsupported function `{name}` in expression"),
            node_id,
        )),
    }
}
