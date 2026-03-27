#!/usr/bin/env python3

import json
import sys


def main() -> int:
    try:
        json.load(sys.stdin)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
