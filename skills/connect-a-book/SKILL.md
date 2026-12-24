---
name: connect-a-book
description: Use when someone wants highlights from a PDF book to land in the right chapter note, wants chapter notes made for a book, or finds that quotes go to the wrong chapter or to the "highlights" note in the Highlight to Note plugin (pdf, pdf_page, pdf_page_end properties).
---

# Connect a book

Give every chapter one note whose properties say which PDF pages it covers. A quote goes to the note with the last `pdf_page` at or before its page, so a missing chapter or a missing end sends quotes to the wrong place.

## Steps

1. **Find each chapter's first page in the PDF.** Take the chapter list from the contents page, then look for each chapter's opening page in the text itself. With `pdftotext`, for example:

   ```bash
   n=$(pdfinfo book.pdf | awk '/^Pages/ {print $2}')
   for p in $(seq 1 "$n"); do echo "$p: $(pdftotext -f "$p" -l "$p" -layout book.pdf - | grep -v '^\s*$' | head -3 | tr -s ' \n' ' ')"; done
   ```

   This counts pages the way the plugin does. Check every chapter: the gap between printed and PDF page numbers can change midway, for example at unnumbered picture pages.
2. **Match notes to chapters.** Look in the vault for notes the person already has for this book, and use those. A note named after a chapter, with no `pdf` property, counts as one. If a note's `pdf` property names a different PDF, leave that note alone and make a new one for this chapter.
3. **Make a note for every chapter that has none**, next to the existing ones or else next to the PDF, named the same way. Without existing notes, use number and title: `4 Water`. File names cannot contain `:`, `/` or `\`, so write `Water: The Basics` as `Water - The Basics` and keep the real title as the heading inside. A title is enough; the plugin adds headings when it needs them. If the name is taken, add the book's name: `Water (The Patient Gardener)`.
4. **Set the properties** and change nothing else in the note:

   ```yaml
   pdf: "[[my-book.pdf]]"
   pdf_page: 46
   ```

   Add `pdf_page_end` to the last chapter, so that the index and appendices do not land in it, and to any chapter followed by pages that are not part of it, such as picture pages or a "Part II" title page.
5. **Check.** Print the text at every `pdf_page` you wrote and confirm that it is that chapter's opening page.

## Reply

A table of note, PDF pages, and "new" or "yours, properties added"; where the remaining pages go (`my-book highlights.md` for `my-book.pdf`); anything you left alone and why; an offer to add notes for the appendices, if the book has any with real content; that quotes saved earlier stay where they are; and one test: open a chapter's first page, select a sentence, press **K**, then **S**, and look under *Key ideas* in its note.

## Common problems

| Problem | Do this |
|---|---|
| No text comes out of the PDF | It is scanned. Highlighting needs selectable text, so suggest running a text recognition (OCR) tool on a copy first |
| No contents page or numbered chapters | Use the PDF's bookmarks or large headings, and show the person your list before writing notes |
| `pdftotext` is missing | Use any PDF library you have, or ask the person to read the page box in Obsidian at each chapter |
| More than about 40 chapters | Show the list and ask whether they want them all, unless they already said so |
