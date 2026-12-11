"""Extrait les grilles et le scénario embarqués dans la maquette HTML et les écrit
au format d'import de l'application (texte structuré pour les grilles, JSON pour
les scénarios). Usage : python3 -I tools/extract_maquette.py maquette.html seed/
"""
import json
import re
import sys
from pathlib import Path

src, out = Path(sys.argv[1]), Path(sys.argv[2])
html = src.read_text(encoding="utf-8")
m = re.search(r'<script type="application/json" id="data">(.*?)</script>', html, re.S)
data = json.loads(m.group(1))

HELICO = {"D.5.2.14": "AW109 Trekker", "D.5.2.13": "H145 D3", "D.5.2.12": "H145 D3"}


def clean(s):
    return (s or "").replace("|", "/").replace("\n", " ").strip()


for a in data["annexes"]:
    seen, last = set(), "0"
    nature = "EHL" if a["title"].lower().startswith("entra") else "CHL"
    lines = [
        "# Grille importée depuis la maquette e-CHL / e-EHL",
        f"@annexe {a['code']}",
        f"@titre {a['title']}",
        f"@nature {nature}",
        f"@helico {HELICO[a['code']]}",
        f"@edition {a['ed']}",
        "@date ",
        "@colonnes " + " | ".join(f"{c['k']}={c['g']}" + (f":{c['l']}" if c["l"] else "") for c in a["cols"]),
        "@decisions " + " | ".join(a["dec"]),
        f"@modifications Remplace : {clean(a['prev'])}",
    ]
    for r in a["rows"]:
        if not r.get("l"):
            sm = re.match(r"(\d+(?:\.\d+)*)\.?\s", r["s"])
            if sm:
                last = sm.group(1)
            lines.append(("§§ " if r.get("sub") else "§ ") + clean(r["s"]) + (f" | {clean(r['n'])}" if r.get("n") else ""))
            continue
        num, lab = r["num"], r["l"]
        if not num:
            mm = re.match(r"(\d+(?:\.\d+)+)\s+(.*)", lab)
            if mm and mm.group(1) not in seen:
                num, lab = mm.group(1), mm.group(2)
            else:  # item sans numéro dans la grille papier : numéro technique dérivé du précédent
                k = 0
                while f"{last}.{chr(97 + k)}" in seen:
                    k += 1
                num = f"{last}.{chr(97 + k)}"
        else:
            lab = lab[len(num):].strip() if lab.startswith(num) else lab
            last = num
        seen.add(num)
        marks = " ".join(f"{k}={v}" for k, v in r["m"].items())
        obs = clean(r.get("o"))
        mode = "sol" if obs.startswith("mode : au sol") else ""
        lines.append(f"{num} | {clean(lab)} | {marks} | {obs} | {mode}")
    p = out / "grilles" / f"{a['code']}_ed{a['ed']}.txt"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("écrit", p)

sc = data["scenario"]
scen = {
    "annexe": sc["annexe"],
    "titre": sc["title"],
    "edition": sc["ed"],
    "helico": HELICO[sc["annexe"]],
    "annee": "A3",
    "cycle": 2027,
    "support": "Vol réel",
    "variante": "VFR",
    "evenements": [
        {"temps": e["t"], "nuit": e["n"], "phase": e["p"], "position": e["pos"], "actions": e["a"],
         "items": e["items"], "conseils": e["c"]}
        for e in sc["ev"]
    ],
    "questions": [],
}
p = out / "scenarios" / "EHL_AW109_A3_2027_vol.json"
p.parent.mkdir(parents=True, exist_ok=True)
p.write_text(json.dumps(scen, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("écrit", p)
