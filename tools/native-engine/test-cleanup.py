#!/usr/bin/env python3
"""Unit tests for native-engine build/result pruning helpers."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("dependency_build", HERE / "build-dependency-probes.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)


class NativeEnginePruningTest(unittest.TestCase):
    def test_prune_dep_build_prefixes_preserves_destdir(self):
        with tempfile.TemporaryDirectory(prefix="orcaxr-prune-deps-") as tmp:
            deps = Path(tmp) / "deps"
            (deps / "dep_Boost-prefix/src").mkdir(parents=True)
            (deps / "dep_CGAL-prefix/build").mkdir(parents=True)
            (deps / "destdir/usr/local/lib").mkdir(parents=True)
            (deps / "destdir/usr/local/lib/libboost.a").write_bytes(b"ok")
            (deps / "build.ninja").write_text("# ninja\n")

            pruned = base.prune_dep_build_prefixes(deps)
            self.assertEqual(pruned, ["dep_Boost-prefix", "dep_CGAL-prefix"])
            self.assertFalse((deps / "dep_Boost-prefix").exists())
            self.assertFalse((deps / "dep_CGAL-prefix").exists())
            self.assertTrue((deps / "destdir/usr/local/lib/libboost.a").is_file())
            self.assertTrue((deps / "build.ninja").is_file())

    def test_prune_stale_recipes_and_worktrees(self):
        with tempfile.TemporaryDirectory(prefix="orcaxr-prune-recipes-") as tmp:
            root = Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            subprocess.run(["git", "init", "--quiet", str(repo)], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(repo), "config", "user.name", "Test"], check=True)
            (repo / "README.md").write_text("hi\n")
            subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True)
            subprocess.run(["git", "-C", str(repo), "commit", "--quiet", "-m", "init"], check=True)

            category = root / "engine"
            active = category / "active-recipe"
            stale = category / "stale-recipe"
            dotdir = category / ".keep-meta"
            active.mkdir(parents=True)
            dotdir.mkdir(parents=True)
            subprocess.run(
                ["git", "-C", str(repo), "worktree", "add", "--quiet", "--detach", str(stale / "source"), "HEAD"],
                check=True,
            )

            pruned = base.prune_stale_recipes(category, "active-recipe", repositories=(repo,))
            self.assertEqual(pruned, ["stale-recipe"])
            self.assertTrue(active.is_dir())
            self.assertTrue(dotdir.is_dir())
            self.assertFalse(stale.exists())
            worktrees = subprocess.check_output(["git", "-C", str(repo), "worktree", "list"], text=True)
            self.assertNotIn("stale-recipe", worktrees)

    def test_prune_old_results_keeps_newest_matching_prefix(self):
        with tempfile.TemporaryDirectory(prefix="orcaxr-prune-results-") as tmp:
            results = Path(tmp)
            other = results / "other-run"
            other.mkdir()
            for index in range(5):
                entry = results / f"slices-{index}"
                entry.mkdir()
                ts = 1_700_000_000 + index * 10
                os.utime(entry, (ts, ts))

            pruned = base.prune_old_results(results, "slices-", keep=3)
            self.assertEqual(sorted(pruned), ["slices-0", "slices-1"])
            self.assertTrue(other.is_dir())
            remaining = sorted(p.name for p in results.iterdir())
            self.assertEqual(remaining, ["other-run", "slices-2", "slices-3", "slices-4"])


if __name__ == "__main__":
    unittest.main()
