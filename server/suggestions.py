"""Small, reversible suggestions for a single passage. Nothing is applied here."""

from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher
from . import generation

import httpx

# Compare protected literals before returning any change. A false alarm merely
# routes the passage to manual review. Unbalanced quotes can cross a selection.
_LITERAL = re.compile(
    r"https?://\S+|www\.\S+|\S+@\S+|\[[^\]]*\]|\([^)]*\)|"
    r'"[^"]*"|“[^”]*”|‘[^’]*’|(?<!\w)\x27[^\x27]*\x27(?!\w)|'
    r"(?:[$€£₦¥<>≤≥±+−-] *){0,2}\d+(?:[.,:/-]\d+)*(?: *%|[\w-]+)?"
)
_SENSITIVE = re.compile(
    r"\b(?:no|not|never|neither|none|without|cannot|hardly|barely|unless|except|"
    r"may|could|would|should|will|can|must|might|shall|probably|possibly|likely|"
    r"potentially|seems?|suggests?|appears?|allegedly|reportedly|approximately|"
    r"nearly|almost|only|exactly|sometimes|usually|always|often|rarely|"
    r"all|every|each|any|few|many|most|some|more|less|fewer|before|after|"
    r"least|below|above|under|over|than|between|one|two|three|four|five|six|"
    r"seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|"
    r"seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|"
    r"eighty|ninety|zero|hundred|thousand|million|billion|today|yesterday|"
    r"increas\w+|decreas\w+|grew|grow\w*|fell|fall\w*|rose|ris\w+|declin\w+|"
    r"tomorrow|now|currently|\w+n[’']t)\b",
    re.I,
)
_STRUCTURE = re.compile(
    r"[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|"
    r"[\n`{}<>]|^(?:#{1,6}\s|[-+*]\s|\d+[.)]\s)|\*\*|\]\("
)
_WORDS = re.compile(r"[\w’'-]+")
# These may be deleted or introduced as part of changing an opener. Other
# uppercase words are treated conservatively as possible proper names.
_STARTERS = frozenset(
    (
        "a an the i we you he she it they this that these those our my your his her "
        "its their if as to for because by in with at on and but when there here "
        "so finally firstly secondly thirdly moreover furthermore additionally "
        "ultimately overall consequently therefore however essentially basically "
        "indeed also lastly thus instead still first second third despite although "
        "use using utilize utilizing utilise utilising prior before after during following currently now"
    ).split()
)


def _protected(text: str, local: bool) -> tuple:
    # The dictionary changes only known words and opener capitalization.
    # For generated edits also compare possible names.
    names = (
        []
        if local
        else [
            w
            for w in _WORDS.findall(text)
            if any(c.isupper() for c in w)
            and not (w.istitle() and w.lower() in _STARTERS)
        ]
    )
    return (
        _LITERAL.findall(text),
        _SENSITIVE.findall(text.lower()),
        names,
        re.findall(r"""["“”‘]|(?<!\w)'|'(?!\w)""", text),
    )


def _safe(original: str, candidate: str, *, local: bool = False) -> bool:
    if (
        not candidate.strip()
        or candidate.strip() == original
        or _STRUCTURE.search(candidate)
    ):
        return False
    if _protected(original, local) != _protected(candidate, local):
        return False
    # A fragment ending in an unmatched quote should never be edited inside it.
    for text in (original, candidate):
        outside = _LITERAL.sub("", text)
        if re.search(r"""["“”‘]|(?<!\w)'|'(?!\w)""", outside):
            return False
    return True


def _case(phrase: str, replacement: str) -> str:
    return (
        replacement[:1].upper() + replacement[1:]
        if phrase[0].isupper()
        else replacement
    )


_OPENER = re.compile(
    r"^(?:in conclusion|in summary|in short|to sum up|to summarize|to summarise|"
    r"in closing|to conclude|in a nutshell|in other words|"
    r"moreover|furthermore|additionally|basically|essentially|as a matter of fact|"
    r"it(?: is|[’']s) (?:important|worthwhile|essential) to (?:note|mention|remember) that|"
    r"it is worth (?:noting|mentioning) that)(?:, +|(?<=that) +)(?=\w)",
    re.I,
)
# Restricted to coordinated objects. Combining arbitrary repeated subjects can
# reverse a conditional or change the scope of a qualifier.
_PARALLEL = re.compile(
    r"^(I|We|They|She|He|You) (waited for|looked for|listened to|"
    r"asked for|looked at|saw|heard|noticed|packed|brought|like|love|need|want) "
    r"((?:the|a|an) [a-z-]+(?: [a-z-]+)?)\. +\1 \2 "
    r"((?:the|a|an) [a-z-]+(?: [a-z-]+)?)\.$"
)
_DUPLICATE = re.compile(
    r"\b(the|a|an|to|and|or|for|of|is|in|at|on|with|by|from|we|you|they|it) +\1\b",
    re.I,
)

# Only replace complete phrases, never arbitrary words from a feature label.
_PHRASES = {
    "in order to": "to",
    "due to the fact that": "because",
    "owing to the fact that": "because",
    "in spite of the fact that": "although",
    "in the event that": "if",
    "for the reason that": "because",
    "on a daily basis": "daily",
    "on a weekly basis": "weekly",
    "on a monthly basis": "monthly",
    "on a regular basis": "regularly",
    "in the vicinity of": "near",
    "in close proximity to": "near",
    "in the near future": "soon",
    "at a later date": "later",
    "in terms of": "regarding",
    "with regard to": "about",
    "with respect to": "about",
    "in relation to": "about",
    "pertaining to": "about",
    "regarding": "about",
    "such as": "including",
    "for instance": "for example",
    "a wide variety of": "a range of",
    "a wide range of": "a range of",
    "make a decision": "decide",
    "made a decision": "decided",
    "make use of": "use",
    "made use of": "used",
    "making use of": "using",
    "utilize": "use",
    "utilizes": "uses",
    "utilized": "used",
    "utilizing": "using",
    "utilise": "use",
    "utilises": "uses",
    "utilised": "used",
    "utilising": "using",
    "delve into": "explore",
    "delves into": "explores",
    "delved into": "explored",
    "conducted an analysis of": "analyzed",
    "conduct an analysis of": "analyze",
    "carried out an analysis of": "analyzed",
    "conducted a study of": "studied",
    "plays a crucial role in": "is central to",
    "plays a vital role in": "is central to",
    "first and foremost": "first",
    "firstly": "first",
    "secondly": "second",
    "thirdly": "third",
    "an end result": "a result",
    "end result": "result",
    "past history": "history",
    "future plans": "plans",
    "basic fundamentals": "fundamentals",
    "completely eliminate": "eliminate",
    "completely eliminated": "eliminated",
}
_PHRASE = re.compile(r"\b(?:" + "|".join(map(re.escape, _PHRASES)) + r")\b", re.I)


def _local_edits(text: str, topics: str):
    if (match := _DUPLICATE.search(text)) and match[0].split()[-1].islower():
        yield (
            text[: match.start()] + match[1] + text[match.end() :],
            ("One copy reads more smoothly. Keep both if the pause is deliberate."),
        )
    if (match := _PARALLEL.fullmatch(text)) and match[3] != match[4]:
        yield (
            f"{match[1]} {match[2]} {match[3]} and {match[4]}.",
            (
                "Joining the two sentences quickens the pace. The original gives each image its own beat."
            ),
        )
    if match := _OPENER.match(text):
        rest = text[match.end() :]
        words = _WORDS.findall(rest)
        if len(words) >= 2:
            # Preserve iPhone, eBay and other deliberately mixed-case terms.
            shortened = rest[0].upper() + rest[1:] if words[0].islower() else rest
            yield (
                shortened,
                (
                    "Lead with the point itself. Keep the opening if readers need a transition."
                ),
            )
    if re.search(r"\w!+$", text):
        yield (
            re.sub(r"!+$", ".", text),
            (
                "A full stop gives this line a quieter tone. Keep the emphasis if it fits your voice."
            ),
        )
    matches = list(_PHRASE.finditer(text))
    # Prefer a phrase mentioned by the model over unrelated style cleanups.
    for match in sorted(matches, key=lambda m: m[0].lower() not in topics):
        original = match[0]
        if not (original.islower() or (match.start() == 0 and original[1:].islower())):
            continue
        new = _case(original, _PHRASES[original.lower()])
        yield (
            text[: match.start()] + new + text[match.end() :],
            (
                f"Try “{new}” in place of “{original}”. Check that it fits the surrounding sentence."
            ),
        )


_GUIDANCE = (
    (
        r"repeat|repetit",
        "Read the repeated words aloud. If the rhythm feels intentional, keep them. Otherwise try combining the two ideas.",
    ),
    (
        r"exclamation|emphatic|emotional",
        "Keep the emphasis if it sounds like you. Read the sentence with a full stop to compare the tone.",
    ),
    (
        r"transition|summary|summariz|conclu|introduct",
        "Read the sentence without its opening phrase. Keep the signpost if it helps readers follow the argument.",
    ),
    (
        r"academic|scientific|technical|methodolog|analysis",
        "Keep precise terminology. If your audience is new to the topic, explain the term or add a brief example.",
    ),
    (
        r"format|markdown|header|bracket|punctuation|url|link|citation|list item",
        "Check the formatting in context. Keep headings, links and citations that help readers navigate or verify the text.",
    ),
    (
        r"filler|conversational|informal",
        "Read this aloud. Trim a filler only if the sentence still sounds like you.",
    ),
    (
        r"example|comparis|including|such as",
        "Check whether each example helps illustrate your point. Keep the phrase if it introduces a useful example.",
    ),
    (
        r"garbl|fragment|corrupt",
        "Check the passage against the original for a copy or encoding error. Keep it if the text is accurate.",
    ),
    (
        r"instruct|process|procedure",
        "Check that the reader can tell what to do next. If the step is already clear, keep it.",
    ),
)


def _manual(message: str) -> dict:
    return {"replacement": None, "explanation": message, "source": "manual"}


def remote_available(provider_id: str | None = None) -> bool:
    return (
        generation.provider(provider_id) if provider_id else generation.provider()
    ) is not None


_VOICE = re.compile(
    r"\b(?:I|me|my|mine|myself|we|us|our|ours|ourselves|you|your|yours|"
    r"he|him|his|she|her|hers|they|them|their|theirs|\w+[’'](?:ve|re|d|ll|m|s))\b",
    re.I,
)


def _conservative(text: str, candidate: str) -> bool:
    before, after = _WORDS.findall(text), _WORDS.findall(candidate)
    return bool(
        after
        and len(candidate) <= len(text) * 1.35 + 8
        and _safe(text, candidate)
        and _VOICE.findall(text.lower()) == _VOICE.findall(candidate.lower())
        and re.findall(r"[!?]+", text) == re.findall(r"[!?]+", candidate)
        and len(re.findall(r"[.!?]+", candidate)) <= len(re.findall(r"[.!?]+", text))
        and SequenceMatcher(
            None, text.lower().split(), candidate.lower().split(), autojunk=False
        ).ratio()
        >= 0.60
        and SequenceMatcher(
            None,
            [w.lower() for w in before],
            [w.lower() for w in after],
            autojunk=False,
        ).ratio()
        >= 0.70
    )


MAX_OPTIONS = 3


def _identity(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).casefold().split())


def _approved(verdict: object) -> bool:
    return (
        isinstance(verdict, dict)
        and set(verdict) == {"same_meaning", "same_voice"}
        and verdict["same_meaning"] is True
        and verdict["same_voice"] is True
    )


def _unavailable(message: str) -> dict:
    return {**_manual(message), "unavailable": True}


def _remote(
    text: str,
    descriptions: list[str],
    before: str,
    after: str,
    provider_id: str | None = None,
) -> dict:
    service = (
        generation.provider(provider_id) if provider_id else generation.provider()
    )
    if not service:
        return _unavailable(
            "No editing model is connected. Use the local option or edit this passage yourself."
        )
    context = {
        k: v for k, v in (("before", before[-240:]), ("after", after[:240])) if v
    }
    try:
        parsed = generation.complete(
            service,
            generation.COPYEDIT,
            {
                "passage": text,
                "observations": [d[:250] for d in descriptions[:6]],
                **context,
            },
            3072,
        )
        # Accept the single-string format from older custom model deployments.
        if set(parsed) == {"replacement"}:
            values = [parsed["replacement"]]
        elif set(parsed) == {"replacements"} and isinstance(
            parsed["replacements"], list
        ):
            values = parsed["replacements"]
        else:
            raise ValueError("unexpected fields")
        if len(values) > MAX_OPTIONS:
            raise ValueError("too many alternatives")
        seen = {_identity(text)}
        options = {}
        for value in values:
            if not isinstance(value, str):
                continue
            candidate = value.strip()
            identity = _identity(candidate)
            if not candidate or identity in seen or not _conservative(text, candidate):
                continue
            try:
                candidate.encode("utf-8")
            except UnicodeEncodeError:
                continue
            seen.add(identity)
            options[chr(65 + len(options))] = candidate
        if not options:
            return _manual(
                "No small edit passed the wording checks. Keep this passage or edit it yourself."
            )
        if len(options) == 1:
            votes = {
                "A": generation.complete(
                    service,
                    generation.VERIFY,
                    {"original": text, "revision": options["A"], **context},
                    80,
                )
            }
        else:
            votes = generation.complete(
                service,
                generation.VERIFY_BATCH,
                {"original": text, "revisions": options, **context},
                320,
            )
        # A missing or unrecognized ID makes the mapping ambiguous. Never
        # associate a vote with an alternative by its position in the response.
        if not isinstance(votes, dict) or set(votes) != set(options):
            raise ValueError("invalid review mapping")
        accepted = [value for key, value in options.items() if _approved(votes[key])]
        if not accepted:
            return _manual(
                "The edits may change your meaning or voice, so Folio kept your wording."
            )
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        if status in (401, 403):
            return _unavailable(
                "The editor needs a valid token with inference access. Check the server login."
            )
        if status == 402:
            return _unavailable(
                "AI editing is unavailable right now. Choose Local edit to keep working."
            )
        if status == 429:
            return _unavailable(
                "The editor is busy. Retry in a moment or use the local suggestion."
            )
        return _unavailable(
            "The editing service is unavailable. Retry or use the local option."
        )
    except (
        httpx.HTTPError,
        httpx.InvalidURL,
        ValueError,
        TypeError,
        KeyError,
        IndexError,
        RecursionError,
    ):
        return _unavailable(
            "The editor could not verify a suggestion. Retry or use the local option."
        )
    return {
        "replacement": accepted[0],
        "others": accepted[1:],
        "source": "remote",
        "explanation": "The model checked meaning and voice. Compare the wording before accepting.",
    }


def suggest(
    passage: str,
    descriptions: list[str],
    use_remote: bool = False,
    *,
    before: str = "",
    after: str = "",
    provider_id: str | None = None,
) -> dict:
    """Produce candidates for detector screening, preserving outer whitespace."""
    text = passage.strip()
    if not text:
        return _manual("Choose a passage with text to review.")
    if len(text) > 2000 or _STRUCTURE.search(text):
        return _manual(
            "Review this passage in context. Select a shorter line of plain text for a wording suggestion."
        )
    topics = " ".join(descriptions).lower()
    if use_remote:
        result = _remote(text, descriptions, before, after, provider_id=provider_id)
    else:
        guidance = next(
            (message for pattern, message in _GUIDANCE if re.search(pattern, topics)),
            "This pattern can occur in ordinary writing. Keep the sentence if it says what you mean, or edit it in your own words.",
        )
        result = _manual(guidance)
        for candidate, explanation in _local_edits(text, topics):
            if _safe(text, candidate, local=True):
                result = {
                    "replacement": candidate,
                    "explanation": explanation,
                    "source": "local",
                }
                break
    if result["replacement"] is not None:
        result["replacement"] = passage.replace(text, result["replacement"], 1)
        if "others" in result:
            result["others"] = [
                passage.replace(text, value, 1) for value in result["others"]
            ]
    return result


def local_voice_check(original: str, replacement: str) -> bool:
    """Without AI consent, limit changes to narrow mechanical wording repairs."""
    text, candidate = original.strip(), replacement.strip()
    if not _conservative(text, candidate):
        return False
    # No changes to emphasis, transitions, quoted text, register or sentence
    # structure. Match the entire edit, not just the presence of a phrase.
    for phrase, shorter in (
        ("in order to", "to"),
        ("on a daily basis", "daily"),
        ("on a weekly basis", "weekly"),
        ("on a monthly basis", "monthly"),
        ("an end result", "a result"),
        ("basic fundamentals", "fundamentals"),
    ):
        for m in re.finditer(r"\b" + phrase + r"\b", text):
            if text[: m.start()] + shorter + text[m.end() :] == candidate:
                return True
    return False


def candidates(
    passage: str,
    descriptions: list[str],
    remote: bool,
    before: str,
    after: str,
    provider_id: str | None = None,
) -> tuple[list[dict], str, bool]:
    """Only candidates that clear the wording checks may enter the scorer."""
    if remote:
        result = suggest(
            passage,
            descriptions,
            True,
            before=before,
            after=after,
            provider_id=provider_id,
        )
        if result["replacement"] is None:
            return [], result["explanation"], result.get("unavailable", False)
        others = result.pop("others", [])
        return [result, *(dict(result, replacement=value) for value in others)], "", False

    text = passage.strip()
    choices = []
    seen = set()
    if text and len(text) <= 2000 and not _STRUCTURE.search(text):
        for value, explanation in _local_edits(text, " ".join(descriptions).lower()):
            if value in seen or not local_voice_check(text, value):
                continue
            seen.add(value)
            choices.append(
                {
                    "source": "local",
                    "replacement": passage.replace(text, value, 1),
                    "explanation": explanation,
                }
            )
            if len(choices) >= MAX_OPTIONS:
                break
    return (
        choices,
        "No small local change passed the wording checks. Keep the original or edit it yourself.",
        False,
    )
