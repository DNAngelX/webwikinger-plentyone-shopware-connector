#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only

import argparse
from pathlib import Path
from shutil import copy2, copytree, rmtree, which
from subprocess import run
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


repository = Path(__file__).resolve().parent.parent
plugin = repository / "shopware" / "WebwikingerPlenty"
parser = argparse.ArgumentParser(description="Build the installable Shopware plugin ZIP.")
parser.add_argument("archive", type=Path)
parser.add_argument("--shopware-cli", default="shopware-cli", help="Path to the Shopware CLI executable.")
args = parser.parse_args()
destination = args.archive.resolve()
if destination.is_relative_to(plugin):
    parser.error("Choose an archive destination outside the plugin source.")
shopware_cli = which(args.shopware_cli)
if shopware_cli is None:
    parser.error("Install shopware-cli or provide its path with --shopware-cli.")


with TemporaryDirectory(prefix="webwikinger-shopware-build-") as temporary:
    staged = Path(temporary) / plugin.name
    copytree(plugin, staged)
    assets = staged / "src/Resources/public/administration"
    rmtree(assets, ignore_errors=True)
    run([str(Path(shopware_cli).resolve()), "--no-update-hint", "--no-ai-hint", "extension", "build", staged.name],
        cwd=temporary, check=True)
    if not (assets / ".vite/entrypoints.json").is_file() or not (assets / ".vite/manifest.json").is_file():
        parser.error("Shopware CLI did not build the Vite Admin assets.")
    copy2(repository / "LICENSE", staged / "LICENSE")

    files = [staged / "composer.json", staged / "LICENSE", *sorted((staged / "src").rglob("*"))]
    with ZipFile(destination, "w") as archive:
        for path in files:
            if path.is_file():
                entry = ZipInfo(path.relative_to(staged.parent).as_posix())
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
