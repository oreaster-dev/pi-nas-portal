"""File browsing, manipulation, transfer and path-safety tests."""
import io
import zipfile

from conftest import hdr, setup_admin


def test_list_roots_and_dir(env):
    setup_admin(env)
    r = env.client.get("/api/files/roots")
    assert r.status_code == 200
    roots = r.json()["roots"]
    assert roots[0]["name"] == "nas"
    assert roots[0]["total"] > 0

    r = env.client.get("/api/files/list?root=nas")
    assert r.status_code == 200
    names = {e["name"] for e in r.json()["entries"]}
    assert {"docs", "photos", "big.bin"} <= names
    assert ".hidden" not in names  # hidden filtered by default

    r = env.client.get("/api/files/list?root=nas&show_hidden=true")
    assert ".hidden" in {e["name"] for e in r.json()["entries"]}


def test_list_sorting_and_pagination(env):
    setup_admin(env)
    r = env.client.get("/api/files/list?root=nas&sort=size&order=desc")
    assert r.status_code == 200
    entries = r.json()["entries"]
    assert entries[0]["is_dir"]  # folders first
    r = env.client.get("/api/files/list?root=nas&offset=1&limit=1")
    assert len(r.json()["entries"]) == 1
    assert r.json()["total"] >= 3


def test_path_traversal_blocked(env):
    setup_admin(env)
    for path in ("..", "../..", "../../etc", "docs/../../..", "/etc/passwd"):
        r = env.client.get(f"/api/files/list?root=nas&path={path}")
        # 400/403 for escape attempts; 404 when it resolves inside the root to
        # a nonexistent location. It must never succeed.
        assert r.status_code in (400, 403, 404), (path, r.status_code)
    r = env.client.get("/api/files/download?root=nas&path=../../etc/passwd")
    assert r.status_code in (400, 403)
    r = env.client.get("/api/files/list?root=../etc")
    assert r.status_code == 404  # unknown root


def test_symlink_escape_blocked(env):
    setup_admin(env)
    (env.storage / "evil").symlink_to("/etc")
    r = env.client.get("/api/files/list?root=nas&path=evil")
    assert r.status_code == 403
    r = env.client.get("/api/files/download?root=nas&path=evil/passwd")
    assert r.status_code == 403


def test_mkdir_rename_delete(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/files/mkdir",
                        json={"root": "nas", "path": "", "name": "newdir"},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert (env.storage / "newdir").is_dir()

    r = env.client.post("/api/files/mkdir",
                        json={"root": "nas", "path": "", "name": "newdir"},
                        headers=hdr(csrf))
    assert r.status_code == 409

    r = env.client.post("/api/files/rename",
                        json={"root": "nas", "path": "newdir", "new_name": "renamed"},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert (env.storage / "renamed").is_dir()

    r = env.client.post("/api/files/delete",
                        json={"root": "nas", "paths": ["renamed"]}, headers=hdr(csrf))
    assert r.status_code == 200
    assert not (env.storage / "renamed").exists()


def test_invalid_names_rejected(env):
    csrf = setup_admin(env)
    for name in ("..", "a/b", "a\\b", "", "."):
        r = env.client.post("/api/files/mkdir",
                            json={"root": "nas", "path": "", "name": name},
                            headers=hdr(csrf))
        assert r.status_code in (400, 422), name


def test_move_and_copy(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/files/move",
                        json={"root": "nas", "paths": ["docs/hello.txt"],
                              "destination": "photos"},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert (env.storage / "photos" / "hello.txt").is_file()
    assert not (env.storage / "docs" / "hello.txt").exists()

    r = env.client.post("/api/files/copy",
                        json={"root": "nas", "paths": ["photos/hello.txt"],
                              "destination": "docs"},
                        headers=hdr(csrf))
    assert r.status_code == 200
    assert (env.storage / "docs" / "hello.txt").is_file()

    # Moving a folder into itself is rejected.
    r = env.client.post("/api/files/move",
                        json={"root": "nas", "paths": ["docs"], "destination": "docs"},
                        headers=hdr(csrf))
    assert r.status_code == 400


def test_download_full_and_ranges(env):
    setup_admin(env)
    r = env.client.get("/api/files/download?root=nas&path=docs/hello.txt")
    assert r.status_code == 200
    assert r.content == b"hello world"
    assert "attachment" in r.headers["content-disposition"]

    r = env.client.get("/api/files/download?root=nas&path=docs/hello.txt",
                       headers={"Range": "bytes=0-4"})
    assert r.status_code == 206
    assert r.content == b"hello"
    assert r.headers["content-range"] == "bytes 0-4/11"

    r = env.client.get("/api/files/download?root=nas&path=docs/hello.txt",
                       headers={"Range": "bytes=-5"})
    assert r.status_code == 206 and r.content == b"world"

    r = env.client.get("/api/files/download?root=nas&path=docs/hello.txt",
                       headers={"Range": "bytes=50-60"})
    assert r.status_code == 400


def test_raw_inline_preview(env):
    setup_admin(env)
    r = env.client.get("/api/files/raw?root=nas&path=docs/hello.txt")
    assert r.status_code == 200
    assert "inline" in r.headers["content-disposition"]
    assert r.headers["content-type"].startswith("text/")


def test_simple_upload(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/files/upload/simple?root=nas&path=docs",
                        files={"file": ("upload.txt", b"uploaded content")},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text
    assert (env.storage / "docs" / "upload.txt").read_bytes() == b"uploaded content"

    # Collision without overwrite -> 409
    r = env.client.post("/api/files/upload/simple?root=nas&path=docs",
                        files={"file": ("upload.txt", b"again")},
                        headers=hdr(csrf))
    assert r.status_code == 409


def test_resumable_upload(env):
    csrf = setup_admin(env)
    payload = b"hello world, this is a chunked upload!" * 100
    r = env.client.post("/api/files/upload/start",
                        json={"root": "nas", "path": "", "name": "chunked.bin",
                              "size": len(payload)},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text
    up = r.json()["upload_id"]

    mid = len(payload) // 2
    r = env.client.put(f"/api/files/upload/{up}/chunk?offset=0",
                       content=payload[:mid], headers=hdr(csrf))
    assert r.json()["received"] == mid

    # Wrong offset is rejected so clients can recover.
    r = env.client.put(f"/api/files/upload/{up}/chunk?offset=0",
                       content=payload[mid:], headers=hdr(csrf))
    assert r.status_code == 409

    r = env.client.put(f"/api/files/upload/{up}/chunk?offset={mid}",
                       content=payload[mid:], headers=hdr(csrf))
    assert r.json()["received"] == len(payload)

    r = env.client.post(f"/api/files/upload/{up}/complete", headers=hdr(csrf))
    assert r.status_code == 200
    assert (env.storage / "chunked.bin").read_bytes() == payload


def test_zip_download(env):
    setup_admin(env)
    r = env.client.get("/api/files/zip?root=nas&path=docs")
    assert r.status_code == 200
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = zf.namelist()
    assert any(n.endswith("hello.txt") for n in names)
    assert zf.read([n for n in names if n.endswith("hello.txt")][0]) == b"hello world"


def test_search(env):
    setup_admin(env)
    r = env.client.get("/api/files/search?root=nas&q=hello")
    assert r.status_code == 200
    assert any(e["name"] == "hello.txt" for e in r.json()["entries"])
    r = env.client.get("/api/files/search?root=nas&q=")
    assert r.json()["entries"] == []


def test_favorites_and_recent(env):
    csrf = setup_admin(env)
    env.client.get("/api/files/download?root=nas&path=docs/hello.txt")
    r = env.client.get("/api/files/recent")
    assert any(e["path"] == "docs/hello.txt" for e in r.json()["entries"])

    r = env.client.post("/api/files/favorites",
                        json={"root": "nas", "path": "docs", "name": "docs",
                              "is_dir": True},
                        headers=hdr(csrf))
    assert r.status_code == 200
    r = env.client.get("/api/files/favorites")
    assert r.json()["entries"][0]["path"] == "docs"
    r = env.client.post("/api/files/favorites/remove",
                        json={"root": "nas", "path": "docs"}, headers=hdr(csrf))
    assert r.status_code == 200
    assert env.client.get("/api/files/favorites").json()["entries"] == []


def test_read_only_root_enforced(env, monkeypatch):
    import json as jsonlib

    monkeypatch.setenv("PINAS_STORAGE_ROOTS", jsonlib.dumps(
        [{"name": "nas", "path": str(env.storage), "read_only": True}]))
    from app.config import get_settings
    from app import deps

    get_settings.cache_clear()
    for f in (deps.get_files, deps.get_storage):
        f.cache_clear()
    csrf = setup_admin(env)
    r = env.client.post("/api/files/mkdir",
                        json={"root": "nas", "path": "", "name": "nope"},
                        headers=hdr(csrf))
    assert r.status_code == 403


def test_search_kinds_recurses_into_nonmatching_dirs(env):
    """Media search from a root must find files inside subfolders (which
    themselves don't match the image/video filter)."""
    setup_admin(env)
    r = env.client.get("/api/files/search?root=nas&kinds=image,video")
    assert r.status_code == 200
    # conftest has no media at top level; add one nested
    (env.storage / "photos" / "pic.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    r = env.client.get("/api/files/search?root=nas&kinds=image,video")
    names = {e["name"] for e in r.json()["entries"]}
    assert "pic.png" in names


def test_upload_complete_moves_across_filesystems(env, monkeypatch):
    """Uploads stage in the data dir, then move to the share. That move must
    work even when they're on different filesystems (SD card vs USB drive),
    which os.replace can't do (EXDEV)."""
    import shutil
    from pathlib import Path

    csrf = setup_admin(env)
    payload = b"photo-bytes" * 1000

    real_replace = __import__("os").replace

    def fake_replace(src, dst):
        # Simulate the EXDEV failure cross-device moves produce.
        import os as _os
        raise _os.OSError(18, "Invalid cross-device link")

    monkeypatch.setattr("os.replace", fake_replace)
    r = env.client.post("/api/files/upload/start",
                        json={"root": "nas", "path": "", "name": "xdev.jpg",
                              "size": len(payload)},
                        headers=hdr(csrf))
    up = r.json()["upload_id"]
    env.client.put(f"/api/files/upload/{up}/chunk?offset=0",
                   content=payload, headers=hdr(csrf))
    r = env.client.post(f"/api/files/upload/{up}/complete", headers=hdr(csrf))
    assert r.status_code == 200, r.text
    assert (env.storage / "xdev.jpg").read_bytes() == payload


def test_pdf_served_as_pdf_not_text(env):
    """PDFs must keep application/pdf so browsers render them (the old logic
    forced them to text/plain, which is why iPhones showed raw bytes)."""
    setup_admin(env)
    (env.storage / "docs" / "report.pdf").write_bytes(b"%PDF-1.4 fake")
    r = env.client.get("/api/files/raw?root=nas&path=docs/report.pdf")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/pdf")
    assert r.content.startswith(b"%PDF")
    # text-like files still coerce to text/plain when untyped
    (env.storage / "docs" / "app.log").write_text("log line")
    r = env.client.get("/api/files/raw?root=nas&path=docs/app.log")
    assert r.headers["content-type"].startswith("text/")


def test_upload_lands_owned_by_folder_owner(env):
    """Option A: files written by the (root) service are chown'd to the
    destination folder's owner, so uploads aren't root-owned."""
    import os
    import pwd

    csrf = setup_admin(env)
    # Make a subfolder owned by a non-root user
    sub = env.storage / "owned"
    sub.mkdir()
    try:
        nobody = pwd.getpwnam("nobody")
        os.chown(sub, nobody.pw_uid, nobody.pw_gid)
    except KeyError:
        import pytest

        pytest.skip("no 'nobody' user on this system")
    payload = b"data" * 100
    r = env.client.post("/api/files/upload/simple?root=nas&path=owned",
                        files={"file": ("f.txt", payload)}, headers=hdr(csrf))
    assert r.status_code == 200, r.text
    st = os.stat(env.storage / "owned" / "f.txt")
    assert st.st_uid == nobody.pw_uid, f"expected owner {nobody.pw_uid}, got {st.st_uid}"
