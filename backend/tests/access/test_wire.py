"""What goes over the wire is tried by the backend API test, on the live stack. That it leaves no route, tool, code or event
type out is seen here already."""

import subprocess
import sys
from pathlib import Path

CHECK = Path(__file__).parents[3] / ".agents/skills/backend-api-test/scripts/coverage_check.py"


def test_the_api_test_leaves_nothing_out() -> None:
    done = subprocess.run([sys.executable, "-B", CHECK], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stdout + done.stderr
