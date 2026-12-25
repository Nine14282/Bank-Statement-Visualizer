"""Updates of the app itself: is there a newer release, get it, and say when it is ready to install. Off until the user
turns it on (AUTO_UPDATE in the settings file: on, off, or blank = not asked yet, so off); "Check for updates" in Settings
works either way. Nothing here installs: that happens after the app has closed, in launcher.py's install_update().

Each release has update.json {version, commit, setup_sha256} and update.json.sig, its Ed25519 signature
(.github/workflows/windows-build.yml, the sign job). Only what one of PUBLIC_KEYS signed is ever used: a checksum alone
would sit on the same server as the file it is for. Never an older version than this one.

  Windows, installed with Setup: the release's Setup is downloaded into workspace/.app/update/, its SHA-256 the signed one
  a git clone on main:           the release's tag is fetched; it must point at the signed commit
  anything else:                 only says that there is a new version (state "manual", with why)

app.py and welcome.py pass the page's /api/update* calls to handle(). They end with UPDATE_EXIT once the page asked to
install, which tells launcher.py to do it. Nothing about the user or their data is sent; GitHub sees the computer's address.
"""

import base64
import contextlib
import functools
import hashlib
import json
import os
import re
import shutil
import subprocess
import threading

import config  # loads the settings file into os.environ

REPO = "https://github.com/Nine14282/Bank-Statement-Visualizer"
# Ed25519 public keys (base64 of the 32 bytes): the one releases are signed with, and a spare whose private half is kept
# offline, so losing the first doesn't leave every installed copy unable to update (README, Releasing).
PUBLIC_KEYS: tuple[str, ...] = (
    "ZqVagAX404q6tnAVXoNGQ/2p+JmODaI5AvdBjiWgzBA=",  # in use: UPDATE_SIGNING_KEY
    "XLQwAVJ1VzZhaKQqRqHbmGqthF0S6ORm2AmuUWWQc4k=",  # spare
)
UPDATE_EXIT = 4  # app.py's and welcome.py's exit code for "install the update, then open again" (launcher.py run_cmd)

FOLDER = os.path.join(config.WORK, ".app", "update")
MANIFEST = os.path.join(FOLDER, "update.json")  # the signed file as downloaded: there once an update is ready
SIGNATURE = MANIFEST + ".sig"
SETUP = os.path.join(FOLDER, "StatementVisualizer-Setup.exe")
FAILED = os.path.join(FOLDER, "failed")  # launcher.py: why the last install didn't work
MAX_SETUP = 300 * 1024 * 1024
FORMAT = {
    "version": r"\d{1,5}(\.\d{1,5}){0,3}(-[0-9A-Za-z.]{1,30})?",  # as the tag, without its v (windows-build.yml)
    "commit": r"[0-9a-f]{40}",
    "setup_sha256": r"[0-9a-f]{64}",
}
# Already in use when the app started: the page asks about updates only then, never during or right after the first setup.
USED_BEFORE = os.path.exists(os.path.join(config.WORK, "ledger.csv"))

# state: idle, checking, downloading, then current, ready, manual (new version, but not from here) or error
STATUS = {"state": "idle", "latest": "", "message": ""}
START = threading.Lock()
RUN = {"started": False, "failed": None}  # a check was started in this run; the last install's failure


class Refused(Exception):
    """The update can't be used; the message is for the user."""


class Manual(Exception):
    """There is a new version, but this copy can't install it by itself; the message says why."""


# --- versions ------------------------------------------------------------------------------------------------------


def version_key(v: str) -> tuple:
    """1.3.1-beta < 1.3.1 < 1.4.0-beta; beta2 < beta10."""
    numbers, _, suffix = v.partition("-")
    nums = [int(n) for n in numbers.split(".")]
    parts = [(0, int(p), "") if p.isdigit() else (1, 0, p) for p in re.findall(r"\d+|[^\d.]+", suffix)]
    return (*nums, *[0] * (4 - len(nums)), not suffix, parts)


def newer(a: str, b: str) -> bool:
    return not b or version_key(a) > version_key(b)


@functools.lru_cache(maxsize=1)
def current() -> str:
    """This copy's version; "" when it can't tell. The build has it in version.txt (statement-visualizer.spec)."""
    if config.FROZEN:
        try:
            v = open(os.path.join(config.APP, "version.txt"), encoding="utf-8").read().strip()
        except OSError:
            return ""
    elif not os.path.exists(os.path.join(config.APP, ".git")):  # git would go on to a repository around this folder
        return ""
    else:
        v = git("describe", "--tags", "--abbrev=0", "--match", "v*").stdout.strip().removeprefix("v")
    return v if re.fullmatch(FORMAT["version"], v) else ""


# --- the signed manifest -------------------------------------------------------------------------------------------


def verify(raw: bytes, signature: bytes) -> dict:
    """The manifest in raw, once one of PUBLIC_KEYS has signed exactly these bytes and every field looks as it should
    (they end up in addresses, paths and commands). Nothing in it is read before that."""
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    for key in PUBLIC_KEYS:
        with contextlib.suppress(InvalidSignature):
            Ed25519PublicKey.from_public_bytes(base64.b64decode(key)).verify(signature, raw)
            break
    else:
        raise Refused("The update isn't signed by Statement Visualizer, so it was not used.")
    try:
        got = json.loads(raw)
        ok = all(re.fullmatch(pattern, got[k]) for k, pattern in FORMAT.items())
    except (ValueError, KeyError, TypeError):
        ok = False
    if not ok:
        raise Refused("The update's description can't be read.")
    return {k: got[k] for k in FORMAT}


def download(url: str, limit: int, write) -> None:
    """GET url in pieces, at most limit bytes. auth: without it, requests would send a login saved for github.com in
    ~/.netrc along."""
    import requests

    with requests.get(url, stream=True, timeout=30, auth=lambda r: r) as r:
        if r.status_code == 404:  # a release from before update.json
            raise Refused("The latest release can't be installed from the app.")
        r.raise_for_status()
        size = 0
        for piece in r.iter_content(1 << 16):
            size += len(piece)
            if size > limit:
                raise Refused("The update is larger than it should be, so it was not used.")
            write(piece)


def manifest() -> tuple[dict, bytes, bytes]:
    """The latest release's manifest, verified, and its bytes and signature as downloaded."""
    raw, signature = bytearray(), bytearray()
    download(f"{REPO}/releases/latest/download/update.json", 10_000, raw.extend)
    download(f"{REPO}/releases/latest/download/update.json.sig", 1_000, signature.extend)
    return verify(bytes(raw), bytes(signature)), bytes(raw), bytes(signature)


# --- getting it ----------------------------------------------------------------------------------------------------


def sha256(path: str) -> str:
    with open(path, "rb") as f:
        h = hashlib.sha256()
        while piece := f.read(1 << 20):
            h.update(piece)
    return h.hexdigest()


def get_setup(m: dict) -> None:
    """The release's Setup into SETUP, only ever under that name once its hash is the signed one."""
    if os.path.exists(SETUP) and sha256(SETUP) == m["setup_sha256"]:
        return  # downloaded in an earlier run
    STATUS["state"] = "downloading"
    part = SETUP + ".part"
    with open(part, "wb") as f:
        download(f"{REPO}/releases/download/v{m['version']}/StatementVisualizer-Setup.exe", MAX_SETUP, f.write)
    if sha256(part) != m["setup_sha256"]:
        os.remove(part)
        raise Refused("The downloaded update is damaged, so it was not used. Check for updates again.")
    os.replace(part, SETUP)


def verified_setup() -> str:
    """launcher.py, right before it runs it: SETUP, with its signature and hash checked once more."""
    m = verify(open(MANIFEST, "rb").read(), open(SIGNATURE, "rb").read())
    if not newer(m["version"], current()) or sha256(SETUP) != m["setup_sha256"]:
        raise Refused("The downloaded update has changed since it was checked, so it was not used.")
    return SETUP


def git(*args: str) -> subprocess.CompletedProcess:
    """git in the program's folder; never asks anything. A missing git reads as a failed command."""
    argv = ["git", "-C", config.APP, *args]
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    try:
        return subprocess.run(  # noqa: S603
            argv, capture_output=True, encoding="utf-8", errors="replace", env=env, stdin=subprocess.DEVNULL
        )
    except OSError as e:
        return subprocess.CompletedProcess(argv, 127, "", str(e))


def git_check(commit: str) -> bool:
    """Whether the clone still needs the (fetched) commit: False when it already has it. Manual: a plain fast-forward
    to it isn't possible here."""
    if git("symbolic-ref", "--short", "HEAD").stdout.strip() != "main":
        raise Manual("This copy isn't on its main branch, so it doesn't update itself.")
    if git("merge-base", "--is-ancestor", commit, "HEAD").returncode == 0:
        return False
    if git("merge-base", "--is-ancestor", "HEAD", commit).returncode:
        raise Manual("This copy has changes of its own, so it doesn't update itself.")

    def names(*args):
        return set(git("diff", "--name-only", "-z", *args).stdout.split("\0")) - {""}

    edited = sorted(names("HEAD") & names("HEAD", commit))
    if edited:
        raise Manual(f"The update changes files that were edited in this copy: {', '.join(edited[:3])}.")
    return True


def get_commit(m: dict) -> bool:
    """Fetch the release's tag, straight from REPO whatever the clone's own remote is; git_check()'s answer. The clone
    gets the tag (current() reads it after the update) only once it is the signed one: git never replaces a tag by
    itself, so a wrong one would stay and keep the right one out."""
    STATUS["state"] = "downloading"
    ref = f"refs/tags/v{m['version']}"
    got = git("fetch", "--quiet", "--no-tags", REPO + ".git", ref)
    if got.returncode:
        raise Refused(f"Getting the update failed: {got.stderr.strip()[-200:]}")
    tag = git("rev-parse", "--verify", "FETCH_HEAD").stdout.strip()  # its own object, if the tag is an annotated one
    if git("rev-parse", "--verify", tag + "^{commit}").stdout.strip() != m["commit"]:
        raise Refused("The update isn't the one that was signed, so it was not used.")
    git("update-ref", ref, tag)
    return git_check(m["commit"])


def kind() -> str:
    if config.FROZEN:
        return "setup" if os.name == "nt" and os.path.exists(os.path.join(config.ROOT, "unins000.exe")) else "manual"
    return "git" if os.path.exists(os.path.join(config.APP, ".git")) and shutil.which("git") else "manual"


def prepare() -> None:
    """One check: STATUS says how it ended. ready = MANIFEST, SIGNATURE (and SETUP) are in FOLDER."""
    STATUS.update(state="checking", latest="", message="")
    try:
        m, raw, signature = manifest()
        STATUS["latest"] = m["version"]
        how = kind()
        if not newer(m["version"], current()):
            needed = False
        elif how == "manual":
            raise Manual("This copy doesn't update itself.")
        else:
            os.makedirs(FOLDER, exist_ok=True)
            needed = get_commit(m) if how == "git" else get_setup(m) or True
        if not needed:
            shutil.rmtree(FOLDER, ignore_errors=True)  # the last update's download
            STATUS.update(state="current")
            return
        for path, data in ((SIGNATURE, signature), (MANIFEST, raw)):
            with open(path, "wb") as f:
                f.write(data)
        STATUS.update(state="ready")
    except Manual as e:
        STATUS.update(state="manual", message=str(e))
    except Refused as e:
        STATUS.update(state="error", message=str(e))
    except Exception as e:  # requests' errors (offline, no such file), a full disk: the app goes on as it is
        print(f"Update check failed: {type(e).__name__}: {e}", flush=True)
        STATUS.update(state="error", message="Couldn't check for updates. Are you online?")


def start() -> None:
    """prepare() in the background, one at a time. A daemon thread: closing the app doesn't wait for a download."""
    with START:
        if STATUS["state"] in ("checking", "downloading"):
            return
        RUN["started"] = True
        STATUS.update(state="checking", message="")
        threading.Thread(target=prepare, daemon=True).start()


# --- the page's calls ----------------------------------------------------------------------------------------------


def last_failure() -> str:
    """Why the install before this start didn't work (launcher.py wrote it), once per run of the app."""
    if RUN["failed"] is None:
        RUN["failed"] = ""
        with contextlib.suppress(OSError):
            RUN["failed"] = open(FAILED, encoding="utf-8").read().strip()[:300]
            os.remove(FAILED)
    return RUN["failed"]


def view() -> dict:
    setting = os.environ.get("AUTO_UPDATE", "")
    return {
        **STATUS,
        "on": setting == "on",
        "ask": not setting and USED_BEFORE,
        "current": current(),
        "failed": last_failure(),
        "page": f"{REPO}/releases/latest",
    }


def handle(path: str, data: dict) -> dict | None:
    """One /api/update* call. Bad input raises ValueError, which the page shows; an unknown path returns None.
    For /api/update/install the caller then closes the app and ends with UPDATE_EXIT."""
    if path == "/api/update":
        if os.environ.get("AUTO_UPDATE") == "on" and not RUN["started"]:
            start()
        return view()
    if path == "/api/update/check":
        start()
        return view()
    if path == "/api/update/auto":
        on = data.get("on") is True
        config.save("AUTO_UPDATE", "on" if on else "off")
        if on and STATUS["state"] != "ready":
            start()
        return view()
    if path == "/api/update/install":
        if STATUS["state"] != "ready":
            raise ValueError("There is no update to install yet.")
        if kind() == "git":  # the clone may have changed since
            try:
                git_check(json.load(open(MANIFEST, encoding="utf-8"))["commit"])
            except Manual as e:
                STATUS.update(state="manual", message=str(e))
                raise ValueError(str(e)) from e
        return {"ok": True}
    return None
