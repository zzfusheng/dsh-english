# English read-aloud

Speaks the English in a DeepSeek Harness conversation with the system speech engine.

## Entry points

| Entry point | Where | Reads |
|---|---|---|
| Reply speaker | Speaker icon in a finished reply's action row (beside copy) | The whole reply's English, sentence by sentence |
| Sentence panel | List icon beside it | Opens a panel listing every English sentence; click one to play just that sentence, or Play all |
| Composer pill | Above the input box | Opens the sentence panel for the newest reply |
| Selection pill | Select English inside a **user message** | Exactly the selected text |

Click again, or press `Escape`, to stop. Starting another reading stops the current one.

The panel is a floating card in the bottom-right corner. Its close button stops the reading.

## Why the pill does not appear on assistant replies

The Host marks only two elements as text-gesture sources: the user message bubble (`UserContent.tsx`) and the reasoning body (`ReasoningRow.tsx`). Assistant Markdown has no such source, so a selection inside a reply dispatches no gesture and no plugin can show a selection surface there. That is a Host-side restriction, not a plugin setting; the sentence panel covers the same need without touching Host DOM.

## What gets read

A run of Chinese characters and Chinese punctuation separates English fragments instead of discarding the line:

- `你可以这样说：Please send me the report by Friday.` → reads *Please send me the report by Friday.*
- Fenced code blocks and `| table | rows |` are skipped.
- List markers, emphasis markers and headings are stripped before speaking.

## Limitations

- The action row appears only after a turn finishes; a streaming reply has none.
- Speed is fixed at 0.82× with a 0.5 s pause between sentences; the voice is the first English voice the system reports (US, then UK).
- Reading uses the browser's speech synthesis. Nothing is uploaded and no network request is made.
- A browser without a speech engine shows a disabled button and no panel.

## Install

```yaml
- insert:
    - id: english-speaker
      name: '@zzfusheng/dsh-english-speaker'
```

Installing a changed client bundle needs an app restart, because the browser loads one module generation per start.

## Study cards

- Every sentence row in the panel has a `+` button on its right; click it to add that sentence to your study cards.
- The panel header has a **学习卡 · N / Cards · N** button that switches between the sentence list and the cards.
- Each card shows the English sentence (click to hear it) with its Chinese translation underneath.
- Translations come from a free public endpoint (`api.mymemory.translated.net`) and carry only the sentence text. If the request fails, the card shows “点击获取译文 / Click to translate” — click it to retry.
- Cards are stored in this browser's `localStorage` (`dsh-engspeaker.cards`). They stay on this machine and on this browser profile only.
- The `×` button removes a card.
