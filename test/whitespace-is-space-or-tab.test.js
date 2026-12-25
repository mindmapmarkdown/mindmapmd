// RFC 0130, spec#124 — §1.3: **whitespace** is a space (U+0020) or a tab
// (U+0009), and no other character. mindmapmd#34.
//
// Every trim the rules call for is that one. `String.prototype.trim()` is wider:
// it removes the whole `Zs` category and U+FEFF, so eight space characters were
// deleted from a label at either end — silently, because lift did it in both
// directions and `S-7` cannot see a loss it applies consistently. A content
// block one line away kept the same character.
//
// Two independent causes, measured separately below: the wide trim in `labelOf`,
// and a paragraph commonmark.js empties with its own `.trim()`, which lift then
// read as a link reference definition.
//
// Licensed under Apache-2.0. See LICENSE.

import test from 'node:test'
import assert from 'node:assert/strict'

import { lift } from '../src/lift.js'
import { project } from '../src/project.js'
import { equal, stringify } from '../src/tree.js'

// The eight characters `trim()` removes and §1.3 does not. Six are `Zs`, U+FEFF
// is `Cf`, and U+2007 is a figure space — a width, not a break.
const WIDE = [
  ['U+00A0', '\u00a0'],
  ['U+1680', '\u1680'],
  ['U+2000', '\u2000'],
  ['U+2007', '\u2007'],
  ['U+202F', '\u202f'],
  ['U+205F', '\u205f'],
  ['U+3000', '\u3000'],
  ['U+FEFF', '\ufeff'],
]

const contentOf = (node) => node.content.map((e) => [e.block, e.source])

/** L1 both ways and byte stability, as the other suites check them. */
function holds(md) {
  const tree = lift(md)
  const out = project(tree)
  const back = lift(out)
  assert.ok(equal(back, tree), `projected:\n${out}\nlifted back to ${stringify(back)}`)
  assert.equal(project(back), out, 'second projection is not byte-stable')
  return tree
}

// ── Cause 1 · the trim a label is given is §1.3's, not JavaScript's ──

for (const [name, c] of WIDE) {
  test(`${name} leading and trailing on an item label`, () => {
    assert.equal(holds(`- ${c}x\n`).children[0].label, `${c}x`)
    assert.equal(holds(`- x${c}\n`).children[0].label, `x${c}`)
  })

  test(`${name} leading and trailing on an ATX heading label`, () => {
    assert.equal(holds(`# ${c}h\n`).children[0].label, `${c}h`)
    assert.equal(holds(`# h${c}\n`).children[0].label, `h${c}`)
  })

  test(`${name} leading and trailing on a setext heading label`, () => {
    // Not canonical — P-6 writes a section as ATX — so this is the label, and
    // `holds` is what says the character survives the trip to that form.
    assert.equal(holds(`${c}h\n===\n`).children[0].label, `${c}h`)
    assert.equal(holds(`h${c}\n===\n`).children[0].label, `h${c}`)
  })

  test(`${name} before an ATX closing sequence`, () => {
    // The closing sequence needs a space or a tab in front of it, so the `#`
    // here is text and the label keeps it. What matters is that the character
    // is not taken off the end with the hashes.
    assert.equal(holds(`## h${c}##\n`).children[0].label, `h${c}##`)
    assert.equal(holds(`## h${c} ##\n`).children[0].label, `h${c}`)
  })

  test(`${name} inside a label survives`, () => {
    assert.equal(holds(`- a${c}b\n`).children[0].label, `a${c}b`)
    assert.equal(holds(`# a${c}b\n`).children[0].label, `a${c}b`)
  })

  test(`${name} at the end of a paragraph — the regression guard`, () => {
    // This already round-tripped before #34: a content block's trim
    // (`trimLines`) was always §1.3's. It is here so that narrowing the label's
    // trim cannot be mistaken for the thing that made it work.
    const md = `para${c}\n`
    assert.deepEqual(contentOf(holds(md)), [['paragraph', `para${c}`]])
    assert.equal(project(lift(md)), md, 'the document is canonical and must come back')
  })

  test(`${name} in a fenced code block's info string`, () => {
    // The info string is recorded source too — it is written back as part of
    // the fence line — and it was trimmed with the same wide trim.
    const tree = holds('```' + c + 'js\ncode\n```\n')
    assert.deepEqual(contentOf(tree), [['code_block', '```' + c + 'js\ncode\n```']])
  })
}

// ── Cause 2 · a paragraph commonmark.js empties with its own trim ──

for (const [name, c] of WIDE) {
  test(`${name} alone after a marker is the item's label`, () => {
    // commonmark.js parses inlines out of `_string_content.trim()`, so this
    // paragraph arrives with no children, like one a link reference definition
    // emptied. Before #34 the line went uncovered and the text after the marker
    // was read as a definition, and the document was refused outright.
    const tree = holds(`- ${c}\n`)
    assert.ok(
      equal(tree, { content: [], children: [{ kind: 'item', label: c, content: [], children: [] }] }),
      stringify(tree),
    )
  })

  test(`${name} alone after a marker, with a trailing space`, () => {
    // The trailing space is whitespace and comes off; the character is not.
    assert.equal(holds(`- ${c} \n`).children[0].label, c)
  })

  test(`${name} alone in a heading is the section's label`, () => {
    assert.equal(holds(`# ${c}\n`).children[0].label, c)
  })

  test(`${name} alone in a paragraph is a paragraph`, () => {
    // A line holding one such character is not a blank line, so this is a
    // paragraph. Before #34 it was dropped from the tree without a word.
    assert.deepEqual(contentOf(holds(`${c}\n`)), [['paragraph', c]])
  })

  test(`${name} alone in a paragraph after a link reference definition`, () => {
    // The definition is taken out of the paragraph and the character is what is
    // left, so both are recorded: this is the shape that tells an
    // emptied-by-trim paragraph from an emptied-by-definition one.
    assert.deepEqual(contentOf(holds(`[y]: /y\n${c}\n`)), [
      ['link_reference_definition', '[y]: /y'],
      ['paragraph', c],
    ])
  })
}

// ── The same paragraph in the shapes a document puts it in ──
//
// U+00A0 stands for all eight here: what is being measured is the structure
// around the character, not the character.

test('a paragraph of two such lines is one paragraph', () => {
  // Neither line is blank, so they are one paragraph, and the paragraph is
  // still emptied by commonmark's trim.
  assert.deepEqual(contentOf(holds('\u00a0\n\u00a0\n')), [['paragraph', '\u00a0\n\u00a0']])
})

test('an item label of two such lines folds to one', () => {
  // E-4's soft-break fold runs on the label as it does on any other.
  assert.equal(holds('- \u00a0\n  \u00a0\n').children[0].label, '\u00a0 \u00a0')
})

test('such a label beside, under and over another item', () => {
  assert.deepEqual(
    holds('- \u00a0\n- x\n').children.map((c) => c.label),
    ['\u00a0', 'x'],
  )
  const nested = holds('- \u00a0\n  - \u00a0\n')
  assert.equal(nested.children[0].label, '\u00a0')
  assert.equal(nested.children[0].children[0].label, '\u00a0')
})

test('such a label with content under it', () => {
  const tree = holds('- \u00a0\n\n  para\n')
  assert.equal(tree.children[0].label, '\u00a0')
  assert.deepEqual(contentOf(tree.children[0]), [['paragraph', 'para']])
})

test('such a label with a definition under it', () => {
  // Both the label and the definition, which is what cause 2 confused: the
  // label was read as the definition and the item lost both.
  const tree = holds('- \u00a0\n\n  [y]: /y\n')
  assert.equal(tree.children[0].label, '\u00a0')
  assert.deepEqual(contentOf(tree.children[0]), [['link_reference_definition', '[y]: /y']])
})

// ── What the empty-paragraph rule still has to do ──

test('a definition that empties a paragraph is still not a block', () => {
  // `[y]: /y` then `---` reports a paragraph with no children covering the
  // definition's own line, and then a thematic break. The paragraph is not a
  // block (`isBlock`), and recording one would record the definition as a
  // paragraph. The narrowing above must not have reopened that.
  const tree = holds('[y]: /y\n---\n')
  assert.deepEqual(contentOf(tree), [
    ['link_reference_definition', '[y]: /y'],
    ['thematic_break', '---'],
  ])
})

test('a bare marker still has an empty label', () => {
  // The character is what makes the difference: with nothing after the marker
  // there is no paragraph at all, and the item's label is empty.
  const tree = holds('-\n')
  assert.ok(
    equal(tree, { content: [], children: [{ kind: 'item', label: '', content: [], children: [] }] }),
    stringify(tree),
  )
})

test('a definition on the marker line is still a definition', () => {
  const tree = holds('- [x]: /x\n')
  assert.deepEqual(contentOf(tree.children[0]), [['link_reference_definition', '[x]: /x']])
  assert.equal(tree.children[0].label, '')
})
