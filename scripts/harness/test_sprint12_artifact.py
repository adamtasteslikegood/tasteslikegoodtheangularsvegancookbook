"""Tests for ``sprint12_artifact.py``: the build-PR check of the Sprint 12 plan.

gh and git are faked, so the tests need no network and no credentials. They pin
the three properties the old ``gh pr list --search`` check lacked: the key must
be in the title and exact, the PR must be build work into ``dev``, and
``--released`` must hold for every such PR against the newest release tag.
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
PROD = "f" * 40  # the Backend commit the release pins
TAGGED = "e" * 40  # the cookbook commit of the newest release tag
OLD = "d" * 40
MAIN = "+refs/heads/main:refs/remotes/origin/main"
DEV = "+refs/heads/dev:refs/remotes/origin/dev"
# An annotated tag lists twice: the tag object, then the peeled commit.
TAGS = "\n".join(
    [
        "%s\trefs/tags/v0.7.4" % OLD,
        "%s\trefs/tags/v0.7.5" % ("9" * 40),
        "%s\trefs/tags/v0.7.5^{}" % TAGGED,
        "%s\trefs/tags/v0.7.10-rc.1" % ("8" * 40),
        "%s\trefs/tags/v0.4.5+0ff0e4e" % ("7" * 40),
    ]
)


def pr(number, title, sha=None):
    return {
        "number": number,
        "title": title,
        "mergeCommit": {"oid": sha or ("%040x" % number)},
    }


class FakeRunner:
    """Answers gh and git the way a checkout would."""

    def __init__(
        self,
        prs,
        released=(),
        shallow="false",
        gh_exit=0,
        pinned=PROD,
        tags=TAGS,
        tag_on_main=True,
        files=None,
    ):
        self.prs = prs
        self.released = set(released)
        self.shallow = shallow
        self.gh_exit = gh_exit
        self.pinned = pinned
        self.tags = tags
        self.tag_on_main = tag_on_main
        self.files = files or {}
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
        if args[0] == "ls-remote":
            return 0, self.tags
        if args[0] == "show":
            text = self.files.get(args[1])
            return (1, "") if text is None else (0, text)
        if args[:1] == ["rev-parse"]:
            return 0, self.pinned
        if args[0] == "cat-file":
            return 0, ""
        if args[:2] == ["merge-base", "--is-ancestor"]:
            if args[3] == "origin/main":
                return (0 if self.tag_on_main else 1), ""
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
            repo,
            "KAN-356",
            released=released,
            runner=runner,
            root=Path("/repo"),
            out=lines.append,
        )
        return code, "\n".join(lines)

    def test_the_plan_pr_and_the_pin_pr_do_not_stand_in_for_the_work(self):
        # What the fuzzy search accepted on 2026-12-06 for S18 and S19.
        runner = FakeRunner(
            [
                pr(3765, "chore(harness): Sprint 12 amendments [KAN-356]"),
                pr(3811, "chore(backend): pin Backend dev 0573048 [KAN-356]"),
                pr(465, "feat(public): brand author name [KAN-434]"),
            ]
        )
        code, out = self.check(runner)
        self.assertEqual(code, 1)
        self.assertIn("no merged build PR", out)

    def test_asks_gh_for_merged_prs_into_dev_by_title(self):
        runner = FakeRunner([pr(464, "feat(feedback): Phase 1 API [KAN-356]")])
        code, out = self.check(runner)
        self.assertEqual(code, 0, out)
        gh = runner.calls[0][0]
        self.assertEqual(gh[:5], ["gh", "pr", "list", "-R", BACKEND])
        for flag, value in (
            ("--state", "merged"),
            ("--base", "dev"),
            ("--search", "KAN-356 in:title"),
        ):
            self.assertEqual(gh[gh.index(flag) + 1], value)
        # No git call without --released.
        self.assertEqual(len(runner.calls), 1)

    def test_a_build_pr_past_the_first_hundred_rows_still_counts(self):
        # The search is loose, so many PRs can match before the title filter
        # runs. An unreleased build PR at row 150 must still fail --released,
        # even though an earlier build PR is in the release.
        noise = [
            pr(n, "chore(harness): mentions KAN-356 in passing")
            for n in range(1000, 1148)
        ]
        prs = (
            [pr(464, "feat(feedback): API [KAN-356]", "a" * 40)]
            + noise
            + [pr(2000, "fix(feedback): late fix [KAN-356]", "b" * 40)]
        )
        self.assertEqual(len(prs), 150)
        runner = FakeRunner(prs, released={"a" * 40})
        code, out = self.check(runner, released=True)
        self.assertEqual(code, 1)
        self.assertIn("#2000", out)
        gh = runner.calls[0][0]
        self.assertEqual(gh[gh.index("--limit") + 1], str(artifact.SEARCH_LIMIT))
        self.assertGreater(artifact.SEARCH_LIMIT, 100)

    def test_a_list_that_reaches_the_limit_is_an_error_not_an_answer(self):
        # gh cannot return more, so a full list may be cut short: fail closed.
        full = [pr(464, "feat(feedback): API [KAN-356]", "a" * 40)] + [
            pr(n, "chore: noise KAN-356")
            for n in range(5000, 5000 + artifact.SEARCH_LIMIT - 1)
        ]
        self.assertEqual(len(full), artifact.SEARCH_LIMIT)
        with self.assertRaises(artifact.ArtifactError):
            self.check(FakeRunner(full, released={"a" * 40}), released=True)
        with self.assertRaises(artifact.ArtifactError):
            self.check(FakeRunner(full))
        code, _ = self.check(FakeRunner(full[:-1], released={"a" * 40}), released=True)
        self.assertEqual(code, 0)

    def test_released_needs_every_build_pr_in_the_release(self):
        prs = [
            pr(464, "feat(feedback): API [KAN-356]", "a" * 40),
            pr(488, "fix(feedback): layout [KAN-356]", "b" * 40),
        ]
        code, out = self.check(FakeRunner(prs, released={"a" * 40}), released=True)
        self.assertEqual(code, 1)
        self.assertIn("#488", out)
        self.assertNotIn("#464,", out)
        self.assertIn("not in release v0.7.5", out)
        code, out = self.check(
            FakeRunner(prs, released={"a" * 40, "b" * 40}), released=True
        )
        self.assertEqual(code, 0, out)
        self.assertIn("in release v0.7.5", out)

    def test_the_release_is_the_highest_plain_version_tag_on_origin(self):
        # Read from the remote, peeled to the commit, compared as numbers.
        # v0.7.10-rc.1 and v0.4.5+0ff0e4e are not release tags: the deploy
        # trigger matches ^v[0-9]+\.[0-9]+\.[0-9]+$ only (RUNBOOK step 7).
        runner = FakeRunner([])
        self.assertEqual(
            artifact.latest_release(runner, Path("/repo")), ("v0.7.5", TAGGED)
        )
        self.assertEqual(
            runner.calls[0][0], ["git", "ls-remote", "--tags", "origin", "v*"]
        )
        numeric = FakeRunner(
            [], tags="%s\trefs/tags/v0.9.0\n%s\trefs/tags/v0.10.0" % (OLD, TAGGED)
        )
        self.assertEqual(
            artifact.latest_release(numeric, Path("/repo")), ("v0.10.0", TAGGED)
        )
        with self.assertRaises(artifact.ArtifactError):
            artifact.latest_release(FakeRunner([], tags=""), Path("/repo"))

    def test_main_without_a_new_tag_is_not_a_release(self):
        # A PR merged to main after the newest tag deployed nothing: main is
        # ahead of the tag, and only the tag push starts the deploy.
        prs = [pr(3810, "feat(feedback): cookbook half [KAN-356]", "c" * 40)]
        runner = FakeRunner(prs, released=set())
        code, out = self.check(runner, repo="cookbook", released=True)
        self.assertEqual(code, 1)
        git = [c[1:] for c, _ in runner.calls if c[0] == "git"]
        self.assertIn(["merge-base", "--is-ancestor", "c" * 40, TAGGED], git)
        self.assertNotIn(["merge-base", "--is-ancestor", "c" * 40, "origin/main"], git)

    def test_a_release_tag_that_is_not_on_main_is_an_error(self):
        prs = [pr(3810, "feat(feedback): cookbook half [KAN-356]", "c" * 40)]
        with self.assertRaises(artifact.ArtifactError):
            self.check(
                FakeRunner(prs, tag_on_main=False), repo="cookbook", released=True
            )

    def test_backend_release_is_the_commit_the_tagged_cookbook_pins(self):
        prs = [pr(464, "feat(feedback): API [KAN-356]", "a" * 40)]
        runner = FakeRunner(prs, released={"a" * 40})
        code, _ = self.check(runner, released=True)
        self.assertEqual(code, 0)
        git = [(c[1:], cwd) for c, cwd in runner.calls if c[0] == "git"]
        self.assertIn((["rev-parse", "%s:Backend" % TAGGED], "/repo"), git)
        self.assertIn(
            (["merge-base", "--is-ancestor", "a" * 40, PROD], "/repo/Backend"), git
        )

    def test_cookbook_release_is_the_tagged_commit(self):
        prs = [pr(3810, "feat(feedback): cookbook half [KAN-356]", "c" * 40)]
        runner = FakeRunner(prs, released={"c" * 40})
        code, _ = self.check(runner, repo="cookbook", released=True)
        self.assertEqual(code, 0)
        git = [(c[1:], cwd) for c, cwd in runner.calls if c[0] == "git"]
        self.assertIn((["merge-base", "--is-ancestor", "c" * 40, TAGGED], "/repo"), git)

    def test_fetches_name_their_refs_and_unshallow_a_shallow_clone(self):
        # A bare `git fetch origin` follows the checkout's refspec; a
        # single-branch clone of dev would never get origin/main.
        prs = [pr(464, "feat(feedback): API [KAN-356]", "a" * 40)]
        runner = FakeRunner(prs, released={"a" * 40})
        self.check(runner, released=True)
        fetches = [(c, cwd) for c, cwd in runner.calls if c[:2] == ["git", "fetch"]]
        self.assertEqual(
            fetches,
            [
                (["git", "fetch", "-q", "origin", MAIN], "/repo"),
                (["git", "fetch", "-q", "origin", MAIN, DEV], "/repo/Backend"),
            ],
        )
        shallow = FakeRunner(prs, released={"a" * 40}, shallow="true")
        self.check(shallow, released=True)
        fetches = [c for c, _ in shallow.calls if c[:2] == ["git", "fetch"]]
        self.assertEqual(
            fetches,
            [
                ["git", "fetch", "-q", "--unshallow", "origin", MAIN],
                ["git", "fetch", "-q", "--unshallow", "origin", MAIN, DEV],
            ],
        )

    def test_a_pr_without_a_merge_commit_is_not_released(self):
        prs = [
            {
                "number": 464,
                "title": "feat(feedback): API [KAN-356]",
                "mergeCommit": None,
            }
        ]
        code, out = self.check(FakeRunner(prs), released=True)
        self.assertEqual(code, 1)
        self.assertIn("#464", out)

    def test_a_gh_failure_is_an_error_not_a_finding(self):
        with self.assertRaises(artifact.ArtifactError):
            self.check(FakeRunner([], gh_exit=1))

    def test_main_rejects_a_key_that_is_not_a_jira_key(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code = artifact.main(
                ["build-pr", "--repo", "backend", "--key", "KAN-356 OR 1"]
            )
        self.assertEqual(code, 2)
        self.assertIn("not a Jira key", err.getvalue())


CLOUDBUILD = """\
      # BRAND_AUTHOR_USER_IDS=1 was the default; this comment is not a setting.
      - --set-env-vars=FLASK_ENV=production,GEMINI_IMAGE_MODEL=nano,GEMINI_STEP_IMAGE_MODEL=lite,BRAND_AUTHOR_USER_IDS=0
      - --set-secrets=DD_API_KEY=DD_API_KEY:latest,FEEDBACK_MODERATOR_EMAILS=FEEDBACK_MODERATOR_EMAILS:latest
      - --set-env-vars=FLASK_ENV=production,GEMINI_IMAGE_MODEL=nano,GEMINI_STEP_IMAGE_MODEL=lite
"""


class ReleaseConfigTests(unittest.TestCase):
    def test_every_setting_of_the_name_must_have_the_value(self):
        self.assertEqual(
            artifact.setting_problems(CLOUDBUILD, "BRAND_AUTHOR_USER_IDS", "0"), []
        )
        self.assertEqual(
            artifact.setting_problems(
                CLOUDBUILD,
                "FEEDBACK_MODERATOR_EMAILS",
                "FEEDBACK_MODERATOR_EMAILS:latest",
            ),
            [],
        )
        # One deploy target with another value fails the whole file.
        mixed = CLOUDBUILD + "      - --set-env-vars=BRAND_AUTHOR_USER_IDS=2\n"
        self.assertEqual(
            artifact.setting_problems(mixed, "BRAND_AUTHOR_USER_IDS", "0"),
            ["line 5 sets BRAND_AUTHOR_USER_IDS=2"],
        )
        # An empty value is a value, and it is not the required one.
        empty = "      - --set-env-vars=FEEDBACK_MODERATOR_EMAILS=,OTHER=1\n"
        self.assertEqual(
            artifact.setting_problems(empty, "FEEDBACK_MODERATOR_EMAILS", "x"),
            ["line 1 sets FEEDBACK_MODERATOR_EMAILS=(empty)"],
        )

    def test_a_comma_list_is_one_value(self):
        # BRAND_AUTHOR_USER_IDS is a list: 0,2 would turn the brand name on
        # for user 2 and must not read as 0.
        listed = "      - --set-env-vars=A=1,BRAND_AUTHOR_USER_IDS=0,2,OTHER=1\n"
        self.assertEqual(
            artifact.setting_problems(listed, "BRAND_AUTHOR_USER_IDS", "0"),
            ["line 1 sets BRAND_AUTHOR_USER_IDS=0,2"],
        )
        self.assertEqual(
            artifact.setting_problems(listed, "BRAND_AUTHOR_USER_IDS", "0,2"), []
        )
        single = "      - --set-env-vars=BRAND_AUTHOR_USER_IDS=0,OTHER=1\n"
        self.assertEqual(
            artifact.setting_problems(single, "BRAND_AUTHOR_USER_IDS", "0"), []
        )
        last = "      - --set-env-vars=OTHER=1,BRAND_AUTHOR_USER_IDS=0,\n"
        self.assertEqual(
            artifact.setting_problems(last, "BRAND_AUTHOR_USER_IDS", "0"),
            ["line 1 sets BRAND_AUTHOR_USER_IDS=0,"],
        )

    def test_an_absent_setting_and_a_commented_one_both_fail(self):
        # Absent is not off: Backend defaults BRAND_AUTHOR_USER_IDS to "1".
        self.assertEqual(
            artifact.setting_problems(
                "      - --set-env-vars=A=1\n", "BRAND_AUTHOR_USER_IDS", "0"
            ),
            ["BRAND_AUTHOR_USER_IDS is not set"],
        )
        self.assertEqual(
            artifact.setting_problems(
                "  # BRAND_AUTHOR_USER_IDS=0\n", "BRAND_AUTHOR_USER_IDS", "0"
            ),
            ["BRAND_AUTHOR_USER_IDS is not set"],
        )

    def test_a_longer_name_is_not_the_setting(self):
        # GEMINI_STEP_IMAGE_MODEL= must not be read as X_GEMINI_STEP_IMAGE_MODEL=.
        text = "      - --set-env-vars=X_BRAND_AUTHOR_USER_IDS=0\n"
        self.assertEqual(
            artifact.setting_problems(text, "BRAND_AUTHOR_USER_IDS", "0"),
            ["BRAND_AUTHOR_USER_IDS is not set"],
        )

    def test_inline_yaml_comment_cannot_supply_a_setting_or_anchor(self):
        comment = "      - --set-env-vars=A=1 # BRAND_AUTHOR_USER_IDS=0"
        self.assertEqual(
            artifact.setting_problems(comment, "BRAND_AUTHOR_USER_IDS", "0"),
            ["BRAND_AUTHOR_USER_IDS is not set"],
        )
        quoted = '      - "--set-env-vars=NOTE=hello # world,BRAND_AUTHOR_USER_IDS=0" # BRAND_AUTHOR_USER_IDS=2'
        self.assertEqual(
            artifact.setting_problems(quoted, "BRAND_AUTHOR_USER_IDS", "0"), []
        )
        self.assertIn(
            "no line has IMAGE_MODEL=",
            artifact.setting_problems(
                "      - --set-env-vars=STEP_MODEL=lite # IMAGE_MODEL=x",
                "STEP_MODEL",
                "lite",
                on_lines_with="IMAGE_MODEL=",
            ),
        )

    def test_release_setting_must_be_on_the_named_step_and_flag(self):
        template = """\
substitutions:
  _EXAMPLE: BRAND_AUTHOR_USER_IDS=0
steps:
  - name: gcloud
    id: Worker
    args:
      - --set-env-vars=BRAND_AUTHOR_USER_IDS=0
      - --set-secrets=FEEDBACK_MODERATOR_EMAILS=FEEDBACK_MODERATOR_EMAILS:latest
  - name: gcloud
    id: 'Deploy Flask Backend'
    args:
      - run
      - deploy
      - $_FLASK_SERVICE
      - --set-env-vars={env}
      - --set-secrets={secrets}
"""
        for env, secrets, expect in (
            ("OTHER=1", "OTHER=example:latest", (1, 1)),
            ("BRAND_AUTHOR_USER_IDS=0", "OTHER=example:latest", (0, 1)),
            (
                "BRAND_AUTHOR_USER_IDS=0",
                "FEEDBACK_MODERATOR_EMAILS=FEEDBACK_MODERATOR_EMAILS:latest",
                (0, 0),
            ),
        ):
            with self.subTest(env=env, secrets=secrets):
                runner = FakeRunner(
                    [],
                    files={
                        f"{TAGGED}:cloudbuild.yaml": template.format(
                            env=env, secrets=secrets
                        )
                    },
                )
                for (name, value, flag), code in zip(
                    (
                        ("BRAND_AUTHOR_USER_IDS", "0", "set-env-vars"),
                        (
                            "FEEDBACK_MODERATOR_EMAILS",
                            "FEEDBACK_MODERATOR_EMAILS:latest",
                            "set-secrets",
                        ),
                    ),
                    expect,
                ):
                    self.assertEqual(
                        artifact.release_config(
                            "cloudbuild.yaml",
                            name,
                            value,
                            runner=runner,
                            root=Path("/repo"),
                            out=lambda _: None,
                            step_id="Deploy Flask Backend",
                            flag=flag,
                        ),
                        code,
                    )

    def test_on_lines_with_requires_the_setting_on_every_such_line(self):
        ok = artifact.setting_problems(
            CLOUDBUILD,
            "GEMINI_STEP_IMAGE_MODEL",
            "lite",
            on_lines_with="GEMINI_IMAGE_MODEL=",
        )
        self.assertEqual(ok, [])
        one_target_missing = (
            CLOUDBUILD + "      - --set-env-vars=GEMINI_IMAGE_MODEL=nano\n"
        )
        self.assertEqual(
            artifact.setting_problems(
                one_target_missing,
                "GEMINI_STEP_IMAGE_MODEL",
                "lite",
                on_lines_with="GEMINI_IMAGE_MODEL=",
            ),
            ["line 5 has GEMINI_IMAGE_MODEL= but does not set GEMINI_STEP_IMAGE_MODEL"],
        )
        self.assertIn(
            "no line has NOPE=",
            artifact.setting_problems(
                CLOUDBUILD, "BRAND_AUTHOR_USER_IDS", "0", on_lines_with="NOPE="
            ),
        )

    def test_reads_the_file_at_the_release_tag_not_the_working_tree(self):
        runner = FakeRunner([], files={"%s:cloudbuild.yaml" % TAGGED: CLOUDBUILD})
        lines = []
        code = artifact.release_config(
            "cloudbuild.yaml",
            "BRAND_AUTHOR_USER_IDS",
            "0",
            runner=runner,
            root=Path("/repo"),
            out=lines.append,
        )
        self.assertEqual(code, 0, lines)
        self.assertIn("release v0.7.5", lines[0])
        code = artifact.release_config(
            "cloudbuild.yaml",
            "BRAND_AUTHOR_USER_IDS",
            "2",
            runner=runner,
            root=Path("/repo"),
            out=lines.append,
        )
        self.assertEqual(code, 1)
        with self.assertRaises(artifact.ArtifactError):
            artifact.release_config(
                "missing.yaml",
                "A",
                "1",
                runner=runner,
                root=Path("/repo"),
                out=lines.append,
            )

    def test_main_rejects_a_name_that_is_not_a_setting_name(self):
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code = artifact.main(
                [
                    "release-config",
                    "--path",
                    "cloudbuild.yaml",
                    "--name",
                    "A=B",
                    "--value",
                    "1",
                ]
            )
        self.assertEqual(code, 2)
        self.assertIn("not a setting name", err.getvalue())


class StepImageDefaultTests(unittest.TestCase):
    def test_default_comes_from_the_backend_release_pin(self):
        value = "gemini-3.1-flash-lite-image"
        source = 'STEP_IMAGE_MODEL = os.getenv("GEMINI_STEP_IMAGE_MODEL") or %r\n'
        for fallback, expected in (
            (value, 0),
            (f"{value}-preview", 1),
            ("gemini-2.5-flash-image", 1),
        ):
            with self.subTest(fallback=fallback):
                runner = FakeRunner([], files={f"{PROD}:config.py": source % fallback})
                self.assertEqual(
                    artifact.step_image_default(
                        value, runner=runner, root=Path("/repo"), out=lambda _: None
                    ),
                    expected,
                )
                self.assertIn(
                    (["git", "show", f"{PROD}:config.py"], "/repo/Backend"),
                    runner.calls,
                )


if __name__ == "__main__":
    unittest.main()
