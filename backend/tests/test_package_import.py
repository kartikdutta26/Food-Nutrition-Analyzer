import os
from pathlib import Path
import subprocess
import sys


def test_backend_imports_root_agentic_package_when_started_from_backend():
    backend_dir = Path(__file__).resolve().parents[1]
    environment = os.environ.copy()
    environment["PYTHON_DOTENV_DISABLED"] = "1"
    environment["NUTRIAI_AGENTIC_ENABLED"] = "false"
    subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            "import agentic_ai; import agentic_ai.recommendation.rules; import app.main; assert '/api/agentic/recognitions' in app.main.app.openapi()['paths']",
        ],
        cwd=backend_dir,
        env=environment,
        check=True,
        capture_output=True,
        text=True,
    )
