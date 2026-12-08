---
title: "Working with your files & tools"
subtitle: "Ask Aperio to build a file, hand it a file to read, or point it at a whole folder — all on your own computer."
author: "Aperio maintainers"
lang: en
date: "2026-08-15"
description: "Create files, read files, and search a whole folder with Aperio."
eyebrow: "Topic 3 of 6"
mascot: "../../../../docs/assets/mascot/robot-aurora-1024.png"
mascotcaption: "Beyond chat and memory, Aperio can build, read, and search real files on your computer."
routes:
  - num: "01"
    href: "create"
    label: "Create a file"
    desc: "Ask for a spreadsheet or document"
  - num: "02"
    href: "read"
    label: "Give Aperio a file"
    desc: "Attach it, then ask questions"
  - num: "03"
    href: "search"
    label: "Search a whole folder"
    desc: "Point Aperio at your documents"
---

# <span class="kicker">Part 1</span> Create a file {#create}

<p class="promise">After this page, you can ask Aperio to build a spreadsheet or document for you, right in chat, and save it to your computer.</p>

Say you want a shopping list, a simple budget tracker, or a set of scribbled notes typed up properly. Just describe it in plain words — Aperio builds a real file, not a wall of text in the chat. A few real examples:

<ul>
<li><em>"Make me a spreadsheet with columns for date, item, and cost — I want to track my grocery spending."</em></li>
<li><em>"Turn this list into a packing checklist I can print."</em></li>
<li><em>"Write these notes up as a document I can send to my team."</em></li>
</ul>

<ol class="steps">
<li>In chat, describe the file you want, in plain words.</li>
<li>Watch the small card that appears in the chat — it fills in while Aperio builds the file.</li>
<li>When it's done, open the card to preview it, or click <strong>Download</strong> to save it to your computer.</li>
</ol>

<div class="done-check"><span class="label">Done looks like</span>A finished file card appears in the chat, and Download saves a real spreadsheet or document to your computer.</div>

<blockquote class="snag"><p><strong>The file isn't quite what I wanted.</strong> Ask again with more detail — the exact column names, or the exact wording — the same way you'd correct a person.</p></blockquote>
<blockquote class="snag"><p><strong>I don't see a Download button yet.</strong> Large files take a moment to build. Wait for the spinner on the card to finish.</p></blockquote>

<div class="next-link"><span class="label">Next</span>Give Aperio a file</div>

# <span class="kicker">Part 2</span> Give Aperio a file to read {#read}

<p class="promise">After this page, Aperio can read a file you already have and answer questions about it — no retyping.</p>

Say you have a PDF bill, a Word document, a slide deck, or a photo of a handwritten receipt. Attach it, then ask about it in plain language. Aperio reads what's actually in the file instead of guessing — typed or scanned, it doesn't matter:

<ul>
<li><em>"What's the total on this bill?"</em> — a PDF</li>
<li><em>"Summarize this report in three sentences."</em> — a Word document</li>
<li><em>"What are these slides about, one line each?"</em> — a PowerPoint deck</li>
<li><em>"What does this say?"</em> — a photo of a handwritten note or a receipt</li>
</ul>

<ol class="steps">
<li>Next to the chat box, click the <strong>+</strong> button, choose <strong>Attach files</strong>, and pick the file. You can also paste a file or image into the chat box.</li>
<li>Ask your question about it in plain language.</li>
<li>Read Aperio's answer — it comes from what's actually in the file.</li>
</ol>

<div class="done-check"><span class="label">Done looks like</span>Aperio's answer matches something really in the file you attached.</div>

<blockquote class="snag"><p><strong>Aperio says it can't read the file.</strong> It reads PDFs, Word documents, PowerPoint slides, plain text, and images (including photos of paper documents). For a spreadsheet, put it in a folder and use Part 3, or export it as a PDF first.</p></blockquote>
<blockquote class="snag"><p><strong>The file is long, and the answer misses something.</strong> Ask about one part at a time — for example, <em>"What's on page 3?"</em> or <em>"Just the Marketing section, not the whole report."</em></p></blockquote>

<div class="next-link"><span class="label">Next</span>Search a whole folder</div>

# <span class="kicker">Part 3</span> Search a whole folder at once {#search}

<p class="promise">After this page, Aperio can search and answer questions across every file in a folder you choose — not just one file at a time.</p>

Say you have a folder of household papers — insurance policies, warranties, instruction manuals, spreadsheets, even a few scanned pages. Instead of attaching them one at a time, point Aperio at the whole folder once. It reads everything inside and remembers which file each answer came from, so it can also trace one detail across many files at once:

<ul>
<li><em>"Index the documents in my Household Papers folder."</em></li>
<li><em>"Which of my policies covers water damage?"</em></li>
<li><em>"Which documents mention policy number HO-88214?"</em> — finds it everywhere it appears, even across different files</li>
<li><em>"Just show me the coverage section of the home insurance policy, not the whole thing."</em></li>
</ul>

<ol class="steps">
<li>In chat, tell Aperio the folder and ask it to index it.</li>
<li>Watch progress in the <strong>Docs</strong> panel, in the sidebar — indexing runs in the background, so you can keep chatting.</li>
<li>Once it says done, ask your question naturally. Aperio searches the whole folder for you.</li>
</ol>

<div class="done-check"><span class="label">Done looks like</span>Aperio answers using the right file from the folder, and can tell you which one it came from.</div>

<blockquote class="snag"><p><strong>Aperio asks before it reads the folder.</strong> Aperio only reads folders you have allowed. Confirm its request in chat, and indexing starts. To see or change the list later, open <strong>Config → Allowed folders</strong> (on Aperio-lite, first turn on <strong>Advanced mode</strong> in Settings).</p></blockquote>

<div class="note-box"><span class="label">Worth knowing</span><ul>
<li>If the folder is a programming project instead of documents, Aperio can also map how the code fits together — look for <strong>Code</strong> in the sidebar. (Not shown on Aperio-lite, since it's built for developers.)</li>
<li>Indexing only reads folders already on this computer — Aperio never uploads your files anywhere.</li>
</ul></div>

You've now asked Aperio to build files, read the ones you already have, and search a whole folder at once — all using files already on your own computer. Want Aperio to work with your files or memory from inside Claude, Codex, or another AI tool you already use? That's covered in the *Connecting Aperio to your world* topic.
