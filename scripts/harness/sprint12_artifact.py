#!/usr/bin/env python3
"""Sprint 12 artifact check — is the build merged, and is it in a release?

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

``--released`` adds: EVERY such PR's merge commit is in the newest release,
the highest ``vX.Y.Z`` tag on origin. The tag is read from the remote, and it
is the tag, not ``main``, that counts: the tag push is what starts the
production deploy (``scripts/release/RUNBOOK.md`` step 7), and a merge to
``main`` whose version was already spent deploys nothing. For the cookbook the
PR must be reachable from the tagged commit. For Backend it must be reachable
from the Backend commit that the tagged cookbook commit pins, read in the
``Backend/`` submodule, because a Backend change is not shipped until the
cookbook pins it. ``main`` and the Backend branches are fetched by explicit
refspec, so a single-branch or shallow clone gives the same answer.

``--released`` does not prove the deploy succeeded: Cloud Build can fail after
the tag. That proof is RUNBOOK step 9, the by-content check against production,
which every task carries as its own evidence and its Done row.

``release-config`` reads a file as the newest release has it (the tagged
cookbook commit) and passes only when every uncommented setting of ``--name``
in it equals ``--value`` and there is at least one. ``--on-lines-with TEXT``
adds: every uncommented line that contains TEXT sets the name too. It proves
what the release deploys with, such as a switch that must ship off, where a
grep of the working tree would prove only what ``dev`` says.
``--step-id`` and ``--flag`` restrict the check to one Cloud Build step's
block-style ``args`` and one named argument flag.

``step-image-default`` checks the step-image model fallback in ``config.py``
at the Backend commit pinned by the release tag, without importing that file.

This is a necessary check, not a sufficient one: a build PR can exist while the
outcome is still wrong. Every task pairs it with an outcome check or evidence.

Usage::

    python3 scripts/harness/sprint12_artifact.py build-pr --repo backend --key KAN-356
    python3 scripts/harness/sprint12_artifact.py build-pr --repo cookbook --key KAN-356 --released
    python3 scripts/harness/sprint12_artifact.py release-config --path cloudbuild.yaml \\
        --name BRAND_AUTHOR_USER_IDS --value 0

Exit codes: 0 pass · 1 check failed · 2 configuration, gh or git error.
"""

import argparse
import ast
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
# gh pages through the search API up to this many rows, which is also the most
# the search API returns. Reaching it is an error, never a shorter list.
SEARCH_LIMIT = 1000
BUILD_TYPES = ("feat", "fix", "perf", "refactor", "build", "ci")
_BUILD_PREFIX = re.compile(r"^(%s)(\([^)]*\))?!?:" % "|".join(BUILD_TYPES))
_KEY = re.compile(r"^[A-Z][A-Z0-9]*-\d+$")
_SETTING = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_RELEASE_TAG = re.compile(r"^refs/tags/v(\d+)\.(\d+)\.(\d+)(\^\{\})?$")
_MAIN_REFSPEC = "+refs/heads/main:refs/remotes/origin/main"
_DEV_REFSPEC = "+refs/heads/dev:refs/remotes/origin/dev"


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
            "gh",
            "pr",
            "list",
            "-R",
            repo,
            "--state",
            "merged",
            "--base",
            BASE_BRANCH,
            "--search",
            "%s in:title" % key,
            "--limit",
            str(SEARCH_LIMIT),
            "--json",
            "number,title,mergeCommit",
        ]
    )
    if code != 0:
        raise ArtifactError("gh pr list failed for %s (exit %d)" % (repo, code))
    try:
        prs = json.loads(out or "[]")
    except json.JSONDecodeError as exc:
        raise ArtifactError("gh pr list returned unreadable JSON: %s" % exc) from None
    if len(prs) >= SEARCH_LIMIT:
        # The search matches loosely and the title filter runs afterwards, so
        # a full page may have cut off a build PR. A cut list is no answer.
        raise ArtifactError(
            "gh pr list returned %d PRs for %s in %s, the most it can; the list "
            "may be cut short, so no answer is given" % (len(prs), key, repo)
        )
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


def _full_history(cwd, runner, refspecs):
    """Fetch ``refspecs``, unshallowing first.

    ``--is-ancestor`` is wrong on a shallow clone, and a bare ``git fetch
    origin`` follows the checkout's own refspec, which a single-branch clone of
    ``dev`` limits to ``dev``: ``origin/main`` would be missing or stale.
    """
    shallow = _need(
        ["rev-parse", "--is-shallow-repository"],
        cwd,
        runner,
        "cannot read the checkout at %s" % cwd,
    )
    fetch = ["fetch", "-q"] + (["--unshallow"] if shallow == "true" else [])
    _need(fetch + ["origin", *refspecs], cwd, runner, "cannot fetch origin in %s" % cwd)


def latest_release(runner=run, root=REPO_ROOT):
    """(tag, commit) of the highest ``vX.Y.Z`` tag on origin, read remotely."""
    listing = _need(
        ["ls-remote", "--tags", "origin", "v*"],
        root,
        runner,
        "cannot list the release tags on origin",
    )
    found = {}
    for line in listing.splitlines():
        sha, _, ref = line.partition("\t")
        match = _RELEASE_TAG.match(ref.strip())
        if not match:
            continue
        version = tuple(int(n) for n in match.group(1, 2, 3))
        # An annotated tag lists twice; the peeled line (^{}) is the commit.
        if match.group(4) or version not in found:
            found[version] = sha.strip()
    if not found:
        raise ArtifactError("origin has no release tag of the form vX.Y.Z")
    version = max(found)
    return "v%d.%d.%d" % version, found[version]


def production_ref(repo_kind, runner=run, root=REPO_ROOT):
    """(checkout dir, commit, tag) of the newest release for ``repo_kind``."""
    _full_history(root, runner, [_MAIN_REFSPEC])
    tag, commit = latest_release(runner, root)
    code, _ = _git(["merge-base", "--is-ancestor", commit, "origin/main"], root, runner)
    if code != 0:
        raise ArtifactError(
            "release %s (%s) is not on cookbook origin/main" % (tag, commit[:9])
        )
    if repo_kind == "cookbook":
        return root, commit, tag
    backend = Path(root) / "Backend"
    pinned = _need(
        ["rev-parse", "%s:Backend" % commit],
        root,
        runner,
        "cookbook release %s has no Backend gitlink" % tag,
    )
    _full_history(backend, runner, [_MAIN_REFSPEC, _DEV_REFSPEC])
    _need(
        ["cat-file", "-e", "%s^{commit}" % pinned],
        backend,
        runner,
        "Backend/ does not have the commit cookbook release %s pins (%s); run "
        "`git submodule update --init Backend`" % (tag, pinned[:9]),
    )
    return backend, pinned, tag


def unreleased(prs, repo_kind, runner=run, root=REPO_ROOT):
    """The PRs whose merge commit the newest release does not contain."""
    cwd, prod, tag = production_ref(repo_kind, runner, root)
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
                "cannot compare %s with release %s (%s) in %s"
                % (sha[:9], tag, prod[:9], cwd)
            )
    return missing, prod, tag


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
    missing, prod, tag = unreleased(prs, repo_kind, runner, root)
    if missing:
        out(
            "FAIL: not in release %s (%s %s): %s"
            % (
                tag,
                repo_kind,
                prod[:9],
                ", ".join("#%d" % pr["number"] for pr in missing),
            )
        )
        return 1
    out(
        "PASS: all %d build PR(s) for %s are in release %s (%s %s)"
        % (len(prs), key, tag, repo_kind, prod[:9])
    )
    return 0


_YAML_QUOTED_OR_COMMENT = re.compile(
    r"""\"(?:\\.|[^\"\\])*\"|'(?:''|[^'])*'|(?P<comment>(?:^|\s)#.*$)"""
)


def uncomment(line):
    for match in _YAML_QUOTED_OR_COMMENT.finditer(line):
        if match.group("comment") is not None:
            return line[: match.start()]
    return line


def step_flag(text, step_id, flag):
    steps = []
    in_steps = False
    for raw in text.splitlines():
        line = uncomment(raw).rstrip()
        if not line:
            continue
        if not line.startswith(" "):
            in_steps = line == "steps:"
        elif in_steps and line.startswith("  - "):
            steps.append([])
        elif in_steps and steps:
            steps[-1].append(line)

    matches = [
        step
        for step in steps
        if any(
            line.startswith("    id: ")
            and line.removeprefix("    id: ").strip("'\"") == step_id
            for line in step
        )
    ]
    if len(matches) != 1:
        return ""
    args = []
    in_args = False
    for line in matches[0]:
        if re.match(r"^    \S", line):
            in_args = line == "    args:"
        elif in_args and line.startswith("      - "):
            args.append(line.removeprefix("      - ").strip("'\""))
    values = [
        arg.removeprefix(f"--{flag}=") for arg in args if arg.startswith(f"--{flag}=")
    ]
    return values[0] if len(values) == 1 else ""


def setting_problems(text, name, value, on_lines_with=None):
    """Why ``text`` does not set ``name`` to ``value`` everywhere it should."""
    # A comma ends the value only where it starts the next NAME= assignment:
    # ``IDS=0,2`` is the value ``0,2``, and ``IDS=0,OTHER=1`` is ``0``.
    token = re.compile(
        r"(?<![A-Za-z0-9_])%s=((?:[^,\s\"']|,(?![A-Za-z_][A-Za-z0-9_]*=))*)"
        % re.escape(name)
    )
    problems, seen, anchored = [], 0, 0
    for number, line in enumerate(text.splitlines(), 1):
        line = uncomment(line)
        values = token.findall(line)
        for found in values:
            seen += 1
            if found != value:
                problems.append(
                    "line %d sets %s=%s" % (number, name, found or "(empty)")
                )
        if on_lines_with and on_lines_with in line:
            anchored += 1
            if not values:
                problems.append(
                    "line %d has %s but does not set %s" % (number, on_lines_with, name)
                )
    if not seen:
        problems.append("%s is not set" % name)
    if on_lines_with and not anchored:
        problems.append("no line has %s" % on_lines_with)
    return problems


def release_config(
    path,
    name,
    value,
    on_lines_with=None,
    runner=run,
    root=REPO_ROOT,
    out=print,
    step_id=None,
    flag=None,
):
    _, commit, tag = production_ref("cookbook", runner, root)
    text = _need(
        ["show", "%s:%s" % (commit, path)],
        root,
        runner,
        "release %s has no %s" % (tag, path),
    )
    if step_id:
        text = step_flag(text, step_id, flag)
        path = f"{path} step {step_id!r} --{flag}"
    problems = setting_problems(text, name, value, on_lines_with)
    if problems:
        out(
            "FAIL: %s in release %s (%s) does not set %s=%s as required: %s"
            % (path, tag, commit[:9], name, value, "; ".join(problems))
        )
        return 1
    out("PASS: %s in release %s (%s) sets %s=%s" % (path, tag, commit[:9], name, value))
    return 0


def step_image_default(value, runner=run, root=REPO_ROOT, out=print):
    cwd, commit, tag = production_ref("backend", runner, root)
    source = _need(
        ["show", f"{commit}:config.py"], cwd, runner, f"{tag} Backend has no config.py"
    )
    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        raise ArtifactError(f"{tag} Backend config.py is syntax-invalid") from exc
    assignments = [
        node.value
        for node in tree.body
        if isinstance(node, ast.Assign)
        and any(
            isinstance(target, ast.Name) and target.id == "STEP_IMAGE_MODEL"
            for target in node.targets
        )
    ]
    expected = ast.parse(
        f'os.getenv("GEMINI_STEP_IMAGE_MODEL") or {value!r}', mode="eval"
    ).body
    if len(assignments) != 1 or ast.dump(assignments[0]) != ast.dump(expected):
        out(
            f"FAIL: Backend {commit[:9]} in {tag} does not default STEP_IMAGE_MODEL to {value}"
        )
        return 1
    out(f"PASS: Backend {commit[:9]} in {tag} defaults STEP_IMAGE_MODEL to {value}")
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
        "--released",
        action="store_true",
        help="also require every such PR's merge commit in the newest release tag",
    )
    c = sub.add_parser(
        "release-config", help="a file in the newest release sets NAME=VALUE"
    )
    c.add_argument(
        "--path", required=True, help="repository path, such as cloudbuild.yaml"
    )
    c.add_argument(
        "--name", required=True, help="setting name, such as BRAND_AUTHOR_USER_IDS"
    )
    c.add_argument(
        "--value", required=True, help="the exact value every setting must have"
    )
    c.add_argument(
        "--on-lines-with",
        default=None,
        help="every uncommented line containing this text must set the name too",
    )
    c.add_argument("--step-id", help="Cloud Build step id (requires --flag)")
    c.add_argument("--flag", choices=("set-env-vars", "set-secrets"))
    step = sub.add_parser(
        "step-image-default",
        help="verify the Backend step-image fallback at the release pin",
    )
    step.add_argument("--value", required=True)
    args = p.parse_args(argv)
    if args.cmd == "build-pr" and not _KEY.match(args.key):
        print("CONFIG ERROR: %r is not a Jira key" % args.key, file=sys.stderr)
        return 2
    if args.cmd == "release-config" and not _SETTING.match(args.name):
        print("CONFIG ERROR: %r is not a setting name" % args.name, file=sys.stderr)
        return 2
    if args.cmd == "release-config" and bool(args.step_id) != bool(args.flag):
        p.error("--step-id and --flag must be supplied together")
    try:
        if args.cmd == "release-config":
            return release_config(
                args.path,
                args.name,
                args.value,
                args.on_lines_with,
                step_id=args.step_id,
                flag=args.flag,
            )
        if args.cmd == "step-image-default":
            return step_image_default(args.value)
        return build_pr(args.repo, args.key, released=args.released)
    except ArtifactError as exc:
        print("ERROR: %s" % exc, file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
