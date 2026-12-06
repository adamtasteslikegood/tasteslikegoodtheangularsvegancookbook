"""Tests for ``sprint12_artifact.py``: the build-PR check of the Sprint 12 plan.

gh and git are faked, so the tests need no network and no credentials. They pin
the three properties the old ``gh pr list --search`` check lacked: the key must
be in the title and exact, the PR must be build work into ``dev``, and
``--released`` must hold for every such PR.
"""

import contextlib
import io
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import sprint12_artifact as artifact  # noqa: E402

BACKEND = artifact.REPOS["backend"]
PROD = "f" * 40


def pr(number, title, sha=None):
    return {"number": number, "title": title, "mergeCommit": {"oid": sha or ("%040x" % number)}}


class FakeRunner:
    """Answers gh and git the way a checkout would."""

    def __init__(self, prs, released=(), shallow="false", gh_exit=0, pinned=PROD):
        self.prs = prs
        self.released = set(released)
        self.shallow = shallow
        self.gh_exit = gh_exit
        self.pinned = pinned
        self.calls = []

    def __call__(self, cmd, cwd=None):
        self.calls.append((list(cmd), str(cwd) if cwd else None))
        if cmd[0] == "gh":
            return self.gh_exit, json.dumps(self.prs)
        args = cmd[1:]
        if args[:2] == ["rev-parse", "--is-shallow-repository"]:
            return 0, self.shallow
        if args[0] == "fetch":
            return 0, ""
        if args[:1] == ["rev-parse"]:
            return 0, self.pinned
        if args[0] == "cat-file":
            return 0, ""
        if args[:2] == ["merge-base", "--is-ancestor"]:
            return (0 if args[2] in self.released else 1), ""
        raise AssertionError("unexpected command %r" % (cmd,))


class TitleTests(unittest.TestCase):
    def test_key_must_be_exact(self):
        self.assertTrue(artifact.names_key("fix(x): y [KAN-421]", "KAN-421"))
        self.assertTrue(artifact.names_key("fix: y [KAN-356] [KAN-421]", "KAN-421"))
        self.assertTrue(artifact.names_key("feat: y [KAN-479, KAN-423]", "KAN-423"))
        self.assertFalse(artifact.names_key("fix: y [KAN-4211]", "KAN-421"))
        self.assertFalse(artifact.names_key("fix: y [KAN-421abc]", "KAN-421"))
        self.assertFalse(artifact.names_key("fix: y [KAN-421-extra]", "KAN-421"))
        self.assertFalse(artifact.names_key("fix: y [XKAN-421]", "KAN-421"))
        self.assertFalse(artifact.names_key("fix: y [KAN-42]", "KAN-421"))
        self.assertFalse(artifact.names_key(None, "KAN-421"))

    def test_only_build_types_count(self):
        for title in (
            "feat(feedback): recipe feedback Phase 1 [KAN-356]",
            "fix(api): JSON 400 [KAN-356]",
            "refactor: promote the refactor [KAN-356]",
            "build(deps): take md4a-fastapi 0.2.0 [KAN-356]",
            "ci(gemini): return triage results [KAN-356]",
            "perf(images): smaller variants [KAN-356]",
            "feat!: breaking [KAN-356]",
        ):
            with self.subTest(title=title):
                self.assertTrue(artifact.is_build_title(title, "KAN-356"))
        for title in (
            "chore(harness): Sprint 12 amendments [KAN-356]",
            "chore(backend): pin Backend dev 0e03115 [KAN-356]",
            "docs(designs): one feedback shape [KAN-356]",
            "release: promote Backend dev -> main [KAN-356]",
            "test: more coverage [KAN-356]",
            "Recipe feedback [KAN-356]",
        ):
            with self.subTest(title=title):
                self.assertFalse(artifact.is_build_title(title, "KAN-356"))


class BuildPrTests(unittest.TestCase):
    def check(self, runner, repo="backend", released=False):
        lines = []
        code = artifact.build_pr(
            repo, "KAN-356", released=released, runner=runner,
            root=Path("/repo"), out=lines.append,
        )
        return code, "\n".join(lines)

    def test_the_plan_pr_and_the_pin_pr_do_not_stand_in_for_the_work(self):
        # What the fuzzy search accepted on 2026-12-06 for S18 and S19.
        runner = FakeRunner([
            pr(3765, "chore(harness): Sprint 12 amendments [KAN-356]"),
            pr(3811, "chore(backend): pin Backend dev 0573048 [KAN-356]"),
            pr(465, "feat(public): brand author name [KAN-434]"),
        ])
        code, out = self.check(runner)
        self.assertEqual(code, 1)
        self.assertIn("no merged build PR", out)

    def test_asks_gh_for_merged_prs_into_dev_by_title(self):
        runner = FakeRunner([pr(464, "feat(feedback): Phase 1 API [KAN-356]")])
        code, out = self.check(runner)
        self.assertEqual(code, 0, out)
        gh = runner.calls[0][0]
        self.assertEqual(gh[:5], ["gh", "pr", "list", "-R", BACKEND])
        for flag, value in (("--state", "merged"), ("--base", "dev"), ("--search", "KAN-356 in:title")):
            self.assertEqual(gh[gh.index(flag) + 1], value)
        # No git call without --released.
        self.assertEqual(len(runner.calls), 1)

    def test_released_needs_every_build_pr_in_production(self):
        prs = [pr(464, "feat(feedback): API [KAN-356]", "a" * 40),
               pr(488, "fix(feedback): layout [KAN-356]", "b" * 40)]
        code, out = self.check(FakeRunner(prs, released={"a" * 40}), released=True)
        self.assertEqual(code, 1)
        self.assertIn("#488", out)
        self.assertNotIn("#464,", out)
        code, out = self.check(FakeRunner(prs, released={"a" * 40, "b" * 40}), released=True)
        self.assertEqual(code, 0, out)

    def test_backend_production_is_the_commit_cookbook_main_pins(self):
        prs = [pr(464, "feat(feedback): API [KAN-356]", "a" * 40)]
        runner = FakeRunner(prs, released={"a" * 40})
        code, _ = self.check(runner, released=True)
        self.assertEqual(code, 0)
        git = [(c[1:], cwd) for c, cwd in runner.calls if c[0] == "git"]
        self.assertIn((["rev-parse", "origin/main:Backend"], "/repo"), git)
        self.assertIn((["merge-base", "--is-ancestor", "a" * 40, PROD], "/repo/Backend"), git)

    def test_cookbook_production_is_origin_main(self):
        prs = [pr(3810, "feat(feedback): cookbook half [KAN-356]", "c" * 40)]
        runner = FakeRunner(prs, released={"c" * 40})
        code, _ = self.check(runner, repo="cookbook", released=True)
        self.assertEqual(code, 0)
        git = [(c[1:], cwd) for c, cwd in runner.calls if c[0] == "git"]
        self.assertIn((["rev-parse", "origin/main"], "/repo"), git)
        self.assertIn((["merge-base", "--is-ancestor", "c" * 40, PROD], "/repo"), git)

    def test_a_shallow_clone_is_unshallowed_before_the_ancestor_test(self):
        prs = [pr(3810, "feat(feedback): cookbook half [KAN-356]", "c" * 40)]
        runner = FakeRunner(prs, released={"c" * 40}, shallow="true")
        self.check(runner, repo="cookbook", released=True)
        fetches = [c for c, _ in runner.calls if c[:2] == ["git", "fetch"]]
        self.assertEqual(fetches, [["git", "fetch", "-q", "--unshallow", "origin"]])

    def test_a_pr_without_a_merge_commit_is_not_released(self):
        prs = [{"number": 464, "title": "feat(feedback): API [KAN-356]", "mergeCommit": None}]
        code, out = self.check(FakeRunner(prs), released=True)
        self.assertEqual(code, 1)
        self.assertIn("#464", out)

    def test_a_gh_failure_is_an_error_not_a_finding(self):
        with self.assertRaises(artifact.ArtifactError):
            self.check(FakeRunner([], gh_exit=1))

    def test_main_rejects_a_key_that_is_not_a_jira_key(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code = artifact.main(["build-pr", "--repo", "backend", "--key", "KAN-356 OR 1"])
        self.assertEqual(code, 2)
        self.assertIn("not a Jira key", err.getvalue())


if __name__ == "__main__":
    unittest.main()
