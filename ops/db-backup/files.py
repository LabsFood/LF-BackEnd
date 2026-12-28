"""Write every stored file, as one tar stream, on stdout (files.sh encrypts it).

    files.py <photos folder>

- Supabase Storage: every bucket of the project, listed by the API, so that a bucket
  created later is in the copy without a change here. Files are held in memory one at a
  time: identity papers never touch the disk in clear.
- The photos folder (public images, already fetched from R2 by files.sh).

Any file that cannot be read fails the whole copy: a partial copy must not pass for one.
"""

import io
import json
import os
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ["SUPABASE_URL"].rstrip("/") + "/storage/v1"
KEY = os.environ["SUPABASE_SECRET_KEY"]
PAGE = 1000


def call(path, body=None):
    headers = {"apikey": KEY, "Authorization": f"Bearer {KEY}"}
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    for attempt in range(4):
        try:
            request = urllib.request.Request(BASE + path, data=data, headers=headers)
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code < 500 and error.code != 429:
                raise
            failure = error
        except OSError as error:
            failure = error
        time.sleep(2**attempt)
    raise failure


def files(bucket, folder=""):
    offset = 0
    while True:
        page = json.loads(
            call(
                f"/object/list/{urllib.parse.quote(bucket, safe='')}",
                {
                    "prefix": folder,
                    "limit": PAGE,
                    "offset": offset,
                    "sortBy": {"column": "name", "order": "asc"},
                },
            )
        )
        for entry in page:
            path = f"{folder}/{entry['name']}" if folder else entry["name"]
            if entry.get("id") is None:  # a folder
                yield from files(bucket, path)
            else:
                yield path
        if len(page) < PAGE:
            return
        offset += PAGE


def main():
    counts = {}
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as tar:

        def add(name, content):
            info = tarfile.TarInfo(name)
            info.size = len(content)
            info.mtime = int(time.time())
            tar.addfile(info, io.BytesIO(content))

        for bucket in json.loads(call("/bucket")):
            name = bucket["name"]
            counts[name] = 0
            for path in files(name):
                url = f"/object/{urllib.parse.quote(name, safe='')}/{urllib.parse.quote(path)}"
                add(f"supabase/{name}/{path}", call(url))
                counts[name] += 1

        photos = sys.argv[1]
        counts["photos (R2)"] = sum(len(found) for _, _, found in os.walk(photos))
        tar.add(photos, arcname="photos")
        add("counts.json", json.dumps(counts, indent=2).encode())

    print("files: " + ", ".join(f"{n} {c}" for n, c in counts.items()), file=sys.stderr)


main()
