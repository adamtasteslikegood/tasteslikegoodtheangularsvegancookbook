import os
import pathlib
import pty
import shutil
import subprocess
import tempfile
import unittest


SCRIPTS = pathlib.Path(__file__).resolve().parent


def run(*args, cwd, env=None):
    return subprocess.run(args, cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()


class ReleaseGateTest(unittest.TestCase):
    def test_local_pin_rejected_and_landed_pin_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            backend = root / "backend"
            backend.mkdir()
            run("git", "init", "-b", "main", cwd=backend)
            (backend / "file").write_text("old")
            run("git", "add", ".", cwd=backend)
            run("git", "commit", "-m", "old", cwd=backend)
            old = run("git", "rev-parse", "HEAD", cwd=backend)
            (backend / "file").write_text("new")
            run("git", "commit", "-am", "new", cwd=backend)
            new = run("git", "rev-parse", "HEAD", cwd=backend)
            run("git", "branch", "dev", cwd=backend)

            repo = root / "repo"
            repo.mkdir()
            run("git", "init", "-b", "main", cwd=repo)
            env = {**os.environ, "GIT_ALLOW_PROTOCOL": "file"}
            run("git", "submodule", "add", str(backend), "Backend", cwd=repo, env=env)
            run("git", "-C", "Backend", "checkout", old, cwd=repo)
            (repo / "package.json").write_text('{"version":"1.0.0"}\n')
            (repo / "CHANGELOG.md").write_text(f"## [1.0.0]\n\nBackend {new[:12]}\n")
            scripts = repo / "scripts" / "release"
            scripts.mkdir(parents=True)
            for name in ("train-run.sh", "train-verify.sh"):
                shutil.copy(SCRIPTS / name, scripts / name)
            (scripts / "alembic-heads.sh").write_text("#!/bin/sh\necho 1\n")
            (scripts / "alembic-heads.sh").chmod(0o755)
            run("git", "add", ".", cwd=repo)
            run("git", "commit", "-m", "base", cwd=repo)
            run("git", "checkout", "-b", "dev", cwd=repo)
            run("git", "commit", "--allow-empty", "-m", "pending", cwd=repo)
            remote = root / "remote.git"
            run("git", "clone", "--bare", str(repo), str(remote), cwd=root)
            run("git", "remote", "add", "origin", str(remote), cwd=repo)
            run("git", "fetch", "origin", cwd=repo)
            run("git", "-C", "Backend", "fetch", "origin", cwd=repo, env=env)
            run("git", "-C", "Backend", "checkout", new, cwd=repo)
            run("git", "add", "Backend", cwd=repo)

            def driver():
                master, slave = pty.openpty()
                proc = subprocess.Popen(
                    ["bash", str(scripts / "train-run.sh")], cwd=repo,
                    stdin=slave, stdout=slave, stderr=slave, env=env,
                )
                os.close(slave)
                os.write(master, b"RELEASE\n")
                output = b""
                while True:
                    try:
                        chunk = os.read(master, 65536)
                    except OSError:
                        break
                    if not chunk:
                        break
                    output += chunk
                os.close(master)
                proc.wait(timeout=30)
                return proc.returncode, output.decode(errors="replace")

            rc, output = driver()
            self.assertNotEqual(rc, 0, output)
            self.assertIn("checkout and Backend must be clean", output)
            result = subprocess.run(
                ["bash", str(scripts / "train-verify.sh"), "--for-release", "--no-fetch"],
                cwd=repo, env=env, capture_output=True, text=True,
            )
            self.assertNotEqual(result.returncode, 0, result.stdout)
            self.assertIn("submodule pointer", result.stdout)

            run("git", "commit", "-m", "pin", cwd=repo)
            run("git", "push", "origin", "dev", cwd=repo)
            fakebin = root / "bin"
            fakebin.mkdir()
            gh = fakebin / "gh"
            gh.write_text(
                '#!/bin/sh\n'
                'if [ "$1 $2" = "pr view" ]; then\n'
                '  [ "$3" = "https://example.test/pr/1" ] || exit 1\n'
                '  if [ -f "$TEST_MISMATCH" ]; then echo wrong; else git rev-parse origin/dev; fi\n'
                'elif [ "$1 $2" = "pr create" ]; then echo https://example.test/pr/1\n'
                'elif [ "$1 $2" = "pr comment" ]; then printf "%s\\n" "$*" > "$TEST_COMMENT"\n'
                'else exit 1; fi\n'
            )
            gh.chmod(0o755)
            env["PATH"] = str(fakebin) + os.pathsep + env["PATH"]
            env["TEST_MISMATCH"] = str(root / "mismatch")
            env["TEST_COMMENT"] = str(root / "comment")
            rc, output = driver()
            self.assertEqual(rc, 0, output)
            self.assertIn("https://example.test/pr/1", output)
            self.assertIn("tag v1.0.0: not-tagged)", output)
            pathlib.Path(env["TEST_MISMATCH"]).touch()
            rc, output = driver()
            self.assertNotEqual(rc, 0, output)
            self.assertIn("do not merge", output)
            self.assertIn("Do not merge", pathlib.Path(env["TEST_COMMENT"]).read_text())


if __name__ == "__main__":
    unittest.main()
