# mdx-repair

Safe, dry-run-first repair CLI for MDX files in Astro projects, built on a
**real MDX parser** (unified + remark-parse + remark-mdx + remark-frontmatter).

`mdx-repair` finds and fixes common MDX syntax problems — unclosed `<br>`
tags, malformed `<Image>` attributes and inconsistent image
path prefixes — with conservative, parser-checked edits and no fabricated values. It is designed
for safe bulk maintenance of content directories: you always see exactly what
would change before anything is written.

Independent extract of the MDX repair logic previously embedded in the
`gridors` website repository (`saitas/validate.py` at commit
`ecea1fcae0f667249ebd584dd5440bc48a109991`), rewritten around a genuine
parser instead of hand-rolled lexing. No website content, photos or
site-specific configuration are included.

**License: [MIT](LICENSE).**

**Version 0.2.0.** The CLI is intentionally conservative: unsupported or ambiguous input is left untouched and reported.

## Screenshot

![MDX Repair dry-run diff for the example file](docs/screenshots/mdx-repair.png)

Captured from the included demo file.

## Showcase

A file contains an exact duplicate import, malformed dimensions and an unclosed break. The inline code is intentional.

````mdx
import {Image} from "astro:assets";
import {Image} from "astro:assets";

<Image src="hero.png" alt="Example" width=1200 height="630" />

Type `<br>` in code. Real<br>break.
````

Run `mdx-repair demo.mdx --root .` (dry-run). The actual unified diff:

```diff
--- demo.mdx
+++ demo.mdx (repaired)
@@ -1,6 +1,5 @@
 import {Image} from "astro:assets";
-import {Image} from "astro:assets";
 
-<Image src="hero.png" alt="Example" width=1200 height="630" />
+<Image src="hero.png" alt="Example" width={1200} height={630} />
 
-Type `<br>` in code. Real<br>break.
+Type `<br>` in code. Real<br />break.
```

Nothing is written until `--apply`; a second dry-run reports no changes needed.

### Measured on real files

On all 11 MDX files from the public [Gridors project](https://github.com/rmlinas/gridors/tree/ecea1fcae0f667249ebd584dd5440bc48a109991), the tool repaired seven files by removing 68 identical duplicate import lines, with zero additions and four files remaining byte-identical. A second run proposed no changes. The test operated on isolated copies, without image assets. This illustrates the supported recovery scope, not a guarantee of all possible MDX inputs.

## How it works

1. **Parse** the original source with a real MDX parser.
2. **Plan edits from AST source spans** — only exact, provable locations are
   edited. Everything else is copied byte for byte; the AST is never
   reserialized.
3. **Apply patches** by splicing the original text at those offsets.
4. **Reparse the result.** If the repaired output does not parse, the file is
   left untouched and the check fails nonzero.

Malformed input is handled by a **recovery path**: parser errors carry
positions, and only coherent, local, provable repairs are attempted at those
positions (then reparsed). If no such repair exists, the file is left
byte-identical and reported with a nonzero exit status.

## Safety properties

- **Dry-run by default.** Nothing is written unless you pass `--apply`.
- **Diffs everywhere.** Every proposed change is shown as a unified diff.
- **Byte-preserving.** Untouched regions keep their original bytes, including
  CRLF/LF line endings and a missing final newline. Dry-run diffs and applied
  bytes always correspond.
- **Reparse-verified.** Every write is preceded by a successful reparse of
  the repaired output.
- **Fail closed per file.** A file with errors is never modified, even with
  `--apply`; other files in the same run are still processed.
- **No fabricated values.** Missing image dimensions are read from the real
  image file or reported as warnings. Default sizes and dates are never
  invented.
- **Contained.** Target files and referenced images must resolve inside the
  project root (resolved through symlinks); escapes are rejected.
- **Atomic writes.** Repairs are written via a temporary file plus rename,
  preserving the original file mode.
- **Markdown scope.** `.md` files are parsed as CommonMark and receive only
  the explicit opt-in top-level frontmatter image prefix repair; their bodies
  stay verbatim.
- **Strict decoding.** Files are decoded as UTF-8 with fatal error handling:
  invalid byte sequences are never silently replaced with U+FFFD — the file
  is skipped nonzero and left byte-identical. A leading BOM is preserved.
- **Exact numeric handling.** Attribute values are normalized with BigInt;
  integers beyond `Number.MAX_SAFE_INTEGER` are rejected with a warning
  instead of being rounded.
- **Real syntax trees for planning.** ESM import bindings are resolved from
  ESTree `ImportDeclaration` nodes and frontmatter edits from the YAML AST's
  source ranges — never from line matching, so lookalike text inside
  comments, template literals or multiline YAML scalars is never rewritten.
  YAML that the parser cannot safely handle (e.g. unterminated multiline
  quoted scalars) makes the file skip nonzero, byte-identical.
- **Provably identical duplicate imports only.** Acorn's
  `Identifier ... has already been declared` error proves the flagged position
  is real top-level ESM code. Recovery parses the surrounding ESM region with
  acorn-loose and removes later declarations only when every duplicated
  binding is byte-identical (same module and bindings), and strict Acorn
  verifies the region parses as a valid module afterwards. Differing
  duplicates, fenced lookalikes and any uncertainty skip the file nonzero,
  byte-identical.

## Supported repairs

| Input | Output |
|---|---|
| `<br>`, `<br >` (unclosed) | `<br />` |
| `width="123"` / `height='456'` | `width={123}` / `height={456}` |
| `width={1_000}` | `width={1000}` |
| `width=123` (bare, malformed) | `width={123}` (parser-guided recovery) |
| `<Image>` without `width`/`height` | filled from the real image file |
| Exact duplicate top-level ESM imports (same module and bindings) | later duplicates removed (parser-verified recovery) |
| `image: /assets/images/x` (frontmatter, opt-in) | `image: /src/assets/images/x` |

Deliberately left alone: JavaScript blocks and expressions, HTML structure
tags and headings, custom components (including `Image2` and `Image.Foo`),
namespaced attributes such as `ns:width`, nested attribute expressions,
repeated lines, duplicate imports whose declarations differ (same binding but
different module or specifiers — skipped nonzero rather than guessed),
frontmatter `layout:`/`slug:` entries and all non-top-level YAML values,
remote or unresolvable image sources, and everything inside fenced code,
inline code and comments.

## Installation

Requires **Node.js 22+** (the `image-size` dependency requires Node 22).

```sh
git clone https://github.com/rmlinas/mdx-repair.git
cd mdx-repair
npm ci --ignore-scripts
npm run build
npm link                  # optional: makes mdx-repair available on PATH
# or run directly without linking:
node dist/bin.js path/to/content --root .
```

The package provides the `mdx-repair` console script. Image dimensions are
read with the pinned `image-size` dependency (PNG and other common formats);
parser-verified duplicate-import recovery uses `acorn` and `acorn-loose`.

## Usage

```sh
# 1. See what would change (default: dry-run, writes nothing)
mdx-repair src/content --root .

# 2. Review the diffs, then apply atomically
mdx-repair src/content --root . --apply

# 3. Also fix top-level frontmatter image path prefixes (.md and .mdx)
mdx-repair src/content --root . --apply --fix-image-prefix
```

### Options

| Option | Description |
|---|---|
| `paths` (required) | MDX files or directories; directories are scanned recursively |
| `--root DIR` | Project root for containment and asset resolution (default: cwd) |
| `--apply` | Write repairs atomically (default: dry-run with diffs) |
| `--fix-image-prefix` | Rewrite top-level frontmatter `image: /assets/images/` prefixes; also scans `.md` files |
| `--assets-dir DIR` | Asset directory for bare image filenames (default: `<root>/src/assets/images`) |

### Exit codes

| Code | Meaning |
|---|---|
| `0` | No repairs needed, or all applied successfully with `--apply` |
| `1` | Repairs needed in dry-run mode, errors found, or files skipped as unparseable/uncertain |
| `2` | Fatal usage or I/O error |

This makes the tool usable in CI as a check (`mdx-repair src/content` exits
`1` when content needs attention or cannot be parsed safely) or as a
formatter (`--apply`).

## How image dimensions are resolved

For an `<Image>` element missing `width` and/or `height`, the tool resolves
the `src` as follows:

1. `{variable}` is matched against static `import variable from '...'`
   declarations in the document's ESM nodes
2. `/...` paths (a single leading slash) are resolved from the project root
3. `./` and `../` paths are resolved relative to the MDX file
4. True bare filenames (no path separators) are looked up in `--assets-dir`

Provenance rules:

- The source value is never stripped or rewritten: subdirectories, aliases
  and any other path components are **not** resolved through the assets
  directory (there is no basename fallback).
- Remote, protocol-relative (`//...`) and unknown-scheme URLs are never
  resolved.
- If the element has spread attributes (`{...props}`), the effective `src`,
  `width` and `height` are uncertain, so no dimensions are inserted and a
  warning is reported.

The resolved file must exist **inside the project root**. Dimensions are then
read with `image-size`. If anything cannot be resolved, a warning is printed
and the element is left unchanged — no placeholder dimensions are ever
inserted. Dimension repair applies to elements named exactly `Image` and
assumes Astro's `<Image>` semantics; other components' prop conventions are
not inferred.

## Related source scripts

Evaluated for common functionality during the extract; only justified, safe
parts were merged.

| Original script | Decision |
|---|---|
| `validate.py` | Core logic reimplemented on a real MDX parser (this tool) |
| `fix-image-path.py` | Merged as opt-in `--fix-image-prefix` |
| `fix_image_links.py` | Excluded: depends on site-internal `images.py` |
| `fix_md.py` (`slug:` removal) | Excluded: alters frontmatter content |
| `pif-pubdate.py` | Excluded: fabricates dates, adds YAML dependency |

## Development

```sh
npm ci --ignore-scripts
npm test           # vitest suite
npm run build      # TypeScript compile to dist/
```

The 104 regression and acceptance tests cover the supported transformations,
parser-guided recovery, idempotency, preservation of intentional MDX and
protected syntax (including list-contained fences, YAML
literal scalars, multi-line JS comments, namespaced attributes, duplicate
imports in comments/fenced code, multiline quoted YAML scalars, non-`Image`
components, integers beyond `Number.MAX_SAFE_INTEGER`, invalid UTF-8 bytes
and UTF-8 BOMs), CRLF and missing-final-newline byte preservation, Markdown
scope, fail-closed per-file behaviour, path containment (including symlink
escapes), atomic writes, dry-run no-write checks and CLI exit codes. Test
fixtures are fully synthetic.

## License

[MIT](LICENSE).
