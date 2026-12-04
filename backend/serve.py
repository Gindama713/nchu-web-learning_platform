"""Single Web process / bounded threads; real grader runs separately."""

import os
from contextlib import closing


def main():
    os.environ.setdefault("SERVE_DIST", "1")
    from waitress import serve

    from backend.app import app
    from backend.shared.db import connect

    # Keep WAL alive while per-request connections open and close.
    with closing(connect(app.config['DATABASE_PATH'])) as keeper:
        keeper.execute('PRAGMA schema_version').fetchone()
        serve(app, host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8000")),
              threads=int(os.environ.get("WEB_THREADS", "8")), max_request_body_size=128 * 1024 * 1024,
              # Browser windows use several keep-alive sockets each. Do not let
              # idle sockets occupy the native-Windows select budget for 120s.
              # Waitress excludes queued/running requests from idle cleanup.
              connection_limit=512, backlog=512, channel_timeout=10, cleanup_interval=2,
              clear_untrusted_proxy_headers=True)


if __name__ == "__main__":
    main()
