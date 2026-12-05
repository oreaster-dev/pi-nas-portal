"""Storage overview, background scans and analyzer endpoints."""
from conftest import hdr, setup_admin, wait_scan


def test_disks_overview(env):
    setup_admin(env)
    r = env.client.get("/api/storage/disks")
    assert r.status_code == 200
    assert isinstance(r.json(), list)
    r = env.client.get("/api/storage/overview")
    assert r.status_code == 200
    assert r.json()["roots"][0]["name"] == "nas"


def test_scan_produces_folder_sizes(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/storage/scan/start",
                        json={"root": "nas", "path": "", "depth": 2},
                        headers=hdr(csrf))
    assert r.status_code == 200, r.text
    scan = wait_scan(env, r.json()["id"])
    assert scan["status"] == "done"
    assert scan["progress"] >= 3  # root + docs + photos (+ .hidden)

    r = env.client.get("/api/storage/breakdown?root=nas&path=")
    children = {c["name"]: c for c in r.json()["children"]}
    assert "docs" in children
    assert children["docs"]["size_bytes"] >= 11

    r = env.client.get("/api/storage/folder-size?root=nas&path=docs")
    size = r.json()["size"]
    assert size and size["size_bytes"] >= 11
    assert size["stale"] is False

    # File browser surfaces the cached size without recomputing.
    r = env.client.get("/api/files/list?root=nas&path=docs")
    assert r.json()["folder_size"] >= 11


def test_largest_files_and_folders(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/storage/scan/start",
                        json={"root": "nas", "path": "", "depth": 3},
                        headers=hdr(csrf))
    wait_scan(env, r.json()["id"])
    r = env.client.get("/api/storage/largest-files?root=nas")
    entries = r.json()["entries"]
    assert entries[0]["path"] == "big.bin"
    assert entries[0]["size_bytes"] >= 4096

    r = env.client.get("/api/storage/largest-folders?root=nas")
    folders = r.json()["entries"]
    assert folders[0]["path"] == ""  # root is largest (it contains everything)
    sizes = [f["size_bytes"] for f in folders]
    assert sizes == sorted(sizes, reverse=True)


def test_scan_cancel_and_single_active(env):
    csrf = setup_admin(env)
    r = env.client.post("/api/storage/scan/start",
                        json={"root": "nas", "path": "", "depth": 1},
                        headers=hdr(csrf))
    scan_id = r.json()["id"]
    # Second scan while first may be running -> conflict or done quickly.
    r2 = env.client.post("/api/storage/scan/start",
                         json={"root": "nas", "path": "docs", "depth": 1},
                         headers=hdr(csrf))
    assert r2.status_code in (200, 409)
    env.client.post(f"/api/storage/scan/{scan_id}/cancel", headers=hdr(csrf))
    status = env.client.get(f"/api/storage/scan/{scan_id}").json()
    assert status["status"] in ("cancelled", "done")
