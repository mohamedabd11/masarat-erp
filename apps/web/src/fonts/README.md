# Bundled fonts

Unmodified Google Fonts sources, pinned to commit
`ff5f6bca9517e1875f133deba6cc680c1212a936` in
https://github.com/google/fonts.

- `ofl/tajawal/Tajawal-{Light,Regular,Medium,Bold}.ttf`: Tajawal weights 300, 400, 500, 700.
- `ofl/inter/Inter[opsz,wght].ttf`: variable Inter, exposed at weights 300–700.
- Original licenses: `Tajawal-OFL.txt` and `Inter-OFL.txt` (SIL Open Font License 1.1).

The locale layout uses `next/font/local`. Builds need no Google Fonts requests
or `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` mapping. Font bytes and license hashes
are recorded in `SHA256SUMS.txt`; verify with `sha256sum -c SHA256SUMS.txt` here.
Keep licenses and attribution with redistributed font files.
