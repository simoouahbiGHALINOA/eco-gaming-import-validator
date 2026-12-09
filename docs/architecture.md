# Architecture

```text
CSV upload (1 MiB maximum) -> CSV tokenizer -> header/schema validation
                                              -> per-row domain validation
                                              -> normalized accepted rows + bounded diagnostics
```

The request layer accepts `text/csv` and a JSON envelope with a CSV string. A quote-aware parser handles commas, escaped quotes, and embedded newlines. Each import kind has an explicit allowlist of headers and required columns; row validation checks identifiers, timestamps, status enums, score values, and map player capacities.

The service is deliberately validation-only. It never writes submitted data, keeping imports reviewable and repeatable. Files are limited to 5,000 rows, and at most 100 row-level error summaries are returned. The `totalErrors` field reports the total issue count even if details are truncated.
