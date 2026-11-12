"""Native Messaging Host manifest generator and browser integration status inspector."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from backend.browser.native_host import HOST_NAME
from backend.utils.logger import get_logger

logger = get_logger("browser_installer")

DEFAULT_CHROME_EXTENSION_ID = "knfhpjhafhkbdidmclonehyperdl0000"
DEFAULT_FIREFOX_ADDON_ID = "hyperdownload@idmclone.local"


class BrowserIntegrationManager:
    """Manages Chrome, Edge, and Firefox extension manifests and Native Messaging host registration."""

    def __init__(self, project_root: Path, data_dir: Path) -> None:
        self.project_root = Path(project_root)
        self.data_dir = Path(data_dir)
        self.hosts_dir = self.data_dir / "native_hosts"

    def ensure_manifests(
        self,
        chrome_ext_id: str = DEFAULT_CHROME_EXTENSION_ID,
        firefox_addon_id: str = DEFAULT_FIREFOX_ADDON_ID,
    ) -> dict[str, str]:
        """Generate the launcher script and Native Messaging JSON manifests for Chrome/Edge and Firefox."""
        self.hosts_dir.mkdir(parents=True, exist_ok=True)
        native_host_py = (self.project_root / "backend" / "browser" / "native_host.py").resolve()
        bundled_exe = (self.project_root / "backend_engine" / "backend_engine.exe").resolve()

        if sys.platform == "win32":
            launcher_path = (self.hosts_dir / "hyperdownload_native_host.bat").resolve()
            if getattr(sys, "frozen", False):
                launcher_content = (
                    f'@echo off\r\n"{sys.executable}" --native-host --data-dir "{self.data_dir}" %*\r\n'
                )
            elif bundled_exe.exists():
                launcher_content = (
                    f'@echo off\r\n"{bundled_exe}" --native-host --data-dir "{self.data_dir}" %*\r\n'
                )
            else:
                launcher_content = (
                    f'@echo off\r\nset IDM_DATA_DIR={self.data_dir}\r\n"{sys.executable}" "{native_host_py}" %*\r\n'
                )
            launcher_path.write_text(launcher_content, encoding="utf-8")
        else:
            launcher_path = (self.hosts_dir / "hyperdownload_native_host.sh").resolve()
            if getattr(sys, "frozen", False):
                launcher_content = (
                    f'#!/usr/bin/env sh\nexec "{sys.executable}" --native-host --data-dir "{self.data_dir}" "$@"\n'
                )
            else:
                launcher_content = f'#!/usr/bin/env sh\nexport IDM_DATA_DIR="{self.data_dir}"\nexec "{sys.executable}" "{native_host_py}" "$@"\n'
            launcher_path.write_text(launcher_content, encoding="utf-8")
            launcher_path.chmod(0o755)

        chromium_manifest = {
            "name": HOST_NAME,
            "description": "HyperDownload Manager Native Messaging Host",
            "path": str(launcher_path),
            "type": "stdio",
            "allowed_origins": [
                f"chrome-extension://{chrome_ext_id}/",
            ],
        }
        chromium_manifest_path = (self.hosts_dir / f"{HOST_NAME}.chromium.json").resolve()
        chromium_manifest_path.write_text(json.dumps(chromium_manifest, indent=2), encoding="utf-8")

        firefox_manifest = {
            "name": HOST_NAME,
            "description": "HyperDownload Manager Native Messaging Host (Firefox)",
            "path": str(launcher_path),
            "type": "stdio",
            "allowed_extensions": [
                firefox_addon_id,
            ],
        }
        firefox_manifest_path = (self.hosts_dir / f"{HOST_NAME}.firefox.json").resolve()
        firefox_manifest_path.write_text(json.dumps(firefox_manifest, indent=2), encoding="utf-8")

        return {
            "launcher": str(launcher_path),
            "chromium_manifest": str(chromium_manifest_path),
            "firefox_manifest": str(firefox_manifest_path),
        }

    def register_native_hosts(
        self,
        chrome_ext_id: str = DEFAULT_CHROME_EXTENSION_ID,
        firefox_addon_id: str = DEFAULT_FIREFOX_ADDON_ID,
    ) -> dict[str, Any]:
        """Write manifests and register HKCU NativeMessagingHosts keys on Windows when permitted."""
        paths = self.ensure_manifests(chrome_ext_id=chrome_ext_id, firefox_addon_id=firefox_addon_id)
        registered: dict[str, bool] = {"chrome": False, "edge": False, "firefox": False}

        if sys.platform == "win32":
            try:
                import winreg

                targets = [
                    ("chrome", rf"Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}", paths["chromium_manifest"]),
                    ("edge", rf"Software\Microsoft\Edge\NativeMessagingHosts\{HOST_NAME}", paths["chromium_manifest"]),
                    ("firefox", rf"Software\Mozilla\NativeMessagingHosts\{HOST_NAME}", paths["firefox_manifest"]),
                ]
                for browser, reg_path, manifest_file in targets:
                    try:
                        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, manifest_file)
                        registered[browser] = True
                    except OSError as exc:
                        logger.warning("Could not write registry key for %s: %s", browser, exc)
            except ImportError:
                pass

        return {
            "host_name": HOST_NAME,
            "manifests": paths,
            "registered": registered,
            "extensions_dir": {
                "chrome_edge": str((self.project_root / "extensions" / "chrome").resolve()),
                "firefox": str((self.project_root / "extensions" / "firefox").resolve()),
            },
        }

    def get_status(self) -> dict[str, Any]:
        """Return current browser integration paths and extension directories."""
        paths = self.ensure_manifests()
        return {
            "host_name": HOST_NAME,
            "manifests": paths,
            "extensions_dir": {
                "chrome_edge": str((self.project_root / "extensions" / "chrome").resolve()),
                "firefox": str((self.project_root / "extensions" / "firefox").resolve()),
            },
            "supported_browsers": ["Google Chrome", "Microsoft Edge", "Mozilla Firefox"],
        }

