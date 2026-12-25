"""launcher.py: setup() per build kind, the --smoke import list, and SV_ROOT (importing it chdirs to ROOT)."""

import os
import subprocess
import sys

import pytest

import config

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


@pytest.fixture
def launcher(monkeypatch, tmp_path):
    """The module, imported under a temp cwd (the import chdirs to ROOT and sets PYTHONUTF8; both undone after)."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PYTHONUTF8", "1")
    import launcher

    monkeypatch.chdir(tmp_path)  # the import moved us to ROOT
    return launcher


@pytest.fixture
def calls(launcher, monkeypatch):
    """Stubs for everything setup() does outside itself; the names called, in order, with install_packages' mode."""
    log = []
    monkeypatch.setattr(launcher, "installed_mode", lambda: None)
    monkeypatch.setattr(launcher, "TTY_IN", False)
    monkeypatch.setattr(launcher, "install_packages", lambda mode: log.append(("install_packages", mode)))
    monkeypatch.setattr(launcher, "prepare", lambda: log.append("prepare"))
    monkeypatch.setattr(launcher, "py", lambda name, *a, **k: log.append(("py", name)) or 0)
    monkeypatch.setattr(launcher, "make_launcher", lambda: log.append("make_launcher"))
    monkeypatch.setattr(launcher, "detach", lambda argv: log.append("detach"))
    return log


# --- setup() -------------------------------------------------------------------------------------------------------


def test_setup_from_source_installs_app_packages(launcher, calls, monkeypatch):
    monkeypatch.setattr(launcher, "FROZEN", False)
    monkeypatch.setattr(launcher, "WIN", False)
    assert launcher.setup([], open_after=False) == 0
    assert calls == [("install_packages", "app"), "prepare", ("py", "build_dashboard"), "make_launcher"]


def test_setup_from_source_on_windows_defaults_to_web(launcher, calls, monkeypatch):
    monkeypatch.setattr(launcher, "FROZEN", False)
    monkeypatch.setattr(launcher, "WIN", True)
    launcher.setup([], open_after=False)
    assert ("install_packages", "web") in calls
    assert "make_launcher" in calls  # from source the browser mode gets its launcher too (none on Windows)


def test_setup_frozen_windows_app_installs_no_packages(launcher, calls, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "FROZEN", True)
    monkeypatch.setattr(launcher, "WIN", True)
    launcher.setup(["--app"], open_after=False)
    assert not [c for c in calls if isinstance(c, tuple) and c[0] == "install_packages"]
    assert calls == ["prepare", ("py", "build_dashboard"), "make_launcher"]
    assert "everything happens in the app" in capsys.readouterr().out


def test_setup_frozen_windows_web(launcher, calls, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "FROZEN", True)
    monkeypatch.setattr(launcher, "WIN", True)
    launcher.setup(["--web"], open_after=False)
    assert calls == ["prepare", ("py", "build_dashboard")]
    out = capsys.readouterr().out
    assert "browser mode" in out
    assert "Want the app window instead?" not in out  # the build has no --app to add


def test_setup_frozen_linux_forces_web_with_its_message(launcher, calls, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "FROZEN", True)
    monkeypatch.setattr(launcher, "WIN", False)
    launcher.setup(["--app"], open_after=False)
    assert calls == ["prepare", ("py", "build_dashboard")]
    out = capsys.readouterr().out
    assert "This build has no app window here" in out
    assert "browser mode" in out


def test_setup_rejects_unknown_option(launcher, calls):
    with pytest.raises(SystemExit):
        launcher.setup(["--bogus"])
    assert calls == []


def test_setup_stops_when_the_dashboard_build_fails(launcher, calls, monkeypatch):
    monkeypatch.setattr(launcher, "py", lambda *a, **k: 1)
    with pytest.raises(SystemExit):
        launcher.setup([], open_after=False)
    assert "make_launcher" not in calls


# --- run: no app window here -> the same app in the browser (welcome.py) -------------------------------------------


@pytest.fixture
def run_calls(launcher, monkeypatch):
    """run_cmd in the Windows build, the app window failing (exit 3); the scripts run, with their arguments."""
    log = []
    monkeypatch.setattr(launcher, "FROZEN", True)
    monkeypatch.setattr(launcher, "WIN", True)
    monkeypatch.setattr(launcher, "TTY_IN", True)
    monkeypatch.setattr(launcher, "prepare", lambda: None)
    monkeypatch.setattr(launcher, "own_console", lambda: False)
    monkeypatch.setattr(launcher, "py", lambda name, *a, **k: log.append((name, *a)) or (3 if name == "app" else 0))
    return log


def test_run_without_a_window_opens_the_app_in_the_browser(launcher, run_calls, capsys):
    assert launcher.run_cmd([]) == 0
    assert run_calls[-2:] == [("app",), ("welcome",)]


def test_run_setup_opens_only_the_setup_page(launcher, run_calls, capsys):
    launcher.run_cmd(["--setup"])
    assert run_calls == [("welcome", "--setup")]


def test_run_rebuild_with_no_terminal_never_opens_a_page(launcher, run_calls, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "TTY_IN", False)
    os.makedirs("workspace", exist_ok=True)
    open(os.path.join("workspace", "ledger.csv"), "w").close()
    os.makedirs("Statement", exist_ok=True)
    open(os.path.join("Statement", "a.pdf"), "w").close()
    launcher.run_cmd([])
    assert run_calls == [("update_statement",)]


# --- clear --in-app (Settings > Delete all my data): the app's own storage is in use, only its Gmail log goes -----


def test_data_files_in_app_keep_the_window_storage_but_not_the_gmail_log(launcher):
    os.makedirs(os.path.join("workspace", ".app"))
    open(os.path.join("workspace", ".app", "gmail-listen.log"), "w").close()
    assert os.path.join("workspace", ".app") in launcher.data_files()
    inside = launcher.data_files(in_app=True)
    assert os.path.join("workspace", ".app") not in inside
    assert os.path.join("workspace", ".app", "gmail-listen.log") in inside


# --- --smoke -------------------------------------------------------------------------------------------------------


def test_smoke_list_names_every_script(launcher):
    assert set(config.SCRIPTS) <= set(launcher.smoke_modules())


def test_smoke_list_names_the_lazily_imported_packages(launcher, monkeypatch):
    # app.py and fetch_gmail.py import these only when they run, so importing the scripts doesn't prove them
    monkeypatch.setattr(launcher, "WIN", False)
    mods = launcher.smoke_modules()
    assert {"pdfplumber", "google.auth.transport.requests", "google_auth_oauthlib"} <= set(mods)
    assert "webview" not in mods


def test_smoke_list_has_the_app_window_on_windows(launcher, monkeypatch):
    monkeypatch.setattr(launcher, "WIN", True)
    assert "webview" in launcher.smoke_modules()


def test_smoke_ok(launcher, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "WIN", False)
    assert launcher.smoke() == 0
    assert "smoke ok" in capsys.readouterr().out


def test_smoke_names_the_failed_import(launcher, monkeypatch, capsys):
    monkeypatch.setattr(launcher, "smoke_modules", lambda: ["os", "no_such_module_for_smoke"])
    assert launcher.smoke() == 1
    cap = capsys.readouterr()
    assert "no_such_module_for_smoke" in cap.err
    assert "smoke ok" not in cap.out


def test_smoke_option_is_frozen_only(launcher, monkeypatch):
    monkeypatch.setattr(launcher, "smoke", lambda: 7)
    monkeypatch.setattr(launcher, "FROZEN", True)
    assert launcher.main(["--smoke"]) == 7
    monkeypatch.setattr(launcher, "FROZEN", False)
    with pytest.raises(SystemExit):  # from source it is not a command
        launcher.main(["--smoke"])


# --- SV_ROOT -------------------------------------------------------------------------------------------------------


def test_root_is_the_temp_root(launcher, sv_root):
    assert sv_root == launcher.ROOT


def _root_and_cwd(tmp_path, **env):
    """ROOT and the cwd after importing launcher in a fresh Python (it chdirs at import)."""
    full = {k: v for k, v in os.environ.items() if k != "SV_ROOT"} | env
    out = subprocess.run(
        [sys.executable, "-c", "import os, launcher; print(launcher.ROOT); print(os.getcwd())"],
        cwd=tmp_path,
        env=full | {"PYTHONPATH": os.path.join(REPO, "workspace")},
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split("\n")
    return os.path.realpath(out[0]), os.path.realpath(out[1])


def test_sv_root_redirects_root_and_cwd(tmp_path):
    data = tmp_path / "data"
    data.mkdir()
    assert _root_and_cwd(tmp_path, SV_ROOT=str(data)) == (os.path.realpath(data),) * 2


def test_root_is_the_repo_without_sv_root(tmp_path):
    assert _root_and_cwd(tmp_path) == (os.path.realpath(REPO),) * 2


# --- install_update() ----------------------------------------------------------------------------------------------


@pytest.fixture
def run(launcher, monkeypatch, tmp_path):
    """run_cmd() in the app's window mode with everything it starts stubbed: run["app"] = the app's exit codes, in order."""
    os.makedirs(tmp_path / "workspace" / ".app" / "update")
    os.makedirs(tmp_path / ".venv" / "bin")
    got = {"app": [], "installed": []}
    monkeypatch.setattr(launcher, "FROZEN", False)
    monkeypatch.setattr(launcher, "WIN", False)
    monkeypatch.setattr(launcher, "VPY", __file__)  # there
    monkeypatch.setattr(launcher, "reqs_text", lambda mode: b"")
    (tmp_path / ".venv" / "requirements.installed").write_bytes(b"")
    monkeypatch.setattr(launcher, "installed_mode", lambda: "app")
    monkeypatch.setattr(launcher, "py", lambda name, *a, **k: 0 if name == "build_dashboard" else got["app"].pop(0))
    got["real"] = launcher.install_update
    monkeypatch.setattr(launcher, "install_update", lambda args: got["installed"].append(args) or 0)
    return got


@pytest.mark.parametrize(
    ("codes", "result", "installs"),
    [([0], 0, 0), ([1], 1, 0), ([4], 0, 1), ([3, 0], 0, 0), ([3, 4], 0, 1), ([134, 0], 0, 0)],
)
def test_only_exit_code_4_installs_an_update(launcher, run, codes, result, installs):
    run["app"] += codes  # 3 and 134: no window, so welcome runs next
    assert launcher.run_cmd(["--app"]) == result
    assert run["installed"] == [["--app"]] * installs and run["app"] == []


def test_a_clone_is_fast_forwarded_and_the_new_launcher_runs(launcher, run, monkeypatch, tmp_path):
    (tmp_path / "workspace" / ".app" / "update" / "update.json").write_text('{"commit": "%s"}' % ("a" * 40))
    ran = []
    monkeypatch.setattr(
        launcher.subprocess, "run", lambda argv, **k: ran.append(argv) or subprocess.CompletedProcess(argv, 0, "", "")
    )
    monkeypatch.setattr(launcher.subprocess, "call", lambda argv, **k: ran.append(argv) or 7)
    assert run["real"](["--app"]) == 7
    assert ran[0][:2] == ["git", "-C"] and ran[0][3:] == ["merge", "--ff-only", "--quiet", "a" * 40]
    assert ran[1][1:] == [os.path.abspath(launcher.__file__), "run", "--app"]


@pytest.mark.parametrize("manifest", [None, '{"commit": "--exec=x"}', '{"commit": "' + "a" * 40 + '"}'])
def test_a_failed_update_opens_the_old_version_and_says_why(launcher, run, monkeypatch, tmp_path, manifest):
    folder = tmp_path / "workspace" / ".app" / "update"
    if manifest:
        (folder / "update.json").write_text(manifest)
    monkeypatch.setattr(
        launcher.subprocess, "run", lambda argv, **k: subprocess.CompletedProcess(argv, 1, "", "would be overwritten")
    )
    run["app"].append(0)
    assert run["real"](["--app"]) == 0
    assert run["app"] == []  # the app was opened again
    assert (folder / "failed").read_text()


@pytest.mark.parametrize("genuine", [True, False])
def test_the_build_runs_only_a_verified_setup(launcher, run, monkeypatch, genuine):
    import self_update

    def verified():
        if not genuine:
            raise self_update.Refused("changed")
        return "Setup.exe"

    ran = []
    monkeypatch.setattr(launcher, "FROZEN", True)
    monkeypatch.setattr(launcher, "prepare", lambda: None)
    monkeypatch.setattr(self_update, "verified_setup", verified)
    monkeypatch.setattr(launcher, "detach", ran.append)
    monkeypatch.setenv("PYINSTALLER_RESET_ENVIRONMENT", "")
    run["app"].append(0)
    assert run["real"](["--app"]) == 0
    assert ran == ([["Setup.exe", "/SILENT", "/SP-", "/NORESTART", "/RELAUNCH=1"]] if genuine else [])
    assert run["app"] == ([0] if genuine else [])
