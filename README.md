# mindmapmd

The reference implementation of [Mindmap Markdown](https://github.com/mindmapmarkdown/spec) —
**lift** (a document determines one tree) and **canonical projection** (a tree
determines one document).

> **⚠ The specification is a Draft.** It is released as
> [**0.1.1**](https://github.com/mindmapmarkdown/spec/releases/tag/v0.1.1), which
> names a state rather than promising stability — below 1.0 a Breaking change
> bumps MINOR. This implementation is not itself versioned; it tracks the
> specification at the tag above, recorded in
> [`test/fixtures/EXAMPLES_FROM.txt`](test/fixtures/EXAMPLES_FROM.txt).

## What it claims

| Level | | |
|---|---|---|
| **L0** | Read | A property of documents, not of software — every Markdown tool satisfies it |
| **L1** | Structure | **implemented** — lift, canonical projection, mutually inverse |
| **L2** | Round-trip | not implemented. Diff, merge, and subtree exchange need node matching, and the rules for it are not written |

An L1 claim names a release as well as a level
([`VERSIONING.md` §4](https://github.com/mindmapmarkdown/spec/blob/main/VERSIONING.md)),
and now there is one to name:

> **Mindmap Markdown 0.1.1, level L1**

That is a claim, checkable rather than asserted — the suite it is made against
is the one attached to that release, pinned here, and the table below is what
running it reports. It remains a demonstration that the specification is
implementable, and **not** one of the two independent implementations 1.0
requires: it was written by the same person as the specification, which is
exactly what that condition excludes.

## Conformance

```
node --test test/*.test.js
```

| | |
|---|---|
| Lift — every example in the suite | **54 / 54** |
| Tree round-trip — project, lift back, compare | **54 / 54** |
| Byte identity, where the example is canonical | **39 / 39** |
| Idempotence — the second round-trip is byte-stable | **pass** |
| Rejection — a document L-15 gives no tree | **2 / 2** |
| Rejection — a tree S-3 refuses, and does not project | **9 / 9** |

**The eleven rejection cases are pinned separately, and are not part of the
claim above.** They say the half of conformance an example cannot: that an input
has *no* tree. [RFC
0114](https://github.com/mindmapmarkdown/spec/blob/main/rfcs/0114-rejection-examples.md)
added them to `spec.md` after `v0.1.1` was tagged, so reaching them by re-pinning
`examples.json` would mean the claim *Mindmap Markdown 0.1.1, level L1* was no
longer made against the suite attached to that release — which is the one thing
[`VERSIONING.md` §4](https://github.com/mindmapmarkdown/spec/blob/main/VERSIONING.md)
requires of it. So the unreleased suite is vendored beside the released one, in
`test/fixtures/examples-unreleased.json`, pinned by
[`test/fixtures/UNRELEASED_FROM.txt`](test/fixtures/UNRELEASED_FROM.txt), and
only its rejection cases are read. Both pins move to the tag at the next
release, and the second fixture goes away.

One of the eleven is worth naming. A `section` label holding a line feed is
written in the suite for `S-8` and is refused here through `S-7` — a correct
verdict reached through a rule §2.4 reads later. The suite documents its rule
labels as a record of what a refusal was observed to report rather than as a
requirement, so the tests print that divergence and assert nothing about it: a
case is satisfied by refusing the input, whatever rule is named.

**39 of the 54 examples are canonical**, so byte identity is tested on those
thirty-nine and nowhere else. The other fifteen are deliberately non-canonical
— setext headings, an indented code block, a tilde fence, a hard break spelled
with trailing spaces, a lazily continued block, an ordered list whose items are
all written `1.`, a skipped heading level, a heading with no blank line after
it, and a multi-line label indented past its content column — and exist to show
that a conforming document need not be a canonical one.

## Usage

```js
import { lift, project } from 'mindmapmd'

const tree = lift('# Install\n\nNode.js 20 or later.\n')
// { content: [], children: [ { kind: 'section', label: 'Install', … } ] }

project(tree) // → '# Install\n\nNode.js 20 or later.\n'
```

`lift` throws on a document that is not conforming. `project` throws on a tree
that is not well-formed, and never coerces the offending nodes to `item` — S-3
requires refusal, because silent coercion produces a document that lifts to a
*different* tree from the one projected.

On this branch that includes S-7, proposed by
[RFC 0043](https://github.com/mindmapmarkdown/spec/pull/43): a tree whose
projection would lift to a different tree is rejected too. An item labelled
`1. Install` is one — its projection `- 1. Install` is an empty item holding a
numbered list. `1\. Install` is a different label, and a well-formed one.

## Design

**CommonMark is not reimplemented.** §1.5.1 layers the specification on
CommonMark and does not modify it, so block structure comes from
[commonmark.js](https://github.com/commonmark/commonmark.js) — the reference
parser — and the rules of Chapter 2 run over its output. That is the only
runtime dependency, and it is a deliberate one: an implementation that parsed
Markdown itself would be testing its own parser rather than the specification.

**One place the specification does not yet decide**, and what this
implementation does in the meantime:

| | What it does | Upstream |
|---|---|---|
| A `code_block` entry in a tree built by hand, whose `source` is not in L-11's form | Fences it at projection — the only reading that satisfies P-5. Lift cannot produce such an entry | [RFC 0038](https://github.com/mindmapmarkdown/spec/blob/main/rfcs/0038-content-block-source.md), *Unresolved questions* |

It is a position taken to make the code run, not a reading the specification
endorses. Should it turn out to be wrong, the fix is upstream first.

**Two rows left this table on 2026-10-01, and one arrived.** What a code block's
`source` contains, and whether a code block's trailing whitespace may survive
canonical projection, were open questions; RFC 0038 decided both, `L-11` and the
amended `P-8` are in the specification, and this implementation follows them
rather than taking a position of its own. The row that arrived is the question
the RFC left open in their place.

**A third row left on 2026-10-31.** A document whose tree would not be
well-formed — a heading inside a list item being the case this implementation
met — used to be handled by a throw this implementation chose for itself.
[RFC 0085](https://github.com/mindmapmarkdown/spec/blob/main/rfcs/0085-well-formed-or-not-conforming.md)
made it §1.2.3's third condition and §2.4's sentence that *lift assigns it no
tree*, so refusing such a document is now what the specification says rather
than what this code decided.

**One place the specification decides and the decision is known to be wrong.**
`L-10` recognises front matter by position, so a document that opens with a
thematic break and carries a later one is swallowed whole and a heading inside it
stops being a node. This implementation reproduces that faithfully rather than
guarding against it, because a guard is a Normative change and belongs upstream:
[spec#35](https://github.com/mindmapmarkdown/spec/issues/35). RFC 0037 proposed
keeping `L-10` as it stands and was **rejected on 2026-09-28**, after a reader
reported writing every note that way; RFC 0048, which makes front matter not open
on a blank line, is in its comment period until 2026-10-11.

## Layout

| Path | |
|---|---|
| `src/lift.js` | §2.2, §2.3 — what becomes a node, and at what depth |
| `src/project.js` | §2.5 — canonical projection |
| `src/tree.js` | §2.6 — the encoding, E-7 equality, S-1/S-2/S-4 structure |
| `src/wellformed.js` | §2.4 — the structural rules plus S-7, and S-3's rejection |
| `test/conformance.test.js` | the suite, run against all of the above |
| `test/fixtures/examples.json` | generated from `spec.md`; **never hand-edited** |

---

Licensed under [Apache-2.0](LICENSE).
