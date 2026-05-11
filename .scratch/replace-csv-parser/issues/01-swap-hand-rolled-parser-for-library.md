# Swap hand-rolled CSV parser for a library

Status: ready-for-human
Depends on: `.scratch/add-tests/issues/01-add-bun-test-coverage.md` — the round-trip corpus must exist before the swap, or regressions in quoting / embedded newlines / line endings will land silently.

Replace `src/csvParser.ts` (hand-rolled RFC 4180 parse + serialize, ~90 lines) with a library — papaparse is the obvious candidate. Bundle-size impact needs to be measured against the mobile constraint before committing.

## Why

Hand-rolling the parser was not a deliberate trade-off. A maintained library handles edge cases (BOM, mixed line endings, exotic delimiters, malformed quoting) that we'd otherwise rediscover one bug at a time.

## Scope

- Replace `parseCSV` and `serializeCSV` call sites
- Keep the `CSVParsed { headers, rows }` shape so call sites in `CSVEditorApp.tsx` don't churn
- Verify round-trip preservation still holds (parse → serialize on an unchanged file produces byte-identical output, or document the diffs)
- Check the mobile build still fits Obsidian's expectations after the dep is added

## Out of scope

- Changing the public delimiter setting
- Changing the on-disk encoding (still UTF-8)
