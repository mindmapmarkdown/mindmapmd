// lift — the rules by which a document determines exactly one tree (§2.2, §2.3).
//
// CommonMark is not reimplemented here. §1.5.1 layers this specification on
// CommonMark and does not modify it, so the block structure comes from the
// reference parser and these rules run over its output.
//
// Licensed under Apache-2.0. See LICENSE.

import { Parser } from 'commonmark'
import { SECTION_LABEL_BREAK, block, node, root } from './tree.js'
// S-7 (RFC 0085) — a cycle, deliberately: wellformed.js imports `liftRaw`
// from here and this imports `problems` from there. Both are hoisted function
// declarations called at run time, which is the one shape an ES module cycle
// resolves cleanly.
import { problems } from './wellformed.js'

const parser = new Parser()

/**
 * L-9 — a hard line break is one construct however it is spelled. Lift records
 * it in the backslash form, because the other is invisible: a break carried by
 * trailing spaces is silently destroyed by an editor that trims them.
 *
 * Applied only where inline content lives. A code block's trailing spaces are
 * not a line break and must survive, and P-8 now exempts a content line of a
 * code block for exactly that reason (RFC 0038 Part 3).
 */
const INLINE_BLOCKS = new Set(['paragraph', 'heading', 'block_quote'])

/**
 * E-4 (RFC 0067 Part 1) — a soft line break inside a label is one space.
 *
 * Run after `hardBreaks`, so every line break left is either a hard break,
 * which `L-9` has already written as a backslash, or a soft one. A soft break
 * is **invisible**: every renderer collapses it to a space, which is the test
 * `L-9` applied when it kept the backslash form and dropped the two-space one.
 *
 * A backslash at the end of a line is a hard break only when the run of
 * backslashes before the break is odd; an even run is an escaped backslash
 * followed by a soft break.
 */
const softBreaks = (text) =>
  text.replace(/(\\*)\n/g, (m, slashes) => (slashes.length % 2 ? m : `${slashes} `))
const hardBreaks = (text) => text.replace(/[ ]{2,}\n/g, '\\\n')

/**
 * L-10 — front matter. A document opening with a line of exactly three hyphens
 * and carrying a later such line holds that run of lines as one opaque block.
 *
 * It is taken off before the parser sees the text rather than found afterwards,
 * because CommonMark does not read it as one block at all: the opening fence is
 * a thematic break and the closing fence, following a paragraph, is a setext
 * heading underline — so the parser hands back a heading whose text is the
 * block's contents, and L-1 makes a node of it.
 *
 * Trailing spaces and tabs come off each line, for the reason L-9 exists: P-9
 * writes the recorded source back and P-8 forbids a line ending in whitespace.
 *
 * Nothing here parses the block. It is opaque text at a known position.
 *
 * @returns {{source: string, rest: string}|null} null when there is no front
 *   matter, in which case the first line is read as CommonMark reads it.
 */
const FRONT_MATTER_FENCE = /^---[ \t]*$/
function frontMatter(markdown) {
  const all = markdown.split('\n')
  if (!FRONT_MATTER_FENCE.test(all[0] ?? '')) return null
  // L-10 (RFC 0048) — the line after the opening fence must not be blank.
  // Front matter written by Jekyll, Hugo or Obsidian opens on its first key. A
  // note that opens with a thematic break and carries a later one has a blank
  // line there, and its author means both fences as rules, not as a block —
  // reported on the Obsidian forum, mindmapmarkdown/spec#35.
  if (!/\S/.test(all[1] ?? '')) return null
  for (let i = 1; i < all.length; i++) {
    if (!FRONT_MATTER_FENCE.test(all[i])) continue
    return {
      source: all
        .slice(0, i + 1)
        .map((line) => line.replace(/[ \t]+$/, ''))
        .join('\n'),
      rest: all.slice(i + 1).join('\n'),
    }
  }
  return null
}

/**
 * Remove up to `k` columns of leading whitespace from `line`. Tabs advance to
 * the next multiple of four, as CommonMark counts them; a tab that would cross
 * column `k` leaves behind the spaces that fall past it.
 */
function stripColumns(line, k) {
  let col = 0
  let i = 0
  while (col < k && i < line.length) {
    if (line[i] === ' ') {
      col++
      i++
    } else if (line[i] === '\t') {
      const next = col + (4 - (col % 4))
      if (next > k) return ' '.repeat(next - k) + line.slice(i + 1)
      col = next
      i++
    } else {
      break
    }
  }
  return line.slice(i)
}

/**
 * The columns `line` occupies before character `i`, a tab advancing to the next
 * multiple of four as CommonMark counts it. E-5 measures columns, and a line
 * indented with one tab has given up four of them, not one.
 */
function columnsBefore(line, i) {
  let col = 0
  for (let j = 0; j < i; j++) col += line[j] === '\t' ? 4 - (col % 4) : 1
  return col
}

/**
 * The columns at which list items really begin, by line — taken from the
 * parser, not from what the text looks like (mindmapmd#17).
 *
 * Before RFC 0072 a content block never shared a line with a list marker, so
 * "anything but whitespace to the left means the parser's column is stale" was
 * safe. Under RFC 0072 a non-paragraph first block does share that line, and
 * that test put the marker into the block's own source: `- ***` recorded
 * `- ***`, which projection wrote back as a nested item.
 *
 * Accepting anything marker-shaped to the left was tried on 2026-10-07 and was
 * worse: a stale column left by a link reference definition can land on a line
 * whose remaining text begins with a marker-like character, and no pattern
 * tells those apart. Asking which items the parser actually opened does.
 *
 * Module-level because `linesOf` is reached from several places that would all
 * have to thread it through. Set once per `lift`, which is synchronous.
 */
let itemStarts = new Map()

function markerColumns(doc) {
  const found = new Map()
  const walk = (n) => {
    for (let c = n.firstChild; c; c = c.next) {
      if (c.type === 'item' && c.sourcepos) {
        const [line, col] = c.sourcepos[0]
        if (!found.has(line)) found.set(line, new Set())
        found.get(line).add(col)
      }
      walk(c)
    }
  }
  walk(doc)
  return found
}

const MARKER = /^(?:[-+*]|\d{1,9}[.)])/

/**
 * Whether everything to the left of column `sc` on this line belongs to the
 * block's containers: whitespace, and the markers of list items the parser
 * says open on this line, at the columns it says they open at.
 */
function containerPrefix(line, lineNo, sc) {
  const prefix = line.slice(0, sc - 1)
  const starts = itemStarts.get(lineNo)
  let i = 0
  while (i < prefix.length) {
    if (prefix[i] === ' ' || prefix[i] === '\t') {
      i++
      continue
    }
    if (!starts || !starts.has(i + 1)) return false
    const m = MARKER.exec(prefix.slice(i))
    if (!m) return false
    i += m[0].length
  }
  return true
}

/**
 * The lines a block occupies, as written, with no line losing more than the
 * first did. The first line is cut at the column where the block begins; every
 * later line loses up to that many columns of leading whitespace.
 *
 * E-5, as amended by RFC 0038 Part 1. Before that amendment, later lines kept
 * the indentation of the list item containing the block, projection added the
 * item's indentation again, and any multi-line block inside a list item failed
 * the tree round-trip.
 *
 * Where the block begins is measured rather than taken from the parser. **A
 * block never begins with whitespace** — the columns before its first character
 * belong to whatever contains it, which is what E-5 says — and commonmark.js
 * reports the wrong column in two ways, both when a link reference definition is
 * taken out of the paragraph a block was written in.
 *
 * **Too small.** `[x]: /x` then `␣␣para` reports the paragraph at column 1,
 * because that is where the paragraph the definition came out of began. Its
 * source kept two spaces that are not its own, so the column is advanced past
 * any whitespace.
 *
 * **Too large.** `␣␣[x]: /x` then `abcd` reports the paragraph at column 3,
 * carried over from the *definition's* indentation, on a line whose own content
 * begins at column 1. Slicing there lost `ab`. A column whose preceding
 * characters are not all whitespace cannot be where this block begins, because
 * what precedes a block on its first line is its container's indentation; when
 * that is what the parser reports, the block begins at the line's first
 * non-whitespace character instead.
 *
 * RFC 0079 decides how many columns the later lines lose: the **lesser** of
 * what the first line gave up and what P-4 will indent the block by. The two
 * agree whenever a block begins at the content column of the node it belongs
 * to, which is almost always. When they differ, removing more than the first
 * line gave up takes whitespace that was never the container's to take, and
 * removing more than P-4 restores loses whitespace the author wrote.
 */
function linesOf(n, lines, pad = 0) {
  const [[sl, sc], [el, ec]] = n.sourcepos
  const first = lines[sl - 1]
  let i = containerPrefix(first, sl, sc) ? sc - 1 : 0
  while (i < first.length && (first[i] === ' ' || first[i] === '\t')) i++
  if (sl === el) return first.slice(i, Math.max(i, ec))
  const k = Math.min(columnsBefore(first, i), pad)
  const out = [first.slice(i)]
  for (let j = sl; j < el - 1; j++) out.push(stripColumns(lines[j], k))
  out.push(stripColumns(lines[el - 1].slice(0, ec), k))
  return out.join('\n')
}

/**
 * §1.3, as RFC 0130 settled it — **whitespace** is a space (U+0020) or a tab
 * (U+0009), and no other character. Every trim the rules call for is this one.
 *
 * `String.prototype.trim()` is wider than both the specification and the rule
 * CommonMark states for a paragraph's and a heading's raw content — *"removing
 * initial and final spaces or tabs"*. It removes the whole `Zs` category and
 * U+FEFF too, so a label written with U+00A0 at either end lost it, silently
 * and in both directions, while a content block one line away kept the same
 * character: `trimLines` below is already narrow (mindmapmd#34).
 */
const trimWhitespace = (text) => text.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '')

/**
 * L-11, added by RFC 0038 Part 2 — a code block, fenced or indented, is
 * recorded in the one form P-5 permits.
 *
 * The content is CommonMark's own: the lines between the fences, or the lines of
 * an indented block, with the indentation CommonMark removes already removed —
 * including a list item's. The fence is backticks, or tildes when the info
 * string holds a backtick (a backtick fence cannot carry one); its length is
 * three, or one more than the longest run of that character in the content.
 */
function codeSourceOf(n, lines) {
  const content = n.literal ?? ''
  let info = ''
  if (n.info != null) {
    // The info string as written, not CommonMark's unescaped `info`: an escape or
    // an entity in it is part of what the author wrote.
    const first = lines[n.sourcepos[0][0] - 1].slice(n.sourcepos[0][1] - 1)
    info = trimWhitespace(first.replace(/^ *(`{3,}|~{3,})/, ''))
  }
  const char = info.includes('`') ? '~' : '`'
  const runs = content.match(char === '`' ? /`+/g : /~+/g) ?? []
  const fence = char.repeat(Math.max(3, 1 + runs.reduce((m, r) => Math.max(m, r.length), 0)))
  const body = content === '' ? [] : content.replace(/\n$/, '').split('\n')
  return [fence + info, ...body, fence].join('\n')
}

/**
 * Whether a block the parser reports is a block at all.
 *
 * commonmark.js leaves an **empty paragraph** behind when a link reference
 * definition consumes a whole paragraph and the next line closes it without
 * being a setext underline: `[y]: /y` then `---` reports a paragraph with no
 * children, covering the definition's own line, and then a thematic break.
 *
 * A paragraph with no inline content does not exist in CommonMark's own terms —
 * a paragraph is inline content — and an entry for it would record a `source`
 * that is the definition, which is not a paragraph. So it is not a block, it
 * takes no label, and it produces no content entry.
 *
 * **But an empty paragraph is not always that one.** commonmark.js parses a
 * paragraph's inlines out of `_string_content.trim()` (`inlines.js:983`), and
 * that trim is JavaScript's, so a paragraph holding nothing but U+00A0 — content
 * by §1.3, which no rule removes — arrives here with no children too, and the
 * two cannot be told apart from the node. The document tells them apart: a link
 * reference definition is `[label]: destination` and can never be made only of
 * characters `trim()` removes, so a raw source that is **non-empty and trims to
 * nothing** is a paragraph commonmark emptied, not a definition that emptied a
 * paragraph. It is a block, it takes its label, and its source is what was
 * written (mindmapmd#34 cause 2).
 *
 * Without this, `- ` U+00A0 was refused outright: the line went uncovered, and
 * `definitionRuns` read the text after the marker as a definition, so the item
 * recorded a definition whose source is one non-breaking space, which projects
 * back to nothing and fails `S-7`.
 */
const emptiedByTrim = (n, lines) => {
  const raw = rawSourceOf(n, lines)
  return raw !== '' && raw.trim() === ''
}

const isBlock = (n, lines) =>
  !(n.type === 'paragraph' && n.firstChild === null) || emptiedByTrim(n, lines)

/**
 * E-10 (RFC 0057 Part 2, spec#59) — no line of a recorded string ends in
 * whitespace.
 *
 * `P-8` forbids a line ending in whitespace outside a code block, and `P-9`
 * writes a recorded source back as it stands, so a `source` whose line ends in
 * whitespace has **no** canonical projection at all: the P-rules are
 * unsatisfiable for that tree. This is the collision `L-9` and `L-10` each
 * resolved for one construct, resolved for the rest.
 *
 * Applied after `hardBreaks`, so the two or more spaces that spell a hard break
 * have already become a backslash and are not removed here.
 *
 * Part 1 of the same RFC is not here. It is about where a label's later lines
 * are written, is objected to on spec#57, and is measured separately.
 */
const trimLines = (text) => text.replace(/[ \t]+$/gm, '')

/**
 * How far canonical projection will indent a node's content — P-4's columns.
 *
 * RFC 0079 — E-5 removes from a block's later lines the lesser of what the
 * first line gave up and what P-4 will put back, so the number removed is the
 * number P-4 adds, by construction, for every block in every tree. It is
 * recorded here as the tree is built, on the node the block is **attached** to
 * (L-3), not on the CommonMark container the block was written inside: for
 * `- a` with `> q` at column 0 under it, those are two and zero, and L-3 says
 * the item.
 */
const PAD = new WeakMap()
const padOf = (n) => PAD.get(n) ?? 0

/** Source of a block recorded as node content. E-5. */
function sourceOf(n, lines, pad = 0) {
  if (n.type === 'code_block') return codeSourceOf(n, lines) // P-8 exempts its content
  const text = linesOf(n, lines, pad)
  return trimLines(INLINE_BLOCKS.has(n.type) ? hardBreaks(text) : text)
}

/**
 * What may legitimately sit to the left of the column the parser reports for a
 * label: whitespace, and the list markers whose line the label shares. There
 * can be several — `- 2026. 1. 15. x` opens three lists inside an item, and the
 * label of the innermost sits to the right of all four markers.
 */
const LEADER = /^(?:[ \t]*(?:[-+*]|\d{1,9}[.)]))*[ \t]*$/

/**
 * The column a label starts at, measured rather than taken on trust.
 *
 * `linesOf` measures its own for the same reason. When a link reference
 * definition is read out of a paragraph, commonmark.js reports the column the
 * paragraph had before the definition went — a column *into* the line that
 * remains — and slicing there drops the first character. `1.`, a tab-indented
 * `[z]: z`, then `\-` gave the label `-`, and projection wrote `1. -`, which
 * is a list marker and lifts back to a node. E-4 records the source, and the
 * backslash is part of it.
 *
 * A label shares its line with the marker that opened the node, so a marker to
 * the left is expected and the column is kept. Anything else is the stale
 * column above, and the line's own first non-whitespace character is the start.
 */
function startColumn(line, sc) {
  if (LEADER.test(line.slice(0, sc - 1))) return sc - 1
  let i = 0
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
  return i
}

/** Source of a heading or item label. */
function rawSourceOf(n, lines) {
  const [[sl, sc], [el, ec]] = n.sourcepos
  const start = startColumn(lines[sl - 1], sc)
  let text
  if (sl === el) {
    text = lines[sl - 1].slice(start, Math.max(start, ec))
  } else {
    // E-4, as RFC 0057 Part 1 amends it — a label's later lines lose up to as
    // many columns as its first line gave up. A label always begins inside the
    // node that holds it, so there is no second number here: P-1 writes those
    // lines back at the item's content column, which is where the first line
    // began. E-5's `lesser` exists because L-3 can attach a block to a node it
    // was not written inside; a label cannot be attached across a boundary.
    const k = columnsBefore(lines[sl - 1], start)
    const out = [lines[sl - 1].slice(start)]
    for (let i = sl; i < el - 1; i++) out.push(stripColumns(lines[i], k))
    out.push(stripColumns(lines[el - 1].slice(0, ec), k))
    text = out.join('\n')
  }
  // Part 2 applies to a label as much as to a content block: both are recorded
  // strings, and E-4's trim only reaches the ends of the whole label.
  return trimLines(INLINE_BLOCKS.has(n.type) ? hardBreaks(text) : text)
}

/**
 * E-4 — the node's inline content exactly as it appears in the source, with
 * leading and trailing whitespace removed. Inline markup is NOT interpreted.
 *
 * The marker is not inline content, so an ATX heading loses its hashes and a
 * setext heading loses its underline.
 *
 * An ATX heading's closing sequence is a run of `#` that is the whole content or
 * is preceded by a space or tab. A `#` escaped with a backslash is not part of
 * one: CommonMark reads `## Title \#` as the heading text `Title #`, so the label
 * is `Title \#`, and `# C#` keeps its `#` because nothing separates it.
 */
const ATX_OPENER = /^[ ]{0,3}#{1,6}(?=[ \t]|$)/

function labelOf(n, lines) {
  // E-4 (RFC 0067 Part 1) — the fold runs last, on what is left after the
  // marker and any setext underline are removed. Run earlier it would eat
  // the line break before the underline, and the underline would join the
  // label.
  const text = rawSourceOf(n, lines)
  if (n.type !== 'heading') return softBreaks(trimWhitespace(text))
  if (!ATX_OPENER.test(text)) {
    return softBreaks(trimWhitespace(text.replace(/\n[ ]{0,3}(=+|-+)[ \t]*$/, '')))
  }
  return softBreaks(
    trimWhitespace(text.replace(ATX_OPENER, '').replace(/(^|[ \t])#+[ \t]*$/, '')),
  )
}

/**
 * L-13 (RFC 0051, spec#40) — the lines of a link reference definition.
 *
 * CommonMark takes a definition out of the document before it builds the tree:
 * the parser reports no node for it, and the blocks around it report source
 * positions that skip its lines. Those skipped lines are what this finds — every
 * line no block covers and that is not blank. In a conforming document nothing
 * else can be there, because every other construct is a block.
 *
 * Container blocks are not counted as cover: a list item's range spans the
 * definition inside it, which is the gap being looked for.
 */
// A list and its items are structure — each item becomes a node, and a gap
// between them is where a definition can hide. Every other block is recorded
// with its source intact, a block quote included, so a definition written inside
// one is already part of what is recorded and is not a gap.
const STRUCTURE = new Set(['list', 'item'])
const NON_BLANK = /\S/

function definitionRuns(doc, lines) {
  const covered = new Set()
  const walk = (n) => {
    for (let c = n.firstChild; c; c = c.next) {
      if (!c.sourcepos) continue
      if (!isBlock(c, lines)) {
        // An empty paragraph is not a block (see `isBlock`), and the lines its
        // sourcepos spans are the definition that emptied it. Covering them
        // would hide the definition from this walk, which is what made
        // `[y]: /y` then `---` record a paragraph instead.
        continue
      }
      if (STRUCTURE.has(c.type)) {
        // Nothing of a list's range is cover: the rest of it is its items and
        // the gaps between them, and a gap is what is being looked for. The
        // marker line is not covered either — a definition may begin on it
        // (mindmapmd#18) — and `markerContent` is what keeps a bare `-` from
        // reading as one.
      } else {
        for (let i = c.sourcepos[0][0]; i <= c.sourcepos[1][0]; i++) covered.add(i)
      }
      walk(c)
    }
  }
  walk(doc)

  const runs = []
  for (let i = 1; i <= lines.length; i++) {
    if (covered.has(i) || !NON_BLANK.test(lines[i - 1])) continue
    // On a line that opens a list item, a definition begins after the marker if
    // anything does. `null` means the marker has nothing after it — a bare `-`,
    // which is an empty item and not a definition.
    const col = itemStarts.has(i) ? markerContent(lines[i - 1], i) : 0
    if (col === null) continue
    const start = i
    // A run stops at the next marker line, because the definition after that
    // marker belongs to the item it opens rather than to this run (L-13 joins
    // only definitions that no blank line separates *within* one node).
    while (
      i + 1 <= lines.length &&
      !covered.has(i + 1) &&
      !itemStarts.has(i + 1) &&
      NON_BLANK.test(lines[i])
    ) i++
    runs.push({ start, end: i, col })
  }
  return runs
}

/**
 * Where a definition begins on a line that opens one or more list items, as a
 * character index, or `null` if the innermost marker has nothing after it.
 *
 * mindmapmd#18 — the marker line used to be counted as cover, so a definition
 * written on it was invisible to the walk above: `- [x]: /x` recorded nothing
 * and projected to `-`, losing the definition and with it every reference-style
 * link that resolved through it. The innermost marker is the one that matters,
 * because that is the item the definition is written inside (L-3).
 */
function markerContent(line, lineNo) {
  const cols = itemStarts.get(lineNo)
  let i = Math.max(...cols) - 1
  const m = MARKER.exec(line.slice(i))
  if (!m) return null
  i += m[0].length
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
  return i < line.length ? i : null
}

/**
 * The columns of leading whitespace on a line, counting a tab to the next
 * multiple of four as CommonMark does. E-5 measures a block's starting column,
 * not its leading characters: one tab is four columns, not one.
 */
function leadColumns(line) {
  let col = 0
  for (const ch of line) {
    if (ch === ' ') col++
    else if (ch === '\t') col += 4 - (col % 4)
    else break
  }
  return col
}

/**
 * A definition's source, with its container's indentation removed (E-5).
 *
 * E-10 (RFC 0057 Part 2) reaches here too. A definition is a recorded
 * string like any other, and `P-9` writes it back as it stands, so `[y]: /y `
 * with one trailing space has no canonical projection either. The rule as
 * written already covers it — *no line of a recorded string ends in
 * whitespace* — but the prototype did not, because RFC 0051 added this path
 * after RFC 0057 was prototyped and it does not go through `sourceOf`.
 */
function runSource(run, lines) {
  const first = lines[run.start - 1]
  // A run that begins after a list marker (mindmapmd#18) gives up the columns
  // the marker occupies, not the leading whitespace alone; its later lines are
  // written at the item's content column and give up the same number.
  const k = run.col ? columnsBefore(first, run.col) : leadColumns(first)
  const out = [run.col ? first.slice(run.col) : stripColumns(first, k)]
  for (let i = run.start + 1; i <= run.end; i++) out.push(stripColumns(lines[i - 1], k))
  return trimLines(out.join('\n'))
}

/**
 * The tree a document denotes, with **no conformance check**.
 *
 * S-7 (RFC 0085) — this is the reading half of lift, split out for the
 * same reason `write` is split out of `project`: under RFC 0085 a document
 * whose tree is not well-formed does not conform, and `lift` refuses it. `S-7`
 * asks whether a tree's projection lifts back to it, so checking it has to
 * lift without first checking it. Nothing but `wellformed.js` should call this.
 *
 * L-8 — a function of the document text alone. Nothing here resolves, fetches,
 * or otherwise depends on any resource the document references.
 *
 * @param {string} markdown
 * @returns {{content: Array, children: Array}}
 */
export function liftRaw(markdown) {
  if (typeof markdown !== 'string') throw new TypeError('lift expects a string')

  // L-14 (RFC 0091) — accepted 2026-11-13. This was the last PROTOTYPE marker
  // in the repository, and the last behaviour in `src/` that spec.md did not
  // require; the rule it implements landed in spec#99.
  //
  // Line endings are normalised before anything reads the text. CommonMark
  // treats CRLF and a bare CR as line endings and its parser normalises them,
  // but this implementation also slices the raw text for `source` and `label`,
  // and there the carriage return survived: a CRLF document recorded
  // "one\r\ntwo", a line ending in whitespace that P-8 forbids and E-5 has no
  // rule for.
  //
  // 186 of the 784 files in the corpus — 23.7% — contain one, and without this
  // line 103 of them are not conforming documents. Re-measured 2026-11-09.
  markdown = markdown.replace(/\r\n?/g, '\n')

  // L-10 — front matter is the root's first content entry and produces no node.
  // Everything after it is an ordinary document, and the line numbers the parser
  // reports are line numbers in that remainder.
  const matter = frontMatter(markdown)
  const text = matter ? matter.rest : markdown

  const lines = text.replace(/\n$/, '').split('\n')
  const doc = parser.parse(text)
  itemStarts = markerColumns(doc) // mindmapmd#17 — before anything reads a source
  const tree = root()
  if (matter) tree.content.push(block('front_matter', matter.source))

  // Sections open and close by nesting, not by level (L-5).
  const open = []
  const current = () => (open.length ? open[open.length - 1].node : tree)

  // L-3 — a block attaches to the nearest node preceding it in document order.
  // That is the most recently created node: after a heading, its section; after
  // a list, the list's deepest last item, because an item is created before the
  // list nested in it. Content before any node attaches to the root.
  let last = null

  // L-13 (RFC 0051) — definitions are attached where L-3 puts any block:
  // to the nearest node preceding them. The runs come in document order, so
  // emitting every run that begins before the block about to be read does it.
  const definitions = definitionRuns(doc, lines)
  let pending = 0
  const definitionsBefore = (line) => {
    while (pending < definitions.length && definitions[pending].start < line) {
      const run = definitions[pending++]
      ;(last ?? tree).content.push(block('link_reference_definition', runSource(run, lines)))
    }
  }

  const items = (list, parent, inItem) => {
    // L-12 (RFC 0039, accepted 2026-09-29) — an item of an ordered list records
    // the number CommonMark gives it and its delimiter. The number is the list's
    // start plus the item's position in that CommonMark list; the numbers written
    // on later items are ignored by CommonMark and are not recorded.
    const ordered = list.listType === 'ordered'
    let ordinal = ordered ? list.listStart : null
    for (let li = list.firstChild; li; li = li.next) {
      // A definition inside the item before this one precedes it in document
      // order, so it is emitted before this item becomes the node L-3 sees.
      definitionsBefore(li.sourcepos[0][0])
      const item = node('item', '')
      // P-4 — the marker's width plus one, relative to the node that holds it.
      PAD.set(item, padOf(parent) + (ordered ? String(ordinal).length + 1 : 1) + 1)
      if (ordered) {
        item.ordinal = ordinal++
        item.delimiter = list.listDelimiter
      }
      last = item
      let labelled = false
      for (let b = li.firstChild; b; b = b.next) {
        definitionsBefore(b.sourcepos[0][0])
        if (!isBlock(b, lines)) continue
        if (b.type === 'list') {
          items(b, item, true) // L-7 — depth is nesting within the list
          continue
        }
        if (b.type === 'heading') {
          // L-1 says this produces a section, and S-1 says a section may not
          // have an item ancestor. §2.4 explains why the document itself is not
          // conforming: the nesting does not survive an unmodified renderer,
          // which L0 forbids. Lift is defined over conforming documents.
          throw new Error(
            'not a conforming document (spec.md §2.4): a heading inside a list ' +
              `item would lift to a section under an item, which S-1 forbids — ` +
              `heading ${JSON.stringify(labelOf(b, lines))}`,
          )
        }
        if (!labelled) {
          labelled = true
          // L-2, as RFC 0072 Part 1 amends it — a label is the node's first
          // **inline** content, so only a paragraph can be one. An item whose
          // first block is anything else has an empty label, and that block is
          // content like any other.
          //
          // Before this, the block's source became the label: an item opening
          // with a thematic break had the label `---`, and `- ---` is itself a
          // thematic break, so the tree had no canonical projection at all.
          if (b.type === 'paragraph') {
            item.label = labelOf(b, lines)
            continue
          }
        }
        // L-3 — this item, or, after a list nested in this item, that list's
        // deepest last item
        last.content.push(block(b.type, sourceOf(b, lines, padOf(last))))
      }
      parent.children.push(item)
    }
    void inItem
  }

  for (let b = doc.firstChild; b; b = b.next) {
    definitionsBefore(b.sourcepos[0][0])
    if (!isBlock(b, lines)) continue
    if (b.type === 'heading') {
      // L-5 — a heading at or below the open section's level closes it
      while (open.length && open[open.length - 1].level >= b.level) open.pop()
      const label = labelOf(b, lines) // L-2
      if (SECTION_LABEL_BREAK.test(label)) {
        // S-8 (RFC 0067 Part 2). A hard break is all that can be left here
        // after the soft-break fold, and P-6 has no way to write it: an ATX
        // heading is one line. §2.4 explains the same shape for a heading
        // inside a list item — lift is defined over conforming documents.
        throw new Error(
          'not a conforming document (spec.md §2.4): a heading whose label ' +
            'carries a hard line break would lift to a section S-8 forbids, ' +
            'and P-6 cannot write it — ' +
            JSON.stringify(label),
        )
      }
      const section = node('section', label)
      current().children.push(section)
      open.push({ level: b.level, node: section })
      last = section
    } else if (b.type === 'list') {
      items(b, current(), false)
    } else {
      // L-3 — every other block is content, attached to the nearest node
      // preceding it; content before any node attaches to the root
      ;(last ?? tree).content.push(block(b.type, sourceOf(b, lines, padOf(last ?? tree))))
    }
  }
  definitionsBefore(Infinity) // a definition after every block

  return tree
}

/**
 * Lift a document to the tree this specification prescribes for it.
 *
 * §1.2.3 and S-3 (RFC 0085) — a conforming document's tree is well-formed,
 * which is §1.2.3's third condition. So lift refuses a document whose tree is
 * not, exactly as it already refuses a heading inside a list item, and §2.4's
 * sentence *"lift cannot produce a tree that is not well-formed"* stops being
 * a claim about this function and becomes a consequence of what it accepts.
 *
 * The refusal names the first rule the tree fails, because a reader who is told
 * only *no* cannot act on it (RFC 0085, unresolved question 2).
 *
 * @param {string} markdown
 * @returns {{content: Array, children: Array}}
 * @throws if the document is not a conforming document
 */
export function lift(markdown) {
  const tree = liftRaw(markdown)
  const found = problems(tree)
  if (found.length) {
    throw new Error(
      `not a conforming document (spec.md §1.2.3): its tree is not well-formed —\n  ${found.join('\n  ')}`,
    )
  }
  return tree
}
