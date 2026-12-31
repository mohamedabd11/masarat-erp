# PDF fonts

Unmodified Google Fonts sources pinned to commit `ff5f6bca9517e1875f133deba6cc680c1212a936` in https://github.com/google/fonts.

- `ofl/amiri/Amiri-{Regular,Bold}.ttf`, version 1.002: complete Arabic presentation-form glyph coverage for the PDF text renderer, including the Allah ligature. See Amiri-OFL.txt (SIL OFL 1.1).
- `ofl/tajawal/Tajawal-{Regular,Bold}.ttf`: compact numeric columns. Existing bundled source provenance is in ../../src/fonts/README.md. See Tajawal-OFL.txt (SIL OFL 1.1).

No external font service is called. Font bytes are fetched from same-origin static assets only when saving a PDF; application screen fonts remain unchanged. SHA256SUMS.json records all redistributed files.
