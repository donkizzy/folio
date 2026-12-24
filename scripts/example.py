"""Regenerate only the bundled, fictional example from the public demo."""

import json
from pathlib import Path
from server.space import analyze_space

text = """By six, the jetty at Ikorodu smelled of diesel and roasted corn. The woman in front of me bought two cobs, wrapped one in yesterday’s paper and handed it to the driver.

We waited for the rain. We waited for the tide. A boy in a yellow shirt counted the life jackets twice, then waved us aboard. What a relief!

In conclusion, the trip took just seventeen minutes. I spent most of it watching the empty seat beside me fill with rain."""
result = analyze_space(text)
section = dict(result, start=0, end=len(text.encode("utf-16-le")) // 2)
Path("src/example.json").write_text(
    json.dumps(dict(text=text, sections=[section]), ensure_ascii=False, indent=2) + "\n"
)
print(
    result["score"],
    [
        (
            f["description"],
            f["importance"],
            [text[r["start"] : r["end"]] for r in f["ranges"]],
        )
        for f in result["features"]
        if f["importance"] > 0
    ],
)
