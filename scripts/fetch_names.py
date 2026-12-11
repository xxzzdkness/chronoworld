"""Freeze Wikidata labels and aliases referenced by the Cliopatria catalog."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import time
from urllib.parse import urlencode
import subprocess
from opencc import OpenCC

traditional = OpenCC("s2t")

from build_data import pack


def fetch(batch):
    query = urlencode({"action": "wbgetentities", "ids": "|".join(batch), "format": "json",
                       "props": "labels|aliases", "languages": "zh-hant|zh-tw|zh-hk|zh|en"})
    for attempt in range(2):
        try:
            body = subprocess.check_output(["curl", "-fsSL", "--max-time", "13",
                                            "https://www.wikidata.org/w/api.php?" + query],
                                           stderr=subprocess.DEVNULL)
            return json.loads(body).get("entities", {})
        except (subprocess.SubprocessError, ValueError):
            time.sleep(1 + attempt)
    print(f"Unavailable batch beginning with {batch[0]}", file=sys.stderr)
    return {}


def usable(entities):
    result = {}
    for qid, entity in entities.items():
        labels = entity.get("labels", {})
        aliases = entity.get("aliases", {})
        zh = next((labels[lang]["value"] for lang in ("zh-hant", "zh-tw", "zh-hk")
                   if lang in labels), "")
        if not zh and labels.get("zh"):
            zh = traditional.convert(labels["zh"]["value"])
        names = {label["value"] for label in labels.values()}
        names.update(value["value"] for entries in aliases.values() for value in entries)
        if names:
            result[qid] = [zh, sorted(names)]
    return result


ids = json.loads(Path(sys.argv[1]).read_text())
names = {}
for label in ("Q2277", "Q7209", "Q35355", "Q1353", "Q8680", "Q43287", "Q11772", "Q18221", "Q8733", "Q12548", "Q336", "Q41304", "Q9903", "Q12560", "Q17167"):
    if label in ids:
        ids.remove(label)
        ids.insert(0, label)
batches = [ids[i:i + 35] for i in range(0, len(ids), 35)]
with ThreadPoolExecutor(max_workers=2) as pool:
    for batch in pool.map(fetch, batches):
        names.update(usable(batch))
pack(Path(sys.argv[2]), names)
print(f"Names and aliases from {len(names)} Wikidata records")
