"""Tests for the Sprint 12 PM driver and its plan file.

The driver mechanics (WIP <= 3, soak/resume, requires_done, carried_to) live in
``sprint10_driver.py`` and are covered by ``test_sprint10_driver.py``. This file
checks that the Sprint 12 wrapper points at the Sprint 12 plan and state dir,
and that ``SPRINT_12_HARNESS_PLAN.json`` stays in lockstep with
``sprint12_hard_gate.py`` and ``plan_qa.py --strict``.
"""

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO / ".claude" / "skills" / "harness-qa-loop"))
import plan_qa  # noqa: E402
import sprint12_artifact as artifact  # noqa: E402
import sprint10_driver as base_driver  # noqa: E402
import sprint12_driver as driver  # noqa: E402
import sprint12_hard_gate as hard_gate  # noqa: E402


class FakeControllerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state_dir = Path(self.tmp.name) / "state"
        self.fake = Path(self.tmp.name) / "fake_controller.py"
        self.fake.write_text(
            "import json, pathlib, sys\n"
            "args = sys.argv[1:]\n"
            "plan = pathlib.Path(args[args.index('--plan') + 1])\n"
            "state = pathlib.Path(args[args.index('--state') + 1])\n"
            "data = json.loads(plan.read_text())\n"
            "assert len(data['tasks']) == 1\n"
            "t = dict(data['tasks'][0], status='pending', attempts=0)\n"
            "state.write_text(json.dumps({\n"
            "    'iteration': 0,\n"
            "    'max_loop_iterations': data['loop']['max_loop_iterations'],\n"
            "    'tasks': [t],\n"
            "}))\n"
        )
        self.patcher = patch.object(base_driver, "CONTROLLER", str(self.fake))
        self.patcher.start()

    def tearDown(self):
        hard_gate.reset_state()
        self.patcher.stop()
        self.tmp.cleanup()

    def run_driver(self, *args):
        out = io.StringIO()
        with (
            contextlib.redirect_stdout(out),
            contextlib.redirect_stderr(out),
        ):
            rc = driver.main(["--state-dir", str(self.state_dir), *args])
        return rc, out.getvalue()

    def test_wrapper_uses_sprint_12_plan_and_state_name(self):
        self.assertEqual(driver.STATE_NAME, "sprint12")
        self.assertEqual(driver.PLAN.name, "SPRINT_12_HARNESS_PLAN.json")
        rc, out = self.run_driver("status")
        self.assertEqual(rc, 0, out)
        self.assertIn("T0", out)
        self.assertIn("T18", out)

    def test_t0_starts_first_and_t1_waits_for_t0_and_t2(self):
        rc, out = self.run_driver("start", "T1")
        self.assertEqual(rc, base_driver.REFUSED)
        self.assertIn("T0", out)
        self.assertIn("T2", out)

        rc, out = self.run_driver("start", "T0")
        self.assertEqual(rc, 0, out)

    def test_status_flag_alias(self):
        rc, out = self.run_driver("--status")
        self.assertEqual(rc, 0, out)
        self.assertIn("T0", out)

    def test_check_spillover_and_verify_process_lane_flags(self):
        class FakeJira:
            def sprint_issues(self, sprint_id):
                self.last_sprint_id = sprint_id
                return [
                    {
                        "key": "KAN-306",
                        "fields": {
                            "summary": "Carried Sprint 11 bug",
                            "status": {
                                "name": "In Progress",
                                "statusCategory": {"key": "indeterminate"},
                            },
                        },
                    },
                    {
                        "key": "KAN-345",
                        "fields": {
                            "summary": "Closed Sprint 11 item",
                            "status": {
                                "name": "Done",
                                "statusCategory": {"key": "done"},
                            },
                        },
                    },
                ]

            def issue(self, key, fields=None):
                return {
                    "key": key,
                    "fields": {
                        "summary": f"Summary {key}",
                        "status": {
                            "name": "Done",
                            "statusCategory": {"key": "done", "name": "Done"},
                        },
                    },
                }

        with patch.object(hard_gate, "Jira", return_value=FakeJira()):
            rc, out = self.run_driver("--check-spillover", "--json")
            self.assertEqual(rc, 0, out)
            payload = json.loads(out)
            self.assertEqual(payload["spillover_count"], 1)
            self.assertEqual(payload["group_d_swaps"][0]["carried_in"], "KAN-306")
            self.assertEqual(payload["group_d_swaps"][0]["deferred_si"], "S16")

            rc2, out2 = self.run_driver("--verify-process-lane")
            self.assertEqual(rc2, 0, out2)
            self.assertIn("SCOPED CHECK PASSED", out2)

    def test_forward_cutover_flags_handles_equals_form(self):
        # argparse accepts both "--opt value" and "--opt=value"; the forwarder
        # must relay both or an operator who types the equals form silently
        # runs the hard gate with the default cap=3.
        args = [
            "--day1-cutover",
            "--max-spillover=4",
            '--override-spillover-reason=KAN-306 stuck',
        ]
        hg_args = driver._forward_cutover_flags(args, "--day1-cutover")
        self.assertIn("--max-spillover=4", hg_args)
        self.assertIn("--override-spillover-reason=KAN-306 stuck", hg_args)

    def test_forward_cutover_flags_keeps_a_value_less_flag_so_the_hard_gate_rejects_it(self):
        # A bare "--max-spillover" used to vanish from the forwarded call and
        # the hard gate ran with the default cap. Forward it and let argparse
        # name the problem.
        hg_args = driver._forward_cutover_flags(
            ["--day1-cutover", "--max-spillover"], "--day1-cutover"
        )
        self.assertEqual(hg_args[-1], "--max-spillover")
        err = io.StringIO()
        with patch.object(hard_gate, "Jira"), contextlib.redirect_stderr(
            err
        ), self.assertRaises(SystemExit) as cm:
            hard_gate.main(hg_args)
        self.assertEqual(cm.exception.code, 2)
        self.assertIn("--max-spillover", err.getvalue())

    def test_compile_plan_ignores_in_memory_scope_when_the_map_file_is_gone(self):
        # sprint12_rcp_map.json is the durable scope state. If an operator
        # wipes it, stale in-process SWAPS / DROPPABLE_SIS must not keep
        # marking T9 carried or wiring KAN-306 into T18. (S9 / T9 is the
        # example because the 2026-12-06 re-plan keeps it; the plan itself
        # now marks the rolled SIs, S16 among them, ``carried_to``.)
        missing = Path(self.tmp.name) / "gone.json"
        try:
            hard_gate.DROPPABLE_SIS.add("S9")
            hard_gate.SWAPS.append(
                {
                    "si": "CARRY-KAN-306",
                    "carried_in": "KAN-306",
                    "acceptance_rcp": "RCP-499",
                    "deferred_si": "S9",
                    "deferred_kan": "KAN-435",
                }
            )
            compiled = driver.compile_plan(driver.PLAN, map_path=missing)
        finally:
            hard_gate.reset_state()
        by_id = {t["id"]: t for t in compiled["tasks"]}
        self.assertFalse(by_id["T9"].get("carried_to"))
        self.assertIn("T9", by_id["T18"]["depends_on"])
        self.assertNotIn("KAN-306", by_id["T18"]["jira"])

    def test_day1_cutover_dry_run_flag_forwards_to_hard_gate(self):
        class FakeCutoverJira:
            def sprints(self, board_id):
                return [
                    {"id": 121, "name": "Sprint 11", "state": "active"},
                    {"id": 122, "name": "Sprint 12", "state": "future"},
                ]

            def sprint_issues(self, sprint_id):
                return []

        with patch.object(hard_gate, "Jira", return_value=FakeCutoverJira()):
            rc, out = self.run_driver("--day1-cutover", "--dry-run", "--json")
            self.assertEqual(rc, 0, out)
            payload = json.loads(out)
            self.assertTrue(payload["dry_run"])
            self.assertEqual(payload["spillover_count"], 0)

    def test_dropped_scope_in_rcp_map_marks_task_carried_and_unblocks_close_task(self):
        # Regression for Thread 2: when Day-1 spillover drops S16 (task T16) in
        # sprint12_rcp_map.json, the Sprint 12 driver must mark T16 carried_to,
        # refuse `start T16`, strip T16 from T18.depends_on so T18 can start
        # when all remaining tasks are done, and wire carried-in swap items into
        # T18's verification.
        map_path = Path(self.tmp.name) / "sprint12_rcp_map.json"
        map_path.write_text(
            json.dumps(
                {
                    "acceptance": {si: f"RCP-{400 + i}" for i, si in enumerate(sorted(hard_gate.BASE_ACCEPTANCE))},
                    "dropped_sis": ["S16"],
                    "swaps": [
                        {
                            "si": "CARRY-KAN-306",
                            "carried_in": "KAN-306",
                            "carried_summary": "Carried Sprint 11 bug",
                            "acceptance_rcp": "RCP-499",
                            "deferred_si": "S16",
                            "deferred_kan": ["KAN-425"],
                        }
                    ],
                }
            )
        )
        with patch.object(hard_gate, "RCP_MAP_PATH", map_path):
            # Mark every non-dropped task except T18 as done in state_dir.
            raw_plan = json.loads(driver.PLAN.read_text())
            self.state_dir.mkdir(parents=True, exist_ok=True)
            for t in raw_plan["tasks"]:
                if t["id"] in ("T16", "T18"):
                    continue
                (self.state_dir / f"{t['id']}.state.json").write_text(
                    json.dumps(
                        {
                            "iteration": 1,
                            "max_loop_iterations": 8,
                            "tasks": [dict(t, status="verified", attempts=1)],
                        }
                    )
                )

            # `start T16` is refused because S16 was dropped via spillover swap.
            rc_t16, out_t16 = self.run_driver("start", "T16")
            self.assertEqual(rc_t16, base_driver.REFUSED, out_t16)
            self.assertIn("carried out of Sprint 12", out_t16)

            # `start T18 --dry-run` succeeds even though T16 was never run.
            rc_t18, out_t18 = self.run_driver("start", "T18", "--dry-run")
            self.assertEqual(rc_t18, 0, out_t18)

            # Compiled plan wires carried-in KAN-306 + RCP-499 into T18 and
            # resolves placeholder keys.
            compiled = driver.compile_plan(driver.PLAN, map_path=map_path)
            by_id = {t["id"]: t for t in compiled["tasks"]}
            self.assertNotIn("T16", by_id["T18"]["depends_on"])
            self.assertTrue(by_id["T16"].get("carried_to"))
            self.assertIn("KAN-306", by_id["T18"]["jira"])
            self.assertIn("RCP-499", by_id["T18"]["jira"])
            t18_cmds = " ".join(c["cmd"] for c in by_id["T18"]["verification"])
            self.assertIn("KAN-306", t18_cmds)
            self.assertIn("RCP-499", t18_cmds)


class Sprint12PlanIntegrityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.plan = json.loads(driver.PLAN.read_text())

    def test_sprint_12_plan_matches_sprint_12_hard_gate(self):
        self.assertEqual(self.plan["jira"]["sprint"], "Sprint 12")
        self.assertEqual(self.plan["jira"]["sprint_id"], 122)
        self.assertEqual(self.plan["jira"]["epic"], "RCP-119")
        self.assertIn("sprint12_hard_gate.py", self.plan["hard_gate"]["cmd"])
        self.assertIn(
            "sprint12_hard_gate.py --charter",
            self.plan["hard_gate"]["charter_cmd"],
        )

        # Every SI in the hard gate must have a task in the plan with the exact
        # same execution + acceptance keys.
        by_si = {t["si"]: t for t in self.plan["tasks"]}
        plan_sis = set(by_si) - {"process", "close"}
        self.assertEqual(plan_sis, set(hard_gate.SI_EXECUTION))
        for si, exec_keys in hard_gate.SI_EXECUTION.items():
            with self.subTest(si=si):
                t = by_si[si]
                expected = set(exec_keys) | {hard_gate.ACCEPTANCE[si]}
                self.assertEqual(set(t["jira"]), expected)

    def test_every_task_passes_plan_qa_strict(self):
        res = plan_qa.qa(self.plan)
        self.assertEqual(res["blockers"], [])
        self.assertEqual(res["warnings"], [])

    def test_no_two_tasks_share_a_non_manual_verification_command(self):
        # Prevents copy-paste verification where T_b passes because T_a's check
        # already holds. Shared gates (like check_sprint_lane.sh in T0 and T18)
        # must be explicitly marked `"shared_gate": true` in the plan.
        seen = {}
        for t in self.plan["tasks"]:
            for c in t["verification"]:
                cmd = c["cmd"]
                if cmd.startswith("MANUAL:") or c.get("shared_gate"):
                    continue
                self.assertNotIn(
                    cmd,
                    seen,
                    f"{t['id']} shares verification command with {seen.get(cmd)}: {cmd}",
                )
                seen[cmd] = t["id"]

    def test_close_task_waits_for_every_other_task(self):
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        close = by_id["T18"]
        self.assertEqual(close["si"], "close")
        others = {t["id"] for t in self.plan["tasks"] if t["id"] != "T18"}
        self.assertEqual(set(close["depends_on"]), others)

    def test_refactor_promotion_preserves_g4_c4_precondition(self):
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        task = by_id["T23"]
        contract = " ".join(
            [
                task["objective"],
                task["done_when"],
                *(check["cmd"] for check in task["verification"]),
            ]
        )
        self.assertIn("G4", contract)
        self.assertIn("#3776", contract)
        self.assertIn("C4", contract)
        self.assertIn("G4", hard_gate.SI_SUMMARIES["S21"])
        self.assertIn("C4", hard_gate.SI_SUMMARIES["S21"])

    def test_charter_runs_first_and_only_process_allows_workflow_edits(self):
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        self.assertEqual(by_id["T0"]["depends_on"], [])
        for tid, t in by_id.items():
            if tid != "T0":
                self.assertIn("T0", t["depends_on"], tid)
        for lane, rules in self.plan["lanes"].items():
            if lane == "Process":
                self.assertNotIn(".github/workflows/", rules["must_not_touch"])
            else:
                self.assertIn(
                    ".github/workflows/", rules["must_not_touch"], lane
                )

    def test_backend_tasks_prove_their_build_in_the_backend_repo(self):
        # Tasks that are purely Backend SIs must look for their build PR in
        # the Backend repo, through sprint12_artifact.py.
        backend_only_tasks = (
            "T2",
            "T3",
            "T6",
            "T7",
            "T9",
            "T11",
            "T12",
            "T16",
            "T20",
            "T21",
            "T22",
        )
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        for tid in backend_only_tasks:
            with self.subTest(tid=tid):
                cmds = [
                    c["cmd"]
                    for c in by_id[tid]["verification"]
                    if "sprint12_artifact.py build-pr" in c["cmd"]
                ]
                self.assertTrue(cmds, f"{tid} has no build-pr check")
                for cmd in cmds:
                    self.assertIn("--repo backend", cmd)
        self.assertEqual(
            artifact.REPOS,
            {
                "backend": self.plan["repo_scope"]["backend_repo"],
                "cookbook": self.plan["repo_scope"]["frontend_repo"],
            },
        )

    # --- re-plan of 2026-12-06 -------------------------------------------

    def _machine_checks(self):
        for t in self.plan["tasks"]:
            for c in t["verification"]:
                if c["kind"] != "manual-evidence":
                    yield t, c

    def test_no_check_is_a_fuzzy_pr_search(self):
        # `gh pr list --search KAN-n ... length >= 1` passed on 2026-12-06 for
        # 13 tasks with no build work: GitHub search matches bodies and
        # near-miss keys. A build PR is proven by sprint12_artifact.py only.
        for t, c in self._machine_checks():
            with self.subTest(tid=t["id"], cmd=c["cmd"]):
                self.assertNotIn("gh pr list", c["cmd"])
                self.assertNotIn("--search", c["cmd"])

    def test_every_board_check_requires_done(self):
        # Without --require-done the gate passes any status but To Do, and
        # creating a branch alone moves a row to In Progress.
        for t, c in self._machine_checks():
            if c["kind"] != "board":
                continue
            with self.subTest(tid=t["id"]):
                self.assertTrue(
                    "--require-done" in c["cmd"] or "--verify-process-lane" in c["cmd"],
                    c["cmd"],
                )

    def test_a_task_whose_done_when_says_production_checks_the_release(self):
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        for tid in ("T1", "T2", "T7", "T9", "T19", "T20", "T21", "T22"):
            with self.subTest(tid=tid):
                cmds = [c["cmd"] for c in by_id[tid]["verification"]]
                self.assertTrue(
                    any("build-pr" in c and "--released" in c for c in cmds), cmds
                )

    def test_the_feedback_release_is_checked_for_each_fix_that_ships_in_it(self):
        # S6 and S10 ship in the feedback release with S1, and five tasks
        # wait for all three. T1's release check covers only PRs titled
        # KAN-356, so each companion proves its own release: S6 in Backend,
        # S10 in both repositories it was built in.
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        build = "python3 scripts/harness/sprint12_artifact.py build-pr --repo %s --key %s --released"
        for tid, repo, key in (
            ("T6", "backend", "KAN-426"),
            ("T10", "backend", "KAN-421"),
            ("T10", "cookbook", "KAN-421"),
        ):
            with self.subTest(tid=tid, repo=repo):
                self.assertIn(
                    build % (repo, key),
                    [c["cmd"] for c in by_id[tid]["verification"]],
                )
        # No surviving task proves a build by "merged into dev" alone.
        for task in self.plan["tasks"]:
            if task.get("carried_to"):
                continue
            for check in task["verification"]:
                if "build-pr" in check["cmd"]:
                    self.assertIn("--released", check["cmd"], task["id"])

    def test_release_settings_are_read_at_the_release_tag(self):
        # What a release deploys with is checked in cloudbuild.yaml at the
        # release tag, by exact value: the moderator list and the switched-off
        # brand author for the feedback release (T1), and the chosen step
        # image model on every target that sets the image model (T20). A
        # count of matching lines, or a grep of the working tree, proves
        # neither the value nor the release.
        by_id = {t["id"]: t for t in self.plan["tasks"]}

        def cmds(task_id):
            return [c["cmd"] for c in by_id[task_id]["verification"]]

        for name, value in (
            ("FEEDBACK_MODERATOR_EMAILS", "FEEDBACK_MODERATOR_EMAILS:latest"),
            ("BRAND_AUTHOR_USER_IDS", "0"),
        ):
            self.assertIn(
                "python3 scripts/harness/sprint12_artifact.py release-config "
                "--path cloudbuild.yaml --name %s --value %s" % (name, value),
                cmds("T1"),
            )
        self.assertIn(
            "python3 scripts/harness/sprint12_artifact.py release-config "
            "--path cloudbuild.yaml --name GEMINI_STEP_IMAGE_MODEL "
            "--value gemini-3.1-flash-lite-image --on-lines-with GEMINI_IMAGE_MODEL=",
            cmds("T20"),
        )
        self.assertIn(
            "python3 scripts/harness/sprint12_artifact.py step-image-default "
            "--value gemini-3.1-flash-lite-image",
            cmds("T20"),
        )
        for task in self.plan["tasks"]:
            for check in task["verification"]:
                self.assertNotIn("git show origin/main:", check["cmd"], task["id"])

    def test_s9_proves_publish_time_and_the_backfill(self):
        # Adam, 2026-12-06: rich results on all published recipes, and added
        # when a recipe is published. One live URL proves neither.
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        checks = by_id["T9"]["verification"]
        self.assertIn(
            'cd Backend && uv run pytest -q -k "image_crops and publish"',
            [c["cmd"] for c in checks if c["kind"] == "artifact"],
        )
        manual = [c["cmd"] for c in checks if c["kind"] == "manual-evidence"]
        self.assertTrue(
            [
                c
                for c in manual
                if "Backfill report covering every published recipe" in c
            ]
        )

    def test_every_task_names_a_live_skill_by_a_path_that_is_not_one_machine_s(self):
        # The gstack `investigate` skill was retired upstream on 2026-11-07
        # with no replacement, and the plan named it by a path under one
        # person's home directory. A skill is named by its marketplace path.
        for task in self.plan["tasks"]:
            skill, path = task["skill"], task["skill_path"]
            self.assertNotEqual(skill, "investigate", task["id"])
            self.assertNotIn("gstack", path, task["id"])
            self.assertFalse(path.startswith(("/", "~")), "%s: %s" % (task["id"], path))
            self.assertNotIn("/home/", path, task["id"])
            self.assertTrue(
                path.endswith("/skills/%s/SKILL.md" % skill),
                "%s: %s" % (task["id"], path),
            )

    def test_skill_paths_resolve_in_the_marketplace_repository(self):
        source = self.plan["replan"]["skills_source"]
        self.assertRegex(source["repo"], r"^[\w.-]+/[\w.-]+$")
        self.assertRegex(source["commit"], r"^[0-9a-f]{40}$")
        root = os.environ.get("HARNESS_SKILLS_ROOT")
        if not root:
            self.assertNotEqual(os.environ.get("GITHUB_ACTIONS"), "true")
            self.skipTest("HARNESS_SKILLS_ROOT is not set")
        head = subprocess.check_output(
            ["git", "-C", root, "rev-parse", "HEAD"], text=True
        ).strip()
        self.assertEqual(head, source["commit"])
        for task in self.plan["tasks"]:
            skill_md = Path(root) / task["skill_path"]
            self.assertTrue(skill_md.is_file(), "%s: %s" % (task["id"], skill_md))
            head = skill_md.read_text(encoding="utf-8").split("---")[1]
            self.assertRegex(
                head, r'(?m)^name:\s*"?%s"?\s*$' % task["skill"], task["id"]
            )

    def test_s18_checks_the_backend_default_by_value(self):
        # A mention of GEMINI_STEP_IMAGE_MODEL in config.py proves nothing
        # about its default. The check evaluates config.STEP_IMAGE_MODEL with
        # the variable unset; run here against stand-in config modules, it
        # passes for the chosen model and fails for any other default.
        import shlex

        by_id = {t["id"]: t for t in self.plan["tasks"]}
        cmds = [c["cmd"] for c in by_id["T20"]["verification"]]
        self.assertFalse(
            [
                c
                for c in cmds
                if "grep -q GEMINI_STEP_IMAGE_MODEL Backend/config.py" in c
            ]
        )
        prefix = "cd Backend && env -u GEMINI_STEP_IMAGE_MODEL uv run python -c "
        check = [c for c in cmds if c.startswith(prefix)]
        self.assertEqual(len(check), 1, cmds)
        (snippet,) = shlex.split(check[0][len(prefix) :])

        def run_with_default(default):
            with tempfile.TemporaryDirectory() as tmp:
                Path(tmp, "config.py").write_text(
                    "import os\n"
                    'STEP_IMAGE_MODEL = os.getenv("GEMINI_STEP_IMAGE_MODEL") or %r\n'
                    % default,
                    encoding="utf-8",
                )
                env = {
                    k: v
                    for k, v in os.environ.items()
                    if k != "GEMINI_STEP_IMAGE_MODEL"
                }
                return subprocess.run(
                    [sys.executable, "-c", snippet],
                    cwd=tmp,
                    env=env,
                    capture_output=True,
                ).returncode

        self.assertEqual(run_with_default("gemini-3.1-flash-lite-image"), 0)
        self.assertNotEqual(run_with_default("gemini-3.1-flash-lite-image-preview"), 0)
        self.assertNotEqual(run_with_default("gemini-2.5-flash-image"), 0)

    def test_s7_proves_a_hub_lists_only_its_own_tag(self):
        # One-recipe and no-recipe tests pass for a hub that also lists
        # recipes carrying some other tag. The own_tag test closes that.
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        cmds = [
            c["cmd"] for c in by_id["T7"]["verification"] if c["kind"] == "artifact"
        ]
        for selector in (
            "tag_hub and one_recipe",
            "tag_hub and no_recipes",
            "tag_hub and own_tag",
        ):
            self.assertIn('cd Backend && uv run pytest -q -k "%s"' % selector, cmds)

    def test_feedback_first_is_the_only_order_the_task_dag_enforces(self):
        # Adam, 2026-12-06: feedback is the priority, so the rich-results
        # tasks and the tag-hub task wait for the feedback release (T1 with
        # T6 and T10). None of the five waits for another: `start` needs a
        # dependency verified, and verified means Done and in a release, so a
        # chain among them would allow one task per release. They are built
        # in parallel as stacked PRs that ship together; their order of work
        # is prose in the charter, not a gate.
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        five = ("T20", "T21", "T22", "T9", "T7")
        for task_id in five:
            deps = set(by_id[task_id]["depends_on"])
            self.assertEqual(deps, {"T0", "T23", "T1", "T6", "T10"}, task_id)
            self.assertFalse(deps & set(five), task_id)

    def test_refactor_task_no_longer_runs_the_structural_gate(self):
        # Adam, 2026-12-06: the refactor is done and the check is removed,
        # because the code has evolved since the promotion.
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        cmds = [c["cmd"] for c in by_id["T23"]["verification"]]
        self.assertFalse(
            [
                c
                for c in cmds
                if "refactor_hard_gate.py" in c and not c.startswith("MANUAL:")
            ]
        )
        self.assertTrue([c for c in cmds if "merge-base --is-ancestor" in c])
        ancestry = [c for c in cmds if "merge-base --is-ancestor" in c][0]
        self.assertIn("git rev-parse --is-shallow-repository", ancestry)
        self.assertIn("git -C Backend rev-parse --is-shallow-repository", ancestry)
        self.assertIn("git -C Backend fetch -q --unshallow origin", ancestry)
        board = [c for c in cmds if "--require-done" in c]
        self.assertEqual(len(board), 1)
        for key in ("KAN-479", "KAN-466", "KAN-467"):
            self.assertIn(key, board[0])

    def test_carried_tasks_are_exactly_the_dropped_sis_in_the_map(self):
        # The plan (driver) and the map (gate) must agree on what left the
        # sprint: a task carried only in the plan would still be gated, and an
        # SI dropped only in the map would still be startable by its text.
        scope = json.loads(hard_gate.RCP_MAP_PATH.read_text(encoding="utf-8"))
        carried = {t["si"] for t in self.plan["tasks"] if t.get("carried_to")}
        self.assertEqual(carried, set(scope.get("dropped_sis") or []))
        self.assertEqual(
            set(self.plan["replan"]["dropped"]) | set(self.plan["replan"]["rolled"]),
            carried,
        )
        self.assertEqual({"S3", "S4", "S8", "S11", "S12", "S15", "S16"}, carried)
        for si in (
            "charter",
            "S1",
            "S6",
            "S7",
            "S9",
            "S10",
            "S18",
            "S19",
            "S20",
            "S21",
            "close",
        ):
            self.assertNotIn(si, carried)

    def test_dropped_sis_leave_the_gate_and_must_leave_the_sprint(self):
        hard_gate.apply_rcp_map(hard_gate.RCP_MAP_PATH)
        try:
            for key in ("KAN-434", "KAN-277"):
                self.assertNotIn(key, hard_gate.REQUIRED)
                self.assertIn(key, hard_gate.DROPPABLE)
            self.assertLessEqual({"S3", "S15"}, hard_gate.DROPPABLE_SIS)
            self.assertIn("KAN-356", hard_gate.REQUIRED)
            for si, kan, rcp in (
                ("S5", "KAN-334", "RCP-135"),
                ("S13", "KAN-400", "RCP-176"),
                ("S14", "KAN-404", "RCP-177"),
            ):
                self.assertIn(kan, hard_gate.REQUIRED)
                self.assertEqual(hard_gate.ACCEPTANCE[si], rcp)
                self.assertNotIn(si, hard_gate.DROPPABLE_SIS)
        finally:
            hard_gate.reset_state()

    def test_restored_tasks_prove_their_own_release_and_behavior(self):
        by_id = {t["id"]: t for t in self.plan["tasks"]}
        contracts = (
            ("T5", "KAN-334", {"cookbook"}, {"publish-toggle-sync.test.ts"}),
            (
                "T13",
                "KAN-400",
                {"backend", "cookbook"},
                {"webmcp.test.ts", "tests/test_webmcp_public_pages.py"},
            ),
            ("T14", "KAN-404", {"cookbook"}, {"agent-tools-limits.test.ts"}),
        )
        for task_id, key, repos, cases in contracts:
            with self.subTest(task_id=task_id):
                task = by_id[task_id]
                self.assertFalse(task.get("carried_to"))
                self.assertEqual(set(task["depends_on"]), {"T0", "T23"})
                commands = {check["cmd"] for check in task["verification"]}
                self.assertEqual(
                    {cmd for cmd in commands if "build-pr" in cmd},
                    {
                        "python3 scripts/harness/sprint12_artifact.py build-pr "
                        f"--repo {repo} --key {key} --released"
                        for repo in repos
                    },
                )
                for case in cases:
                    self.assertTrue(any(cmd.endswith(f" {case}") for cmd in commands))

    def test_landed_cutover_is_read_only_and_not_preverified(self):
        tasks = {task["id"]: task for task in self.plan["tasks"]}
        t0 = tasks["T0"]
        self.assertFalse(t0.get("carried_to"))
        self.assertEqual(t0["status"], "pending")
        self.assertIn("verification only", t0["objective"])
        for check in t0["verification"]:
            self.assertNotIn("--bootstrap-charter", check["cmd"])
            self.assertNotIn("--day1-cutover", check["cmd"])


if __name__ == "__main__":
    unittest.main()
