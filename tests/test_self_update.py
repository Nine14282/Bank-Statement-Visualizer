"""self_update.py: only a manifest signed by a known key is used, only a newer version, only the signed Setup or commit, and
nothing is asked of GitHub until the user says so. Downloads come from a dict; git runs on throwaway repositories."""

import base64
import hashlib
import itertools
import json
import os
import subprocess

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import config
import self_update

MAIN, SPARE, STRANGER = (Ed25519PrivateKey.generate() for _ in range(3))
SETUP = b"MZ the new Setup"
LATEST = "/releases/latest/download/update.json"


def public(key):
    return base64.b64encode(key.public_key().public_bytes_raw()).decode()


@pytest.fixture
def net(monkeypatch, tmp_path):
    """The files on the (pretend) server by address, and the addresses asked for, in net["asked"]."""
    files = {"asked": []}

    def download(url, limit, write):
        files["asked"].append(url)
        if url not in files:
            raise self_update.Refused("404")
        assert len(files[url]) <= limit
        write(files[url])

    folder = tmp_path / "update"
    monkeypatch.setattr(self_update, "download", download)
    monkeypatch.setattr(self_update, "PUBLIC_KEYS", (public(MAIN), public(SPARE)))
    monkeypatch.setattr(self_update, "FOLDER", str(folder))
    for name, file in (
        ("MANIFEST", "update.json"),
        ("SIGNATURE", "update.json.sig"),
        ("SETUP", "StatementVisualizer-Setup.exe"),
        ("FAILED", "failed"),
    ):
        monkeypatch.setattr(self_update, name, str(folder / file))
    monkeypatch.setattr(self_update, "STATUS", {"state": "idle", "latest": "", "message": ""})
    monkeypatch.setattr(self_update, "RUN", {"started": False, "failed": None})
    monkeypatch.setattr(self_update, "current", lambda: "1.3.1-beta")
    monkeypatch.setattr(self_update, "kind", lambda: "setup")
    monkeypatch.delenv("AUTO_UPDATE", raising=False)
    return files


def publish(net, key=MAIN, version="1.4.0", commit="a" * 40, setup=SETUP, **changes):
    fields = {"version": version, "commit": commit, "setup_sha256": hashlib.sha256(setup).hexdigest(), **changes}
    raw = json.dumps(fields).encode()
    net[self_update.REPO + LATEST] = raw
    net[self_update.REPO + LATEST + ".sig"] = key.sign(raw)
    net[f"{self_update.REPO}/releases/download/v{version}/StatementVisualizer-Setup.exe"] = setup


# --- versions ------------------------------------------------------------------------------------------------------


def test_versions_in_order():
    order = ["0.0.0", "1.3.1-beta", "1.3.1-beta2", "1.3.1-beta10", "1.3.1-rc.1", "1.3.1", "1.4.0-beta", "1.10", "2"]
    for a, b in itertools.pairwise(order):
        assert self_update.newer(b, a) and not self_update.newer(a, b)
    assert not self_update.newer("1.4.0", "1.4")
    assert self_update.newer("1.0.0", "")  # a copy that can't tell its version


# --- what is accepted ----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("key", [MAIN, SPARE])
def test_a_signed_newer_setup_is_ready(net, key):
    publish(net, key)
    self_update.prepare()
    assert self_update.STATUS == {"state": "ready", "latest": "1.4.0", "message": ""}
    assert open(self_update.verified_setup(), "rb").read() == SETUP


def test_a_stranger_s_signature_is_refused(net):
    publish(net, STRANGER)
    self_update.prepare()
    assert self_update.STATUS["state"] == "error" and "isn't signed" in self_update.STATUS["message"]
    assert len(net["asked"]) == 2  # no Setup downloaded
    assert not os.path.exists(self_update.MANIFEST)


def test_a_changed_manifest_is_refused(net):
    publish(net)
    net[self_update.REPO + LATEST] = net[self_update.REPO + LATEST].replace(b"1.4.0", b"9.9.9")
    self_update.prepare()
    assert self_update.STATUS["state"] == "error"


def test_no_keys_accept_nothing(net, monkeypatch):
    monkeypatch.setattr(self_update, "PUBLIC_KEYS", ())
    publish(net)
    self_update.prepare()
    assert self_update.STATUS["state"] == "error"


@pytest.mark.parametrize(
    "bad", [{"version": "../../x"}, {"version": "1.4.0\n"}, {"commit": "--upload-pack=x"}, {"setup_sha256": 5}]
)
def test_signed_but_odd_fields_are_refused(net, bad):
    publish(net, **bad) if "version" not in bad else publish(net, version=bad["version"])
    self_update.prepare()
    assert self_update.STATUS["state"] == "error"
    assert len(net["asked"]) == 2


@pytest.mark.parametrize("version", ["1.3.0", "1.3.1-beta"])
def test_an_older_or_the_same_version_is_never_installed(net, version):
    publish(net, version=version)
    self_update.prepare()
    assert self_update.STATUS["state"] == "current"
    assert len(net["asked"]) == 2


def test_a_damaged_setup_is_refused(net):
    publish(net)
    net[f"{self_update.REPO}/releases/download/v1.4.0/StatementVisualizer-Setup.exe"] = b"MZ something else"
    self_update.prepare()
    assert self_update.STATUS["state"] == "error"
    assert os.listdir(self_update.FOLDER) == []


def test_a_setup_changed_after_the_download_is_not_run(net):
    publish(net)
    self_update.prepare()
    with open(self_update.SETUP, "wb") as f:
        f.write(b"MZ swapped")
    with pytest.raises(self_update.Refused):
        self_update.verified_setup()


def test_the_download_is_kept_until_installed(net, monkeypatch):
    publish(net)
    self_update.prepare()
    self_update.prepare()  # the next start
    assert sum(a.endswith(".exe") for a in net["asked"]) == 1
    monkeypatch.setattr(self_update, "current", lambda: "1.4.0")
    self_update.prepare()
    assert self_update.STATUS["state"] == "current" and not os.path.exists(self_update.FOLDER)


def test_a_copy_that_cannot_update_itself_says_so(net, monkeypatch):
    monkeypatch.setattr(self_update, "kind", lambda: "manual")
    publish(net)
    self_update.prepare()
    assert self_update.STATUS["state"] == "manual" and self_update.STATUS["latest"] == "1.4.0"


# --- the page's calls ----------------------------------------------------------------------------------------------


@pytest.fixture
def started(net, monkeypatch):
    log = []
    monkeypatch.setattr(self_update, "start", lambda: log.append(1) or self_update.RUN.update(started=True))
    return log


def test_nothing_is_asked_until_the_user_turns_it_on(net, started, monkeypatch):
    monkeypatch.setattr(self_update, "USED_BEFORE", True)
    got = self_update.handle("/api/update", {})
    assert (got["on"], got["ask"], started, net["asked"]) == (False, True, [], [])
    got = self_update.handle("/api/update/auto", {"on": False})
    assert (got["on"], got["ask"], started) == (False, False, [])
    assert "AUTO_UPDATE=off" in open(config.ENVFILE, encoding="utf-8").read()
    assert self_update.handle("/api/update/auto", {"on": True})["on"] and started == [1]
    self_update.handle("/api/update", {})  # once per run
    assert started == [1]


def test_first_time_users_are_not_asked(net, started, monkeypatch):
    monkeypatch.setattr(self_update, "USED_BEFORE", False)
    assert self_update.handle("/api/update", {})["ask"] is False


def test_check_now_works_with_the_setting_off(net, started):
    self_update.handle("/api/update/check", {})
    assert started == [1]


def test_install_only_when_ready(net):
    with pytest.raises(ValueError, match="no update"):
        self_update.handle("/api/update/install", {})
    publish(net)
    self_update.prepare()
    assert self_update.handle("/api/update/install", {}) == {"ok": True}
    assert self_update.handle("/api/update/other", {}) is None


def test_the_last_failure_is_told_once(net):
    os.makedirs(self_update.FOLDER)
    with open(self_update.FAILED, "w", encoding="utf-8") as f:
        f.write("no space left")
    assert self_update.handle("/api/update", {})["failed"] == "no space left"
    assert not os.path.exists(self_update.FAILED)


# --- a git clone ---------------------------------------------------------------------------------------------------


def git(folder, *args):
    who = (
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "tag.gpgsign=false",
    )
    r = subprocess.run(["git", "-C", str(folder), *who, *args], check=True, capture_output=True, text=True)  # noqa: S603, S607
    return r.stdout.strip()


def commit(folder, name, text):
    (folder / name).write_text(text)
    git(folder, "add", name)
    git(folder, "commit", "-qm", text)
    return git(folder, "rev-parse", "HEAD")


@pytest.fixture
def clone(net, monkeypatch, tmp_path):
    """A clone at v1.3.1-beta; its origin has gone on to v1.4.0, published and signed."""
    origin, here = tmp_path / "origin.git", tmp_path / "clone"
    origin.mkdir()
    git(origin, "init", "-q", "-b", "main")
    commit(origin, "app.txt", "old")
    commit(origin, "other.txt", "same")
    git(origin, "tag", "v1.3.1-beta")
    git(tmp_path, "clone", "-q", str(origin), str(here))
    new = commit(origin, "app.txt", "new")
    git(origin, "tag", "v1.4.0")
    monkeypatch.setattr(self_update, "REPO", str(origin).removesuffix(".git"))
    monkeypatch.setattr(self_update, "kind", lambda: "git")
    monkeypatch.setattr(config, "APP", str(here))
    publish(net, commit=new)
    return here


def test_a_clone_gets_the_signed_commit_ready(clone):
    self_update.prepare()
    assert self_update.STATUS["state"] == "ready", self_update.STATUS
    assert (clone / "app.txt").read_text() == "old"  # nothing is installed yet
    assert self_update.handle("/api/update/install", {}) == {"ok": True}


def test_a_clone_already_past_the_release_is_current(clone):
    git(clone, "pull", "-q", "--ff-only")
    commit(clone, "mine.txt", "work")
    self_update.prepare()
    assert self_update.STATUS["state"] == "current", self_update.STATUS


def test_a_clone_with_its_own_commits_is_left_alone(clone):
    commit(clone, "mine.txt", "work")
    self_update.prepare()
    assert self_update.STATUS["state"] == "manual" and "changes of its own" in self_update.STATUS["message"]


def test_an_edited_file_the_update_changes_is_left_alone(clone):
    (clone / "app.txt").write_text("mine")
    self_update.prepare()
    assert self_update.STATUS["state"] == "manual" and "app.txt" in self_update.STATUS["message"]


def test_an_edited_file_the_update_does_not_touch_is_fine(clone):
    (clone / "other.txt").write_text("mine")
    self_update.prepare()
    assert self_update.STATUS["state"] == "ready", self_update.STATUS


def test_a_clone_on_another_branch_is_left_alone(clone):
    git(clone, "switch", "-qc", "feature")
    self_update.prepare()
    assert self_update.STATUS["state"] == "manual" and "main branch" in self_update.STATUS["message"]


def test_a_tag_moved_off_the_signed_commit_is_refused(clone, net):
    publish(net, commit="b" * 40)
    self_update.prepare()
    assert self_update.STATUS["state"] == "error" and "isn't the one" in self_update.STATUS["message"]


def test_a_wrong_tag_does_not_keep_the_right_one_out(clone, net):
    publish(net, commit="b" * 40)
    self_update.prepare()
    assert git(clone, "tag") == "v1.3.1-beta"  # the refused tag isn't kept
    git(clone, "tag", "v1.4.0")  # and one left from before is replaced
    new = git(self_update.REPO + ".git", "rev-parse", "v1.4.0")
    publish(net, commit=new)
    self_update.prepare()
    assert self_update.STATUS["state"] == "ready", self_update.STATUS
    assert git(clone, "rev-parse", "v1.4.0") == new


def test_an_annotated_tag_works_too(clone, net):
    origin = self_update.REPO + ".git"
    git(origin, "tag", "-f", "-a", "-m", "release", "v1.4.0")
    self_update.prepare()
    assert self_update.STATUS["state"] == "ready", self_update.STATUS
    git(clone, "merge", "-q", "--ff-only", git(origin, "rev-parse", "main"))
    assert git(clone, "describe", "--tags", "--abbrev=0") == "v1.4.0"


def test_an_edit_made_after_the_check_stops_the_install(clone):
    self_update.prepare()
    (clone / "app.txt").write_text("mine")
    with pytest.raises(ValueError, match=r"app\.txt"):
        self_update.handle("/api/update/install", {})


def test_the_version_comes_from_the_last_tag(clone, monkeypatch):
    monkeypatch.undo()
    monkeypatch.setattr(config, "APP", str(clone))
    self_update.current.cache_clear()
    try:
        assert self_update.current() == "1.3.1-beta"
    finally:
        self_update.current.cache_clear()
