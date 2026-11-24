selfchat brand kit v2 (full)
November 2026

Start with guidelines/selfchat-brand-guidelines.pdf: logo, colour, type, shape, icons, voice and motion on 12 pages.
Name rule: always lowercase, "selfchat", even at the start of a sentence.


guidelines/      selfchat-brand-guidelines.pdf

logo/svg/        Master files. Lockups (dark, light, mono white), stacked lockups, marks (volt, ink, white, duo, small) and wordmarks.
                 On dark: selfchat-lockup-dark. On light: selfchat-lockup-light. Under 24 px: selfchat-mark-small-volt.
                 The duo mark is for marketing only.
logo/png/        Every logo at 1x and @4x.

app-icon/        selfchat-appicon-graphite.svg (default) and selfchat-appicon-volt.svg (light docks, store art),
                 PNGs from 32 to 1024 px, and selfchat-favicon.svg.
app-icon/platforms/
  tauri/         Drop-in contents for src-tauri/icons (the files `tauri icon` would generate): PNGs, icon.ico, icon.icns, Windows Store squares.
  windows/       selfchat.ico (16 to 256 px).
  macos/         selfchat.icns and a 1024 px PNG on Apple's icon grid (824 px tile on a 1024 px canvas).
  ios/           AppIcon.appiconset for Xcode: one 1024 px square, no transparency (iOS rounds the corners).
  android/       mipmap folders with legacy, round, adaptive foreground and themed (monochrome) icons,
                 mipmap-anydpi-v26 XML and the background colour. Copy into app/src/main/res.
app-icon/store/  App Store 1024, Play Store 512 and the Play feature graphic 1024x500.

web/             favicon.ico, favicon.svg, apple-touch-icon.png, icon-192/512, a maskable icon, site.webmanifest,
                 og-image-1200x630.png and head-snippet.html with the tags to paste into <head>.

social/          Header banner 1500x500 (PNG and SVG), avatars 400x400 (graphite and volt), social preview 1200x630.

fonts/           Bricolage Grotesque (display, wordmark), Geist (UI), Geist Mono (timestamps, addresses, labels).
                 desktop/ has the full variable TTFs to install; web/ has WOFF2 for self-hosting; fonts.css has the @font-face rules.
                 All three are free under the SIL Open Font License (OFL.txt in each folder).

colors/          tokens.json (Graphite and Paper themes with usage notes), theme.css (CSS variables), palette.txt,
                 selfchat.ase (Adobe swatches: brand, Graphite, Paper), tailwind/selfchat-theme.css (Tailwind CSS v4 @theme).

icons/           50 UI icons, 24 px grid, 1.75 stroke, currentColor. Lucide-compatible, so lucide-react fills any gaps.
icons-sprite/    The same icons as one SVG sprite: <svg><use href="selfchat-icons.svg#sc-room"/></svg>.

design-system/   brand-book.md (the full written guidelines), tokens.json, shell.md (app shell), shadcn.md (shadcn/ui mapping),
                 components/theme.css and bundle.css (the sc- component classes), and 20 components with a README and
                 a preview page each. Open any components/*/preview.html in a browser.
