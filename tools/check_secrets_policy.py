#!/usr/bin/env python3
"""Fast static repository hygiene and secrets-policy checker for hamwheel.

Checks:
1. `.gitignore` exists and covers required secret file paths (`.env`, `.env.local`,
   `.dev.vars`, `config.json`, `firmware/pico-w/config.json`,
   `firmware/esp32-m5atom/secrets.h`, `secrets.json`).
2. No forbidden secret files (`.env`, `.dev.vars`, `config.json`, `secrets.h`, `secrets.json`)
   are tracked by git.
3. No TLS verification bypasses (`setInsecure()`, `CERT_NONE`, `CERT_OPTIONAL`,
   ESP-IDF insecure flags, etc.) in production firmware files under `firmware/`.
4. No obvious hardcoded API keys, private keys, webhook tokens, or Bearer secrets
   in tracked or untracked-non-ignored files.

Uses Python 3.11+ standard library only. Exits 0 on pass, 1 on any violation.
"""

from __future__ import annotations

import argparse
import fnmatch
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Sequence

REQUIRED_GITIGNORE_PATHS: tuple[str, ...] = (
    ".env",
    ".env.local",
    ".dev.vars",
    "config.json",
    "firmware/pico-w/config.json",
    "firmware/esp32-m5atom/secrets.h",
    "secrets.json",
)

FORBIDDEN_TRACKED_BASENAMES: frozenset[str] = frozenset(
    {
        ".env",
        ".dev.vars",
        "config.json",
        "secrets.h",
        "secrets.json",
    }
)

ALLOWED_EXAMPLE_BASENAMES: frozenset[str] = frozenset(
    {
        ".env.example",
        ".env.sample",
        ".env.template",
        ".dev.vars.example",
        "config.example.json",
        "config.sample.json",
        "secrets.example.h",
    }
)

SKIP_DIRS: frozenset[str] = frozenset(
    {
        ".git",
        "node_modules",
        ".pio",
        "__pycache__",
        ".venv",
        "venv",
        "dist",
        "build",
        ".wrangler",
        ".void",
        ".cloudflare",
        ".pytest_cache",
    }
)

SKIP_FILES: frozenset[str] = frozenset(
    {
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "bun.lockb",
    }
)

FIRMWARE_EXTS: frozenset[str] = frozenset(
    {".c", ".cc", ".cpp", ".cxx", ".h", ".hpp", ".ino", ".py"}
)

FIRMWARE_SPECIAL_NAMES: frozenset[str] = frozenset({"platformio.ini"})

TEXT_SCAN_EXTS: frozenset[str] = frozenset(
    {
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".json",
        ".jsonl",
        ".toml",
        ".yaml",
        ".yml",
        ".md",
        ".txt",
        ".sh",
        ".c",
        ".cc",
        ".cpp",
        ".h",
        ".hpp",
        ".ino",
        ".ini",
        ".sql",
        ".scad",
        ".env",
    }
)

SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("OpenAI/Anthropic-style API key", re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")),
    ("xAI API key", re.compile(r"\bxai-[A-Za-z0-9_-]{20,}\b")),
    (
        "GitHub personal access token",
        re.compile(r"\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b"),
    ),
    ("AWS access key ID", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("Slack API token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    (
        "Slack incoming webhook URL",
        re.compile(
            r"https://hooks\.slack\.com/services/[A-Z0-9]{8,}/[A-Z0-9]{8,}/[A-Za-z0-9_-]{16,}"
        ),
    ),
    (
        "Discord webhook URL with live token",
        re.compile(r"https://discord(?:app)?\.com/api/webhooks/\d{15,}/[A-Za-z0-9_-]{30,}"),
    ),
    (
        "Hardcoded Authorization Bearer token",
        re.compile(
            r"Authorization\s*[:=]\s*['\"]?Bearer\s+(?!<|\$|YOUR_|EXAMPLE_|TEST_|REPLACE_|CHANGE_ME|placeholder|dummy|sim-token|dev-token)[A-Za-z0-9._~+/=-]{24,}",
            re.IGNORECASE,
        ),
    ),
    (
        "Private key block",
        re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----"),
    ),
)

PLACEHOLDER_HINTS: tuple[str, ...] = (
    "example",
    "placeholder",
    "your_",
    "change_me",
    "replace_me",
    "dummy",
    "xxxxxxx",
    "00000000",
    "12345678901234567890",
)

FIRMWARE_FORBIDDEN_TLS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("setInsecure() call", re.compile(r"\bsetInsecure\s*\(")),
    ("CERT_NONE TLS bypass", re.compile(r"\bCERT_NONE\b")),
    ("CERT_OPTIONAL TLS downgrade", re.compile(r"\bCERT_OPTIONAL\b")),
    ("ESP-IDF skip_cert_common_name_check", re.compile(r"\bskip_cert_common_name_check\b")),
    ("ESP-IDF CONFIG_ESP_TLS_INSECURE", re.compile(r"(?:\b|-D)CONFIG_ESP_TLS_INSECURE\b")),
    (
        "ESP-IDF CONFIG_ESP_TLS_SKIP_SERVER_CERT_VERIFY",
        re.compile(r"(?:\b|-D)CONFIG_ESP_TLS_SKIP_SERVER_CERT_VERIFY\b"),
    ),
    ("SSL verify_mode=0 TLS bypass", re.compile(r"\bverify_mode\s*=\s*0\b")),
    ("SSL cert_reqs=0 TLS bypass", re.compile(r"\bcert_reqs\s*=\s*0\b")),
    ("SSL check_hostname=False TLS bypass", re.compile(r"\bcheck_hostname\s*=\s*False\b")),
)


def _is_git_repo(root: Path) -> bool:
    return (root / ".git").exists()


def _iter_repo_files(root: Path, *, subdir: str | None = None) -> list[Path]:
    """Return repository files to scan.

    Inside a git repo, uses `git ls-files --cached --others --exclude-standard`
    so properly gitignored local files (such as `.env` or `config.json`) are skipped.
    Outside a git repo, walks the filesystem while pruning `SKIP_DIRS`.
    """
    if _is_git_repo(root):
        cmd = [
            "git",
            "-C",
            str(root),
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ]
        if subdir is not None:
            cmd.extend(["--", subdir])
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if proc.returncode == 0:
            paths: list[Path] = []
            for rel in sorted(p for p in proc.stdout.split("\0") if p):
                path = root / rel
                if path.is_file():
                    paths.append(path)
            return paths

    base = (root / subdir) if subdir is not None else root
    if not base.is_dir():
        return []
    found: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        cur = Path(dirpath)
        for name in sorted(filenames):
            p = cur / name
            if p.is_file():
                found.append(p)
    return found


def _gitignore_pattern_matches(pattern: str, sample_path: str) -> bool:
    anchored = pattern.startswith("/")
    clean = pattern.lstrip("/")
    if clean.endswith("/"):
        dir_pat = clean.rstrip("/")
        parts = sample_path.split("/")[:-1]
        for i in range(len(parts)):
            sub = "/".join(parts[: i + 1])
            if anchored:
                if fnmatch.fnmatch(sub, dir_pat):
                    return True
            elif fnmatch.fnmatch(parts[i], dir_pat) or fnmatch.fnmatch(sub, dir_pat):
                return True
        return False

    basename = Path(sample_path).name
    if "/" not in clean:
        if anchored:
            return fnmatch.fnmatch(sample_path, clean)
        return fnmatch.fnmatch(basename, clean) or fnmatch.fnmatch(sample_path, clean)

    candidates = [clean]
    if "/**/" in clean:
        candidates.append(clean.replace("/**/", "/"))
    if clean.startswith("**/"):
        candidates.append(clean[3:])
    return any(fnmatch.fnmatch(sample_path, cand) for cand in candidates)


def _gitignore_matches(raw_lines: list[str], sample_path: str) -> bool:
    ignored = False
    for raw in raw_lines:
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        negated = line.startswith("!")
        pat = line[1:] if negated else line
        if not pat:
            continue
        if _gitignore_pattern_matches(pat, sample_path):
            ignored = not negated
    return ignored


def check_gitignore(root: Path) -> list[str]:
    """Verify `.gitignore` exists and ignores all required secret file paths."""
    gitignore_path = root / ".gitignore"
    if not gitignore_path.is_file():
        return [
            "Missing root .gitignore (must cover .env, .env.local, .dev.vars, "
            "config.json, firmware/pico-w/config.json, firmware/esp32-m5atom/secrets.h, secrets.json)"
        ]

    if _is_git_repo(root):
        stdin_payload = "\0".join(REQUIRED_GITIGNORE_PATHS) + "\0"
        proc = subprocess.run(
            ["git", "-C", str(root), "check-ignore", "--no-index", "-z", "--stdin"],
            input=stdin_payload,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode in (0, 1):
            ignored_set = {p for p in proc.stdout.split("\0") if p}
            return [
                f".gitignore does not cover required secret file pattern: {sample}"
                for sample in REQUIRED_GITIGNORE_PATHS
                if sample not in ignored_set
            ]

    raw_lines = gitignore_path.read_text(encoding="utf-8", errors="replace").splitlines()
    return [
        f".gitignore does not cover required secret file pattern: {sample}"
        for sample in REQUIRED_GITIGNORE_PATHS
        if not _gitignore_matches(raw_lines, sample)
    ]


def check_tracked_secret_files(root: Path) -> list[str]:
    """Verify git does not track forbidden secret files."""
    if not _is_git_repo(root):
        return []
    proc = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        return [f"Unable to run `git ls-files`: {proc.stderr.strip()}"]

    violations: list[str] = []
    for rel in (p for p in proc.stdout.split("\0") if p):
        name = Path(rel).name
        if name in ALLOWED_EXAMPLE_BASENAMES:
            continue
        if name in FORBIDDEN_TRACKED_BASENAMES or (
            name.startswith(".env.") and not name.endswith((".example", ".sample", ".template"))
        ):
            violations.append(f"Forbidden secret file is tracked in git: {rel}")
    return violations


def _strip_c_comments(content: str) -> str:
    """Strip C/C++ `/* ... */` and `// ...` comments while preserving line numbers."""
    out: list[str] = []
    i = 0
    n = len(content)
    in_block = False
    in_line = False
    quote: str | None = None

    while i < n:
        ch = content[i]
        nxt = content[i + 1] if i + 1 < n else ""

        if in_block:
            if ch == "*" and nxt == "/":
                out.append("  ")
                in_block = False
                i += 2
                continue
            out.append("\n" if ch == "\n" else " ")
            i += 1
            continue

        if in_line:
            if ch == "\n":
                in_line = False
                out.append("\n")
            else:
                out.append(" ")
            i += 1
            continue

        if quote is not None:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(nxt)
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue

        if ch in ('"', "'"):
            quote = ch
            out.append(ch)
            i += 1
            continue

        if ch == "/" and nxt == "*":
            in_block = True
            out.append("  ")
            i += 2
            continue

        if ch == "/" and nxt == "/":
            in_line = True
            out.append("  ")
            i += 2
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def _strip_py_comments(content: str) -> str:
    """Strip Python `# ...` comments outside strings while preserving line numbers."""
    out: list[str] = []
    i = 0
    n = len(content)
    in_comment = False
    quote: str | None = None

    while i < n:
        ch = content[i]
        if in_comment:
            if ch == "\n":
                in_comment = False
                out.append("\n")
            else:
                out.append(" ")
            i += 1
            continue

        if quote is not None:
            if len(quote) == 3:
                if content.startswith(quote, i):
                    out.append(quote)
                    quote = None
                    i += 3
                    continue
                if ch == "\\" and i + 1 < n:
                    out.append(ch)
                    out.append(content[i + 1])
                    i += 2
                    continue
                out.append(ch)
                i += 1
                continue
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(content[i + 1])
                i += 2
                continue
            if ch == quote or ch == "\n":
                quote = None
            i += 1
            continue

        if content.startswith('"""', i) or content.startswith("'''", i):
            quote = content[i : i + 3]
            out.append(quote)
            i += 3
            continue

        if ch in ('"', "'"):
            quote = ch
            out.append(ch)
            i += 1
            continue

        if ch == "#":
            in_comment = True
            out.append(" ")
            i += 1
            continue

        out.append(ch)
        i += 1

    return "".join(out)


def _strip_ini_comments(content: str) -> str:
    """Strip INI `;` and `#` comments while preserving line numbers."""
    cleaned: list[str] = []
    for line in content.splitlines():
        cut = len(line)
        for marker in (";", "#"):
            idx = line.find(marker)
            if idx != -1 and idx < cut:
                cut = idx
        cleaned.append(line[:cut])
    return "\n".join(cleaned)


def _strip_firmware_comments(content: str, path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".py":
        return _strip_py_comments(content)
    if ext == ".ini" or path.name.lower() in FIRMWARE_SPECIAL_NAMES:
        return _strip_ini_comments(content)
    return _strip_c_comments(content)


def check_firmware_tls(root: Path) -> list[str]:
    """Verify no forbidden TLS verification bypass exists in firmware production files."""
    fw_dir = root / "firmware"
    if not fw_dir.is_dir():
        return []

    violations: list[str] = []
    for path in _iter_repo_files(root, subdir="firmware"):
        rel = path.relative_to(root)
        parts_lower = {p.lower() for p in rel.parts}
        if parts_lower & SKIP_DIRS or parts_lower & {"test", "tests"}:
            continue
        if path.suffix.lower() not in FIRMWARE_EXTS and path.name.lower() not in FIRMWARE_SPECIAL_NAMES:
            continue

        raw_content = path.read_text(encoding="utf-8", errors="replace")
        stripped_content = _strip_firmware_comments(raw_content, path)
        for lineno, line in enumerate(stripped_content.splitlines(), start=1):
            if not line.strip():
                continue
            for label, pattern in FIRMWARE_FORBIDDEN_TLS:
                if pattern.search(line):
                    violations.append(f"{rel}:{lineno}: Forbidden {label} in firmware")
    return violations


def _looks_like_placeholder(matched_text: str, full_line: str) -> bool:
    low_match = matched_text.lower()
    low_line = full_line.lower()
    if any(h in low_match for h in PLACEHOLDER_HINTS):
        return True
    if "example" in low_line and ("webhook" in low_line or "token" in low_line):
        if "<" in full_line or "your_" in low_line:
            return True
    return False


def check_hardcoded_secrets(root: Path) -> list[str]:
    """Scan repository text files for obvious hardcoded API keys or Bearer tokens."""
    violations: list[str] = []
    self_rel = Path("tools/check_secrets_policy.py")

    for path in _iter_repo_files(root):
        rel = path.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if path.name in SKIP_FILES or rel == self_rel:
            continue
        if path.suffix.lower() not in TEXT_SCAN_EXTS and not path.name.startswith(".env"):
            continue
        # Skip large generated artifacts (> 1 MB).
        try:
            if path.stat().st_size > 1_048_576:
                continue
        except OSError:
            continue

        content = path.read_text(encoding="utf-8", errors="replace")
        for lineno, line in enumerate(content.splitlines(), start=1):
            for label, pattern in SECRET_PATTERNS:
                match = pattern.search(line)
                if match and not _looks_like_placeholder(match.group(0), line):
                    violations.append(f"{rel}:{lineno}: Possible hardcoded {label}")
    return violations


def run_policy_checks(root: Path) -> list[str]:
    """Run all static policy checks against `root` and return list of violations."""
    violations: list[str] = []
    violations.extend(check_gitignore(root))
    violations.extend(check_tracked_secret_files(root))
    violations.extend(check_firmware_tls(root))
    violations.extend(check_hardcoded_secrets(root))
    return violations


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="check_secrets_policy.py",
        description="Static secrets and TLS hygiene policy check for hamwheel.",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory to check (default: repo root)",
    )
    args = parser.parse_args(argv)
    root = args.root.resolve()

    violations = run_policy_checks(root)
    if violations:
        sys.stderr.write("Secrets & TLS policy check FAILED:\n")
        for v in violations:
            sys.stderr.write(f"  - {v}\n")
        return 1

    sys.stdout.write(f"Secrets & TLS policy check PASSED ({root})\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
