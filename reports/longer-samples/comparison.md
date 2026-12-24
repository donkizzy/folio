# Longer sample checks

**16 December 2026 · Two synthetic English documents · Local suggestions**

The new Fix all workflow left both originals unchanged. The two candidates below are proposed changes. Neither was accepted. These samples measure the behavior of the review workflow. They do not establish detector accuracy on human writing.

| Text | Words | DetectorScope AI | GPTZero | Pangram 4.1 |
|---|---:|---:|---|---|
| [Library returns](returns.txt) | 312 | 46% | Login required | 100% AI coverage, high confidence |
| [Library candidate](returns-candidate.txt) | 310 | 46% | Pending | Verification and login required |
| [Garden schedule](garden.txt) | 314 | 60% | Pending | Pending |
| [Garden candidate](garden-candidate.txt) | 311 | 61% | Pending | Pending |

**Library.** The proposed change shortened “in order to understand” to “to understand.” DetectorScope tied, so the new workflow requested an external comparison. The test stopped at the missing readings. Pangram reported 314 words for the 312-word original in its results. GPTZero showed an account limit with a different model label behind the sign-up prompt. I excluded that display.

**Garden.** The proposed change shortened “on a daily basis” to “daily.” The sentence reads more directly, but DetectorScope increased one percentage point. The new Fix all gate discarded it before sending text to additional services. Independent website checks of that pair would be a benchmark separate from automatic acceptance.

I checked the exact bodies and their local replacements on the signed-in public DetectorScope service. I then ran the compiled Fix all workflow against Folio’s FastAPI endpoints. The scores reproduced across both runs. The eight signed-in calls used no generative editing requests. The [measurements and hashes](results.json) identify the files for follow-up. Missing scores are null.

## Repeatable evaluation

Use fresh documents of known origin, keep human, AI and mixed writing separate, and record the source and permission for each. Include an unedited human control in each genre. Freeze the original and candidate before independent website scans. Save the model versions and three displayed percentages separately for each service. Record blocked or uncertain checks separately. Compare changes in wording, facts and voice with the detector labels hidden from reviewers. The current synthetic samples cannot estimate the false-positive rate on human drafts.
