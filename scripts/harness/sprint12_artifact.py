#!/usr/bin/env python3
"""Sprint 12 artifact check — is the build merged, and is it released?

Replaces the plan's old ``gh pr list --search KAN-n ... length >= 1`` check
(re-plan of 2026-12-06). GitHub search is fuzzy: on 2026-12-06 that check passed
for all 19 tasks that carried it, 13 of which had no build work on ``dev``
(``KAN-404`` matched 88 merged PRs, none of which named the key).

``build-pr`` passes only when the repository has a merged pull request that:

* targets ``dev``,
* names the key in its TITLE, exactly (``KAN-42`` does not match ``KAN-421``),
* and has a build type in its conventional-commit prefix (``feat``, ``fix``,
  ``perf``, ``refactor``, ``build`` or ``ci``). ``docs``, ``chore``, ``test``,
  ``style`` and ``release`` do not count, so the PR that added a task to the plan
  or pinned the submodule cannot stand in for the work.

``--released`` adds: EVERY such PR's merge commit is reachable from production.
For the cookbook that is ``origin/main``. For Backend it is the Backend commit
that the cookbook's ``origin/main`` pins, read in the ``Backend/`` submodule,
because a Backend change is not shipped until the cookbook pins it.

This is a necessary check, not a sufficient one: a build PR can exist while the
outcome is still wrong. Every task pairs it with an outcome check or evidence.

Usage::

    python3 scripts/harness/sprint12_artifact.py build-pr --repo backend --key KAN-356
    python3 scripts/harness/sprint12_artifact.py build-pr --repo cookbook --key KAN-356 --released

Exit codes: 0 pass · 1 check failed · 2 configuration, gh or git error.
"""

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
REPOS = {
    "backend": "adamtasteslikegood/tasteslikegood.com",
    "cookbook": "adamtasteslikegood/tasteslikegoodtheangularsvegancookbook",
}
BASE_BRANCH = "dev"
BUILD_TYPES = ("feat", "fix", "perf", "refactor", "build", "ci")
_BUILD_PREFIX = re.compile(r"^(%s)(\([^)]*\))?!?:" % "|".join(BUILD_TYPES))
_KEY = re.compile(r"^[A-Z][A-Z0-9]*-\d+$")


class ArtifactError(RuntimeError):
    """gh or git could not answer; never read as a pass or as a finding."""


def run(cmd, cwd=REPO_ROOT):
    """Run ``cmd``; return (exit code, stdout). A missing binary is an error."""
    try:
        proc = subprocess.run(
            cmd, cwd=str(cwd), capture_output=True, text=True, timeout=90
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ArtifactError("%s: %s" % (" ".join(cmd[:3]), exc)) from None
    return proc.returncode, proc.stdout.strip()


def names_key(title, key):
    """True when ``title`` names ``key`` exactly, not as part of a longer key."""
    return bool(
        re.search(
            r"(?<![A-Za-z0-9-])%s(?![A-Za-z0-9-])" % re.escape(key),
            title or "",
        )
    )


def is_build_title(title, key):
    """True for a build-type conventional-commit title that names ``key``."""
    return bool(_BUILD_PREFIX.match(title or "")) and names_key(title, key)


def merged_build_prs(repo, key, runner=run):
    """Merged PRs into ``dev`` whose title is a build title naming ``key``."""
    code, out = runner(
        [
            "gh", "pr", "list", "-R", repo, "--state", "merged",
            "--base", BASE_BRANCH, "--search", "%s in:title" % key,
            "--limit", "100", "--json", "number,title,mergeCommit",
        ]
    )
    if code != 0:
        raise ArtifactError("gh pr list failed for %s (exit %d)" % (repo, code))
    try:
        prs = json.loads(out or "[]")
    except json.JSONDecodeError as exc:
        raise ArtifactError("gh pr list returned unreadable JSON: %s" % exc) from None
    return sorted(
        (pr for pr in prs if is_build_title(pr.get("title"), key)),
        key=lambda pr: pr["number"],
    )


def _git(args, cwd, runner):
    code, out = runner(["git", *args], cwd)
    return code, out


def _need(args, cwd, runner, what):
    code, out = _git(args, cwd, runner)
    if code != 0:
        raise ArtifactError("%s (git %s, exit %d)" % (what, " ".join(args), code))
    return out


def _full_history(cwd, runner):
    """Fetch, and unshallow first: ``--is-ancestor`` is wrong on a shallow clone."""
    shallow = _need(
        ["rev-parse", "--is-shallow-repository"], cwd, runner,
        "cannot read the checkout at %s" % cwd,
    )
    fetch = ["fetch", "-q", "--unshallow", "origin"] if shallow == "true" else ["fetch", "-q", "origin"]
    _need(fetch, cwd, runner, "cannot fetch origin in %s" % cwd)


def production_ref(repo_kind, runner=run, root=REPO_ROOT):
    """(checkout dir, commit) that production runs for ``repo_kind``."""
    _full_history(root, runner)
    if repo_kind == "cookbook":
        return root, _need(
            ["rev-parse", "origin/main"], root, runner, "cookbook has no origin/main"
        )
    backend = Path(root) / "Backend"
    pinned = _need(
        ["rev-parse", "origin/main:Backend"], root, runner,
        "cookbook origin/main has no Backend gitlink",
    )
    _full_history(backend, runner)
    _need(
        ["cat-file", "-e", "%s^{commit}" % pinned], backend, runner,
        "Backend/ does not have the commit cookbook main pins (%s); run "
        "`git submodule update --init Backend`" % pinned[:9],
    )
    return backend, pinned


def unreleased(prs, repo_kind, runner=run, root=REPO_ROOT):
    """The PRs whose merge commit production does not contain."""
    cwd, prod = production_ref(repo_kind, runner, root)
    missing = []
    for pr in prs:
        sha = (pr.get("mergeCommit") or {}).get("oid")
        if not sha:
            missing.append(pr)
            continue
        code, _ = _git(["merge-base", "--is-ancestor", sha, prod], cwd, runner)
        if code == 1:
            missing.append(pr)
        elif code != 0:
            raise ArtifactError(
                "cannot compare %s with production %s in %s" % (sha[:9], prod[:9], cwd)
            )
    return missing, prod


def build_pr(repo_kind, key, released=False, runner=run, root=REPO_ROOT, out=print):
    repo = REPOS[repo_kind]
    prs = merged_build_prs(repo, key, runner)
    if not prs:
        out(
            "FAIL: %s has no merged build PR into %s that names %s in its title "
            "(types counted: %s)" % (repo, BASE_BRANCH, key, ", ".join(BUILD_TYPES))
        )
        return 1
    for pr in prs:
        out("%s#%d %s" % (repo, pr["number"], pr["title"]))
    if not released:
        out("PASS: %d merged build PR(s) for %s in %s" % (len(prs), key, repo))
        return 0
    missing, prod = unreleased(prs, repo_kind, runner, root)
    if missing:
        out(
            "FAIL: not in production (%s %s): %s"
            % (repo_kind, prod[:9], ", ".join("#%d" % pr["number"] for pr in missing))
        )
        return 1
    out("PASS: all %d build PR(s) for %s are in production (%s %s)"
        % (len(prs), key, repo_kind, prod[:9]))
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = p.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build-pr", help="a merged build PR names the key in its title")
    b.add_argument("--repo", required=True, choices=sorted(REPOS))
    b.add_argument("--key", required=True, help="Jira key, such as KAN-356")
    b.add_argument(
        "--released", action="store_true",
        help="also require every such PR's merge commit in production",
    )
    args = p.parse_args(argv)
    if not _KEY.match(args.key):
        print("CONFIG ERROR: %r is not a Jira key" % args.key, file=sys.stderr)
        return 2
    try:
        return build_pr(args.repo, args.key, released=args.released)
    except ArtifactError as exc:
        print("ERROR: %s" % exc, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
