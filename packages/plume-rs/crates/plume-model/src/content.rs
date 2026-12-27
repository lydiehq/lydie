use std::fmt;
use std::sync::OnceLock;

use crate::error::{Error, ErrorKind, Result};
use crate::fragment::Fragment;
use crate::schema::NodeType;
use crate::value::{Object, Str};

#[derive(Clone, Copy)]
pub struct MatchEdge {
    pub node_type: NodeType,
    pub next: ContentMatch,
}

pub(crate) struct State {
    valid_end: bool,
    next: OnceLock<Vec<MatchEdge>>,
}

/// A state of a content expression's automaton, compared by identity. States live as long as the
/// program, as their schema does.
#[derive(Clone, Copy)]
pub struct ContentMatch(&'static State);

impl PartialEq for ContentMatch {
    fn eq(&self, other: &ContentMatch) -> bool {
        std::ptr::eq(self.0, other.0)
    }
}

impl Eq for ContentMatch {}

static EMPTY: State = State { valid_end: true, next: OnceLock::new() };

impl ContentMatch {
    pub fn empty() -> ContentMatch {
        ContentMatch(&EMPTY)
    }

    pub fn parse(string: &Str, types: &[NodeType]) -> Result<ContentMatch> {
        let mut stream = TokenStream::new(string, types);
        if stream.next().is_none() {
            return Ok(ContentMatch::empty());
        }
        let expr = parse_expr(&mut stream)?;
        if stream.next().is_some_and(|token| !token.is_empty()) {
            return Err(stream.err("Unexpected trailing text"));
        }
        let found = dfa(&nfa(&expr))?;
        check_for_dead_ends(found, &stream)?;
        Ok(found)
    }

    pub fn valid_end(self) -> bool {
        self.0.valid_end
    }

    pub fn edges(self) -> &'static [MatchEdge] {
        self.0.next.get().map_or(&[], Vec::as_slice)
    }

    pub fn match_type(self, node_type: NodeType) -> Option<ContentMatch> {
        self.edges().iter().find(|edge| edge.node_type == node_type).map(|edge| edge.next)
    }

    /// Match the children from `start` to `end`; asking for a child that is not there is an error.
    pub fn match_fragment(
        self,
        fragment: &Fragment,
        start: usize,
        end: usize,
    ) -> Result<Option<ContentMatch>> {
        let mut cur = self;
        for i in start..end.max(start) {
            match cur.match_type(fragment.child(i)?.node_type()) {
                Some(next) => cur = next,
                None => return Ok(None),
            }
        }
        Ok(Some(cur))
    }

    pub fn match_all(self, fragment: &Fragment) -> Option<ContentMatch> {
        let mut children = fragment.children().iter();
        children.try_fold(self, |cur, child| cur.match_type(child.node_type()))
    }

    pub(crate) fn inline_content(self) -> bool {
        self.edges().first().is_some_and(|edge| edge.node_type.is_inline())
    }

    pub fn default_type(self) -> Option<NodeType> {
        self.edges().iter().map(|edge| edge.node_type).find(|node_type| node_type.generatable())
    }

    pub(crate) fn compatible(self, other: ContentMatch) -> bool {
        self.edges().iter().any(|edge| other.match_type(edge.node_type).is_some())
    }

    pub fn fill_before(
        self,
        after: &Fragment,
        to_end: bool,
        start_index: usize,
    ) -> Result<Option<Fragment>> {
        struct Search<'a> {
            after: &'a Fragment,
            to_end: bool,
            start_index: usize,
            seen: Vec<ContentMatch>,
            types: Vec<NodeType>,
        }

        fn search(at: &mut Search, from: ContentMatch) -> Result<Option<Fragment>> {
            let finished = from.match_fragment(at.after, at.start_index, at.after.child_count())?;
            if finished.is_some_and(|state| !at.to_end || state.valid_end()) {
                let mut filled = Vec::with_capacity(at.types.len());
                for node_type in &at.types {
                    let node = node_type.create_and_fill(&Default::default(), None, None)?;
                    filled.push(node.ok_or_else(|| Error::missing("a filled node"))?);
                }
                return Ok(Some(Fragment::from_nodes(filled)));
            }
            for edge in from.edges() {
                if edge.node_type.generatable() && !at.seen.contains(&edge.next) {
                    at.seen.push(edge.next);
                    at.types.push(edge.node_type);
                    if let Some(found) = search(at, edge.next)? {
                        return Ok(Some(found));
                    }
                    at.types.pop();
                }
            }
            Ok(None)
        }

        let mut at = Search { after, to_end, start_index, seen: vec![self], types: Vec::new() };
        search(&mut at, self)
    }

    /// What `fill_before` adds to reach the end of the expression.
    pub fn fill_to_end(self) -> Result<Option<Fragment>> {
        if self.valid_end() {
            return Ok(Some(Fragment::empty()));
        }
        self.fill_before(&Fragment::empty(), true, 0)
    }

    pub fn find_wrapping(self, target: NodeType) -> Option<Vec<NodeType>> {
        struct Active {
            state: ContentMatch,
            node_type: Option<NodeType>,
            via: usize,
        }
        let mut seen: Vec<NodeType> = Vec::new();
        let mut active = vec![Active { state: self, node_type: None, via: 0 }];
        let mut at = 0;
        while at < active.len() {
            let Active { state, node_type, .. } = active[at];
            if state.match_type(target).is_some() {
                let mut result = Vec::new();
                let mut from = &active[at];
                while let Some(node_type) = from.node_type {
                    result.push(node_type);
                    from = &active[from.via];
                }
                result.reverse();
                return Some(result);
            }
            for edge in state.edges() {
                if !edge.node_type.is_leaf()
                    && !edge.node_type.has_required_attrs()
                    && !seen.contains(&edge.node_type)
                    && (node_type.is_none() || edge.next.valid_end())
                {
                    active.push(Active {
                        state: edge.node_type.content_match(),
                        node_type: Some(edge.node_type),
                        via: at,
                    });
                    seen.push(edge.node_type);
                }
            }
            at += 1;
        }
        None
    }

    /// The states reachable from this one, in the order JavaScript's `toString` numbers them.
    pub fn states(self) -> Vec<ContentMatch> {
        fn scan(state: ContentMatch, seen: &mut Vec<ContentMatch>) {
            seen.push(state);
            for edge in state.edges() {
                if !seen.contains(&edge.next) {
                    scan(edge.next, seen);
                }
            }
        }
        let mut seen = Vec::new();
        scan(self, &mut seen);
        seen
    }
}

impl fmt::Debug for ContentMatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let states = self.states();
        for (i, state) in states.iter().enumerate() {
            write!(f, "{i}{}", if state.valid_end() { "*" } else { " " })?;
            for edge in state.edges() {
                let to = states.iter().position(|other| *other == edge.next);
                write!(f, " {}->{}", edge.node_type.name_str(), to.unwrap_or_default())?;
            }
            writeln!(f)?;
        }
        Ok(())
    }
}

struct TokenStream<'a> {
    inline: Option<bool>,
    pos: usize,
    tokens: Vec<Str>,
    string: &'a Str,
    types: &'a [NodeType],
}

fn is_word(unit: u16) -> bool {
    matches!(unit, 48..=57 | 65..=90 | 95 | 97..=122)
}

/// `\s`
fn is_space(unit: u16) -> bool {
    matches!(
        unit,
        9..=13 | 32 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f
            | 0x3000 | 0xfeff
    )
}

/// `string.split(/\s*(?=\b|\W|$)/)`, without an empty string at either end.
fn tokenize(string: &[u16]) -> Vec<Str> {
    let mut tokens = Vec::new();
    let mut start = 0;
    let mut at = 0;
    while at < string.len() {
        let mut end = at;
        while end < string.len() && is_space(string[end]) {
            end += 1;
        }
        // Inside a word is the only place where neither \b nor \W matches.
        let inside = end == at && at > 0 && is_word(string[at - 1]) && is_word(string[at]);
        if inside || end == start {
            at += 1;
        } else {
            tokens.push(Str::from(&string[start..at]));
            start = end;
            at = end;
        }
    }
    if !string.is_empty() {
        tokens.push(Str::from(&string[start..]));
    }
    if tokens.last().is_some_and(|token| token.is_empty()) {
        tokens.pop();
    }
    if tokens.first().is_some_and(|token| token.is_empty()) {
        tokens.remove(0);
    }
    tokens
}

impl<'a> TokenStream<'a> {
    fn new(string: &'a Str, types: &'a [NodeType]) -> TokenStream<'a> {
        TokenStream { inline: None, pos: 0, tokens: tokenize(string), string, types }
    }

    fn next(&self) -> Option<&Str> {
        self.tokens.get(self.pos)
    }

    fn at(&self, token: &str) -> bool {
        self.next().is_some_and(|next| next.is(token))
    }

    fn eat(&mut self, token: &str) -> bool {
        let found = self.at(token);
        if found {
            self.pos += 1;
        }
        found
    }

    fn err(&self, message: &str) -> Error {
        let string = self.string.to_string_lossy();
        Error::new(ErrorKind::Syntax, format!("{message} (in content expression '{string}')"))
    }

    fn shown(&self) -> String {
        self.next().map_or("undefined".into(), Str::to_string_lossy)
    }
}

enum Expr {
    Choice(Vec<Expr>),
    Seq(Vec<Expr>),
    Plus(Box<Expr>),
    Star(Box<Expr>),
    Opt(Box<Expr>),
    Range { min: usize, max: Option<usize>, expr: Box<Expr> },
    Name(NodeType),
}

fn one_or(mut exprs: Vec<Expr>, many: impl Fn(Vec<Expr>) -> Expr) -> Expr {
    if exprs.len() == 1 { exprs.remove(0) } else { many(exprs) }
}

fn parse_expr(stream: &mut TokenStream) -> Result<Expr> {
    let mut exprs = Vec::new();
    loop {
        exprs.push(parse_expr_seq(stream)?);
        if !stream.eat("|") {
            return Ok(one_or(exprs, Expr::Choice));
        }
    }
}

fn parse_expr_seq(stream: &mut TokenStream) -> Result<Expr> {
    let mut exprs = Vec::new();
    loop {
        exprs.push(parse_expr_subscript(stream)?);
        if stream.next().is_none() || stream.at(")") || stream.at("|") {
            return Ok(one_or(exprs, Expr::Seq));
        }
    }
}

fn parse_expr_subscript(stream: &mut TokenStream) -> Result<Expr> {
    let mut expr = parse_expr_atom(stream)?;
    loop {
        if stream.eat("+") {
            expr = Expr::Plus(expr.into());
        } else if stream.eat("*") {
            expr = Expr::Star(expr.into());
        } else if stream.eat("?") {
            expr = Expr::Opt(expr.into());
        } else if stream.eat("{") {
            expr = parse_expr_range(stream, expr)?;
        } else {
            return Ok(expr);
        }
    }
}

fn parse_num(stream: &mut TokenStream) -> Result<usize> {
    let token = stream.next().map(|token| token.to_string_lossy());
    let digits = token.filter(|token| token.bytes().all(|byte| byte.is_ascii_digit()));
    let number = digits.and_then(|digits| digits.parse().ok());
    let number =
        number.ok_or_else(|| stream.err(&format!("Expected number, got '{}'", stream.shown())))?;
    stream.pos += 1;
    Ok(number)
}

fn parse_expr_range(stream: &mut TokenStream, expr: Expr) -> Result<Expr> {
    let min = parse_num(stream)?;
    let mut max = Some(min);
    if stream.eat(",") {
        max = if stream.at("}") { None } else { Some(parse_num(stream)?) };
    }
    if !stream.eat("}") {
        return Err(stream.err("Unclosed braced range"));
    }
    Ok(Expr::Range { min, max, expr: expr.into() })
}

fn resolve_name(stream: &TokenStream, name: &Str) -> Result<Vec<NodeType>> {
    if let Some(node_type) = stream.types.iter().find(|node_type| node_type.name() == name) {
        return Ok(vec![*node_type]);
    }
    let result: Vec<NodeType> =
        stream.types.iter().copied().filter(|node_type| node_type.is_in_group(name)).collect();
    if result.is_empty() {
        let name = name.to_string_lossy();
        return Err(stream.err(&format!("No node type or group '{name}' found")));
    }
    Ok(result)
}

fn parse_expr_atom(stream: &mut TokenStream) -> Result<Expr> {
    if stream.eat("(") {
        let expr = parse_expr(stream)?;
        if !stream.eat(")") {
            return Err(stream.err("Missing closing paren"));
        }
        return Ok(expr);
    }
    // JavaScript looks for the name "undefined" at the end of the expression.
    let name = stream.next().cloned().unwrap_or_else(|| "undefined".into());
    if !name.iter().all(|unit| is_word(*unit)) {
        return Err(stream.err(&format!("Unexpected token '{}'", stream.shown())));
    }
    let mut exprs = Vec::new();
    for node_type in resolve_name(stream, &name)? {
        match stream.inline {
            None => stream.inline = Some(node_type.is_inline()),
            Some(inline) if inline != node_type.is_inline() => {
                return Err(stream.err("Mixing inline and block content"));
            }
            _ => {}
        }
        exprs.push(Expr::Name(node_type));
    }
    stream.pos += 1;
    Ok(one_or(exprs, Expr::Choice))
}

struct Edge {
    term: Option<NodeType>,
    to: usize,
}

type Nfa = Vec<Vec<Edge>>;
/// An edge that still needs its target: a state and the number of the edge in it.
type Open = (usize, usize);

fn nfa(expr: &Expr) -> Nfa {
    fn node(nfa: &mut Nfa) -> usize {
        nfa.push(Vec::new());
        nfa.len() - 1
    }

    fn edge(nfa: &mut Nfa, from: usize, term: Option<NodeType>) -> Open {
        nfa[from].push(Edge { term, to: usize::MAX });
        (from, nfa[from].len() - 1)
    }

    fn connect(nfa: &mut Nfa, edges: &[Open], to: usize) {
        for (from, index) in edges {
            nfa[*from][*index].to = to;
        }
    }

    fn compile(nfa: &mut Nfa, expr: &Expr, mut from: usize) -> Vec<Open> {
        match expr {
            Expr::Choice(exprs) => exprs.iter().flat_map(|expr| compile(nfa, expr, from)).collect(),
            Expr::Seq(exprs) => {
                let mut next = Vec::new();
                for (i, expr) in exprs.iter().enumerate() {
                    if i > 0 {
                        from = node(nfa);
                        connect(nfa, &next, from);
                    }
                    next = compile(nfa, expr, from);
                }
                next
            }
            Expr::Star(expr) => {
                let loop_node = node(nfa);
                let enter = edge(nfa, from, None);
                connect(nfa, &[enter], loop_node);
                let next = compile(nfa, expr, loop_node);
                connect(nfa, &next, loop_node);
                vec![edge(nfa, loop_node, None)]
            }
            Expr::Plus(expr) => {
                let loop_node = node(nfa);
                let next = compile(nfa, expr, from);
                connect(nfa, &next, loop_node);
                let next = compile(nfa, expr, loop_node);
                connect(nfa, &next, loop_node);
                vec![edge(nfa, loop_node, None)]
            }
            Expr::Opt(expr) => {
                let mut open = vec![edge(nfa, from, None)];
                open.extend(compile(nfa, expr, from));
                open
            }
            Expr::Range { min, max, expr } => {
                let mut cur = from;
                for _ in 0..*min {
                    let next = node(nfa);
                    let open = compile(nfa, expr, cur);
                    connect(nfa, &open, next);
                    cur = next;
                }
                if let Some(max) = max {
                    for _ in *min..*max {
                        let next = node(nfa);
                        let skip = edge(nfa, cur, None);
                        connect(nfa, &[skip], next);
                        let open = compile(nfa, expr, cur);
                        connect(nfa, &open, next);
                        cur = next;
                    }
                } else {
                    let open = compile(nfa, expr, cur);
                    connect(nfa, &open, cur);
                }
                vec![edge(nfa, cur, None)]
            }
            Expr::Name(node_type) => vec![edge(nfa, from, Some(*node_type))],
        }
    }

    let mut nfa: Nfa = vec![Vec::new()];
    let open = compile(&mut nfa, expr, 0);
    let end = node(&mut nfa);
    connect(&mut nfa, &open, end);
    nfa
}

/// The states reachable by null edges, highest first. The same state can be in it twice, which is
/// part of the key `dfa` knows a set of states by.
fn null_from(nfa: &Nfa, node: usize) -> Result<Vec<usize>> {
    fn scan(nfa: &Nfa, mut node: usize, result: &mut Vec<usize>, level: usize) -> Result<()> {
        // A repeat of something that can be empty, `(a?)+`, goes round for ever; JavaScript runs
        // out of stack. A walk that ends is never longer than this.
        if level > (nfa.len() * (nfa.len() + 1)).min(2000) {
            return Err(Error::range("Maximum call stack size exceeded"));
        }
        let mut followed = 0;
        while let [Edge { term: None, to }] = nfa[node][..] {
            node = to;
            followed += 1;
            if followed > nfa.len() {
                return Err(Error::range("Maximum call stack size exceeded"));
            }
        }
        result.push(node);
        // Nested, such repeats take exponential time and memory.
        if result.len() > 2000 {
            return Err(Error::range("A content expression that is too complex"));
        }
        for edge in &nfa[node] {
            if edge.term.is_none() && !result.contains(&edge.to) {
                scan(nfa, edge.to, result, level + 1)?;
            }
        }
        Ok(())
    }
    let mut result = Vec::new();
    scan(nfa, node, &mut result, 0)?;
    result.sort_by(|a, b| b.cmp(a));
    Ok(result)
}

fn dfa(nfa: &Nfa) -> Result<ContentMatch> {
    type Labeled = Vec<(Vec<usize>, ContentMatch)>;

    fn explore(nfa: &Nfa, states: Vec<usize>, labeled: &mut Labeled) -> Result<ContentMatch> {
        let mut out: Vec<(NodeType, Vec<usize>)> = Vec::new();
        for node in &states {
            for edge in &nfa[*node] {
                let Some(term) = edge.term else { continue };
                for node in null_from(nfa, edge.to)? {
                    match out.iter_mut().find(|(node_type, _)| *node_type == term) {
                        None => out.push((term, vec![node])),
                        Some((_, set)) if !set.contains(&node) => set.push(node),
                        Some(_) => {}
                    }
                }
            }
        }
        let valid_end = states.contains(&(nfa.len() - 1));
        let state: &'static State = Box::leak(Box::new(State { valid_end, next: OnceLock::new() }));
        labeled.push((states, ContentMatch(state)));
        let mut edges = Vec::with_capacity(out.len());
        for (node_type, mut states) in out {
            states.sort_by(|a, b| b.cmp(a));
            let known = labeled.iter().find(|(key, _)| *key == states).map(|(_, state)| *state);
            let next = match known {
                Some(state) => state,
                None => explore(nfa, states, labeled)?,
            };
            edges.push(MatchEdge { node_type, next });
        }
        let _ = state.next.set(edges);
        Ok(ContentMatch(state))
    }

    explore(nfa, null_from(nfa, 0)?, &mut Vec::new())
}

fn check_for_dead_ends(start: ContentMatch, stream: &TokenStream) -> Result<()> {
    let mut work = vec![start];
    let mut at = 0;
    while at < work.len() {
        let state = work[at];
        let mut dead = !state.valid_end();
        for edge in state.edges() {
            if edge.node_type.generatable() {
                dead = false;
            }
            if !work.contains(&edge.next) {
                work.push(edge.next);
            }
        }
        if dead {
            let names: Vec<_> =
                state.edges().iter().map(|edge| edge.node_type.name_str()).collect();
            return Err(stream.err(&format!(
                "Only non-generatable nodes ({}) in a required position (see https://prosemirror.net/docs/guide/#generatable)",
                names.join(", ")
            )));
        }
        at += 1;
    }
    Ok(())
}

pub(crate) type ExprCache = Vec<(Str, ContentMatch)>;

pub(crate) fn parse_cached(
    spec: &Object,
    types: &[NodeType],
    cache: &mut ExprCache,
) -> Result<ContentMatch> {
    let expr = spec.get(&Str::from("content")).and_then(|value| value.as_str().cloned());
    let expr = expr.unwrap_or_else(|| "".into());
    if let Some((_, known)) = cache.iter().find(|(key, _)| *key == expr) {
        return Ok(*known);
    }
    let parsed = ContentMatch::parse(&expr, types)?;
    cache.push((expr, parsed));
    Ok(parsed)
}
