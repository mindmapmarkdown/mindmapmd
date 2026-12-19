// The rejection cases — the half of conformance that says an input has NO tree.
//
// RFC 0114 added two example kinds to spec.md and a `rejections` array to the
// generated suite. A `kind: "document"` case is a Markdown document that L-15
// requires an L1 implementation to assign no tree; a `kind: "tree"` case is a
// tree that S-3 requires an implementation to reject and not to project.
//
// **Why this reads a second fixture.** `examples.json` and EXAMPLES_FROM.txt are
// pinned to the release the README's claim names — *Mindmap Markdown 0.1.1,
// level L1* — because VERSIONING.md §4 requires a claim to name a release and
// the suite it is checked against is the one attached to that release. The
// rejection cases are not in v0.1.1; they landed on spec main after it. Re-
// pinning the released fixture to reach them would make the README's claim
// false, so the unreleased suite is vendored separately, pinned by
// UNRELEASED_FROM.txt, and only its `rejections` array is read here. Nothing in
// this file enters the 0.1.1 claim. When the next release ships, both pins move
// to the tag and this fixture and its pin file are deleted.
//
// Licensed under Apache-2.0. See LICENSE.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { lift } from '../src/lift.js'
import { project } from '../src/project.js'
import { problems } from '../src/wellformed.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = join(here, 'fixtures', 'examples-unreleased.json')
const suite = JSON.parse(readFileSync(fixture, 'utf8'))
const from = readFileSync(join(here, 'fixtures', 'UNRELEASED_FROM.txt'), 'utf8').trim()
const at = /^[0-9a-f]{40}$/.test(from) ? from.slice(0, 8) : from

// A suite that pins nothing is worse than no suite: it reports green over zero
// cases. So the shape is asserted before anything is iterated, rather than
// letting an absent or renamed array turn every group below into a no-op.
test(`the rejection cases are the ones generated from spec.md at ${at}`, () => {
  assert.ok(
    Array.isArray(suite.rejections),
    'the vendored suite has no `rejections` array — re-vendor it from spec.md',
  )
  assert.ok(suite.rejections.length > 0, 'the `rejections` array is empty')
  for (const r of suite.rejections) {
    assert.ok(
      r.kind === 'document' || r.kind === 'tree',
      `rejection ${r.rejection} has an unknown kind ${JSON.stringify(r.kind)}`,
    )
    assert.ok(
      Array.isArray(r.rules) && r.rules.length > 0,
      `rejection ${r.rejection} names no rule`,
    )
  }
})

const documents = suite.rejections.filter((r) => r.kind === 'document')
const trees = suite.rejections.filter((r) => r.kind === 'tree')

// ── L-15 — a document that is not a conforming document gets no tree ──

test(`${documents.length} document cases exist`, () => {
  assert.ok(documents.length > 0, 'no `kind: "document"` case in the suite')
})

for (const r of documents) {
  test(`L-15 · rejection ${r.rejection} · ${r.rules.join(', ')} · §${r.section}`, () => {
    assert.ok(typeof r.markdown === 'string' && r.markdown.length > 0,
      'a document case must carry a non-empty `markdown`')
    assert.throws(
      () => lift(r.markdown),
      `lift assigned a tree to ${JSON.stringify(r.markdown)}, which L-15 forbids`,
    )
  })
}

// ── S-3 — a tree that is not well-formed is rejected, and not projected ──

test(`${trees.length} tree cases exist`, () => {
  assert.ok(trees.length > 0, 'no `kind: "tree"` case in the suite')
})

for (const r of trees) {
  test(`S-3 · rejection ${r.rejection} · ${r.rules.join(', ')} · §${r.section}`, () => {
    assert.ok(r.tree && typeof r.tree === 'object',
      'a tree case must carry a `tree`')
    const found = problems(r.tree)
    assert.ok(
      found.length > 0,
      'the tree is reported well-formed, but the suite says it is not',
    )
    // S-3's second half: rejection, not coercion. Projecting anyway would
    // silently turn the offending nodes into items, which is the failure mode
    // the rule names, so the absence of a throw is itself the defect.
    assert.throws(
      () => project(r.tree),
      'the tree was projected rather than rejected (S-3)',
    )
  })
}

// ── The coverage record ──
//
// Not a requirement — a record, which is what RFC 0114's decision asked the
// reference implementation to gain alongside the cases. Printed rather than
// left to be discovered, and pinned so that a drop is caught.

const NINE = ['S-1', 'S-2', 'S-3', 'S-4', 'S-5', 'S-6', 'S-7', 'S-8', 'L-15']

// S-3 and L-15 have no case of their own, and will not get one: they are the
// rules that say *refuse*, so every case above tests one of them. Seven is the
// number by design, not a gap to be closed.
//
// The SET is pinned, not the count. A count alone cannot see a case retargeted
// from one rule to another — swap S-2 for S-3 and seven is still seven, while
// S-2 has silently lost its only case. That is exactly the drift this record
// exists to catch, so it compares names.
const COVERED_BY_DESIGN = ['S-1', 'S-2', 'S-4', 'S-5', 'S-6', 'S-7', 'S-8']

const covered = new Set(suite.rejections.flatMap((r) => r.rules))
const have = NINE.filter((r) => covered.has(r))

test(`coverage · ${have.length} of ${NINE.length} rules in §2.4 have a case`, () => {
  assert.deepEqual(
    have,
    COVERED_BY_DESIGN,
    'the set of covered rules moved. A rule that gained its first case belongs ' +
      'in COVERED_BY_DESIGN; a rule that lost its only one is a defect.',
  )
  console.log(`    with a case: ${have.join(', ')}`)
  console.log(`    without:     ${NINE.filter((r) => !covered.has(r)).join(', ')} (by design)`)
})

// ── What each refusal actually reported ──
//
// `rules` is a record of what a refusal was observed to report, NOT an
// assertion. A case is satisfied by refusing the input; an implementation may
// report any rule, or none. One case in the suite is why: the section label
// holding a line feed is written for S-8 and is refused here through S-7 — a
// correct verdict reached through a rule §2.4 reads later. Asserting the label
// would mark that refusal non-conformant, so this group prints and compares
// nothing.

test('reported rules, for the record', () => {
  const label = (s) => (/\b([LSPE]-\d+)\b/.exec(String(s)) || [])[1] ?? '(none)'
  for (const r of suite.rejections) {
    let got
    if (r.kind === 'document') {
      try {
        lift(r.markdown)
        got = '(no refusal)'
      } catch (e) {
        got = label(e.message)
      }
    } else {
      got = label(problems(r.tree)[0])
    }
    const mark = r.rules.includes(got) ? ' ' : '≠'
    console.log(`    ${mark} rejection ${String(r.rejection).padStart(2)} · ${r.kind.padEnd(8)} · written for ${r.rules.join(', ').padEnd(9)} · reports ${got}`)
  }
})
