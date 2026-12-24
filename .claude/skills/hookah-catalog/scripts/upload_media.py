"""Upload a directory of images to the Strapi Media Library folder.

Usage: python3 -I upload_media.py <email-file> <password-file> <image-dir> <folder-name>
       [--strapi URL] [--pass-file PATH]

Email, password and the optional admin pass are read from files (request them
with a secret card, delivery "file"); they are never printed. The admin pass
is sent as X-Admin-Pass on every request. Already uploaded names are skipped,
so the script can be re-run. Prints "name -> media id" for every file.
"""
import argparse
import json
import mimetypes
import os
import re
import sys
import urllib.parse
import urllib.request
import uuid

parser = argparse.ArgumentParser()
parser.add_argument("email_file")
parser.add_argument("password_file")
parser.add_argument("image_dir")
parser.add_argument("folder_name")
parser.add_argument("--strapi", default="https://cms.hookahstore.com.ua")
parser.add_argument("--pass-file")
args = parser.parse_args()
base = args.strapi.rstrip("/")


def read_pass(path):
    with open(path, errors="replace") as file:
        value = file.read().strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", value):
        sys.exit(f"{path} does not hold an admin pass: expected 32 to 128 characters of A-Z a-z 0-9 _ -")
    return value


admin_pass = read_pass(args.pass_file) if args.pass_file else None


def request(method, path, token=None, body=None, headers=None):
    headers = dict(headers or {})
    if admin_pass:
        headers["X-Admin-Pass"] = admin_pass
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if isinstance(body, dict):
        body = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base + path, data=body, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=300) as response:
        return json.loads(response.read().decode() or "null")


token = request("POST", "/admin/login", body={
    "email": open(args.email_file).read().strip(),
    "password": open(args.password_file).read().strip(),
})["data"]["token"]

query = urllib.parse.urlencode({"filters[name][$eq]": args.folder_name, "filters[parent][id][$null]": "true"})
folders = request("GET", f"/upload/folders?{query}", token)["data"]
folder = folders[0]["id"] if folders else request(
    "POST", "/upload/folders", token, {"name": args.folder_name, "parent": None})["data"]["id"]
print("folder", args.folder_name, folder)

existing = {}
page = 1
while True:
    query = urllib.parse.urlencode({"folder": folder, "page": page, "pageSize": 100})
    reply = request("GET", f"/upload/files?{query}", token)
    for item in reply.get("results", []):
        existing[item["name"]] = item["id"]
    if page >= reply.get("pagination", {}).get("pageCount", 1):
        break
    page += 1

for name in sorted(os.listdir(args.image_dir)):
    path = os.path.join(args.image_dir, name)
    if not os.path.isfile(path) or name.startswith("."):
        continue
    if name in existing:
        print(f"{name} -> {existing[name]} (already there)")
        continue
    boundary = uuid.uuid4().hex
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    info = json.dumps({"name": name, "folder": folder})
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"fileInfo\"\r\n\r\n{info}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{name}\"\r\n"
        f"Content-Type: {mime}\r\n\r\n"
    ).encode() + open(path, "rb").read() + f"\r\n--{boundary}--\r\n".encode()
    uploaded = request("POST", "/upload", token, body, {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    print(f"{name} -> {uploaded[0]['id']}")
