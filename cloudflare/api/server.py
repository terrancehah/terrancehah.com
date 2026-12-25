"""Runs every api/*.py function in one process, routed the way Vercel routes them.

The function files are used unchanged. On Vercel each one is its own function
and each request usually has an instance to itself. Many handlers are
`async def` but block for seconds on Garmin or Redis, so sharing one event loop
would stall everybody. Here every request instead runs in its own thread with
its own event loop.

It has to be one process, not several workers: garmin-auth.py keeps a
half-finished two-factor sign-in in memory between two requests.
"""

import asyncio
import importlib.util
import io
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from pathlib import Path

import openai
import uvicorn

HERE = Path(__file__).resolve().parent
# The image holds api/ and lib/ beside this file; in the repo they are two up.
ROOT = HERE if (HERE / "api").is_dir() else HERE.parents[1]

# Requests worked on at once. The rest wait their turn.
MAX_THREADS = 40
# Vercel stops a function at 60 seconds. A thread cannot be stopped, so past
# this the caller gets a 504 and the work finishes (or hangs) unseen.
TIMEOUT_SECONDS = 120
# Above every limit the functions apply themselves (the largest is 5 MiB).
MAX_BODY_BYTES = 6 * 1024 * 1024

# vercel.json rewrites that name one function. The path itself is passed on
# untouched: each app matches or strips the original one.
ALIASES = {
    "/projects/running-posture-analyser/analyse": "analyse",
}
# <prefix><function name>
PREFIXES = ("/api/", "/pacey/api/", "/projects/pacey/api/")

# What each part of the site needs. Any one name in a group is enough.
NEEDED = {
    "Pacey sessions (kept in memory only without it)": [
        ("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "STORAGE_REDIS_REST_URL"),
        ("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN", "STORAGE_REDIS_REST_TOKEN"),
    ],
    "Pacey coaching": [("RACE_GOAL_OPENAI_API_KEY", "OPENAI_API_KEY")],
    "the posture analyser": [("OPENAI_API_KEY",)],
    "OneCraft drawings": [("ONECRAFT_OPENAI_KEY",)],
}


def json_messages(status, content):
    return [
        {"type": "http.response.start", "status": status,
         "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store")]},
        {"type": "http.response.body", "body": json.dumps(content).encode()},
    ]


# The handlers make an AsyncOpenAI client per call and never close it. Left to
# the garbage collector it would be closed on some other request's event loop,
# which fails and leaks its connection, so each request closes its own.
openai_clients = ContextVar("openai_clients")


class RequestOpenAI(openai.AsyncOpenAI):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        openai_clients.get([]).append(self)


openai.AsyncOpenAI = RequestOpenAI  # before the functions import the name


# --- Running one request (called on a worker thread) ---

def asgi_runner(app):
    """Run an ASGI app on a fresh event loop and return the messages it sent."""
    # Built on the first request otherwise, which two threads could race.
    app.middleware_stack = app.build_middleware_stack()

    def run(scope, body):
        messages = []
        # The app's middleware changes scope["path"], so the name is taken now.
        name = f"{scope['method']} {scope['path']}"

        async def main():
            clients = []
            openai_clients.set(clients)
            unread = [{"type": "http.request", "body": body, "more_body": False}]

            async def receive():
                if unread:
                    return unread.pop()
                await asyncio.Event().wait()  # the caller never disconnects early

            async def send(message):
                messages.append(message)

            try:
                await app(scope, receive, send)
            finally:
                for client in clients:
                    await client.close()

        try:
            asyncio.run(main())
        except Exception as exc:
            # Starlette sends the app's own 500 and then re-raises. Only the
            # type is logged: a message can hold a database address.
            print(f"{name} raised {type(exc).__name__}")
            if not messages or messages[-1]["type"] != "http.response.body":
                raise
        return messages

    return run


def handler_runner(handler_class):
    """Run a http.server style `class handler` (Vercel's other Python form)."""

    class OneRequest(handler_class):
        def setup(self):
            self.rfile, self.wfile = self.request

        def finish(self):
            pass

        def log_message(self, *args):
            pass

    def run(scope, body):
        target = scope["raw_path"]
        if scope["query_string"]:
            target += b"?" + scope["query_string"]
        # The body is already whole, whatever way it arrived.
        headers = [(k, v) for k, v in scope["headers"] if k not in (b"content-length", b"transfer-encoding")]
        headers.append((b"content-length", str(len(body)).encode()))
        request = b"%s %s HTTP/1.1\r\n" % (scope["method"].encode(), target)
        request += b"".join(b"%s: %s\r\n" % pair for pair in headers) + b"\r\n" + body

        out = io.BytesIO()
        OneRequest((io.BytesIO(request), out), scope["client"], None)
        head, _, payload = out.getvalue().partition(b"\r\n\r\n")
        status_line, *lines = head.split(b"\r\n")
        pairs = [line.split(b": ", 1) for line in lines]
        return [
            {"type": "http.response.start", "status": int(status_line.split()[1]),
             # uvicorn writes its own date and connection headers.
             "headers": [(k.lower(), v) for k, v in pairs if k.lower() not in (b"server", b"date", b"connection")]},
            {"type": "http.response.body", "body": payload},
        ]

    return run


# --- Loading and routing ---

def load_functions():
    """Function name -> runner. An import error stops the server here."""
    functions = {}
    for path in sorted((ROOT / "api").glob("*.py")):
        # The local development server, and the Biwa ride app, which is off the site.
        if path.stem == "index" or path.stem.startswith("biwa-"):
            continue
        # Kebab-case names cannot be imported by name, only by file path.
        spec = importlib.util.spec_from_file_location(f"api_fn_{path.stem.replace('-', '_')}", path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        functions[path.stem] = (asgi_runner(module.app) if hasattr(module, "app")
                                else handler_runner(module.handler))
    if not functions:
        raise RuntimeError(f"No API functions found in {ROOT / 'api'}")
    return functions


FUNCTIONS = load_functions()
threads = ThreadPoolExecutor(MAX_THREADS, thread_name_prefix="request")


def find_function(path):
    # Vercel ignores one trailing slash here, but still passes it to the app.
    path = path.removesuffix("/")
    if path in ALIASES:
        return FUNCTIONS[ALIASES[path]]
    for prefix in PREFIXES:
        if path.startswith(prefix):
            return FUNCTIONS.get(path[len(prefix):])
    return None


def with_visitor(scope):
    """The scope as the visitor sent it, not as our own Worker passed it on.

    The headers can be believed
    because only the Worker can reach this server.
    """
    headers = dict(scope["headers"])
    ip = headers.get(b"x-real-ip", b"").decode("latin-1").strip()
    scheme = headers.get(b"x-forwarded-proto", b"").decode("latin-1").strip()
    return dict(scope,
                client=(ip, 0) if ip else scope.get("client") or ("unknown", 0),
                scheme=scheme if scheme in ("http", "https") else scope["scheme"])


async def read_body(receive):
    """The whole body, or None when it is too large or the caller has gone."""
    body = bytearray()
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return None
        body += message.get("body", b"")
        if len(body) > MAX_BODY_BYTES:
            return None
        if not message.get("more_body"):
            return bytes(body)


async def respond(scope, receive):
    if scope["path"] == "/__health":
        return json_messages(200, {"ok": True})
    run = find_function(scope["path"])
    if run is None:
        return json_messages(404, {"error": "Not found."})
    body = await read_body(receive)
    if body is None:
        return json_messages(413, {"error": "That is too much data to send at once."})
    work = asyncio.get_running_loop().run_in_executor(threads, run, with_visitor(scope), body)
    try:
        return await asyncio.wait_for(work, TIMEOUT_SECONDS)
    except TimeoutError:
        print(f"{scope['method']} {scope['path']} timed out")
        return json_messages(504, {"error": "That took too long. Please try again."})
    except Exception as exc:
        print(f"{scope['method']} {scope['path']} failed: {type(exc).__name__}")
        return json_messages(500, {"error": "Something went wrong on our side. Please try again."})


async def app(scope, receive, send):
    if scope["type"] != "http":
        return
    for message in await respond(scope, receive):
        if message["type"] == "http.response.start":
            # For worker.js, which counts it and removes it.
            cpu = f"{time.process_time():.3f}".encode()
            message = {**message, "headers": [*message["headers"], (b"x-cpu-seconds", cpu)]}
        await send(message)


def log_missing_variables():
    """Names only, never values."""
    for part, groups in NEEDED.items():
        for names in groups:
            if not any(os.getenv(name) for name in names):
                print(f"MISSING for {part}: {' or '.join(names)}")


if __name__ == "__main__":
    log_missing_variables()
    print(f"{len(FUNCTIONS)} API functions loaded")
    uvicorn.run(
        app,
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8080")),
        lifespan="off",
        log_level="warning",
        access_log=False,  # request lines can hold session tokens
        server_header=False,
        proxy_headers=False,  # with_visitor does this
        # Longer than the container stays up idle, so a kept-open connection is
        # never closed just as the Worker reuses it.
        timeout_keep_alive=600,
        timeout_graceful_shutdown=TIMEOUT_SECONDS,
    )
    # Do not wait for a thread stuck on a dead connection.
    sys.stdout.flush()
    os._exit(0)
