"""Encrypted local token storage using Windows DPAPI (stdlib only)."""

from __future__ import annotations

import base64
import json
import os
import secrets
import tempfile
import warnings
from typing import Any

DPAPI_FORMAT_TAG = "sgl_dpapi_v1"
_DPAPI_ENTROPY = b"SGL_LOCAL_TOKEN_DPAPI_V1"
_CRYPTPROTECT_UI_FORBIDDEN = 0x01


def _dpapi_protect(raw_bytes: bytes) -> bytes:
    import ctypes
    from ctypes import wintypes

    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [
            ("cbData", wintypes.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_char)),
        ]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB),
        wintypes.LPCWSTR,
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptProtectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    in_buf = ctypes.create_string_buffer(raw_bytes, len(raw_bytes))
    in_blob = _DATA_BLOB(len(raw_bytes), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_char)))

    ent_buf = ctypes.create_string_buffer(_DPAPI_ENTROPY, len(_DPAPI_ENTROPY))
    ent_blob = _DATA_BLOB(len(_DPAPI_ENTROPY), ctypes.cast(ent_buf, ctypes.POINTER(ctypes.c_char)))

    out_blob = _DATA_BLOB()
    ok = crypt32.CryptProtectData(
        ctypes.byref(in_blob),
        "SGL Local Token",
        ctypes.byref(ent_blob),
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError(f"CryptProtectData failed (winerr={ctypes.GetLastError()})")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        if out_blob.pbData:
            kernel32.LocalFree(ctypes.cast(out_blob.pbData, ctypes.c_void_p))


def _dpapi_unprotect(cipher_bytes: bytes) -> bytes:
    import ctypes
    from ctypes import wintypes

    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [
            ("cbData", wintypes.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_char)),
        ]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB),
        ctypes.POINTER(wintypes.LPWSTR),
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptUnprotectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    in_buf = ctypes.create_string_buffer(cipher_bytes, len(cipher_bytes))
    in_blob = _DATA_BLOB(len(cipher_bytes), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_char)))

    ent_buf = ctypes.create_string_buffer(_DPAPI_ENTROPY, len(_DPAPI_ENTROPY))
    ent_blob = _DATA_BLOB(len(_DPAPI_ENTROPY), ctypes.cast(ent_buf, ctypes.POINTER(ctypes.c_char)))

    out_blob = _DATA_BLOB()
    ok = crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        ctypes.byref(ent_blob),
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError(f"CryptUnprotectData failed (winerr={ctypes.GetLastError()})")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        if out_blob.pbData:
            kernel32.LocalFree(ctypes.cast(out_blob.pbData, ctypes.c_void_p))


def save_token_dict(token_path: str, payload: dict[str, Any], base_dir: str | None = None) -> bool:
    """Atomically write token dict; encrypt with Windows DPAPI when running on Windows."""
    if not isinstance(payload, dict):
        return False
    target_dir = base_dir or os.path.dirname(os.path.abspath(token_path))
    tmp_path = None
    try:
        raw_json = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        if os.name == "nt":
            protected = _dpapi_protect(raw_json)
            envelope = {
                "format": DPAPI_FORMAT_TAG,
                "protected_b64": base64.b64encode(protected).decode("ascii"),
            }
        else:
            warnings.warn(
                "Windows DPAPI unavailable; storing SGL local token with 0600 file permissions (plaintext JSON).",
                RuntimeWarning,
            )
            envelope = payload

        if os.name == "nt":
            fd, tmp_path = tempfile.mkstemp(prefix=".sgl_tok_", suffix=".tmp", dir=target_dir)
        else:
            for _ in range(16):
                candidate = os.path.join(target_dir, f".sgl_tok_{secrets.token_hex(8)}.tmp")
                try:
                    fd = os.open(candidate, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    tmp_path = candidate
                    break
                except FileExistsError:
                    continue
            if tmp_path is None:
                raise OSError("Could not create unique temp token file")
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(envelope, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, token_path)
        return True
    except Exception:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        return False


def load_token_dict(token_path: str, migrate_plaintext: bool = True) -> dict[str, Any]:
    """Load token dict from DPAPI envelope or legacy plaintext JSON.

    On Windows, legacy plaintext JSON files are transparently migrated in-place
    to DPAPI encryption when ``migrate_plaintext=True``.
    """
    if not token_path or not os.path.isfile(token_path):
        return {}
    try:
        with open(token_path, "r", encoding="utf-8") as f:
            loaded = json.load(f)
    except Exception:
        return {}

    if not isinstance(loaded, dict):
        return {}

    if loaded.get("format") == DPAPI_FORMAT_TAG:
        if os.name != "nt":
            return {}
        b64_val = loaded.get("protected_b64")
        if not isinstance(b64_val, str) or not b64_val.strip():
            return {}
        try:
            cipher = base64.b64decode(b64_val.encode("ascii"), validate=True)
            plain = _dpapi_unprotect(cipher)
            decoded = json.loads(plain.decode("utf-8"))
            return decoded if isinstance(decoded, dict) else {}
        except Exception:
            return {}

    # Legacy plaintext JSON dict
    if os.name == "nt" and migrate_plaintext and loaded:
        try:
            save_token_dict(token_path, loaded)
        except Exception:
            pass
    return loaded
