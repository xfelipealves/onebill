#!/usr/bin/env python3
"""One map per flow (docs/architecture/flows/*.svg), in the same style as v1.svg: only the boxes the
flow touches, arrows numbered in order.
Run: docs/architecture/render.sh"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from draw import box, arrow, legend, svg  # also redraws v1, unchanged

OUT = os.path.join(os.path.dirname(__file__), "flows")
os.makedirs(OUT, exist_ok=True)
def save(name, w, h, title, sub, parts):
    open(os.path.join(OUT, name + ".svg"), "w").write(svg(w, h, title, sub, "".join(parts)))

clerk = lambda x, y: box(x, y, "Clerk", "browser", "slate", icons=("laptop",))
api = lambda x, y: box(x, y, "Approval API", "evidence · rules", "indigo", icons=("key",), kind="part")
db = lambda x, y: box(x, y, "Postgres", "operations · events", "red", icons=("database",))
mcp = lambda x, y: box(x, y, "MCP server", "checks the grant", "indigo", icons=("shield",), kind="part")
erp = lambda x, y: box(x, y, "ERP (mock)", "unique reference", "slate", icons=("box",), kind="api")
claude = lambda x, y: box(x, y, "Claude API", "reads, has no tools", "teal", icons=("sparkles",), kind="api")

save("1-approve", 1240, 420, "Flow 1 · Read and approve", "The model only says what the page says. Code checks it, rules decide, and a person signs one exact bill.", [
    clerk(40, 190), api(480, 190), claude(980, 100), mcp(980, 280), db(480, 330),
    arrow([(260, 206), (480, 206)], "1. PDF · 5. approve", flow="approve"),
    arrow([(700, 206), (780, 206), (780, 132), (980, 132)], "2. text · 3. quotes", at=0.45, flow="approve"),
    arrow([(700, 238), (780, 238), (780, 312), (980, 312)], "4. posted bills?", at=0.45, flow="approve"),
    arrow([(590, 254), (590, 330)], "6. operation + grant", flow="approve"),
])

save("2-recover", 1640, 460, "Flow 2 · Post, crash, recover", "After an answer is lost, nobody knows if the bill exists. The next poster looks before it sends anything.", [
    db(40, 214), box(480, 110, "Poster", "killed here", "red", icons=("cpu",), kind="part"), box(480, 318, "Next poster", "same operation", "indigo", icons=("cpu",), kind="part"),
    mcp(940, 214), erp(1380, 214),
    arrow([(480, 142), (150, 142), (150, 214)], "1. claim, attempt 1", flow="post"),
    arrow([(700, 126), (1080, 126), (1080, 214)], "2. post_bill with the grant", flow="post"),
    arrow([(1160, 246), (1380, 246)], "3. save · 6. look", flow="post"),
    arrow([(1000, 214), (1000, 158), (700, 158)], "4. answer lost", flow="lost"),
    arrow([(480, 350), (150, 350), (150, 278)], "5. attempt 2 · 7. posted", flow="post"),
    arrow([(700, 350), (1050, 350), (1050, 278)], "6. find_bill by operation ID", flow="post"),
    legend(40, 430, [("post", "what happens"), ("lost", "what is lost")]),
])
print("flows ok")
