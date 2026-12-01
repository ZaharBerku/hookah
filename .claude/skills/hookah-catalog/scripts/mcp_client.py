"""Minimal client for the hookah-store MCP endpoint (Strapi content manager).

Connection comes from HOOKAH_MCP_URL + HOOKAH_MCP_TOKEN, or from the first
Claude Code config under the home directory that defines a "hookah-store"
MCP server with an Authorization header.
"""
import glob
import json
import os
import urllib.request


def _find_server(node):
    if isinstance(node, dict):
        server = node.get("hookah-store")
        if isinstance(server, dict) and server.get("url"):
            return server
        for value in node.values():
            found = _find_server(value)
            if found:
                return found
    return None


def _connection():
    url, token = os.environ.get("HOOKAH_MCP_URL"), os.environ.get("HOOKAH_MCP_TOKEN")
    if url and token:
        return url, f"Bearer {token}"
    home = os.path.expanduser("~")
    for path in [os.path.join(home, ".claude.json")] + sorted(glob.glob(os.path.join(home, ".claude*", ".claude.json"))):
        try:
            server = _find_server(json.load(open(path)))
        except (OSError, ValueError):
            continue
        if server and server.get("headers", {}).get("Authorization"):
            return server["url"], server["headers"]["Authorization"]
    raise SystemExit("hookah-store MCP not configured: set HOOKAH_MCP_URL and HOOKAH_MCP_TOKEN")


class Mcp:
    def __init__(self):
        self.url, self.auth = _connection()
        self.session = None
        self.counter = 0
        self._post({"jsonrpc": "2.0", "id": 0, "method": "initialize",
                    "params": {"protocolVersion": "2025-03-26", "capabilities": {},
                               "clientInfo": {"name": "hookah-catalog", "version": "1"}}})
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})

    def _post(self, body):
        headers = {"Authorization": self.auth, "Content-Type": "application/json",
                   "Accept": "application/json, text/event-stream"}
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        request = urllib.request.Request(self.url, data=json.dumps(body).encode(), headers=headers)
        with urllib.request.urlopen(request, timeout=180) as response:
            self.session = response.headers.get("Mcp-Session-Id") or self.session
            raw = response.read().decode()
        if not raw.strip():
            return None
        if raw.lstrip().startswith("{"):
            return json.loads(raw)
        for line in raw.splitlines():
            if line.startswith("data:"):
                return json.loads(line[5:])
        return None

    def call(self, tool, arguments):
        self.counter += 1
        reply = self._post({"jsonrpc": "2.0", "id": self.counter, "method": "tools/call",
                            "params": {"name": tool, "arguments": arguments}})
        if "error" in reply:
            raise RuntimeError(f"{tool}: {reply['error']}")
        result = reply["result"]
        text = "".join(part.get("text", "") for part in result.get("content", []))
        if result.get("isError"):
            raise RuntimeError(f"{tool}: {text[:1000]}")
        try:
            return json.loads(text)
        except ValueError:
            return text

    def list_all(self, tool, arguments):
        rows, page = [], 1
        while True:
            reply = self.call(tool, dict(arguments, page=page, pageSize=100))
            rows += reply.get("results") or []
            if page >= reply.get("pagination", {}).get("pageCount", 1):
                return rows
            page += 1
