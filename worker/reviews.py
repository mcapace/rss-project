"""Buying Guide reviews found in extracted page text.

The PDF path is best-effort. The spreadsheet import on /cms/print is the fallback
when a layout does not yield clean rows.
"""
import re


def reviews_from_text(text: str):
    rows = []
    pattern = re.compile(r"^(.{8,160}?),\s*(\d{2}(?:\.\d+)?)\s*%[\s\S]{0,400}?(\d{2})\s*(?:points)?", re.M)
    for match in pattern.finditer(text or ""):
        score = int(match.group(3))
        if score < 50 or score > 100:
            continue
        rows.append({
            "title": f"{match.group(1).strip()}, {match.group(2)}%",
            "abv": float(match.group(2)),
            "score": score,
        })
    return rows


def reviews_from_pages(manifest):
    parts = []
    for page in manifest.get("pages", []):
        for block in page.get("blocks", []):
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                parts.append(block["text"])
    return reviews_from_text("\n".join(parts))
