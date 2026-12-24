# Did Folio’s edit change the verdict?

**16 December 2026 · Ikorodu story · One fictional English sample**

Folio removed two words. Its DetectorScope AI estimate fell six percentage points, from 69% to 63%. GPTZero and Pangram gave the revision the same results they gave the original. Neither classified it as human. This test measures how the tools responded to the edit. The story’s authorship was not independently established.

## Live checks

| Exact input | Words | DetectorScope AI estimate | GPTZero 5.0b AI class confidence | Pangram 4.1 share labeled “Possibly AI” |
|---|---:|---:|---:|---:|
| [Original](original.txt) | 82 | 69% | 100% | 100% |
| [Folio AI Fix all](fixed.txt) | 80 | 63% | 100% | 100% |
| [Period only](period-only.txt) | 82 | 63% | 100% | 100% |
| [Both changes](combined.txt) | 80 | Unavailable | Excluded | 100% |

Only the second row is Folio’s AI output. The last two rows are manual controls. On the fourth check, DetectorScope exhausted its public ZeroGPU allowance. GPTZero showed a sign-up prompt and a different model label (3.3b). I excluded that display from the 5.0b comparison. There is no evidence here that the effects of the two edits add together.

### The actual change

> In conclusion, the trip took just seventeen minutes.

became

> The trip took just seventeen minutes.

The edit fits this story. The narrator moves straight from boarding to the length of the crossing. The repeated “We waited” and the image of the empty seat filling with rain remain intact. The period-only control changed “What a relief!” to “What a relief.” That quiets the narrator’s reaction. I would keep the exclamation if the speaker intends to sound relieved. The two edits earned the same DetectorScope score despite having different effects on the writing.

## Why the numbers differ

**DetectorScope responded to specific cues.** In the original, its three largest positive feature weights were associated with the exclamation mark (0.3352) and two closing-transition features (0.2341 and 0.0845). Those weights are model contributions, not percentage points. Both transition features disappeared after the edit. The exclamation feature remained. The manual punctuation test isolated the other cue.

**GPTZero emphasized different sentences.** In all three comparable scans it ranked these sentences highest for AI impact, in this order.

1. “A boy in a yellow shirt counted the life jackets twice, then waved us aboard.”
2. “By six, the jetty at Ikorodu smelled of diesel and roasted corn.”
3. “The woman in front of me bought two cobs, wrapped one in yesterday’s paper and handed it to the driver.”

Folio left all three untouched. None of those rankings tells us what would happen if we rewrote a sentence. GPTZero evaluates the whole document. Its displayed 100% AI, 0% mixed, 0% human describes confidence across three classes. Small internal changes might also be hidden by rounding. GPTZero warned about accuracy below 100 words. [GPTZero’s guide to sentence impact and confidence](https://support.gptzero.me/articles/7549392421) explains how to read these results.

**Pangram grouped the whole story together.** Its Details tab showed one high-confidence AI segment for both the original and the revision. Its Overview qualified the document as “Possibly AI” because it was short. One segment covering the entire story accounts for 100% of the text. That figure measures coverage. Confidence is reported separately. See [Pangram’s score guide](https://www.pangram.com/blog/what-does-your-ai-detection-score-mean) and [length guidance](https://www.pangram.com/blog/is-pangram-accurate#short-text).

Each model uses its own learned patterns and reporting rules. Averaging the three percentages would mix different quantities. The experiment establishes which visible results changed. It cannot reveal the proprietary models’ exact reasoning or establish who wrote the prose.

## What to change in Folio

1. **Make the result specific.** Display “DetectorScope AI estimate fell from 69% to 63%” beside the diff. Show independent checks in their own columns, including provider, model version, label, confidence, coverage when available and short-text warnings. Keep untested fields blank. Avoid a combined human score.
2. **Explain what was kept.** The local pass found no eligible substitution across six groups. The AI pass considered seven passages as the queue changed, accepted one edit and left six groups open. For the boy in the yellow shirt, the meaning and voice review rejected the proposed wording. Offer an author review for that sentence without automatically changing its imagery. The [wording checks](../../server/suggestions.py#L282) also preserve exclamations and questions. The [local rule list](../../server/suggestions.py#L479) permits just six mechanical substitutions.
3. **Separate editorial quality from score movement.** [Preview ranking](../../server/preview.py#L59) favors the lowest qualifying DetectorScope score and uses similarity for ties. [Fix all](../../src/fix-all.ts#L33) rechecks that same detector. A second check confirms the decrease on that model alone. Let authors review useful clarity edits even when the score stays flat. Keep factual, quotation, voice and meaning checks.
4. **Test on unseen writing before promising broader performance.** Start with complete stories, professional emails, essays and technical explanations at several lengths. Include known human originals, known model drafts and documented mixed revisions. Keep separate material for development and evaluation, split by author and topic. Freeze each revision before independent checks. Obtain permission before sending any private sample to a service.
5. **Measure outcomes per provider and across providers.** Track how often a verdict changes in either direction, how many known human originals are flagged, and how often all tested providers explicitly label the same revision human. Count uncertain, mixed, short and missing results separately. Have readers compare anonymized versions for accuracy, clarity and voice. Repeat after detector updates.

**No universal edit can guarantee a human verdict.** The practical goal is to measure how often improvements carry over on new writing and whether readers prefer the edit. A detector verdict cannot certify authorship.

## How to reproduce the comparison

The run used Folio’s [bundled text](../../src/example.json), the project’s actual Fix all code and FastAPI endpoints, the public DetectorScope demo (general-domain logistic head, tau 0.85), and one configured Qwen AI editing pass. The candidate and fresh recheck both returned 63%. No application code changed.

Use the linked UTF-8 files without titles or extra line breaks. The input forms received identical text for each pair. Counts above use whitespace-separated words. Pangram’s input showed 82 and 80 words, while its results counted 83 and 81. The submitted lengths were 433 and 418 characters. The [recorded results](results.json) include SHA-256 hashes, returned DetectorScope evidence and transcribed website readings. A future edit run may generate different wording. Use the saved files to retest this specific edit.
