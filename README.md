# Highlight to Note

An Obsidian plugin for reading PDFs. Select text, press a key, and it is highlighted. Press **S**, and the highlights are saved in the PDF itself while the quotes go into your notes, each with a link back to its page.

![A chapter note with coloured quotes beside the PDF they came from](docs/screenshot.png)

- **Fast.** Marking only draws on screen. Nothing is written, and the PDF does not reload, until you save.
- **In the right place.** Each quote goes to the note for its chapter, under the heading you chose for that colour.
- **Real highlights.** They are standard PDF highlights, so other PDF readers show them too.
- **Easy to undo.** Click a highlight and press **H**, then **S**. The highlight and its quote both go.

![Demo: select text in a PDF, press K or D to mark it and S to save, and the quotes appear in the note; later, a click on a quote's link goes back to the highlight](docs/demo.gif)

## Install

You need Obsidian 1.16 or newer on a computer. Phones and tablets are not supported.

**With an AI agent:** open this folder in your agent (Claude Code, Codex, Cursor and so on) and paste:

> Read AGENTS.md, set this plugin up in my Obsidian vault, then walk me through it.

**By hand:**

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/asutosh29/highlight-to-note/releases/latest), and put them in `<your vault>/.obsidian/plugins/highlight-to-note/`. Create the folder if needed. `.obsidian` is hidden, so your file manager may need to show hidden files.
2. In Obsidian, open **Settings → Community plugins**. If you see **Exit Restricted mode**, press it.
3. Press the refresh button next to **Installed plugins**, then switch on **Highlight to Note**.

To try it safely, copy the `example` folder into your vault too. It holds a four-page PDF and a note for each of its two chapters.

To update, replace the same three files and switch the plugin off and on. Your settings are in `data.json` in the same folder; leave that file alone.

## Use

Open a PDF, select some text and press a key:

| Key | Colour | Where the quote goes |
|---|---|---|
| **H** | Yellow | Nowhere, it is a highlight only |
| **D** | Blue | Under *Definitions* |
| **K** | Yellow | Under *Key ideas* |
| **G** | Green | Under *Key ideas* |
| **R** | Red | Under *Key ideas* |
| **S** | | Saves everything that is waiting |

The status bar shows how many highlights are waiting, and clicking it also saves. Waiting highlights survive a restart of Obsidian.

- **Remove:** click a highlight and press **H**. If it was already saved, press **S** to finish. Pressing **H** again before saving brings it back.
- **Change the kind:** before saving, click the highlight and press another key. After saving, remove it and mark the text again.
- **Edit quotes freely.** Reword them, split them or move them to another note. As long as the page link is still there, removing the highlight finds them. Text you rewrote outside a `>` quote is kept, and only its link is removed.
- **Deleting a quote** from a note does not remove the highlight from the PDF.

Keys, colours and headings can be changed in **Settings → Highlight to Note**. Every key is also a command, so you can add your own hotkeys.

## Send quotes to chapter notes

Tell a note which pages it covers, in its properties. This is how it looks as text; in the properties box, type the values without quote marks.

```yaml
---
pdf: "[[my-book.pdf]]"
pdf_page: 46
---
```

| Property | Meaning |
|---|---|
| `pdf` | A link to the PDF in your vault. You can leave it out if a [Progress Roadmap](https://github.com/asutosh29/progress-roadmap) block lists the note and names the PDF |
| `pdf_page` | The first page of the chapter, **counted in the PDF**, not the number printed on the page. If Obsidian's page box shows two numbers, as in `1 (3 of 400)`, it is the 3 |
| `pdf_page_end` | Optional last page. Without it, a note runs until the next note's first page |

Pages that no note covers go to `<PDF name> highlights.md`, next to the PDF: `my-book highlights.md` for `my-book.pdf`. The plugin creates it when needed, so you can start without any setup. Set `pdf_page_end` on the last chapter, or the index counts as part of it.

Missing headings are added when they are needed, and nothing else in a note changes. For a long book, ask your AI agent to "connect this book to my notes"; the steps are in [skills/connect-a-book](skills/connect-a-book/SKILL.md).

## What happens to your PDF

- Before the first save, the original is copied to `.highlight-to-note/originals` in your vault. You can switch this off in the settings.
- A save only adds data to the end of the file. The new version is opened and checked before it replaces the old one.
- Signed and protected PDFs are left alone, since changing them would break them.
- Scanned pages without selectable text cannot be highlighted. Run the PDF through a text recognition (OCR) tool first.

Everything stays on your computer; the plugin makes no network requests.

## Remove the plugin

Switch it off, or uninstall it, in **Settings → Community plugins**. If highlights are still unsaved, a message says so; switch the plugin on again to save them. Highlights in your PDFs and quotes in your notes stay. The originals stay in `.highlight-to-note/originals`; delete that folder when you no longer want them.

## If something is wrong

| Problem | Try |
|---|---|
| The plugin is not in the list | Check that the three files are directly inside `.obsidian/plugins/highlight-to-note/`, then press refresh |
| Keys do nothing | Click the PDF page first; keys are ignored while you type. Check that the text can be selected |
| Quotes go to the wrong note | The message after saving names the notes. Compare `pdf_page` with the page box in Obsidian. If a chapter has no note, the chapter before it needs a `pdf_page_end` |
| Quotes go to `… highlights.md` | No note covers that page. Check the `pdf` link in its properties |
| It broke after an Obsidian update | Marking uses parts of Obsidian's PDF viewer that are not a public API. Your saved highlights and notes are safe. Look for a newer version |

Tested on Linux with Obsidian 1.16.2. Mac and Windows should work the same way but have not been tested yet.

## Development

There is no build step: `main.js` is the source. Run the unit tests with `node --test`. See [AGENTS.md](AGENTS.md) for how the code is laid out.

[MIT licence](LICENSE)
