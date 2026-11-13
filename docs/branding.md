# MiaoGit (喵叽) artwork

`assets/branding/miao-git-logo-half-body.png` is Deo's approved 1254 × 1254 original, retained byte for byte. Keep the black-and-white cat, sprout and Git branch nodes intact; do not replace it with a redrawn or generated logo.

Regenerate the checked-in desktop and web assets from the repository root:

```sh
uv run scripts/generate-icons.py
```

The script uses an isolated, pinned Pillow dependency; normal application builds need neither Python nor uv. It resamples directly from a 1024 px master with Lanczos filtering, adds an even 64 px inset around the complete artwork, and rounds the background corners. macOS ICNS adds an 80 px transparent outer inset for Dock/Finder alignment. Windows ICO includes 16–256 px representations, Linux/Tauri PNGs include 32–1024 px, and the existing Windows Store PNG sizes are also regenerated. The header has 96/192 px assets for a 32 px display, alongside browser favicons and an Apple touch icon.

Generated assets live in `src-tauri/icons/` and `public/branding/`. Commit those files together with any generator change. The original artwork remains the source of truth.
