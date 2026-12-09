#!/usr/bin/env python3
"""privacy-check: what a push or pull request adds, checked against a list of hashed private values.

Runs in GitHub Actions on every push and pull request (privacy.yml beside it), so a commit from any machine or agent
is checked, not only penguin's. The list comes from the PRIVACY_HASHES secret, which make-secrets.py writes per repo
from the lists outside every repo; this file and the repo hold no value, not even hashed. Findings name the label,
the file and the line, never the text.

  privacy-check.py --range BASE..HEAD     added lines, commit messages, author and committer names and emails
  privacy-check.py --text FILE            one file (to try a list locally)

Exit 0 clean, 3 findings, 2 a setup problem. With no secret (a fork's pull request) it says so and exits 0.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import zlib

WORD = re.compile(r"\w+", re.UNICODE)
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
PHONE_RUN = re.compile(r"\+?\d[\d\s().-]{6,}\d")


def digest(salt, kind, norm):
    return hashlib.sha256(("%s\x00%s\x00%s" % (salt, kind, norm)).encode("utf-8")).hexdigest()[:32]


def load_list():
    raw = os.environ.get("PRIVACY_HASHES", "").strip()
    if not raw:
        return None
    try:
        data = json.loads(zlib.decompress(base64.b64decode(raw)).decode("utf-8"))
    except Exception:
        print("privacy-check: the PRIVACY_HASHES secret does not read as a list")
        sys.exit(2)
    data["by_hash"] = {r["h"]: r for r in data["rules"]}
    return data


def candidates(text, lengths):
    """Every normalized form in the text a rule could have: word runs of each length, emails, phone digits."""
    words = [w.lower() for w in WORD.findall(text)]
    for n in lengths:
        for i in range(len(words) - n + 1):
            yield "w", " ".join(words[i:i + n])
    for m in EMAIL.findall(text):
        yield "e", m.lower()
    for m in PHONE_RUN.findall(text):
        d = re.sub(r"\D", "", m)
        for n in (9, 10):
            if len(d) >= n:
                yield "p%d" % n, d[-n:]


def check(text, lst):
    """{label: count} and the distinct cluster hashes seen."""
    hits, cluster = {}, set()
    salt = lst["salt"]
    for kind, norm in candidates(text, lst["lengths"]):
        r = lst["by_hash"].get(digest(salt, kind, norm))
        if not r:
            continue
        if r.get("c"):
            cluster.add(r["h"])
        else:
            hits[r["lab"]] = hits.get(r["lab"], 0) + 1
    return hits, cluster


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def added_lines(rng):
    """(file, line number, text) for every line the range adds."""
    out = git("diff", "--no-color", "--unified=0", "--no-renames", rng)
    path, line = None, 0
    for l in out.splitlines():
        if l.startswith("+++ "):
            path = l[6:] if l.startswith("+++ b/") else None
        elif l.startswith("@@"):
            m = re.search(r"\+(\d+)", l)
            line = int(m.group(1)) if m else 0
        elif l.startswith("+") and path:
            yield path, line, l[1:]
            line += 1


def commits(rng):
    sep = "\x1e"
    out = git("log", "--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B" + sep, rng)
    for rec in out.split(sep):
        rec = rec.strip("\n")
        if rec:
            yield rec.split("\x1f", 1)[0][:9], rec.split("\x1f", 1)[1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--range")
    ap.add_argument("--text")
    a = ap.parse_args()
    lst = load_list()
    if lst is None:
        print("privacy-check: no list here (a fork's pull request has no secrets); nothing checked")
        return 0
    findings = []
    seen_cluster = set()
    if a.text:
        with open(a.text, encoding="utf-8", errors="replace") as f:
            for i, l in enumerate(f, 1):
                hits, cl = check(l, lst)
                seen_cluster |= cl
                findings += ["%s:%d %s" % (a.text, i, ", ".join("%s x%d" % kv for kv in sorted(hits.items())))] if hits else []
    elif a.range:
        base = a.range.split("..")[0]
        if not base or set(base) == {"0"}:
            # A new branch: only what is not on the default branch already.
            head = a.range.split("..")[1]
            base = None
            for ref in ("refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"):
                try:
                    base = git("merge-base", ref, head).strip()
                    break
                except subprocess.CalledProcessError:
                    continue
            # With no default branch to compare with, the head commit alone.
            a.range = "%s..%s" % (base, head) if base and base != head else "%s~1..%s" % (head, head)
        ignore = tuple(lst.get("ignore") or ())
        for path, n, text in added_lines(a.range):
            if ignore and path.startswith(ignore):
                continue
            hits, cl = check(text, lst)
            seen_cluster |= cl
            if hits:
                findings.append("%s:%d %s" % (path, n, ", ".join("%s x%d" % kv for kv in sorted(hits.items()))))
        for sha, meta in commits(a.range):
            hits, cl = check(meta, lst)
            seen_cluster |= cl
            if hits:
                findings.append("commit %s (message or author) %s" % (sha, ", ".join("%s x%d" % kv for kv in sorted(hits.items()))))
    else:
        ap.error("--range or --text")
    if len(seen_cluster) >= 3:
        findings.append("test-couple cluster: %d distinct values together" % len(seen_cluster))
    if findings:
        print("privacy-check: %d finding(s). Each names a label and a place, never the text:" % len(findings))
        for f in findings:
            print("  " + f)
        return 3
    print("privacy-check: clean")
    return 0


if __name__ == "__main__":
    sys.exit(main())
