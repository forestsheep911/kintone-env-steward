"""Run the bundled 2water intake queue from the repository checkout."""

from pathlib import Path
import sys


if __name__ == "__main__":
    workspace = Path(__file__).resolve().parents[1]
    scripts = workspace / "plugins/kintone-env-steward/skills/kintone-intake-operator/scripts"
    sys.path.insert(0, str(scripts))
    from intake_queue import main

    main(default_workspace=workspace)
