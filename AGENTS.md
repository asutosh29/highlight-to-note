# Highlight to Note: guide for agents

An Obsidian plugin, in plain JavaScript with no build step. People who open this repo usually want one of three things: to set it up, to learn it, or to change it. [README.md](README.md) holds the full description of keys, properties and limits; read it first.

## Set it up

1. **Find the vault.** Ask which one if the person has not said. Obsidian lists its vaults in `obsidian.json`:
   - Linux: `~/.config/obsidian/` (Flatpak: `~/.var/app/md.obsidian.Obsidian/config/obsidian/`)
   - Mac: `~/Library/Application Support/obsidian/`
   - Windows: `%APPDATA%\obsidian\`

   With several vaults, let the person choose. A vault is a folder that contains `.obsidian`. The plugin needs Obsidian 1.16 or newer (Settings → General shows the version).
2. **Copy the plugin.** Put `main.js`, `manifest.json` and `styles.css` in `<vault>/.obsidian/plugins/highlight-to-note/`. When updating, keep the `data.json` that is there: it holds their settings.
3. **Offer the example.** Ask before copying `example/` into the vault. It is the safest place for a first try.
4. **Ask the person to switch it on.** In Obsidian: Settings → Community plugins, turn community plugins on if asked, press refresh, switch on Highlight to Note. Leave this to them: it lets third-party code run in their vault, so do not edit `community-plugins.json` yourself, even if they ask you to do everything. If the plugin is not listed, see the table at the end of the README.
5. **Check it.** Ask them to open Settings → Highlight to Note. If the page is there, the plugin is running.

## Walk them through it

Go one step at a time. Say what to do and what they should see, then wait for their answer. Use the example PDF, or a PDF of their own if they prefer; quotes from a book that is not connected yet go to `<PDF name> highlights.md`.

1. **Mark.** Open `example/reading-to-remember.pdf`, select a sentence on page 1 and press **D**. It turns blue at once, and the status bar says "1 unsaved highlight · S to save".
2. **Save.** Press **S**. Open `1 Recognition and recall`: the quote is under *Definitions*, with a blue bar and a page link that leads back to the highlight.
3. **Other kinds.** Mark something with **K** (goes under *Key ideas*) and something with **H** (stays in the PDF only), then save.
4. **Chapters.** Go to page 3, mark with **K** and save. This quote is in `2 Notes that last`, because that note's properties say `pdf_page: 3`.
5. **Remove.** Click a highlight, press **H**, then **S**. The highlight and its quote are both gone.
6. **Make it theirs.** Show the settings page for keys, colours and headings. Then offer to connect a book they are reading.

## Connect a book

To send quotes to the right chapter note, or to fix quotes that land in the wrong one, follow [skills/connect-a-book/SKILL.md](skills/connect-a-book/SKILL.md).

## Change the code

- `main.js` is the source, and what Obsidian runs. Sections, in order: reading a selection, quotes, which note a page belongs to, highlights in the PDF (the `Highlighter` class), coloured quotes, settings, plugin.
- Run `node --test` after every change. The tests cover the pure functions at the bottom of `main.js` (`internals`).
- The tests do not cover Obsidian itself. After changing drawing, marking or saving, try it in a test vault with a copy of a PDF: mark, save, remove, reopen the PDF, restart Obsidian.
- Keep these promises, since people trust the plugin with their books:
  - Marking never writes a file.
  - A save only appends to the PDF, and is reopened and checked before it is written.
  - The original is backed up before the first save.
  - Text a person wrote outside a `>` quote is never deleted.
- Code marked "not a public API" depends on Obsidian's PDF viewer. If the plugin breaks after an Obsidian update, look there first.
- For a release, raise `version` in both `manifest.json` and `package.json`, push, then push an annotated tag with the same number (`git tag -a 0.3.0`). Its message becomes the release notes. `.github/workflows/release.yml` runs the tests, signs the files and publishes them.
