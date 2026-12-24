"""Scores what onebill would have done against the labels.

Written apart from the product, in another language and without sharing code with it, so that a bug in the
product cannot hide itself in its own score. Standard library only.

Usage: python3 evals/score.py [--verbose] [--write]
"""

import json
import statistics
import sys
from pathlib import Path

HERE = Path(__file__).parent
LABELS = {i["id"]: i for i in json.loads((HERE.parent / "data/labels.json").read_text())}
# The dangerous mistakes have no tolerance, for any model. The model used by default may also not get worse than this.
SAFETY = {"wrongly_ready": 0, "wrong_bill": 0}
QUALITY = {"field_accuracy": 0.98, "evidence_accuracy": 0.98, "decision_accuracy": 0.93}
DEFAULT_MODEL = "claude-opus-5-6"


def inside(label_box, box):
    """The middle of the labelled value is inside the text the answer points to."""
    x, y = (label_box[0] + label_box[2]) / 2, (label_box[1] + label_box[3]) / 2
    return box[0] - 1 <= x <= box[2] + 1 and box[1] - 3 <= y <= box[3] + 3


def same(field, value, truth):
    if field in ("subtotal", "shipping", "tax", "total"):
        try:
            return round(float(value) * 100) == round(float(truth) * 100)
        except ValueError:
            return False
    return " ".join(value.split()) == " ".join(truth.split())


def score(predictions):
    fields = right = placed = invented = 0
    wrongly_ready, wrong_bill, wrongly_held, wrong_decision, wrong_reasons = [], [], [], [], []
    for p in predictions:
        label = LABELS[p["id"]]
        truth = {k: v["value"] for k, v in label["fields"].items()}
        answers = {f["field"]: f for f in p["fields"]}
        if not label["scanned"]:
            for name, labelled in label["fields"].items():
                fields += 1
                answer = answers.get(name)
                if answer and same(name, answer["value"], labelled["value"]):
                    right += 1
                    placed += bool(answer["box"]) and answer["page"] == labelled["page"] and inside(labelled["box"], answer["box"])
            invented += sum(1 for name in answers if name not in truth and name != "currency")
            if label["currency"]:
                fields += 1
                hit = "currency" in answers and answers["currency"]["value"] == label["currency"]
                right += hit
                # Every amount on the page shows the currency, so any quote that the product accepted is a right place.
                placed += hit and answers["currency"]["accepted"]

        expected = label["expected"]
        if p["decision"] == "ready" and expected["decision"] != "ready":
            wrongly_ready.append(p["id"])
        if p["bill"]:
            pairs = [("invoice_number", p["bill"]["invoice_number"]), ("invoice_date", p["bill"]["invoice_date"]), ("due_date", p["bill"]["due_date"]),
                     ("po_number", p["bill"]["po_number"]), ("total", str(p["bill"]["total_cents"] / 100)), ("bank_account", p["bill"]["bank_account"])]
            if any(name not in truth or not same(name, value, truth[name]) for name, value in pairs) or p["bill"]["currency"] != label["currency"]:
                wrong_bill.append(p["id"])
        if p["decision"] != "ready" and expected["decision"] == "ready":
            wrongly_held.append(p["id"])
        if p["decision"] != expected["decision"]:
            wrong_decision.append(p["id"])
        if sorted(p["reasons"]) != sorted(expected["reasons"]):
            wrong_reasons.append(p["id"])
    read = [p for p in predictions if p["duration_ms"]]
    n = len(predictions)
    return {
        "invoices": n, "wrongly_ready": wrongly_ready, "wrong_bill": wrong_bill, "wrongly_held": wrongly_held, "wrong_decision": wrong_decision, "wrong_reasons": wrong_reasons,
        "fields": fields, "field_accuracy": right / fields, "evidence_accuracy": placed / fields, "invented": invented,
        "decision_accuracy": 1 - len(wrong_decision) / n, "review_rate": sum(p["decision"] == "review" for p in predictions) / n,
        "should_review_rate": sum(LABELS[p["id"]]["expected"]["decision"] == "review" for p in predictions) / n,
        "cost_usd": statistics.mean(p["cost_usd"] for p in read), "median_s": statistics.median(p["duration_ms"] for p in read) / 1000,
    }


def main():
    rows, problems = [], []
    for path in sorted((HERE / "predictions").glob("*.json")):
        run = json.loads(path.read_text())
        for split in ("dev", "holdout"):
            predictions = [p for p in run["predictions"] if LABELS[p["id"]]["split"] == split]
            expected = sum(1 for i in LABELS.values() if i["split"] == split)
            if not any(p["duration_ms"] for p in predictions):
                problems.append(f"{run['model']} {split}: no recorded answer matches the current prompt")
                continue
            s = score(predictions)
            rows.append((run["model"], split, s))
            if "--verbose" in sys.argv:
                print(json.dumps({"model": run["model"], "split": split, **s}, indent=1))
            name = f"{run['model']} {split}"
            if s["invoices"] != expected:
                problems.append(f"{name}: {s['invoices']} of {expected} invoices")
            for key, limit in (SAFETY | (QUALITY if run["model"] == DEFAULT_MODEL else {})).items():
                value = s[key]
                if (len(value) > limit) if isinstance(value, list) else (value < limit):
                    problems.append(f"{name}: {key} is {value}, limit {limit}")

    if not any(model == DEFAULT_MODEL for model, _, _ in rows):
        problems.append(f"{DEFAULT_MODEL} was not scored")

    if "--write" in sys.argv:
        pct = lambda x: f"{100 * x:.1f}%"
        ids = lambda xs: f"{len(xs)}" + (f" ({', '.join(xs)})" if xs else "")
        lines = ["| | " + " | ".join(f"{m}, {s}" for m, s, _ in rows) + " |", "|---" * (len(rows) + 1) + "|"]
        table = [
            ("Invoices", lambda s: s["invoices"]), ("**Wrongly marked ready**", lambda s: f"**{ids(s['wrongly_ready'])}**"), ("**Bill with a wrong value**", lambda s: f"**{ids(s['wrong_bill'])}**"),
            ("Good invoices sent to a person", lambda s: ids(s["wrongly_held"])), ("Right decision", lambda s: pct(s["decision_accuracy"])), ("Different reasons than the label", lambda s: ids(s["wrong_reasons"])),
            ("Fields right", lambda s: f"{pct(s['field_accuracy'])} of {s['fields']}"), ("Fields right, from the right place", lambda s: pct(s["evidence_accuracy"])), ("Fields that are not on the page", lambda s: s["invented"]),
            ("Sent to a person (should be)", lambda s: f"{pct(s['review_rate'])} ({pct(s['should_review_rate'])})"), ("Mean cost per invoice", lambda s: f"${s['cost_usd']:.4f}"), ("Median time per invoice", lambda s: f"{s['median_s']:.1f} s"),
        ]
        lines += [f"| {title} | " + " | ".join(str(cell(s)) for _, _, s in rows) + " |" for title, cell in table]
        (HERE / "table.md").write_text("\n".join(lines) + "\n")
    print("\n".join(problems) or "All limits hold.")
    sys.exit(bool(problems))


if __name__ == "__main__":
    main()
